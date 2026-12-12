import fs from 'node:fs';
import path from 'node:path';

/** REV-271: a "criterion, where, how to verify" table of the README (shared with the containers table, REV-264) */
export interface TraceabilityRow {
  criterion: string;
  status: string;
  where: string;
  verify: string;
}

export const TRACEABILITY_HEADER = '| Criterion | Status | Where | How to verify |';

const splitRow = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());

/** The rows of the first table whose header row is exactly TRACEABILITY_HEADER; throws when there is none */
export function parseTraceabilityTable(markdown: string): TraceabilityRow[] {
  const lines = markdown.split('\n');
  const start = lines.findIndex((line) => line.trim() === TRACEABILITY_HEADER);
  if (start === -1) throw new Error(`no table with the header ${TRACEABILITY_HEADER}`);
  const rows: TraceabilityRow[] = [];
  for (let i = start + 2; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (!line.trim().startsWith('|')) break;
    const [criterion = '', status = '', where = '', verify = ''] = splitRow(line);
    rows.push({ criterion, status, where, verify });
  }
  return rows;
}

const KNOWN_FILES = new Set(['.dockerignore', '.env.example', 'package.json', 'README.md']);
const NOT_A_PATH = /^(http|npm |docker |ghcr\.io\/|\$)/;

/** Every backticked token of a cell that looks like a repository path, without a trailing `:<line>` */
export function pathsIn(cell: string): string[] {
  const paths: string[] = [];
  for (const match of cell.matchAll(/`([^`]+)`/g)) {
    const token = (match[1] ?? '').trim();
    if (!token || NOT_A_PATH.test(token) || /\s/.test(token)) continue;
    const clean = token.replace(/:\d+$/, '');
    if (clean.includes('/') || /\.[A-Za-z0-9]+$/.test(clean) || KNOWN_FILES.has(clean))
      paths.push(clean);
  }
  return paths;
}

/** `"<criterion>: <path>"` for every path of every row that does not exist under rootDir */
export function missingPaths(rows: TraceabilityRow[], rootDir: string): string[] {
  const missing: string[] = [];
  for (const row of rows) {
    for (const p of pathsIn(row.where)) {
      if (!fs.existsSync(path.join(rootDir, p.replace(/\/$/, ''))))
        missing.push(`${row.criterion}: ${p}`);
    }
  }
  return missing;
}
