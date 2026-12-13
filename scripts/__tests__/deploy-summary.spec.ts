import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs helper without type declarations
import { parseDeployLog, renderSummary } from '../lib/deploy-summary.mjs';

const script = path.resolve(__dirname, '../deploy-summary.mjs');
const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-summary-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const log = (outcome: string, extra = '') =>
  [
    'noise from ssh',
    'DEPLOY_RESULT host=app.example.com',
    'DEPLOY_RESULT release=newtag',
    'DEPLOY_RESULT previous=oldtag',
    'DEPLOY_RESULT migrations=applied:1',
    `DEPLOY_RESULT outcome=${outcome}`,
    extra,
  ].join('\n');

describe('renderSummary (REV-276)', () => {
  it('shows release, previous, migrations, outcome and the public check in one table', () => {
    const md = renderSummary(parseDeployLog(log('deployed', 'SMOKE_RESULT pass')));
    expect(md).toContain('### Deploy');
    expect(md).toContain('| Release | Previous | Migrations | Outcome | Public check |');
    expect(md).toContain('| `newtag` | `oldtag` | applied:1 | deployed | pass |');
  });

  it.each([
    ['rolled_back', 'Rolled back: release oldtag is running again.'],
    ['rollback_failed', 'Rollback failed: the previous release is not healthy either.'],
    ['failed_before_switch', 'Failed before the switch: release oldtag was not touched.'],
    ['failed_no_previous', 'Failed, and there was no previous release to go back to.'],
  ])('explains %s', (outcome, sentence) => {
    expect(renderSummary(parseDeployLog(log(outcome)))).toContain(sentence);
  });

  it('shows a failed public check and "not run" when there is none', () => {
    expect(renderSummary(parseDeployLog(log('deployed', 'SMOKE_RESULT fail')))).toContain(
      '| fail |',
    );
    expect(renderSummary(parseDeployLog(log('deployed')))).toContain('| not run |');
  });

  it('uses (unknown) cells for missing lines', () => {
    const md = renderSummary(parseDeployLog(''));
    expect(md).toContain('| (unknown) | (unknown) | (unknown) | (unknown) | not run |');
  });
});

describe('deploy-summary.mjs CLI (REV-276)', () => {
  it('appends to GITHUB_STEP_SUMMARY and prints the table', () => {
    const d = tmp();
    const logFile = path.join(d, 'deploy.log');
    const summary = path.join(d, 'summary.md');
    fs.writeFileSync(logFile, log('rolled_back', 'SMOKE_RESULT pass'));
    const r = spawnSync('node', [script, logFile], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('### Deploy');
    expect(fs.readFileSync(summary, 'utf8')).toContain(
      'Rolled back: release oldtag is running again.',
    );
  });

  it('exits 0 with unknown cells when the log is missing', () => {
    const d = tmp();
    const summary = path.join(d, 'summary.md');
    const r = spawnSync('node', [script, path.join(d, 'nope.log')], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
    });
    expect(r.status).toBe(0);
    expect(fs.readFileSync(summary, 'utf8')).toContain('(unknown)');
  });
});
