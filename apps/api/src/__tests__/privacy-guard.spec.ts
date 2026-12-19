import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// REV-295: the data-subject tool reads and deletes studios' records across tenants. It is platform-level by design, so it
// stays out of `scopeFor()` and is reachable only through `/admin/privacy/*` behind `requirePlatformAdmin`. This guard
// fails when another file starts using it (the same idea as tenant-guard.spec.ts and interest-isolation.spec.ts).
const SRC = resolve(__dirname, '..');
const OWNERS = new Set(['services/privacy.service.ts']);
const DB_PRIVACY = [
  'eraseSubject',
  'exportSubject',
  'lookupSubject',
  'eraseLead',
  'eraseOwnerRequest',
  'anonymiseBusiness',
  'anonymiseUser',
  'PrivacyRequest',
];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== 'node_modules' && name !== 'dist' && name !== '__tests__') walk(path, out);
    } else if (/\.ts$/.test(name) && !/\.spec\.ts$/.test(name)) out.push(path);
  }
  return out;
}

const files = walk(SRC).map((path) => ({
  file: relative(SRC, path).split('\\').join('/'),
  code: readFileSync(path, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1'),
}));

describe('the data-subject tool is platform-level only (REV-295)', () => {
  it('finds the files it is meant to scan', () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.some((f) => f.file === 'services/privacy.service.ts')).toBe(true);
  });

  it('uses the db privacy functions and the privacyrequests model only in the privacy service', () => {
    const offenders = files
      .filter((f) => !OWNERS.has(f.file))
      .filter((f) =>
        DB_PRIVACY.some((name) => new RegExp(`(?<![\\w$])${name}(?![\\w$])`).test(f.code)),
      )
      .map((f) => f.file);
    expect(offenders).toEqual([]);
  });

  it('imports the privacy service only in the admin routes', () => {
    const importers = files
      .filter((f) => /privacy\.service(\.js)?['"]/.test(f.code))
      .map((f) => f.file);
    expect(importers).toEqual(['routes/admin.routes.ts']);
  });

  it('mounts the admin routes behind requireAuth and requirePlatformAdmin, and the privacy routes only there', () => {
    const index = files.find((f) => f.file === 'routes/index.ts')!.code;
    expect(index).toMatch(
      /router\.use\(\s*'\/admin',\s*requireAuth,\s*requirePlatformAdmin,\s*adminRoutes\s*\)/,
    );
    const routers = files.filter((f) => f.code.includes('/privacy/')).map((f) => f.file);
    expect(routers.filter((file) => file.startsWith('routes/'))).toEqual([
      'routes/admin.routes.ts',
    ]);
  });
});
