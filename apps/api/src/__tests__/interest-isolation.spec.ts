import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// REV-236: an interest changes nothing in listings, reservations or purchases. The Interest model is imported only by
// the files that own it; lot, lead, outreach and worker code never read it.
const REPO = resolve(__dirname, '../../../..');
const ROOTS = ['apps/api/src', 'apps/workers/src', 'packages/db/src'];
const ALLOWED = new Set([
  'packages/db/src/models/Interest.model.ts',
  'packages/db/src/index.ts',
  'packages/db/src/data-dictionary.ts',
  'apps/api/src/models/Interest.model.ts',
  'apps/api/src/models/index.ts',
  'apps/api/src/data/tenant-scope.ts',
  'apps/api/src/data/interest-demand.ts',
  'apps/api/src/services/interest.service.ts',
  'apps/api/src/routes/interest.routes.ts',
]);
const IMPORT = /(?:from\s+['"][^'"]*Interest\.model(?:\.js)?['"]|\bInterest\b[^;\n]*\bfrom\s+['"]@revamp\/db['"])/;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== 'node_modules' && name !== 'dist') walk(path, out);
    } else if (/\.ts$/.test(name)) out.push(path);
  }
  return out;
}

describe('interests influence nothing else (REV-236)', () => {
  const files = ROOTS.flatMap((root) => walk(join(REPO, root))).map((path) => relative(REPO, path).split('\\').join('/'));

  it('finds the files it is meant to scan', () => {
    expect(files.length).toBeGreaterThan(100);
    expect(files).toContain('apps/api/src/services/lot.service.ts');
  });

  it('imports the Interest model only in the files that own it (tests aside)', () => {
    const offenders = files
      .filter((file) => !ALLOWED.has(file) && !/(^|\/)__tests__\//.test(file) && !/\.spec\.ts$/.test(file))
      .filter((file) => IMPORT.test(readFileSync(join(REPO, file), 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('the lot, listing, lead and outreach code never mention interests', () => {
    const watched = files.filter((file) => /(lot|lead|outreach|listing|reserv|purchase)/i.test(file) && !/(^|\/)__tests__\//.test(file) && !/\.spec\.ts$/.test(file));
    expect(watched.length).toBeGreaterThan(5);
    const offenders = watched.filter((file) => /\binterest(s)?\b/i.test(readFileSync(join(REPO, file), 'utf8')) && !ALLOWED.has(file));
    expect(offenders).toEqual([]);
  });
});
