import { describe, expect, it } from 'vitest';
import { proRataRefundCents } from '../right-refunds.js';

const DAY = 86_400_000;
const T = new Date('2026-12-01T00:00:00Z');
const at = (ms: number) => new Date(T.getTime() + ms);
const base = { priceCents: 14900, grantedAt: T, expiresAt: at(90 * DAY) };

describe('proRataRefundCents (REV-258)', () => {
  it('a right ended the moment it was granted refunds the full price', () => {
    expect(proRataRefundCents({ ...base, endedAt: T })).toBe(14900);
  });

  it('a right ended halfway refunds half, rounded down', () => {
    expect(proRataRefundCents({ ...base, endedAt: at(45 * DAY) })).toBe(7450);
    expect(proRataRefundCents({ ...base, priceCents: 14901, endedAt: at(45 * DAY) })).toBe(7450);
  });

  it('a right with one hour left refunds floor(14900 x 1 h / 90 d) = 6', () => {
    expect(proRataRefundCents({ ...base, endedAt: at(90 * DAY - 3_600_000) })).toBe(6);
  });

  it('a right almost expired (1 ms left) refunds 0', () => {
    expect(proRataRefundCents({ ...base, endedAt: at(90 * DAY - 1) })).toBe(0);
  });

  it('an expired right (endedAt >= expiresAt) refunds 0', () => {
    expect(proRataRefundCents({ ...base, endedAt: at(90 * DAY) })).toBe(0);
    expect(proRataRefundCents({ ...base, endedAt: at(100 * DAY) })).toBe(0);
  });

  it('endedAt before grantedAt refunds the full price, never more', () => {
    expect(proRataRefundCents({ ...base, endedAt: at(-5 * DAY) })).toBe(14900);
  });

  it('a zero or negative total time refunds 0', () => {
    expect(proRataRefundCents({ ...base, expiresAt: T, endedAt: T })).toBe(0);
    expect(proRataRefundCents({ ...base, expiresAt: at(-DAY), endedAt: at(-2 * DAY) })).toBe(0);
  });

  it('a zero price refunds 0', () => {
    expect(proRataRefundCents({ ...base, priceCents: 0, endedAt: T })).toBe(0);
  });

  it('no precision is lost at 1 000 000 cents over 3650 days', () => {
    const expiresAt = at(3650 * DAY);
    const endedAt = at(1234 * DAY + 5678);
    const total = BigInt(3650 * DAY);
    const unused = BigInt(expiresAt.getTime() - endedAt.getTime());
    const expected = Number((1_000_000n * unused) / total);
    expect(proRataRefundCents({ priceCents: 1_000_000, grantedAt: T, expiresAt, endedAt })).toBe(
      expected,
    );
    // price x ms passes 2^53 here, so a float product would be off
    expect(1_000_000 * 3650 * DAY).toBeGreaterThan(Number.MAX_SAFE_INTEGER);
  });

  it('the result is always a non-negative integer no greater than the price', () => {
    let seed = 12345;
    const rnd = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
    for (let i = 0; i < 1000; i++) {
      const priceCents = Math.floor(rnd() * 2_000_000);
      const total = Math.floor(rnd() * 400 * DAY) + 1;
      const endedAt = at(Math.floor(rnd() * 600 * DAY) - 100 * DAY);
      const out = proRataRefundCents({ priceCents, grantedAt: T, expiresAt: at(total), endedAt });
      expect(Number.isInteger(out)).toBe(true);
      expect(out).toBeGreaterThanOrEqual(0);
      expect(out).toBeLessThanOrEqual(priceCents);
    }
  });
});
