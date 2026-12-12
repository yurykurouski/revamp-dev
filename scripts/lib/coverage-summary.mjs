// REV-179: turns Vitest's coverage/coverage-summary.json into a per-workspace table (plain Node, no dependencies).
import fs from 'node:fs';
import path from 'node:path';

export class CoverageSummaryError extends Error {}

export const METRICS = ['lines', 'branches', 'functions', 'statements'];

export function readSummary(file) {
  if (!fs.existsSync(file)) {
    throw new CoverageSummaryError(`${file} not found: run \`npm run test:coverage\` first`);
  }
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch {
    throw new CoverageSummaryError(`${file} is not valid JSON`);
  }
}

const pct = (covered, total) => (total === 0 ? 100 : (covered / total) * 100);

/** Groups the per-file entries by `apps/<name>` or `packages/<name>` and sums covered and total counts. */
export function summarize(data, rootDir) {
  const groups = new Map();
  for (const [file, entry] of Object.entries(data)) {
    if (file === 'total') continue;
    const rel = path.relative(rootDir, file).split(path.sep);
    const name = rel.length >= 2 ? `${rel[0]}/${rel[1]}` : rel[0];
    const group =
      groups.get(name) ?? Object.fromEntries(METRICS.map((m) => [m, { covered: 0, total: 0 }]));
    for (const m of METRICS) {
      group[m].covered += entry[m].covered;
      group[m].total += entry[m].total;
    }
    groups.set(name, group);
  }
  const finish = (name, group) => ({
    name,
    ...Object.fromEntries(
      METRICS.map((m) => [m, { ...group[m], pct: pct(group[m].covered, group[m].total) }]),
    ),
  });
  const workspaces = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([n, g]) => finish(n, g));
  const total = Object.fromEntries(
    METRICS.map((m) => {
      const covered = data.total?.[m]?.covered ?? workspaces.reduce((s, w) => s + w[m].covered, 0);
      const count = data.total?.[m]?.total ?? workspaces.reduce((s, w) => s + w[m].total, 0);
      return [m, { covered, total: count, pct: pct(covered, count) }];
    }),
  );
  return { workspaces, total };
}

export function renderMarkdown(summary) {
  const row = (label, e) =>
    `| ${label} | ${METRICS.map((m) => `${e[m].pct.toFixed(1)}%`).join(' | ')} |`;
  return [
    '### Test coverage',
    '',
    '| Workspace | Lines | Branches | Functions | Statements |',
    '|---|---|---|---|---|',
    ...summary.workspaces.map((w) => row(w.name, w)),
    row('**Total**', summary.total),
    '',
  ].join('\n');
}
