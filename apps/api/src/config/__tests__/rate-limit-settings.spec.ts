import { describe, expect, it } from 'vitest';
import { EnvSchema } from '../env.js';

const base = { JWT_SECRET: 'x'.repeat(32) };
const parse = (extra: Record<string, string> = {}) => EnvSchema.safeParse({ ...base, ...extra });

describe('request limit settings (REV-195)', () => {
  it('defaults: 600/60 s API-wide, 300/60 s per IP and 30/600 s per token on /track', () => {
    const result = parse();
    expect(result.success).toBe(true);
    const env = result.success ? result.data : undefined;
    expect(env).toMatchObject({
      API_RATE_LIMIT: 600,
      API_RATE_WINDOW_SECONDS: 60,
      TRACK_IP_RATE_LIMIT: 300,
      TRACK_RATE_WINDOW_SECONDS: 60,
      TRACK_TOKEN_RATE_LIMIT: 30,
      TRACK_TOKEN_RATE_WINDOW_SECONDS: 600,
    });
  });

  it.each([
    ['API_RATE_LIMIT', '1', '100000'],
    ['API_RATE_WINDOW_SECONDS', '1', '3600'],
    ['TRACK_IP_RATE_LIMIT', '1', '100000'],
    ['TRACK_RATE_WINDOW_SECONDS', '1', '3600'],
    ['TRACK_TOKEN_RATE_LIMIT', '1', '10000'],
    ['TRACK_TOKEN_RATE_WINDOW_SECONDS', '10', '86400'],
  ])('%s accepts its bounds %s and %s and rejects the values outside them', (name, min, max) => {
    expect(parse({ [name]: min }).success).toBe(true);
    expect(parse({ [name]: max }).success).toBe(true);
    expect(parse({ [name]: String(Number(min) - 1) }).success).toBe(false);
    expect(parse({ [name]: String(Number(max) + 1) }).success).toBe(false);
  });
});
