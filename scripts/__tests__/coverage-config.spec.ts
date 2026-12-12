import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import config from '../../vitest.config';

// REV-179: coverage is measured with v8 and a 70 % floor is enforced globally and per workspace.
const rootDir = path.resolve(__dirname, '../..');
const pkg = (p: string): { version?: string; scripts?: Record<string, string> } =>
  JSON.parse(fs.readFileSync(path.join(rootDir, p), 'utf-8'));
type Thresholds = Record<string, unknown>;
const coverage = (config.test?.coverage ?? {}) as {
  provider?: string;
  reporter?: string[];
  thresholds?: Thresholds;
  include?: string[];
  exclude?: string[];
};

const workspaces = ['apps', 'packages'].flatMap((dir) =>
  fs
    .readdirSync(path.join(rootDir, dir), { withFileTypes: true })
    .filter(
      (e) => e.isDirectory() && fs.existsSync(path.join(rootDir, dir, e.name, 'package.json')),
    )
    .map((e) => `${dir}/${e.name}`),
);

describe('coverage configuration (REV-179)', () => {
  it('uses the v8 provider and writes a text summary, an HTML report and a JSON summary', () => {
    expect(coverage.provider).toBe('v8');
    expect(coverage.reporter).toEqual(
      expect.arrayContaining(['text-summary', 'html', 'json-summary']),
    );
  });

  it('counts every source file, so a file no test imports shows as uncovered', () => {
    expect(coverage.include).toEqual(
      expect.arrayContaining(['apps/*/src/**', 'packages/*/src/**']),
    );
  });

  it('keeps each exclusion to test files, type declarations and test-only helpers', () => {
    expect(coverage.exclude).toBeDefined();
    for (const pattern of coverage.exclude!) {
      expect(pattern).toMatch(/__tests__|\.d\.ts|\.spec\.|\.test\.|testing/);
    }
  });

  it('enforces at least 70 % lines, branches, functions and statements globally', () => {
    for (const metric of ['lines', 'branches', 'functions', 'statements']) {
      expect(coverage.thresholds?.[metric], metric).toBeGreaterThanOrEqual(70);
    }
  });

  it('enforces the same floor for every workspace folder on disk', () => {
    expect(workspaces.length).toBeGreaterThanOrEqual(6);
    for (const ws of workspaces) {
      const entry = coverage.thresholds?.[`${ws}/src/**`] as Record<string, number> | undefined;
      expect(entry, ws).toBeDefined();
      for (const metric of ['lines', 'branches', 'functions', 'statements']) {
        expect(entry![metric], `${ws} ${metric}`).toBeGreaterThanOrEqual(70);
      }
    }
  });

  it('has a test:coverage script, and the coverage package matches the vitest version', () => {
    // REV-273: the same run also writes the JSON report the test summary reads
    expect(pkg('package.json').scripts?.['test:coverage']).toBe(
      'vitest run --coverage --reporter=default --reporter=json --outputFile.json=reports/vitest.json',
    );
    const vitest = pkg('node_modules/vitest/package.json').version;
    const v8 = pkg('node_modules/@vitest/coverage-v8/package.json').version;
    expect(v8).toBe(vitest);
  });

  it('ignores the coverage output in git, ESLint and the Docker context', () => {
    expect(fs.readFileSync(path.join(rootDir, '.gitignore'), 'utf-8')).toMatch(/^coverage\/?$/m);
    expect(fs.readFileSync(path.join(rootDir, '.dockerignore'), 'utf-8')).toMatch(/coverage/);
    expect(fs.readFileSync(path.join(rootDir, 'eslint.config.js'), 'utf-8')).toContain(
      '**/coverage/**',
    );
  });
});
