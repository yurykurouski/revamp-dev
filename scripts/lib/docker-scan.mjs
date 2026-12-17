// Logic of `npm run docker:scan` (REV-267): scans the app images and every pinned third-party image for known CVEs with
// Trivy and decides what fails. scripts/docker-scan.mjs wires it to the real docker; scripts/__tests__/docker-scan.spec.ts
// tests it with a fake runner. Plain Node ESM, but it imports `yaml` (a root dependency): the scan runs after `npm install`.
//
// The fail rule, exactly: severity HIGH or CRITICAL, and a fixed version exists, and no valid entry of
// security/image-scan-ignore.yml covers it. Unfixed findings and MEDIUM and below never fail; they are reported.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';

/** Pinned like every third-party image (REV-270): the patch tag, its digest is in the README pin table */
export const TRIVY_IMAGE = 'aquasec/trivy:0.77.0';
/** Named volume that keeps Trivy's vulnerability DB between runs */
export const TRIVY_CACHE_VOLUME = 'revamp-trivy-cache';
/** GHCR rate-limits anonymous DB pulls, so a second repository follows */
export const TRIVY_DB_REPOSITORIES =
  'ghcr.io/aquasecurity/trivy-db,public.ecr.aws/aquasecurity/trivy-db';
export const APP_REPOSITORIES = ['revamp-api', 'revamp-workers', 'revamp-dashboard'];
export const IGNORE_FILE = 'security/image-scan-ignore.yml';
export const MAX_IGNORE_DAYS = 180;
const FAILING_SEVERITIES = new Set(['HIGH', 'CRITICAL']);

/** The app image refs for a tag */
export function appImages(tag) {
  return APP_REPOSITORIES.map((repository) => `${repository}:${tag}`);
}

/** The repository of an image ref: no tag, no digest (`cgr.dev/chainguard/minio@sha256:..` -> `cgr.dev/chainguard/minio`) */
export function imageRepository(ref) {
  const withoutDigest = ref.split('@')[0];
  const lastSlash = withoutDigest.lastIndexOf('/');
  const colon = withoutDigest.indexOf(':', lastSlash + 1);
  return colon === -1 ? withoutDigest : withoutDigest.slice(0, colon);
}

const isOwnImage = (ref) => /(^|\/)revamp-/.test(ref) || ref.includes('IMAGE_REGISTRY');

function composeFiles(root) {
  const files = fs
    .readdirSync(root)
    .filter((name) => /^docker-compose.*\.ya?ml$/.test(name))
    .map((name) => path.join(root, name));
  const sharedDir = path.join(root, 'docker/compose');
  if (fs.existsSync(sharedDir)) {
    for (const name of fs.readdirSync(sharedDir))
      if (/\.ya?ml$/.test(name)) files.push(path.join(sharedDir, name));
  }
  return files;
}

function readServices(file) {
  // `!reset` and `!override` tags of the override files are irrelevant here: only image names are read
  const doc = parse(fs.readFileSync(file, 'utf-8'), { logLevel: 'error' }) ?? {};
  return doc.services ?? {};
}

/** The image of a service, following `extends` (the file is relative to the extending file) */
function serviceImage(file, service, seen = new Set()) {
  if (service.image) return service.image;
  const extended = service.extends;
  if (!extended) return undefined;
  const target = path.resolve(path.dirname(file), extended.file ?? path.basename(file));
  const key = `${target}#${extended.service}`;
  if (seen.has(key)) return undefined;
  seen.add(key);
  const parent = readServices(target)[extended.service];
  return parent ? serviceImage(target, parent, seen) : undefined;
}

function dockerfileBases(root) {
  const dockerDir = path.join(root, 'docker');
  const refs = [];
  if (!fs.existsSync(dockerDir)) return refs;
  for (const entry of fs.readdirSync(dockerDir, { withFileTypes: true })) {
    // docker/base builds the Node base images, which are scanned inside the app images
    if (!entry.isDirectory() || entry.name === 'base') continue;
    const dockerfile = path.join(dockerDir, entry.name, 'Dockerfile');
    if (!fs.existsSync(dockerfile)) continue;
    const stages = new Set();
    for (const line of fs.readFileSync(dockerfile, 'utf-8').split('\n')) {
      const match = line.match(/^\s*FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i);
      if (!match) continue;
      const [, ref, stage] = match;
      if (stage) stages.add(stage.toLowerCase());
      if (ref.toLowerCase() === 'scratch' || stages.has(ref.toLowerCase()) || ref.includes('$'))
        continue;
      refs.push(ref);
    }
  }
  return refs;
}

/**
 * Every third-party image reference the repository runs: each service of every compose file (profiles included, `extends`
 * followed) plus the FROM images of docker/<name>/Dockerfile except docker/base. Own images are left out. Sorted, unique.
 */
export function thirdPartyImages(root) {
  const refs = new Set(dockerfileBases(root));
  for (const file of composeFiles(root)) {
    for (const service of Object.values(readServices(file))) {
      const image = serviceImage(file, service);
      if (image) refs.add(image);
    }
  }
  return [...refs].filter((ref) => !isOwnImage(ref) && !ref.includes('${')).sort();
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ID_PATTERN = /^(CVE-\d{4}-\d{4,}|GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4})$/;
const ENTRY_KEYS = new Set(['id', 'image', 'package', 'reason', 'added', 'expires']);

const toIsoDate = (value) => (value instanceof Date ? value.toISOString().slice(0, 10) : value);
const dayNumber = (iso) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
const validDate = (iso) =>
  typeof iso === 'string' && ISO_DATE.test(iso) && !Number.isNaN(Date.parse(`${iso}T00:00:00Z`));

/** Parses and validates the ignore file. Throws one error that lists every problem. */
export function loadIgnoreFile(text) {
  const doc = parse(text);
  if (!doc || !Array.isArray(doc.entries))
    throw new Error(`${IGNORE_FILE}: needs an "entries" list (use "entries: []" for none)`);
  const problems = [];
  const entries = doc.entries.map((raw, index) => {
    const label = `entries[${index}]${raw?.id ? ` (${raw.id})` : ''}`;
    if (!raw || typeof raw !== 'object') {
      problems.push(`${label}: must be a mapping`);
      return undefined;
    }
    for (const key of Object.keys(raw))
      if (!ENTRY_KEYS.has(key)) problems.push(`${label}: unknown field "${key}"`);
    if (typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id)) {
      problems.push(
        `${label}: id must be one exact CVE-YYYY-NNNN or GHSA-xxxx-xxxx-xxxx id, no wildcards`,
      );
    }
    for (const key of ['image', 'package']) {
      if (raw[key] === undefined) continue;
      if (typeof raw[key] !== 'string' || !raw[key].trim() || /[*?]/.test(raw[key])) {
        problems.push(`${label}: ${key} must be one exact name, no wildcards`);
      }
    }
    if (typeof raw.reason !== 'string' || raw.reason.trim().length < 20) {
      problems.push(`${label}: reason is required and must be at least 20 characters`);
    }
    const added = toIsoDate(raw.added);
    const expires = toIsoDate(raw.expires);
    if (!validDate(added)) problems.push(`${label}: added must be an ISO date (YYYY-MM-DD)`);
    if (!validDate(expires)) problems.push(`${label}: expires must be an ISO date (YYYY-MM-DD)`);
    if (validDate(added) && validDate(expires)) {
      if (dayNumber(expires) <= dayNumber(added))
        problems.push(`${label}: expires must be after added`);
      else if (dayNumber(expires) - dayNumber(added) > MAX_IGNORE_DAYS) {
        problems.push(`${label}: expires is more than ${MAX_IGNORE_DAYS} days after added`);
      }
    }
    return { ...raw, added, expires };
  });
  if (problems.length > 0)
    throw new Error(`${IGNORE_FILE} is invalid:\n- ${problems.join('\n- ')}`);
  return entries;
}

/** Does the entry name this finding (id, and image and package when it narrows them)? */
function covers(entry, image, finding) {
  if (entry.id !== finding.id) return false;
  if (entry.image !== undefined && entry.image !== imageRepository(image) && entry.image !== image)
    return false;
  if (entry.package !== undefined && entry.package !== finding.pkg) return false;
  return true;
}

/**
 * Sorts the HIGH and CRITICAL findings of one Trivy JSON report into `failing` (fixed, not ignored), `ignored` (a valid
 * entry covers it), `unfixed` (no fixed version, never fails) and `expiredIgnores` (entries that would cover a finding but
 * have expired: the finding then fails). `today` is a Date; an entry is valid through the whole day of its expiry.
 */
export function evaluateReport(image, report, ignores, today) {
  if (!report || typeof report !== 'object' || report.SchemaVersion !== 2) {
    throw new Error(`${image}: output is not a Trivy report`);
  }
  const todayIso = today.toISOString().slice(0, 10);
  const result = { image, failing: [], ignored: [], unfixed: [], expiredIgnores: [] };
  const seen = new Set();
  for (const target of report.Results ?? []) {
    for (const vuln of target.Vulnerabilities ?? []) {
      if (!FAILING_SEVERITIES.has(vuln.Severity)) continue;
      const finding = {
        id: vuln.VulnerabilityID,
        pkg: vuln.PkgName,
        installed: vuln.InstalledVersion,
        fixed: vuln.FixedVersion || undefined,
        severity: vuln.Severity,
        target: target.Target,
        title: vuln.Title,
      };
      const key = [finding.id, finding.pkg, finding.installed, finding.target].join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      if (!finding.fixed) {
        result.unfixed.push(finding);
        continue;
      }
      const matching = ignores.filter((entry) => covers(entry, image, finding));
      const valid = matching.find((entry) => entry.expires >= todayIso);
      if (valid) {
        result.ignored.push({ ...finding, reason: valid.reason, expires: valid.expires });
        continue;
      }
      for (const entry of matching) {
        if (
          !result.expiredIgnores.some(
            (known) =>
              known.id === entry.id &&
              known.image === entry.image &&
              known.package === entry.package,
          )
        ) {
          result.expiredIgnores.push(entry);
        }
      }
      result.failing.push(finding);
    }
  }
  const order = (a, b) => a.id.localeCompare(b.id) || a.pkg.localeCompare(b.pkg);
  result.failing.sort(order);
  result.ignored.sort(order);
  result.unfixed.sort(order);
  return result;
}

const cell = (value) =>
  String(value ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\n/g, ' ');
const findingRow = (f) =>
  `| ${cell(f.id)} | ${cell(f.severity)} | ${cell(f.pkg)} | ${cell(f.installed)} | ${cell(f.fixed ?? 'none')} | ${cell(f.target)} |`;
const FINDING_HEAD = [
  '| Id | Severity | Package | Installed | Fixed | Target |',
  '| --- | --- | --- | --- | --- | --- |',
];

/**
 * REV-288: a result is a warning (it does not fail the run) when it belongs to a third-party image, the mode is `warn`, and
 * the image has a scan error or a failing finding.
 */
const isWarning = (r, mode) =>
  mode === 'warn' && r.local === false && Boolean(r.error || r.failing.length > 0);

/**
 * REV-288: one GitHub Actions `::warning` workflow command. The text is escaped as GitHub requires (`%`, CR, LF), so a
 * message can never end the command or start another one.
 */
export function annotation(text) {
  const escaped = String(text).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  return `::warning title=Image scan (third-party, not blocking)::${escaped}`;
}

/**
 * Markdown for the job summary. `results` holds evaluateReport results and `{ image, error }` for a failed scan. In
 * `thirdPartyMode: 'warn'` (REV-288) the failures of third-party images get their own section and the table marks them.
 */
export function summaryMarkdown(results, { thirdPartyMode = 'fail' } = {}) {
  const warned = results.filter((r) => isWarning(r, thirdPartyMode));
  const blocking = results.filter((r) => !warned.includes(r));
  const lines = [
    '## Image CVE scan',
    '',
    '| Image | Failing | Ignored | Unfixed HIGH/CRITICAL |',
    '| --- | --- | --- | --- |',
  ];
  for (const r of results) {
    const mark = warned.includes(r) ? ' (warning)' : '';
    if (r.error) lines.push(`| \`${r.image}\` | scan failed${mark} | | |`);
    else
      lines.push(
        `| \`${r.image}\` | ${r.failing.length}${mark} | ${r.ignored.length} | ${r.unfixed.length} |`,
      );
  }
  if (warned.length > 0) {
    lines.push(
      '',
      '### Third-party findings (not blocking on this run)',
      '',
      'Third-party images can only be fixed by an upstream rebuild; these findings fail the weekly scheduled run. Bump the image or add a reviewed entry to `security/image-scan-ignore.yml`.',
      '',
    );
    for (const r of warned) {
      if (r.error) lines.push(`- \`${r.image}\`: scan failed: ${r.error}`);
      else lines.push(`**\`${r.image}\`**`, '', ...FINDING_HEAD, ...r.failing.map(findingRow), '');
    }
  }
  const errors = blocking.filter((r) => r.error);
  if (errors.length > 0) {
    lines.push('', '### Scan errors (never counted as clean)', '');
    for (const r of errors) lines.push(`- \`${r.image}\`: ${r.error}`);
  }
  const failing = blocking.filter((r) => !r.error && r.failing.length > 0);
  if (failing.length > 0) {
    lines.push('', '### Failing findings (HIGH or CRITICAL with a fix)', '');
    for (const r of failing)
      lines.push(`**\`${r.image}\`**`, '', ...FINDING_HEAD, ...r.failing.map(findingRow), '');
  }
  const expired = results.flatMap((r) => (r.error ? [] : r.expiredIgnores));
  if (expired.length > 0) {
    lines.push('', '### Expired ignore entries (they suppress nothing)', '');
    for (const e of expired)
      lines.push(`- ${e.id}${e.image ? ` (${e.image})` : ''}: expired ${e.expires}, ${e.reason}`);
  }
  const ignored = results.filter((r) => !r.error && r.ignored.length > 0);
  if (ignored.length > 0) {
    lines.push('', '### Ignored findings', '');
    for (const r of ignored)
      for (const f of r.ignored)
        lines.push(`- \`${r.image}\` ${f.id} (${f.pkg}): ${f.reason} Expires ${f.expires}.`);
  }
  const unfixed = results.filter((r) => !r.error && r.unfixed.length > 0);
  if (unfixed.length > 0) {
    lines.push(
      '',
      '<details>',
      '<summary>Unfixed HIGH and CRITICAL findings (reported, never fail)</summary>',
      '',
    );
    for (const r of unfixed)
      lines.push(`**\`${r.image}\`**`, '', ...FINDING_HEAD, ...r.unfixed.map(findingRow), '');
    lines.push('</details>');
  }
  return `${lines.join('\n')}\n`;
}

const defaultRun = (command, args, options = {}) =>
  spawnSync(command, args, { encoding: 'utf-8', maxBuffer: 512 * 1024 * 1024, ...options });

const tail = (text, length = 600) =>
  String(text ?? '')
    .trim()
    .slice(-length);

/**
 * Runs Trivy once for one image and returns the parsed JSON report. An app image (`local: true`) goes in as a `docker save`
 * tarball, so no Docker socket is mounted; a third-party image is pulled by Trivy from its registry. Any failure (Trivy exit
 * code, unparsable output, a network error) throws `Error('<ref>: trivy failed: ...')` after `attempts` tries: it is never
 * "0 findings". The DB cache is the host directory `cacheDir` (CI) or the named volume `cacheVolume`.
 * @param {string} ref
 * @param {{ local?: boolean, cacheVolume?: string, cacheDir?: string, trivyImage?: string, attempts?: number, sleep?: (ms: number) => Promise<void> }} [options]
 * @param {(command: string, args: string[]) => { status: number | null, stdout?: string, stderr?: string, error?: Error }} [run]
 */
export async function scanImage(ref, options = {}, run = defaultRun) {
  const {
    local = false,
    cacheVolume = TRIVY_CACHE_VOLUME,
    cacheDir,
    trivyImage = TRIVY_IMAGE,
    attempts = 3,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = options;
  let lastError = 'no attempt made';
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const tmp = local ? fs.mkdtempSync(path.join(os.tmpdir(), 'revamp-scan-')) : undefined;
    try {
      if (tmp) {
        const save = run('docker', ['save', ref, '-o', path.join(tmp, 'image.tar')]);
        if (save.status !== 0) {
          throw new Error(`docker save failed: ${tail(save.stderr || save.error?.message)}`);
        }
      }
      const args = [
        'run',
        '--rm',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        // A host cache directory belongs to the host user (the CI runner is uid 1001) and root without DAC_OVERRIDE cannot
        // write there, so Trivy runs as that user and nothing writes to /root. The named volume is root-owned: root works.
        ...(cacheDir
          ? [
              '--user',
              `${process.getuid()}:${process.getgid()}`,
              '-e',
              'HOME=/tmp',
              '-v',
              `${cacheDir}:/trivy-cache`,
            ]
          : ['-v', `${cacheVolume}:/root/.cache/trivy`]),
        ...(tmp ? ['-v', `${tmp}:/scan:ro`] : []),
        trivyImage,
        'image',
        ...(tmp ? ['--input', '/scan/image.tar'] : [ref]),
        '--format',
        'json',
        '--severity',
        'HIGH,CRITICAL',
        '--scanners',
        'vuln',
        '--db-repository',
        TRIVY_DB_REPOSITORIES,
        '--quiet',
        ...(cacheDir ? ['--cache-dir', '/trivy-cache'] : []),
      ];
      const trivy = run('docker', args);
      if (trivy.status !== 0)
        throw new Error(tail(trivy.stderr || trivy.error?.message || `exit code ${trivy.status}`));
      try {
        return JSON.parse(trivy.stdout);
      } catch {
        throw new Error(
          `output is not JSON: ${tail(trivy.stdout, 200)} ${tail(trivy.stderr, 300)}`,
        );
      }
    } catch (error) {
      lastError = error.message;
    } finally {
      if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
    }
    if (attempt < attempts) await sleep(5000 * attempt);
  }
  throw new Error(`${ref}: trivy failed: ${lastError}`);
}

/**
 * Scans the app images of `tag` and the third-party images (or only `only`: a ref or a repository), one Trivy run each, and
 * applies the policy. A scan that errors becomes a `{ image, error }` result and `code` 1, and the rest still runs.
 * Every result carries `local` (an app image). `thirdPartyMode` (REV-288) is `fail` (default: a third-party failure gives
 * `code` 1) or `warn` (it only lands in `warnings`); an app image failure always gives `code` 1.
 * @param {{ root: string, tag: string, only?: string, ignores: object[], today: Date, thirdParty?: string[], thirdPartyMode?: 'fail' | 'warn', scanOptions?: object }} options
 * @param {{ scan?: (ref: string, options: object) => Promise<unknown>, imageExists?: (ref: string) => boolean, onProgress?: (line: string) => void }} [deps]
 * @returns {Promise<{ code: number, results: object[], warnings: object[] }>}
 */
export async function runDockerScan(options, deps = {}) {
  const {
    root,
    tag,
    only,
    ignores,
    today,
    thirdParty = thirdPartyImages(root),
    thirdPartyMode = 'fail',
    scanOptions = {},
  } = options;
  if (thirdPartyMode !== 'fail' && thirdPartyMode !== 'warn')
    throw new Error(`thirdPartyMode ${thirdPartyMode}: expected fail or warn`);
  const {
    scan = scanImage,
    imageExists = (ref) =>
      defaultRun('docker', ['image', 'inspect', ref], { stdio: 'ignore' }).status === 0,
    onProgress = () => {},
  } = deps;
  const apps = appImages(tag);
  let targets = [
    ...apps.map((ref) => ({ ref, local: true })),
    ...thirdParty.map((ref) => ({ ref, local: false })),
  ];
  if (only) {
    targets = targets.filter((t) => t.ref === only || imageRepository(t.ref) === only);
    if (targets.length === 0)
      throw new Error(
        `--only ${only}: no such scan target. Targets: ${[...apps, ...thirdParty].join(', ')}`,
      );
  }
  const missing = targets.filter((t) => t.local && !imageExists(t.ref)).map((t) => t.ref);
  if (missing.length > 0) {
    throw new Error(
      `Missing app image(s): ${missing.join(', ')}. Build them first with \`npm run stack:up\` or \`npm run docker:build\`, or pass --tag for another tag.`,
    );
  }
  const results = [];
  for (const target of targets) {
    onProgress(`Scanning ${target.ref}`);
    try {
      const report = await scan(target.ref, { ...scanOptions, local: target.local });
      results.push({ ...evaluateReport(target.ref, report, ignores, today), local: target.local });
    } catch (error) {
      results.push({ image: target.ref, error: error.message, local: target.local });
    }
  }
  const failed = (r) => Boolean(r.error || r.failing.length > 0);
  const warnings = results.filter((r) => isWarning(r, thirdPartyMode));
  const blocking = results.some((r) => failed(r) && !warnings.includes(r));
  return { code: blocking ? 1 : 0, results, warnings };
}
