import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs helper without type declarations
import * as lib from '../lib/test-summary.mjs';

const { summarizeTests, renderTestMarkdown, readReport, TestSummaryError } = lib;

const root = '/repo';
const file = (name: string, start: number, end: number, extra: Record<string, unknown> = {}) => ({
  name: `${root}/${name}`,
  status: 'passed',
  message: '',
  startTime: start,
  endTime: end,
  assertionResults: [],
  ...extra,
});
const failedAssertion = (fullName: string, message: string) => ({
  fullName,
  title: fullName,
  ancestorTitles: [],
  status: 'failed',
  duration: 1,
  failureMessages: [message],
});

const report = {
  numTotalTests: 8,
  numPassedTests: 5,
  numFailedTests: 1,
  numPendingTests: 2,
  numTodoTests: 0,
  startTime: 1000,
  testResults: [
    file('apps/api/a.spec.ts', 1000, 1500),
    file('apps/api/x.spec.ts', 1000, 2500, {
      status: 'failed',
      assertionResults: [failedAssertion('suite works', '\n  AssertionError: boom\nmore')],
    }),
    file('apps/workers/h.spec.ts', 1100, 1200, {
      status: 'failed',
      message: 'Hook timed out in 10000ms.\nstack',
    }),
  ],
};

describe('test summary (REV-273)', () => {
  it('returns the totals from the top-level counts and the file times', () => {
    const s = summarizeTests(report, root);
    expect(s.totals).toEqual({
      passed: 5,
      failed: 1,
      skipped: 2,
      todo: 0,
      files: 3,
      durationMs: 1500,
    });
  });

  it('lists failed assertions and failed files without a failed assertion', () => {
    const s = summarizeTests(report, root);
    expect(s.failures).toEqual([
      { file: 'apps/api/x.spec.ts', name: 'suite works', reason: 'AssertionError: boom' },
      { file: 'apps/workers/h.spec.ts', name: null, reason: 'Hook timed out in 10000ms.' },
    ]);
  });

  it('names a failed file whose report has no message', () => {
    const silent = { ...report, testResults: [file('s.spec.ts', 0, 5, { status: 'failed' })] };
    const s = summarizeTests(silent, root);
    expect(s.failures).toEqual([
      { file: 's.spec.ts', name: null, reason: 'failed without a message in the report' },
    ]);
  });

  it('lists the five slowest files in descending order', () => {
    const many = {
      ...report,
      testResults: [100, 600, 300, 900, 200, 700, 50].map((d, i) => file(`f${i}.spec.ts`, 0, d)),
    };
    const s = summarizeTests(many, root);
    expect(s.slowest.map((f: { file: string }) => f.file)).toEqual([
      'f3.spec.ts',
      'f5.spec.ts',
      'f1.spec.ts',
      'f2.spec.ts',
      'f4.spec.ts',
    ]);
    expect(s.slowest[0].ms).toBe(900);
  });

  it('renders the totals line, the duration formats and the failed section', () => {
    const clean = {
      ...report,
      numTotalTests: 7,
      numFailedTests: 0,
      testResults: [file('a.spec.ts', 1000, 2500)],
    };
    const md = renderTestMarkdown(summarizeTests(clean, root));
    expect(md).toContain('### Tests');
    expect(md).toContain('**5 tests passed**, 0 failed, 2 skipped, 0 todo, in 1 files (1.5 s)');
    expect(md).not.toContain('Failed tests');
    expect(md).toContain('#### Slowest files');
    expect(md).toContain('| File | Time |');

    const long = { ...clean, testResults: [file('a.spec.ts', 1000, 126000)] };
    expect(renderTestMarkdown(summarizeTests(long, root))).toContain('(2 min 5 s)');

    const failed = renderTestMarkdown(summarizeTests(report, root));
    expect(failed).toContain('**5 tests passed**, 1 failed, 2 skipped, 0 todo, in 3 files (1.5 s)');
    expect(failed).toContain('#### Failed tests (2)');
    expect(failed).toContain('- `apps/api/x.spec.ts` › suite works: AssertionError: boom');
    expect(failed).toContain('- `apps/workers/h.spec.ts`: Hook timed out in 10000ms.');
  });

  it('caps the failed bullets at 30 and escapes Markdown characters', () => {
    const lots = {
      ...report,
      testResults: [
        file('big.spec.ts', 0, 10, {
          status: 'failed',
          assertionResults: Array.from({ length: 35 }, (_, i) =>
            failedAssertion(`t${i} a|b <x>`, `msg \`q\` ${'z'.repeat(300)}\nsecond`),
          ),
        }),
      ],
    };
    const md = renderTestMarkdown(summarizeTests(lots, root));
    expect(md).toContain('#### Failed tests (35)');
    expect(md).toContain('…and 5 more');
    expect(md).toContain('t0 a\\|b &lt;x&gt;');
    expect(md).not.toContain('second');
    const bullet = md.split('\n').find((l: string) => l.startsWith('- `big.spec.ts` › t0'))!;
    expect(bullet).toContain('msg \\`q\\`');
    expect(bullet.split(': ').slice(1).join(': ').length).toBeLessThanOrEqual(215);
    expect(md.split('\n').filter((l: string) => l.startsWith('- `big.spec.ts`'))).toHaveLength(30);
  });

  describe('readReport', () => {
    let dir = '';
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('fails with a readable message when the file is missing or invalid', () => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tsum-'));
      expect(() => readReport(path.join(dir, 'none.json'))).toThrow(TestSummaryError);
      expect(() => readReport(path.join(dir, 'none.json'))).toThrow(/not found/);
      fs.writeFileSync(path.join(dir, 'bad.json'), 'not json');
      expect(() => readReport(path.join(dir, 'bad.json'))).toThrow(/not valid JSON/);
      fs.writeFileSync(path.join(dir, 'ok.json'), JSON.stringify(report));
      expect(readReport(path.join(dir, 'ok.json'))).toHaveProperty('numTotalTests');
    });
  });

  describe('command', () => {
    const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../test-summary.mjs');
    let dir = '';
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('prints the summary and appends it to GITHUB_STEP_SUMMARY', () => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-'));
      const input = path.join(dir, 'vitest.json');
      const out = path.join(dir, 'summary.md');
      fs.writeFileSync(input, JSON.stringify(report));
      const stdout = execFileSync(process.execPath, [cli, input], {
        cwd: dir,
        env: { ...process.env, GITHUB_STEP_SUMMARY: out },
        encoding: 'utf-8',
      });
      expect(stdout).toContain('**5 tests passed**');
      expect(fs.readFileSync(out, 'utf-8')).toContain('**5 tests passed**');
    });

    it('exits 1 with a readable message when the report is missing', () => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-'));
      const r = spawnSync(process.execPath, [cli, path.join(dir, 'none.json')], {
        cwd: dir,
        encoding: 'utf-8',
      });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('not found');
    });
  });
});
