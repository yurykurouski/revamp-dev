import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** REV-246: where each concern of the API layer lives, checked on the source so a new request cannot bypass the transport */
const API_DIR = join(__dirname, '..');
const files = readdirSync(API_DIR).filter((name) => name.endsWith('.ts'));
const read = (name: string) => readFileSync(join(API_DIR, name), 'utf8');
const areaFiles = files.filter((name) => name !== 'http.ts' && name !== 'client.ts');

/** Source without comments, so a comment that mentions `fetch(` does not count */
const code = (name: string) =>
  read(name)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

describe('api layer boundaries (REV-246)', () => {
  it('finds the modules it is meant to check', () => {
    expect(areaFiles).toEqual(
      expect.arrayContaining([
        'admin.ts',
        'audit.ts',
        'auth.ts',
        'discovery.ts',
        'leads.ts',
        'market.ts',
        'mvp.ts',
        'outreach.ts',
        'sender.ts',
        'team.ts',
      ]),
    );
  });

  it('only http.ts calls fetch', () => {
    for (const name of [...areaFiles, 'client.ts']) {
      expect(code(name), name).not.toMatch(/(?<![A-Za-z])fetch\(/);
    }
    expect(code('http.ts')).toMatch(/await fetch\(/);
  });

  it('only http.ts builds an ApiError', () => {
    for (const name of [...areaFiles, 'client.ts']) {
      expect(code(name), name).not.toContain('new ApiError(');
    }
  });

  it('only http.ts reads a response body, except the lead pages that read `pagination` (REV-43)', () => {
    for (const name of areaFiles.filter((n) => n !== 'leads.ts')) {
      expect(code(name), name).not.toContain('.json()');
    }
    expect(code('leads.ts').match(/\.json\(\)/g)).toHaveLength(1);
  });

  it('client.ts only re-exports and builds the apiClient façade', () => {
    const source = code('client.ts');
    expect(source).not.toMatch(/\bfunction\b|\basync\b|=>/);
    expect(source.match(/export const /g)).toEqual(['export const ']);
    expect(source).toContain('export const apiClient = {');
  });
});
