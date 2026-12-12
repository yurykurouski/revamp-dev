import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  TRIVY_IMAGE,
  appImages,
  evaluateReport,
  loadIgnoreFile,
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
        'redis:7.0.15-alpine',
        'nginx:1.27.5-alpine',
        'certbot/certbot:v5.10.0',
        'prom/prometheus:v3.16.0',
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
    const pinned = [...table.matchAll(/^\| `([^`]+)`[^|]*\| [^|]*\| `([^`]+)` \|/gm)].map((m) => `${m[1]}:${m[2]}`);
    const composeOnly = pinned.filter((ref) => !/^(node|nginxinc\/nginx-unprivileged|aquasec\/trivy):|:digest$/.test(ref));
    expect(composeOnly.length).toBeGreaterThan(3);
    for (const ref of composeOnly) expect(images).toContain(ref);
  });
});

describe('appImages', () => {
  it('names the three app images for a tag', () => {
    expect(appImages('rev267')).toEqual(['revamp-api:rev267', 'revamp-workers:rev267', 'revamp-dashboard:rev267']);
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
    expect(one).toMatchObject({ id: 'CVE-2099-0001', image: 'mongo', package: 'zlib', expires: '2027-02-01' });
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
    ['an expiry before the added date', entry().replace('expires: 2027-02-01', 'expires: 2026-12-01'), /after/],
    ['an expiry more than 180 days out', entry().replace('expires: 2027-02-01', 'expires: 2029-12-12'), /180/],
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
    expect(result.failing.map((f: { id: string }) => f.id)).toEqual(['CVE-2099-0001', 'GHSA-abcd-1234-wxyz']);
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
    const result = evaluateReport('redis:7.0.15-alpine', report, ignores, new Date('2027-02-02T00:00:00Z'));
    expect(result.failing.map((f: { id: string }) => f.id)).toContain('CVE-2099-0001');
    expect(result.ignored).toEqual([]);
    expect(result.expiredIgnores.map((e: { id: string }) => e.id)).toEqual(['CVE-2099-0001']);
  });

  it('an entry is valid through the whole day of its expiry', () => {
    const ignores = loadIgnoreFile(entry());
    const result = evaluateReport('redis:7.0.15-alpine', report, ignores, new Date('2027-02-01T23:59:00Z'));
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
    const markdown = summaryMarkdown([failing, clean, { image: 'mongo:7.0.50', error: 'trivy failed: 504' }]);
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
    const result = evaluateReport('redis:7.0.15-alpine', fixture('redis-like.json'), ignores, new Date('2027-03-01'));
    expect(summaryMarkdown([result])).toMatch(/expired/i);
  });
});

