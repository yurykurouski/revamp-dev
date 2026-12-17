import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  TRIVY_IMAGE,
  annotation,
  appImages,
  evaluateReport,
  loadIgnoreFile,
  runDockerScan,
  scanImage,
  summaryMarkdown,
  thirdPartyImages,
} from '../lib/docker-scan.mjs';

// REV-267: the policy of `npm run docker:scan`: what is scanned and what fails.
const root = path.resolve(__dirname, '../..');
const fixture = (name: string): unknown =>
  JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/trivy', name), 'utf-8'));
const TODAY = new Date('2026-12-12T10:00:00Z');

const entry = (extra: Record<string, unknown> = {}): string =>
  `entries:\n  - id: CVE-2099-0001\n    reason: Not reachable here, the flawed code path is never started.\n    added: 2026-12-12\n    expires: 2027-02-01\n${Object.entries(
    extra,
  )
    .map(([k, v]) => `    ${k}: ${String(v)}\n`)
    .join('')}`;

describe('thirdPartyImages', () => {
  const images = thirdPartyImages(root);

  it('lists every pinned third-party image of the compose files, profiles and extends included', () => {
    expect(images).toEqual(
      expect.arrayContaining([
        'mongo:7.0.50',
        'redis:7.2.17-alpine',
        'nginx:1.30.9-alpine',
        'certbot/certbot:v5.11.0',
        'prom/prometheus:v3.17.0',
        'tecnativa/docker-socket-proxy:v0.5.0',
        'ghcr.io/google/cadvisor:v0.61.1',
        'grafana/alloy:v1.22.1',
        'grafana/grafana:13.3.3',
      ]),
    );
    expect(images.some((ref) => ref.startsWith('cgr.dev/chainguard/minio@sha256:'))).toBe(true);
  });

  it('also scans the FROM images of docker/*/Dockerfile except the base (Loki, REV-269)', () => {
    expect(images).toContain('grafana/loki:3.7.11');
    expect(images).toContain('busybox:1.37.0-musl');
    expect(images.some((ref) => ref.startsWith('node:'))).toBe(false);
  });

  it('leaves out the app images, which are scanned by their tag', () => {
    expect(images.filter((ref) => /(^|\/)revamp-/.test(ref))).toEqual([]);
    expect(images.some((ref) => ref.includes('${'))).toBe(false);
  });

  it('is sorted and unique', () => {
    expect(images).toEqual([...new Set(images)].sort());
  });

  it('covers every image of the README pin table', () => {
    const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf-8');
    const from = readme.indexOf('#### Image versions and bumping (REV-270)');
    const table = readme.slice(from, readme.indexOf('\n###', from + 10));
    const pinned = [...table.matchAll(/^\| `([^`]+)`[^|]*\| [^|]*\| `([^`]+)` \|/gm)].map(
      (m) => `${m[1]}:${m[2]}`,
    );
    const composeOnly = pinned.filter(
      (ref) => !/^(node|nginxinc\/nginx-unprivileged|aquasec\/trivy):|:digest$/.test(ref),
    );
    expect(composeOnly.length).toBeGreaterThan(3);
    for (const ref of composeOnly) expect(images).toContain(ref);
  });
});

describe('appImages', () => {
  it('names the three app images for a tag', () => {
    expect(appImages('rev267')).toEqual([
      'revamp-api:rev267',
      'revamp-workers:rev267',
      'revamp-dashboard:rev267',
    ]);
  });
});

describe('TRIVY_IMAGE', () => {
  it('is pinned to a patch version', () => {
    expect(TRIVY_IMAGE).toMatch(/^aquasec\/trivy:\d+\.\d+\.\d+$/);
  });
});

describe('loadIgnoreFile', () => {
  it('accepts an empty list and a valid entry', () => {
    expect(loadIgnoreFile('entries: []\n')).toEqual([]);
    const [one] = loadIgnoreFile(entry({ image: 'mongo', package: 'zlib' }));
    expect(one).toMatchObject({
      id: 'CVE-2099-0001',
      image: 'mongo',
      package: 'zlib',
      expires: '2027-02-01',
    });
  });

  it('accepts a GHSA id', () => {
    expect(loadIgnoreFile(entry().replace('CVE-2099-0001', 'GHSA-abcd-1234-wxyz'))).toHaveLength(1);
  });

  it.each([
    ['a wildcard id', entry().replace('CVE-2099-0001', "'CVE-*'"), /id/],
    ['a partial id', entry().replace('CVE-2099-0001', 'CVE-2099'), /id/],
    ['a missing reason', entry().replace(/ {4}reason:.*\n/, ''), /reason/],
    ['a short reason', entry().replace(/reason: .*/, 'reason: later'), /reason/],
    ['a missing expires', entry().replace(/ {4}expires:.*\n/, ''), /expires/],
    ['a missing added', entry().replace(/ {4}added:.*\n/, ''), /added/],
    [
      'an expiry before the added date',
      entry().replace('expires: 2027-02-01', 'expires: 2026-12-01'),
      /after/,
    ],
    [
      'an expiry more than 180 days out',
      entry().replace('expires: 2027-02-01', 'expires: 2029-12-12'),
      /180/,
    ],
    ['a wildcard image', entry({ image: "'mongo*'" }), /image/],
    ['an unknown field', entry({ severity: 'HIGH' }), /severity/],
    ['an invalid date', entry().replace('expires: 2027-02-01', 'expires: soon'), /expires/],
  ])('rejects %s', (_name, text, message) => {
    expect(() => loadIgnoreFile(text)).toThrow(message);
  });

  it('lists every problem at once', () => {
    const text = 'entries:\n  - id: CVE-*\n    reason: x\n';
    try {
      loadIgnoreFile(text);
      expect.unreachable();
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toMatch(/id/);
      expect(message).toMatch(/reason/);
      expect(message).toMatch(/added/);
      expect(message).toMatch(/expires/);
    }
  });

  it('rejects a file without an entries list', () => {
    expect(() => loadIgnoreFile('foo: 1\n')).toThrow(/entries/);
  });

  it('accepts the real ignore file', () => {
    const text = fs.readFileSync(path.join(root, 'security/image-scan-ignore.yml'), 'utf-8');
    expect(() => loadIgnoreFile(text)).not.toThrow();
  });
});

describe('evaluateReport', () => {
  const report = fixture('redis-like.json');

  it('fails a fixed HIGH or CRITICAL, lists an unfixed one, and ignores MEDIUM', () => {
    const result = evaluateReport('redis:7.0.15-alpine', report, [], TODAY);
    expect(result.failing.map((f: { id: string }) => f.id)).toEqual([
      'CVE-2099-0001',
      'GHSA-abcd-1234-wxyz',
    ]);
    expect(result.unfixed.map((f: { id: string }) => f.id)).toEqual(['CVE-2099-0002']);
    expect(result.ignored).toEqual([]);
    expect(result.expiredIgnores).toEqual([]);
    expect(result.failing[0]).toMatchObject({
      pkg: 'libexpat',
      installed: '2.7.0-r0',
      fixed: '2.7.1-r0',
      severity: 'CRITICAL',
      target: 'redis:7.0.15-alpine (alpine 3.21.3)',
    });
  });

  it('is clean for a report without findings', () => {
    const result = evaluateReport('alpine:3.20', fixture('clean.json'), [], TODAY);
    expect(result).toMatchObject({ failing: [], ignored: [], unfixed: [], expiredIgnores: [] });
  });

  it('moves a finding covered by a valid ignore to ignored', () => {
    const ignores = loadIgnoreFile(entry());
    const result = evaluateReport('redis:7.0.15-alpine', report, ignores, TODAY);
    expect(result.failing.map((f: { id: string }) => f.id)).toEqual(['GHSA-abcd-1234-wxyz']);
    expect(result.ignored.map((f: { id: string }) => f.id)).toEqual(['CVE-2099-0001']);
    expect(result.ignored[0].reason).toMatch(/Not reachable/);
  });

  it('an expired entry suppresses nothing and is named', () => {
    const ignores = loadIgnoreFile(entry());
    const result = evaluateReport(
      'redis:7.0.15-alpine',
      report,
      ignores,
      new Date('2027-02-02T00:00:00Z'),
    );
    expect(result.failing.map((f: { id: string }) => f.id)).toContain('CVE-2099-0001');
    expect(result.ignored).toEqual([]);
    expect(result.expiredIgnores.map((e: { id: string }) => e.id)).toEqual(['CVE-2099-0001']);
  });

  it('an entry is valid through the whole day of its expiry', () => {
    const ignores = loadIgnoreFile(entry());
    const result = evaluateReport(
      'redis:7.0.15-alpine',
      report,
      ignores,
      new Date('2027-02-01T23:59:00Z'),
    );
    expect(result.ignored).toHaveLength(1);
  });

  it('an entry limited to another image does not suppress', () => {
    const ignores = loadIgnoreFile(entry({ image: 'mongo' }));
    const result = evaluateReport('redis:7.0.15-alpine', report, ignores, TODAY);
    expect(result.failing.map((f: { id: string }) => f.id)).toContain('CVE-2099-0001');
    expect(result.ignored).toEqual([]);
  });

  it('an entry limited to the image repository suppresses, whatever the tag', () => {
    const ignores = loadIgnoreFile(entry({ image: 'redis' }));
    expect(evaluateReport('redis:7.0.15-alpine', report, ignores, TODAY).ignored).toHaveLength(1);
    expect(evaluateReport('redis@sha256:abc', report, ignores, TODAY).ignored).toHaveLength(1);
  });

  it('an entry limited to another package does not suppress', () => {
    const ignores = loadIgnoreFile(entry({ package: 'zlib' }));
    expect(evaluateReport('redis:7.0.15-alpine', report, ignores, TODAY).ignored).toEqual([]);
  });

  it('refuses a document that is not a Trivy report, so it never counts as clean', () => {
    expect(() => evaluateReport('x:1', {}, [], TODAY)).toThrow(/not a Trivy report/);
    expect(() => evaluateReport('x:1', null, [], TODAY)).toThrow(/not a Trivy report/);
  });
});

describe('summaryMarkdown', () => {
  it('has a row per image, the failing ids in full and the scan errors', () => {
    const failing = evaluateReport('redis:7.0.15-alpine', fixture('redis-like.json'), [], TODAY);
    const clean = evaluateReport('alpine:3.20', fixture('clean.json'), [], TODAY);
    const markdown = summaryMarkdown([
      failing,
      clean,
      { image: 'mongo:7.0.50', error: 'trivy failed: 504' },
    ]);
    expect(markdown).toContain('redis:7.0.15-alpine');
    expect(markdown).toContain('alpine:3.20');
    expect(markdown).toContain('CVE-2099-0001');
    expect(markdown).toContain('GHSA-abcd-1234-wxyz');
    expect(markdown).toContain('mongo:7.0.50');
    expect(markdown).toContain('trivy failed: 504');
    expect(markdown).toMatch(/<details>[\s\S]*CVE-2099-0002/);
  });

  it('names expired ignore entries', () => {
    const ignores = loadIgnoreFile(entry());
    const result = evaluateReport(
      'redis:7.0.15-alpine',
      fixture('redis-like.json'),
      ignores,
      new Date('2027-03-01'),
    );
    expect(summaryMarkdown([result])).toMatch(/expired/i);
  });

  describe('warn mode (REV-288)', () => {
    const warnResult = () => ({
      ...evaluateReport('redis:7.0.15-alpine', fixture('redis-like.json'), [], TODAY),
      local: false,
    });
    const appResult = () => ({
      ...evaluateReport('revamp-api:test', fixture('redis-like.json'), [], TODAY),
      local: true,
    });

    it('moves third-party findings under their own heading, not under Failing findings', () => {
      const markdown = summaryMarkdown([warnResult()], { thirdPartyMode: 'warn' });
      expect(markdown).toContain('### Third-party findings (not blocking on this run)');
      expect(markdown).toContain('CVE-2099-0001');
      expect(markdown).not.toContain('### Failing findings');
      expect(markdown).toMatch(/\| `redis:7\.0\.15-alpine` \| \d+ \(warning\) \|/);
    });

    it('moves a third-party scan error there too', () => {
      const markdown = summaryMarkdown([{ image: 'mongo:7.0.50', error: 'boom', local: false }], {
        thirdPartyMode: 'warn',
      });
      expect(markdown).toContain('### Third-party findings (not blocking on this run)');
      expect(markdown).not.toContain('### Scan errors');
    });

    it('keeps an app-image failure under Failing findings', () => {
      const markdown = summaryMarkdown([warnResult(), appResult()], { thirdPartyMode: 'warn' });
      expect(markdown).toContain('### Failing findings');
      expect(markdown).toContain('### Third-party findings (not blocking on this run)');
      expect(markdown.lastIndexOf('revamp-api:test')).toBeGreaterThan(
        markdown.indexOf('### Failing findings'),
      );
    });

    it('is unchanged in fail mode', () => {
      const markdown = summaryMarkdown([warnResult()], { thirdPartyMode: 'fail' });
      expect(markdown).toContain('### Failing findings');
      expect(markdown).not.toContain('Third-party findings');
      expect(markdown).not.toContain('(warning)');
    });
  });
});

describe('annotation (REV-288)', () => {
  it('starts with the warning command and a title', () => {
    expect(annotation('hello')).toMatch(
      /^::warning title=Image scan \(third-party, not blocking\)::hello$/,
    );
  });

  it('escapes percent, CR and LF the way GitHub expects', () => {
    const line = annotation('a%b\r\nc');
    expect(line.endsWith('::a%25b%0D%0Ac')).toBe(true);
    expect(line).not.toMatch(/[\r\n]/);
  });
});

type Call = { command: string; args: string[] };
interface FakeResult {
  status: number | null;
  stdout?: string;
  stderr?: string;
}
const noSleep = () => Promise.resolve();
const reportJson = (name: string): string =>
  fs.readFileSync(path.join(__dirname, 'fixtures/trivy', name), 'utf-8');

/** A fake `run`: every call is recorded; `respond` decides the result of `docker run` (Trivy) */
const fakeRun = (
  respond: (call: Call) => FakeResult,
  extra: (call: Call) => FakeResult | undefined = () => undefined,
) => {
  const calls: Call[] = [];
  const run = (command: string, args: string[]): FakeResult => {
    const call = { command, args };
    calls.push(call);
    return (
      extra(call) ?? (args[0] === 'run' ? respond(call) : { status: 0, stdout: '', stderr: '' })
    );
  };
  return { calls, run };
};

describe('scanImage', () => {
  it('saves an app image as a tarball, mounts it read-only and removes it again', async () => {
    const { calls, run } = fakeRun(() => ({ status: 0, stdout: reportJson('clean.json') }));
    const report = (await scanImage('revamp-api:rev267', { local: true, sleep: noSleep }, run)) as {
      SchemaVersion: number;
    };
    expect(report.SchemaVersion).toBe(2);
    const save = calls.find((c) => c.args[0] === 'save');
    const trivy = calls.find((c) => c.args[0] === 'run');
    expect(save?.args.slice(0, 2)).toEqual(['save', 'revamp-api:rev267']);
    const tarball = save?.args[3] ?? '';
    expect(tarball).toMatch(/image\.tar$/);
    expect(trivy?.args).toContain('--input');
    expect(trivy?.args).toContain('/scan/image.tar');
    expect(trivy?.args.some((a) => a.endsWith(':/scan:ro'))).toBe(true);
    expect(trivy?.args.join(' ')).not.toContain('docker.sock');
    expect(trivy?.args).toContain(TRIVY_IMAGE);
    expect(trivy?.args).toContain('revamp-trivy-cache:/root/.cache/trivy');
    expect(fs.existsSync(path.dirname(tarball))).toBe(false);
  });

  it('removes the tarball even when Trivy fails', async () => {
    const { calls, run } = fakeRun(() => ({ status: 1, stderr: 'boom' }));
    await expect(
      scanImage('revamp-api:rev267', { local: true, attempts: 1, sleep: noSleep }, run),
    ).rejects.toThrow(/revamp-api:rev267: trivy failed: boom/);
    const tarball = calls.find((c) => c.args[0] === 'save')?.args[3] ?? '';
    expect(fs.existsSync(path.dirname(tarball))).toBe(false);
  });

  it('lets Trivy pull a third-party image by its reference', async () => {
    const { calls, run } = fakeRun(() => ({ status: 0, stdout: reportJson('clean.json') }));
    await scanImage('mongo:7.0.50', { sleep: noSleep }, run);
    expect(calls.some((c) => c.args[0] === 'save')).toBe(false);
    const trivy = calls.find((c) => c.args[0] === 'run');
    expect(trivy?.args).toContain('mongo:7.0.50');
    expect(trivy?.args).not.toContain('--input');
    expect(trivy?.args).toEqual(
      expect.arrayContaining(['--severity', 'HIGH,CRITICAL', '--format', 'json']),
    );
    expect(trivy?.args.join(' ')).toContain(
      'ghcr.io/aquasecurity/trivy-db,public.ecr.aws/aquasecurity/trivy-db',
    );
  });

  it('mounts a host directory in place of the volume with a cache dir (CI)', async () => {
    const { calls, run } = fakeRun(() => ({ status: 0, stdout: reportJson('clean.json') }));
    await scanImage(
      'mongo:7.0.50',
      { cacheDir: '/home/runner/.cache/trivy-ci', sleep: noSleep },
      run,
    );
    const trivy = calls.find((c) => c.args[0] === 'run');
    expect(trivy?.args).toContain('/home/runner/.cache/trivy-ci:/trivy-cache');
    expect(trivy?.args).not.toContain('revamp-trivy-cache:/root/.cache/trivy');
    // runs as the host user (a runner-owned directory is not writable by root without DAC_OVERRIDE), nothing under /root
    const user = trivy?.args.indexOf('--user') ?? -1;
    expect(user).toBeGreaterThan(-1);
    expect(trivy?.args[user + 1]).toBe(`${process.getuid?.()}:${process.getgid?.()}`);
    expect(trivy?.args).toEqual(
      expect.arrayContaining(['HOME=/tmp', '--cache-dir', '/trivy-cache']),
    );
    expect(trivy?.args).toEqual(expect.arrayContaining(['--cap-drop', 'ALL', 'no-new-privileges']));
  });

  it('keeps root and the named volume without a cache dir (local default)', async () => {
    const { calls, run } = fakeRun(() => ({ status: 0, stdout: reportJson('clean.json') }));
    await scanImage('mongo:7.0.50', { sleep: noSleep }, run);
    const args = calls.find((c) => c.args[0] === 'run')?.args ?? [];
    expect(args).not.toContain('--user');
    expect(args).not.toContain('--cache-dir');
  });

  it('throws with the image and the error when Trivy exits non-zero without a report', async () => {
    const { run } = fakeRun(() => ({
      status: 1,
      stderr: 'FATAL failed to download vulnerability DB: 504',
    }));
    await expect(scanImage('mongo:7.0.50', { attempts: 1, sleep: noSleep }, run)).rejects.toThrow(
      /mongo:7\.0\.50: trivy failed: .*504/,
    );
  });

  it('throws when the output is not JSON, never "0 findings"', async () => {
    const { run } = fakeRun(() => ({ status: 0, stdout: 'not json' }));
    await expect(scanImage('mongo:7.0.50', { attempts: 1, sleep: noSleep }, run)).rejects.toThrow(
      /not JSON/,
    );
  });

  it('throws when docker save fails', async () => {
    const { calls, run } = fakeRun(
      () => ({ status: 0, stdout: '{}' }),
      (c) => (c.args[0] === 'save' ? { status: 1, stderr: 'no such image' } : undefined),
    );
    await expect(
      scanImage('revamp-api:rev267', { local: true, attempts: 1, sleep: noSleep }, run),
    ).rejects.toThrow(/docker save failed: no such image/);
    expect(calls.some((c) => c.args[0] === 'run')).toBe(false);
  });

  it('retries a failure and succeeds when a later attempt works', async () => {
    let n = 0;
    const sleep = vi.fn(noSleep);
    const { run } = fakeRun(() =>
      ++n < 3
        ? { status: 1, stderr: '504 Gateway Time-out' }
        : { status: 0, stdout: reportJson('clean.json') },
    );
    await expect(scanImage('mongo:7.0.50', { sleep }, run)).resolves.toBeTruthy();
    expect(n).toBe(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('fails after the last attempt', async () => {
    const { calls, run } = fakeRun(() => ({ status: 1, stderr: '504' }));
    await expect(scanImage('mongo:7.0.50', { attempts: 3, sleep: noSleep }, run)).rejects.toThrow(
      /trivy failed/,
    );
    expect(calls.filter((c) => c.args[0] === 'run')).toHaveLength(3);
  });
});

describe('runDockerScan', () => {
  const base = {
    root,
    tag: 'rev267',
    ignores: [],
    today: TODAY,
    thirdParty: ['mongo:7.0.50', 'redis:7.0.15-alpine'],
  };
  const cleanScan = () => Promise.resolve(fixture('clean.json'));

  it('scans the app images of the tag and every third-party image, and exits 0 when all are clean', async () => {
    const scanned: string[] = [];
    const out = await runDockerScan(
      { ...base },
      {
        scan: (ref: string) => {
          scanned.push(ref);
          return cleanScan();
        },
        imageExists: () => true,
      },
    );
    expect(scanned).toEqual([
      'revamp-api:rev267',
      'revamp-workers:rev267',
      'revamp-dashboard:rev267',
      'mongo:7.0.50',
      'redis:7.0.15-alpine',
    ]);
    expect(out.code).toBe(0);
    expect(out.results).toHaveLength(5);
  });

  it('exits 1 when any image has a failing finding', async () => {
    const out = await runDockerScan(
      { ...base },
      {
        scan: (ref: string) =>
          Promise.resolve(fixture(ref.startsWith('redis') ? 'redis-like.json' : 'clean.json')),
        imageExists: () => true,
      },
    );
    expect(out.code).toBe(1);
    expect(
      out.results.find((r: { image: string }) => r.image.startsWith('redis'))?.failing.length,
    ).toBeGreaterThan(0);
  });

  it('exits 1 and records the error when a scan fails, and keeps scanning the rest', async () => {
    const out = await runDockerScan(
      { ...base },
      {
        scan: (ref: string) =>
          ref === 'mongo:7.0.50'
            ? Promise.reject(new Error('mongo:7.0.50: trivy failed: 504'))
            : cleanScan(),
        imageExists: () => true,
      },
    );
    expect(out.code).toBe(1);
    expect(out.results.find((r: { image: string }) => r.image === 'mongo:7.0.50')?.error).toMatch(
      /504/,
    );
    expect(out.results).toHaveLength(5);
  });

  it('--only scans one image, by reference or by repository', async () => {
    const scanned: string[] = [];
    const deps = {
      scan: (ref: string) => {
        scanned.push(ref);
        return cleanScan();
      },
      imageExists: () => true,
    };
    await runDockerScan({ ...base, only: 'mongo' }, deps);
    await runDockerScan({ ...base, only: 'revamp-api' }, deps);
    expect(scanned).toEqual(['mongo:7.0.50', 'revamp-api:rev267']);
  });

  it('--only with an unknown image is an error, not a clean run', async () => {
    await expect(
      runDockerScan({ ...base, only: 'nope' }, { scan: cleanScan, imageExists: () => true }),
    ).rejects.toThrow(/nope/);
  });

  it('a missing app image is an error that says how to build it', async () => {
    await expect(
      runDockerScan(
        { ...base, tag: 'local' },
        { scan: cleanScan, imageExists: (ref: string) => ref !== 'revamp-workers:local' },
      ),
    ).rejects.toThrow(/revamp-workers:local[\s\S]*npm run (stack:up|docker:build)/);
  });

  it('names an expired ignore entry that now fails', async () => {
    const ignores = loadIgnoreFile(entry());
    const out = await runDockerScan(
      { ...base, ignores, today: new Date('2027-06-01') },
      { scan: () => Promise.resolve(fixture('redis-like.json')), imageExists: () => true },
    );
    expect(out.code).toBe(1);
    expect(out.results[0].expiredIgnores.map((e: { id: string }) => e.id)).toEqual([
      'CVE-2099-0001',
    ]);
  });

  describe('third-party mode (REV-288)', () => {
    const redisFails = (ref: string) =>
      Promise.resolve(fixture(ref.startsWith('redis') ? 'redis-like.json' : 'clean.json'));

    it('fail mode (the default) exits 1 on a third-party finding and has no warnings', async () => {
      const out = await runDockerScan({ ...base }, { scan: redisFails, imageExists: () => true });
      expect(out.code).toBe(1);
      expect(out.warnings).toEqual([]);
    });

    it('warn mode exits 0 on a third-party finding and lists it in warnings', async () => {
      const out = await runDockerScan(
        { ...base, thirdPartyMode: 'warn' },
        { scan: redisFails, imageExists: () => true },
      );
      expect(out.code).toBe(0);
      expect(out.warnings.map((r: { image: string }) => r.image)).toEqual(['redis:7.0.15-alpine']);
      expect(out.results.every((r: { local: boolean }) => typeof r.local === 'boolean')).toBe(true);
    });

    it('warn mode exits 0 on a third-party scan error and lists it in warnings', async () => {
      const out = await runDockerScan(
        { ...base, thirdPartyMode: 'warn' },
        {
          scan: (ref: string) =>
            ref === 'mongo:7.0.50' ? Promise.reject(new Error('503')) : cleanScan(),
          imageExists: () => true,
        },
      );
      expect(out.code).toBe(0);
      expect(out.warnings.map((r: { image: string }) => r.image)).toEqual(['mongo:7.0.50']);
    });

    it('warn mode still exits 1 for a failing app image and for an app scan error', async () => {
      const failing = await runDockerScan(
        { ...base, thirdPartyMode: 'warn' },
        {
          scan: (ref: string) =>
            Promise.resolve(
              fixture(ref === 'revamp-api:rev267' ? 'redis-like.json' : 'clean.json'),
            ),
          imageExists: () => true,
        },
      );
      expect(failing.code).toBe(1);
      const errored = await runDockerScan(
        { ...base, thirdPartyMode: 'warn' },
        {
          scan: (ref: string) =>
            ref === 'revamp-dashboard:rev267' ? Promise.reject(new Error('x')) : cleanScan(),
          imageExists: () => true,
        },
      );
      expect(errored.code).toBe(1);
    });

    it('warn mode on a clean run has no warnings', async () => {
      const out = await runDockerScan(
        { ...base, thirdPartyMode: 'warn' },
        { scan: cleanScan, imageExists: () => true },
      );
      expect(out.code).toBe(0);
      expect(out.warnings).toEqual([]);
    });

    it('an unknown mode throws', async () => {
      await expect(
        runDockerScan(
          { ...base, thirdPartyMode: 'maybe' },
          { scan: cleanScan, imageExists: () => true },
        ),
      ).rejects.toThrow(/maybe/);
    });
  });
});
