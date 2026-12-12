import { describe, expect, it } from 'vitest';
import {
  nextUtcMidnight,
  ownerPreviewDayKey,
  takeOwnerPreviewSlot,
  type CapRedis,
} from '../owner-preview-cap.js';

/** A Map-backed double of the three Redis commands the cap uses */
const fakeRedis = () => {
  const counts = new Map<string, number>();
  const expiries = new Map<string, number>();
  const redis = {
    incr: async (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1).get(key)!,
    decr: async (key: string) => counts.set(key, (counts.get(key) ?? 0) - 1).get(key)!,
    expireat: async (key: string, at: number) => {
      expiries.set(key, at);
      return 1;
    },
  } as unknown as CapRedis;
  return { redis, counts, expiries };
};

describe('takeOwnerPreviewSlot (REV-256)', () => {
  it('allows up to the limit in one UTC day', async () => {
    const { redis, counts } = fakeRedis();
    const now = new Date('2026-12-03T10:00:00.000Z');
    expect(await takeOwnerPreviewSlot(redis, 3, now)).toEqual({ ok: true });
    expect(await takeOwnerPreviewSlot(redis, 3, now)).toEqual({ ok: true });
    expect(await takeOwnerPreviewSlot(redis, 3, now)).toEqual({ ok: true });
    expect(counts.get('owner-preview:day:2026-12-03')).toBe(3);
  });

  it('cap: the run past the limit waits until 00:00 UTC and leaves the counter at the limit', async () => {
    const { redis, counts } = fakeRedis();
    const now = new Date('2026-12-03T22:00:00.000Z');
    await takeOwnerPreviewSlot(redis, 2, now);
    await takeOwnerPreviewSlot(redis, 2, now);
    const third = await takeOwnerPreviewSlot(redis, 2, now);
    expect(third).toEqual({ ok: false, waitingUntil: new Date('2026-12-04T00:00:00.000Z') });
    expect(counts.get('owner-preview:day:2026-12-03')).toBe(2);
    // and again: still waiting, still at the limit
    expect((await takeOwnerPreviewSlot(redis, 2, now)).ok).toBe(false);
    expect(counts.get('owner-preview:day:2026-12-03')).toBe(2);
  });

  it('a new UTC day starts a new count', async () => {
    const { redis, counts } = fakeRedis();
    await takeOwnerPreviewSlot(redis, 1, new Date('2026-12-03T23:59:59.000Z'));
    expect((await takeOwnerPreviewSlot(redis, 1, new Date('2026-12-03T23:59:59.500Z'))).ok).toBe(
      false,
    );
    expect(await takeOwnerPreviewSlot(redis, 1, new Date('2026-12-04T00:00:00.000Z'))).toEqual({
      ok: true,
    });
    expect(counts.get('owner-preview:day:2026-12-04')).toBe(1);
  });

  it('sets the key to expire 48 hours after the day starts, once', async () => {
    const { redis, expiries } = fakeRedis();
    const now = new Date('2026-12-03T10:00:00.000Z');
    await takeOwnerPreviewSlot(redis, 5, now);
    await takeOwnerPreviewSlot(redis, 5, now);
    expect(expiries.size).toBe(1);
    expect(expiries.get(ownerPreviewDayKey(now))).toBe(
      Date.parse('2026-12-05T00:00:00.000Z') / 1000,
    );
  });

  it('nextUtcMidnight is the following 00:00 UTC, also exactly at midnight', () => {
    expect(nextUtcMidnight(new Date('2026-12-03T00:00:00.000Z')).toISOString()).toBe(
      '2026-12-04T00:00:00.000Z',
    );
    expect(nextUtcMidnight(new Date('2026-12-31T23:59:59.999Z')).toISOString()).toBe(
      '2027-01-01T00:00:00.000Z',
    );
  });
});
