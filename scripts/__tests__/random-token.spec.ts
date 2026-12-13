import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain .mjs helper without type declarations (it runs before `npm install`)
import { randomToken } from '../lib/random-token.mjs';

// REV-275: mc read a generated secret that began with "-" as a flag.
describe('randomToken (REV-275)', () => {
  it('draws again while the token starts with "-"', () => {
    const bad = Buffer.from([0xf8, 0x01, 0x02]);
    const good = Buffer.from([0x01, 0x02, 0x03]);
    expect(bad.toString('base64url').startsWith('-')).toBe(true);
    expect(good.toString('base64url').startsWith('-')).toBe(false);
    const draw = vi.fn().mockReturnValueOnce(bad).mockReturnValueOnce(good);
    expect(randomToken(3, draw)).toBe(good.toString('base64url'));
    expect(draw).toHaveBeenCalledTimes(2);
  });

  it('never starts with "-" over 5000 real calls and stays in the base64url alphabet', () => {
    for (let i = 0; i < 5000; i += 1) {
      expect(randomToken(18)).toMatch(/^[A-Za-z0-9_][A-Za-z0-9_-]*$/);
    }
  });

  it('keeps the length of the bytes asked for', () => {
    expect(randomToken(18)).toHaveLength(24);
  });
});
