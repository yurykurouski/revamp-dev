import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs helper without type declarations
import * as lib from '../lib/coverage-summary.mjs';

const { summarize, renderMarkdown, CoverageSummaryError, readSummary } = lib;

const m = (covered: number, total: number) => ({
  total,
  covered,
  skipped: 0,
  pct: total ? (covered / total) * 100 : 100,
});
const entry = (c: number, t: number) => ({
  lines: m(c, t),
  branches: m(c, t),
  functions: m(c, t),
  statements: m(c, t),
});
const root = '/repo';
const data = {
  total: entry(75, 100),
  [`${root}/apps/api/src/a.ts`]: entry(8, 10),
  [`${root}/apps/api/src/b.ts`]: entry(2, 10),
  [`${root}/packages/db/src/c.ts`]: entry(10, 10),
};

describe('coverage summary (REV-179)', () => {
  it('groups files by workspace and sums covered and total counts', () => {
    const s = summarize(data, root);
    expect(s.workspaces.map((w: { name: string }) => w.name)).toEqual(['apps/api', 'packages/db']);
    expect(s.workspaces[0].lines.pct).toBe(50);
    expect(s.workspaces[1].lines.pct).toBe(100);
    expect(s.total.lines.pct).toBe(75);
  });

  it('renders a Markdown table with a total row', () => {
    const md = renderMarkdown(summarize(data, root));
    expect(md).toContain('| Workspace | Lines | Branches | Functions | Statements |');
    expect(md).toContain('| apps/api | 50.0% |');
    expect(md).toContain('| **Total** | 75.0% |');
  });

  it('reads a summary file and fails with a readable message when it is missing or invalid', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-'));
    expect(() => readSummary(path.join(dir, 'none.json'))).toThrow(CoverageSummaryError);
    fs.writeFileSync(path.join(dir, 'bad.json'), 'not json');
    expect(() => readSummary(path.join(dir, 'bad.json'))).toThrow(/not valid JSON/);
    fs.writeFileSync(path.join(dir, 'ok.json'), JSON.stringify(data));
    expect(readSummary(path.join(dir, 'ok.json'))).toHaveProperty('total');
  });
});
