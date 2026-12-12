import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs helper without type declarations
import * as lib from '../lib/lint-summary.mjs';

const { summarizeLint, renderLintMarkdown, readLintReport, LintSummaryError } = lib;

const root = '/repo';
const msg = (ruleId: string | null, severity: 1 | 2, line = 1, message = 'm') => ({
  ruleId,
  severity,
  message,
  line,
  column: 2,
});
const fileResult = (name: string, messages: ReturnType<typeof msg>[], fatal = 0) => ({
  filePath: `${root}/${name}`,
  messages,
  errorCount: messages.filter((x) => x.severity === 2).length,
  warningCount: messages.filter((x) => x.severity === 1).length,
  fatalErrorCount: fatal,
});

const results = [
  fileResult('b.ts', [msg('no-unused-vars', 1, 5), msg('eqeqeq', 2, 9)]),
  fileResult('a.ts', [msg('no-unused-vars', 1, 3), msg(null, 2, 1, 'Parsing error: x')], 1),
  fileResult('c.ts', []),
];

describe('lint summary (REV-273)', () => {
  it('counts errors (fatal included), warnings, files, rules and problems', () => {
    const s = summarizeLint(results, root);
    expect(s.errors).toBe(2);
    expect(s.warnings).toBe(2);
    expect(s.files).toBe(3);
    expect(s.rules[0]).toEqual({ rule: 'no-unused-vars', errors: 0, warnings: 2 });
    expect(s.rules.map((r: { rule: string }) => r.rule)).toEqual([
      'no-unused-vars',
      '(parse error)',
      'eqeqeq',
    ]);
    expect(s.problems.map((p: { severity: string }) => p.severity)).toEqual([
      'error',
      'error',
      'warning',
      'warning',
    ]);
    expect(s.problems[0]).toEqual({
      file: 'a.ts',
      line: 1,
      column: 2,
      severity: 'error',
      rule: null,
      message: 'Parsing error: x',
    });
  });

  it('counts a fatal error that has no message as an error', () => {
    const s = summarizeLint([fileResult('z.ts', [], 1)], root);
    expect(s.errors).toBe(1);
  });

  it('renders a clean run as one line without tables', () => {
    const clean = Array.from({ length: 865 }, (_, i) => fileResult(`f${i}.ts`, []));
    clean[0] = fileResult(
      'f0.ts',
      Array.from({ length: 9 }, () => msg('x', 1)),
    );
    const md = renderLintMarkdown(summarizeLint(clean, root));
    expect(md).toContain('### Lint');
    expect(md).toContain('**0 errors, 9 warnings** in 865 files');
    const none = renderLintMarkdown(
      summarizeLint(
        Array.from({ length: 865 }, (_, i) => fileResult(`f${i}.ts`, [])),
        root,
      ),
    );
    expect(none).toContain('**0 errors, 0 warnings** in 865 files');
    expect(none).not.toContain('| Rule |');
    expect(none).not.toContain('Problems');
  });

  it('renders the rule table and the problem bullets, errors first', () => {
    const md = renderLintMarkdown(summarizeLint(results, root));
    expect(md).toContain('| Rule | Errors | Warnings |');
    expect(md).toContain('| no-unused-vars | 0 | 2 |');
    expect(md).toContain('| (parse error) | 1 | 0 |');
    expect(md).toContain('#### Problems');
    expect(md).toContain('- `a.ts:1:2` error Parsing error: x ((parse error))');
    expect(md.indexOf('`a.ts:1:2` error')).toBeLessThan(md.indexOf('`a.ts:3:2` warning'));
  });

  it('caps the rules at 10 and the problems at 50', () => {
    const many = [
      fileResult(
        'big.ts',
        Array.from({ length: 55 }, (_, i) => msg(`rule-${i % 12}`, 1, i + 1, 'a|b')),
      ),
    ];
    const md = renderLintMarkdown(summarizeLint(many, root));
    expect(md).toContain('…and 5 more');
    expect(md).toContain('a\\|b');
    expect(md.split('\n').filter((l: string) => l.startsWith('| rule-'))).toHaveLength(10);
    expect(md.split('\n').filter((l: string) => l.startsWith('- `big.ts:'))).toHaveLength(50);
  });

  describe('readLintReport', () => {
    let dir = '';
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('fails with a readable message when the file is missing or invalid', () => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lsum-'));
      expect(() => readLintReport(path.join(dir, 'none.json'))).toThrow(LintSummaryError);
      expect(() => readLintReport(path.join(dir, 'none.json'))).toThrow(/not found/);
      fs.writeFileSync(path.join(dir, 'bad.json'), 'not json');
      expect(() => readLintReport(path.join(dir, 'bad.json'))).toThrow(/not valid JSON/);
      fs.writeFileSync(path.join(dir, 'ok.json'), JSON.stringify(results));
      expect(readLintReport(path.join(dir, 'ok.json'))).toHaveLength(3);
    });
  });

  describe('command', () => {
    const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../lint-summary.mjs');
    let dir = '';
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('prints the summary and appends it to GITHUB_STEP_SUMMARY', () => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-'));
      const input = path.join(dir, 'eslint.json');
      const out = path.join(dir, 'summary.md');
      fs.writeFileSync(input, JSON.stringify([fileResult('a.ts', [msg('x', 1)])]));
      const stdout = execFileSync(process.execPath, [cli, input], {
        cwd: dir,
        env: { ...process.env, GITHUB_STEP_SUMMARY: out },
        encoding: 'utf-8',
      });
      expect(stdout).toContain('**0 errors, 1 warnings** in 1 files');
      expect(fs.readFileSync(out, 'utf-8')).toContain('**0 errors, 1 warnings** in 1 files');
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
