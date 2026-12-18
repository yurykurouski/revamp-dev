import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { describe, expect, it } from 'vitest';
import { EnvSchema } from '../env.js';

const base = { JWT_SECRET: 'x'.repeat(32) };
const parse = (extra: Record<string, string> = {}) => EnvSchema.safeParse({ ...base, ...extra });

describe('TURNSTILE_SITE_KEY (REV-293)', () => {
  it.each([[''], ['   ']])('treats %j as unset', (value) => {
    const result = parse({ TURNSTILE_SITE_KEY: value });
    expect(result.success).toBe(true);
    expect(result.success ? result.data.TURNSTILE_SITE_KEY : 'x').toBeUndefined();
  });

  it('trims a real key', () => {
    const result = parse({ TURNSTILE_SITE_KEY: ' key ' });
    expect(result.success ? result.data.TURNSTILE_SITE_KEY : undefined).toBe('key');
  });

  it('accepts 200 characters and rejects 201', () => {
    expect(parse({ TURNSTILE_SITE_KEY: 'k'.repeat(200) }).success).toBe(true);
    expect(parse({ TURNSTILE_SITE_KEY: 'k'.repeat(201) }).success).toBe(false);
  });
});

describe('.env.example (REV-293)', () => {
  it('is accepted by the API environment schema once the required values are filled in', () => {
    const file = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../../../../.env.example',
    );
    const example = dotenv.parse(readFileSync(file));
    const result = EnvSchema.safeParse({ ...example, JWT_SECRET: 'x'.repeat(32) });
    const issues = result.success
      ? ''
      : result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    expect(issues).toBe('');
  });
});
