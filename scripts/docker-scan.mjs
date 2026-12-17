#!/usr/bin/env node
// REV-267: `npm run docker:scan` scans the three app images and every pinned third-party image for known CVEs with Trivy
// and fails on a HIGH or CRITICAL finding that has a fixed version and no valid entry in security/image-scan-ignore.yml.
// Flags: --tag <tag> (app image tag, default `local`; CI passes `test`), --only <image or repository>,
//        --cache-dir <dir> (a host directory for Trivy's DB in place of the volume `revamp-trivy-cache`; CI caches it),
//        --ignore-file <path> (default security/image-scan-ignore.yml),
//        --third-party <fail|warn> (REV-288: default `fail`; `warn` makes a finding or scan error of a third-party image a
//        warning that does not fail the run, an app image still fails it; CI uses `warn` except in the weekly run).
// The summary goes to the terminal and, when set, to $GITHUB_STEP_SUMMARY. Logic: scripts/lib/docker-scan.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  IGNORE_FILE,
  annotation,
  loadIgnoreFile,
  runDockerScan,
  summaryMarkdown,
} from './lib/docker-scan.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith('--')) {
    console.error(`${name} needs a value`);
    process.exit(2);
  }
  return value;
};

const thirdPartyMode = flag('--third-party') ?? 'fail';
if (thirdPartyMode !== 'fail' && thirdPartyMode !== 'warn') {
  console.error(`--third-party must be fail or warn, not ${thirdPartyMode}`);
  process.exit(2);
}

const started = Date.now();
try {
  const ignores = loadIgnoreFile(
    fs.readFileSync(path.resolve(root, flag('--ignore-file') ?? IGNORE_FILE), 'utf-8'),
  );
  // an absolute path: a relative one would be taken for the name of a Docker volume
  const cacheDir = flag('--cache-dir') ? path.resolve(flag('--cache-dir')) : undefined;
  if (cacheDir) fs.mkdirSync(cacheDir, { recursive: true });
  const { code, results, warnings } = await runDockerScan(
    {
      root,
      tag: flag('--tag') ?? 'local',
      only: flag('--only'),
      ignores,
      today: new Date(),
      thirdPartyMode,
      scanOptions: { cacheDir },
    },
    { onProgress: (line) => console.error(line) },
  );

  for (const r of results) {
    const warned = warnings.includes(r);
    if (r.error) {
      console.log(`${warned ? 'WARN   ' : 'ERROR  '} ${r.image}: ${r.error}`);
      if (warned) console.log(annotation(`${r.image}: scan failed: ${r.error}`));
      continue;
    }
    const status = r.failing.length > 0 ? (warned ? 'WARN   ' : 'FAIL   ') : 'ok     ';
    console.log(
      `${status} ${r.image}: ${r.failing.length} failing, ${r.ignored.length} ignored, ${r.unfixed.length} unfixed HIGH/CRITICAL`,
    );
    for (const f of r.failing) {
      console.log(
        `          ${f.severity} ${f.id} ${f.pkg} ${f.installed} -> ${f.fixed} (${f.target})`,
      );
      if (warned)
        console.log(annotation(`${r.image} ${f.id} ${f.pkg} ${f.installed} -> ${f.fixed}`));
    }
    for (const e of r.expiredIgnores) {
      console.log(
        `          expired ignore entry ${e.id} (expired ${e.expires}) no longer suppresses it`,
      );
      if (warned) console.log(annotation(`${r.image}: ignore entry ${e.id} expired ${e.expires}`));
    }
  }
  const markdown = summaryMarkdown(results, { thirdPartyMode });
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
  const seconds = Math.round((Date.now() - started) / 1000);
  console.log(
    code === 0
      ? warnings.length > 0
        ? `\nImage scan passed with ${warnings.length} third-party warning(s) (${results.length} images, ${seconds}s).`
        : `\nImage scan passed (${results.length} images, ${seconds}s).`
      : `\nImage scan FAILED (${results.length} images, ${seconds}s).`,
  );
  process.exit(code);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
