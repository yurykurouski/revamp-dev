import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// REV-240: tests stub redisStatus() instead of writing to the live ioredis connection, whose own
// reconnect events overwrite the value and made the health tests flaky.
const SRC = join(fileURLToPath(new URL('.', import.meta.url)), '..');

function walk(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) files.push(...walk(full));
    else if (name.endsWith('.ts')) files.push(full);
  }
  return files;
}

const files = walk(SRC);
const rel = (f: string) => relative(SRC, f).split(sep).join('/');

describe('Redis status seam (REV-240)', () => {
  it('no test writes the status of the live Redis connection (REV-240)', () => {
    const offenders = files
      .filter((f) => f.endsWith('.spec.ts') && f !== fileURLToPath(import.meta.url))
      .filter((f) =>
        /redisConnection(\s+as\s+any\))?\.status\s*=[^=]/.test(readFileSync(f, 'utf8')),
      )
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it('only queues/connection.ts reads redisConnection.status', () => {
    const offenders = files
      .filter((f) => !f.endsWith('.spec.ts'))
      .filter((f) => /redisConnection\.status/.test(readFileSync(f, 'utf8')))
      .map(rel)
      .filter((f) => f !== 'queues/connection.ts');
    expect(offenders).toEqual([]);
  });
});
