import type { Redis } from 'ioredis';

/**
 * REV-256: the platform's daily cap on owner prototypes, across all owners and all worker processes. One Redis counter
 * per UTC day (`owner-preview:day:<YYYY-MM-DD>`): `INCR` is atomic, so two workers never both take the last slot. Every
 * run that reaches the model takes a slot, also one that fails later (the call was paid for); a reuse takes none. Past
 * the limit the count is given back (`DECR`) so the day's total stays at the limit, and the job waits until 00:00 UTC.
 * If Redis loses the key the day's count restarts, which is accepted: Redis also holds the queue.
 */
export type CapRedis = Pick<Redis, 'incr' | 'expireat' | 'decr'>;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The next 00:00 UTC after `now` */
export const nextUtcMidnight = (now: Date): Date =>
  new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS + DAY_MS);

export const ownerPreviewDayKey = (now: Date): string =>
  `owner-preview:day:${now.toISOString().slice(0, 10)}`;

export async function takeOwnerPreviewSlot(
  redis: CapRedis,
  limit: number,
  now: Date,
): Promise<{ ok: true } | { ok: false; waitingUntil: Date }> {
  const key = ownerPreviewDayKey(now);
  const count = await redis.incr(key);
  // The first use of a day sets the expiry: 48 h from the day's start, so the key outlives the day it counts
  if (count === 1)
    await redis.expireat(key, Math.floor((nextUtcMidnight(now).getTime() + DAY_MS) / 1000));
  if (count > limit) {
    await redis.decr(key);
    return { ok: false, waitingUntil: nextUtcMidnight(now) };
  }
  return { ok: true };
}
