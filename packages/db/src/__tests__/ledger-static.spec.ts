import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// REV-234: the ledger is append-only. Code outside `ledger.ts`, the model and the tests may call `LedgerEntry.` only with
// `create`, `find` and `countDocuments`; the writes go through `appendLedgerEntry`.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const ALLOWED_CALLS = new Set(['create', 'find', 'findOne', 'findById', 'countDocuments']);
const EXEMPT = [
  /^packages\/db\/src\/ledger\.ts$/,
  /^packages\/db\/src\/models\/LedgerEntry\.model\.ts$/,
  /(^|\/)__tests__\//,
  /\.spec\.ts$/,
];

const USE = /\bLedgerEntry\s*\.\s*([a-zA-Z]+)/g;

export function ledgerViolations(file: string, source: string): string[] {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/.*$/gm, '')
    // An import path (`./models/LedgerEntry.model.js`) is not a use
    .replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""');
  return Array.from(code.matchAll(USE))
    .filter((m) => !ALLOWED_CALLS.has(m[1]!))
    .map((m) => `${file}: LedgerEntry.${m[1]}`);
}

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.(ts|tsx|mjs)$/.test(name)) out.push(path);
  }
  return out;
}

describe('ledger is written only through appendLedgerEntry (REV-234)', () => {
  it('finds no update, delete or insertMany of LedgerEntry in any source file', () => {
    const violations: string[] = [];
    for (const top of ['packages', 'apps', 'scripts']) {
      for (const path of sources(join(ROOT, top))) {
        const rel = relative(ROOT, path).split('\\').join('/');
        if (EXEMPT.some((re) => re.test(rel))) continue;
        violations.push(...ledgerViolations(rel, readFileSync(path, 'utf8')));
      }
    }
    expect(violations).toEqual([]);
  });

  it('the scanner catches a planted update and ignores a comment', () => {
    expect(
      ledgerViolations(
        'x.ts',
        'await LedgerEntry.updateOne({}, {});\nawait LedgerEntry.collection.deleteMany({});',
      ),
    ).toEqual(['x.ts: LedgerEntry.updateOne', 'x.ts: LedgerEntry.collection']);
    expect(
      ledgerViolations('x.ts', '// LedgerEntry.deleteOne\nawait LedgerEntry.find({});'),
    ).toEqual([]);
  });
});
