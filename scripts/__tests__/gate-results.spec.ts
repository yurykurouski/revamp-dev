import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs helper without type declarations
import { evaluateGateResults } from '../lib/gate-results.mjs';

const script = path.resolve(__dirname, '../gate-results.mjs');

const needs = (checks: string, test: string, build: string) => ({
  checks: { result: checks, outputs: {} },
  test: { result: test, outputs: {} },
  build: { result: build, outputs: {} },
});

const cli = (env: Record<string, string | undefined>) =>
  spawnSync(process.execPath, [script], {
    encoding: 'utf-8',
    env: { PATH: process.env.PATH ?? '', ...env },
  });

describe('evaluateGateResults (REV-274)', () => {
  it('passes when every job succeeded and lists each one', () => {
    const { ok, lines } = evaluateGateResults(needs('success', 'success', 'success'));
    expect(ok).toBe(true);
    expect(lines).toEqual(['checks: success', 'test: success', 'build: success']);
  });

  it.each(['failure', 'cancelled', 'skipped'])(
    'fails when one job is %s and names it',
    (result) => {
      const { ok, lines } = evaluateGateResults(needs('success', result, 'success'));
      expect(ok).toBe(false);
      expect(lines).toContain(`test: ${result}`);
    },
  );

  it('fails when no job is listed', () => {
    expect(evaluateGateResults({}).ok).toBe(false);
    expect(evaluateGateResults(undefined).ok).toBe(false);
  });
});

describe('scripts/gate-results.mjs (REV-274)', () => {
  it('exits 0 and prints each job when all succeeded', () => {
    const r = cli({ RESULTS: JSON.stringify(needs('success', 'success', 'success')) });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('checks: success');
    expect(r.stdout).toContain('build: success');
  });

  it.each(['failure', 'cancelled', 'skipped'])('exits 1 when a job is %s', (result) => {
    const r = cli({ RESULTS: JSON.stringify(needs('success', 'success', result)) });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain(`build: ${result}`);
  });

  it('exits 1 for an empty object', () => {
    expect(cli({ RESULTS: '{}' }).status).toBe(1);
  });

  it('exits 2 on bad JSON, a missing RESULTS or a non-object', () => {
    expect(cli({ RESULTS: '{nope' }).status).toBe(2);
    expect(cli({}).status).toBe(2);
    expect(cli({ RESULTS: '[1]' }).status).toBe(2);
    expect(cli({ RESULTS: 'null' }).status).toBe(2);
  });

  it('writes a table naming each job to GITHUB_STEP_SUMMARY', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-results-'));
    const file = path.join(dir, 'summary.md');
    try {
      const r = cli({
        RESULTS: JSON.stringify(needs('success', 'failure', 'success')),
        GITHUB_STEP_SUMMARY: file,
      });
      expect(r.status).toBe(1);
      const text = fs.readFileSync(file, 'utf-8');
      for (const job of ['checks', 'test', 'build']) expect(text).toContain(`| ${job} |`);
      expect(text).toContain('FAILED');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// THROWAWAY (REV-274 proof): a failing test must fail the Gates check; reverted right after
import { it as throwawayIt, expect as throwawayExpect } from 'vitest';
throwawayIt('REV-274 throwaway failure', () => {
  throwawayExpect(1).toBe(2);
});
