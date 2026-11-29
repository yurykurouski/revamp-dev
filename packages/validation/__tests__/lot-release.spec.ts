import { describe, expect, it } from 'vitest';
import { isReleaseSlot, nextReleaseTimes } from '../src/lot-release';

const at = (iso: string) => new Date(iso);
const iso = (dates: Date[]) => dates.map((d) => d.toISOString());

describe('nextReleaseTimes (REV-237)', () => {
  it('takes the first slot at least the lead time ahead', () => {
    expect(
      iso(nextReleaseTimes({ now: at('2026-11-29T08:59:30Z'), hoursUtc: [9, 17], count: 1, minLeadMinutes: 60 })),
    ).toEqual(['2026-11-29T17:00:00.000Z']);
  });

  it('with no lead takes the next slot', () => {
    expect(
      iso(nextReleaseTimes({ now: at('2026-11-29T08:59:30Z'), hoursUtc: [9, 17], count: 1, minLeadMinutes: 0 })),
    ).toEqual(['2026-11-29T09:00:00.000Z']);
  });

  it('counts a slot exactly at now when there is no lead', () => {
    expect(
      iso(nextReleaseTimes({ now: at('2026-11-29T17:00:00Z'), hoursUtc: [9, 17], count: 1, minLeadMinutes: 0 })),
    ).toEqual(['2026-11-29T17:00:00.000Z']);
  });

  it('rolls over to the next day', () => {
    expect(
      iso(nextReleaseTimes({ now: at('2026-11-29T23:30:00Z'), hoursUtc: [23], count: 2, minLeadMinutes: 0 })),
    ).toEqual(['2026-11-30T23:00:00.000Z', '2026-12-01T23:00:00.000Z']);
  });

  it('returns ascending slots over several days, whatever the order of the hours', () => {
    expect(
      iso(nextReleaseTimes({ now: at('2026-11-29T10:00:00Z'), hoursUtc: [17, 9], count: 4, minLeadMinutes: 0 })),
    ).toEqual([
      '2026-11-29T17:00:00.000Z',
      '2026-11-30T09:00:00.000Z',
      '2026-11-30T17:00:00.000Z',
      '2026-12-01T09:00:00.000Z',
    ]);
  });

  it('is not moved by daylight saving (UTC)', () => {
    expect(
      iso(nextReleaseTimes({ now: at('2026-03-28T22:00:00Z'), hoursUtc: [1], count: 2, minLeadMinutes: 0 })),
    ).toEqual(['2026-03-29T01:00:00.000Z', '2026-03-30T01:00:00.000Z']);
  });

  it('returns nothing for no hours or a zero count', () => {
    expect(nextReleaseTimes({ now: new Date(), hoursUtc: [], count: 3, minLeadMinutes: 0 })).toEqual([]);
    expect(nextReleaseTimes({ now: new Date(), hoursUtc: [9], count: 0, minLeadMinutes: 0 })).toEqual([]);
  });
});

describe('isReleaseSlot (REV-237)', () => {
  it('accepts the listed hour on the minute', () => {
    expect(isReleaseSlot(at('2026-11-29T09:00:00.000Z'), [9, 17])).toBe(true);
  });
  it('refuses a second, a millisecond, a minute or another hour', () => {
    expect(isReleaseSlot(at('2026-11-29T09:00:01.000Z'), [9, 17])).toBe(false);
    expect(isReleaseSlot(at('2026-11-29T09:00:00.001Z'), [9, 17])).toBe(false);
    expect(isReleaseSlot(at('2026-11-29T09:01:00.000Z'), [9, 17])).toBe(false);
    expect(isReleaseSlot(at('2026-11-29T10:00:00.000Z'), [9, 17])).toBe(false);
  });
});
