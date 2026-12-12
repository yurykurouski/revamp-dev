import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// REV-257 added UNSUBSCRIBED -> AUDITED for the inbound grant only. leadStatusesInto('AUDITED') and
// canTransition(..., 'AUDITED') would now include UNSUBSCRIBED, so no other source file may ask for them.

const root = resolve(__dirname, '../../..');
const SKIP = new Set(['__tests__', 'dist', 'node_modules']);

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.tsx?$/.test(name)) out.push(path);
  }
}

describe('the UNSUBSCRIBED to AUDITED edge (REV-257)', () => {
  it('no source file outside lead-status.ts asks for the statuses into AUDITED', () => {
    const files: string[] = [];
    for (const group of ['apps', 'packages']) {
      for (const pkg of readdirSync(join(root, group))) {
        const src = join(root, group, pkg, 'src');
        try {
          if (statSync(src).isDirectory()) walk(src, files);
        } catch {
          /* no src */
        }
      }
    }
    expect(files.length).toBeGreaterThan(20);
    const offenders = files
      .filter((f) => !f.endsWith(join('packages', 'validation', 'src', 'lead-status.ts')))
      .filter((f) => {
        const text = readFileSync(f, 'utf8');
        return (
          /leadStatusesInto\(\s*['"]AUDITED['"]/.test(text) ||
          /canTransition\([^)]*['"]AUDITED['"]\s*\)/.test(text)
        );
      })
      .map((f) => relative(root, f));
    expect(offenders).toEqual([]);
  });
});
