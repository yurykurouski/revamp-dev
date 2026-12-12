import { describe, expect, it } from 'vitest';
import {
  inboundPlacementSettings,
  inboundReleaseAt,
  isReleaseSlot,
  nextReleaseTimes,
  releaseSlotsBetween,
} from '../src/lot-release';
import { INBOUND_GRANT_REOPENABLE } from '../src/lead-status';
import { LOT_CLAIMABLE_BY_STUDIO } from '../src/lot-status';

const at = (iso: string) => new Date(iso);
const iso = (dates: Date[]) => dates.map((d) => d.toISOString());

describe('nextReleaseTimes (REV-237)', () => {
  it('takes the first slot at least the lead time ahead', () => {
    expect(
      iso(
        nextReleaseTimes({
          now: at('2026-11-29T08:59:30Z'),
          hoursUtc: [9, 17],
          count: 1,
          minLeadMinutes: 60,
        }),
      ),
    ).toEqual(['2026-11-29T17:00:00.000Z']);
  });

  it('with no lead takes the next slot', () => {
    expect(
      iso(
        nextReleaseTimes({
          now: at('2026-11-29T08:59:30Z'),
          hoursUtc: [9, 17],
          count: 1,
          minLeadMinutes: 0,
        }),
      ),
    ).toEqual(['2026-11-29T09:00:00.000Z']);
  });

  it('counts a slot exactly at now when there is no lead', () => {
    expect(
      iso(
        nextReleaseTimes({
          now: at('2026-11-29T17:00:00Z'),
          hoursUtc: [9, 17],
          count: 1,
          minLeadMinutes: 0,
        }),
      ),
    ).toEqual(['2026-11-29T17:00:00.000Z']);
  });

  it('rolls over to the next day', () => {
    expect(
      iso(
        nextReleaseTimes({
          now: at('2026-11-29T23:30:00Z'),
          hoursUtc: [23],
          count: 2,
          minLeadMinutes: 0,
        }),
      ),
    ).toEqual(['2026-11-30T23:00:00.000Z', '2026-12-01T23:00:00.000Z']);
  });

  it('returns ascending slots over several days, whatever the order of the hours', () => {
    expect(
      iso(
        nextReleaseTimes({
          now: at('2026-11-29T10:00:00Z'),
          hoursUtc: [17, 9],
          count: 4,
          minLeadMinutes: 0,
        }),
      ),
    ).toEqual([
      '2026-11-29T17:00:00.000Z',
      '2026-11-30T09:00:00.000Z',
      '2026-11-30T17:00:00.000Z',
      '2026-12-01T09:00:00.000Z',
    ]);
  });

  it('is not moved by daylight saving (UTC)', () => {
    expect(
      iso(
        nextReleaseTimes({
          now: at('2026-03-28T22:00:00Z'),
          hoursUtc: [1],
          count: 2,
          minLeadMinutes: 0,
        }),
      ),
    ).toEqual(['2026-03-29T01:00:00.000Z', '2026-03-30T01:00:00.000Z']);
  });

  it('returns nothing for no hours or a zero count', () => {
    expect(
      nextReleaseTimes({ now: new Date(), hoursUtc: [], count: 3, minLeadMinutes: 0 }),
    ).toEqual([]);
    expect(
      nextReleaseTimes({ now: new Date(), hoursUtc: [9], count: 0, minLeadMinutes: 0 }),
    ).toEqual([]);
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

describe('releaseSlotsBetween (REV-242)', () => {
  const H = [9, 17];
  it('counts slots after from and up to and including to', () => {
    expect(releaseSlotsBetween(at('2026-11-29T09:00:00Z'), at('2026-11-29T16:59:59.999Z'), H)).toBe(
      0,
    );
    expect(releaseSlotsBetween(at('2026-11-29T09:00:00Z'), at('2026-11-29T17:00:00.000Z'), H)).toBe(
      1,
    );
    expect(releaseSlotsBetween(at('2026-11-29T09:00:00Z'), at('2026-11-30T09:00:00Z'), H)).toBe(2);
    expect(releaseSlotsBetween(at('2026-11-29T09:00:00Z'), at('2026-12-06T09:00:00Z'), H)).toBe(14);
  });
  it('handles a release that is not a slot and empty or reversed ranges', () => {
    expect(releaseSlotsBetween(at('2026-11-29T12:34:00Z'), at('2026-11-29T17:00:00Z'), H)).toBe(1);
    expect(releaseSlotsBetween(at('2026-11-29T17:00:00Z'), at('2026-11-29T09:00:00Z'), H)).toBe(0);
    expect(releaseSlotsBetween(at('2026-11-29T17:00:00Z'), at('2026-11-29T17:00:00Z'), H)).toBe(0);
    expect(releaseSlotsBetween(at('2026-11-29T09:00:00Z'), at('2026-12-06T09:00:00Z'), [])).toBe(0);
  });
  it('matches a brute-force count over nextReleaseTimes', () => {
    let seed = 42;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const base = at('2026-11-01T00:00:00Z').getTime();
    const span = 30 * 24 * 3600 * 1000;
    for (let i = 0; i < 200; i++) {
      const a = base + Math.floor(rnd() * span);
      const b = base + Math.floor(rnd() * span);
      const from = new Date(Math.min(a, b));
      const to = new Date(Math.max(a, b));
      const brute = nextReleaseTimes({
        now: from,
        hoursUtc: H,
        count: 200,
        minLeadMinutes: 0,
      }).filter((s) => s.getTime() > from.getTime() && s.getTime() <= to.getTime()).length;
      expect(releaseSlotsBetween(from, to, H)).toBe(brute);
    }
  });
});

describe('inboundReleaseAt (REV-257)', () => {
  const base = { hoursUtc: [9, 17], minLeadMinutes: 60 };

  it('is the next slot at least minLead after now', () => {
    expect(inboundReleaseAt({ ...base, now: at('2026-11-29T08:30:00Z') }).toISOString()).toBe(
      '2026-11-29T17:00:00.000Z',
    );
    expect(inboundReleaseAt({ ...base, now: at('2026-11-29T07:30:00Z') }).toISOString()).toBe(
      '2026-11-29T09:00:00.000Z',
    );
  });

  it('in cooldown is the first slot at or after cooldownUntil', () => {
    expect(
      inboundReleaseAt({
        ...base,
        now: at('2026-11-29T08:30:00Z'),
        notBefore: at('2026-12-20T09:00:00Z'),
      }).toISOString(),
    ).toBe('2026-12-20T09:00:00.000Z');
    expect(
      inboundReleaseAt({
        ...base,
        now: at('2026-11-29T08:30:00Z'),
        notBefore: at('2026-12-20T09:00:01Z'),
      }).toISOString(),
    ).toBe('2026-12-20T17:00:00.000Z');
  });

  it('keeps the lead time when cooldownUntil is within it', () => {
    expect(
      inboundReleaseAt({
        ...base,
        now: at('2026-11-29T08:30:00Z'),
        notBefore: at('2026-11-29T08:31:00Z'),
      }).toISOString(),
    ).toBe('2026-11-29T17:00:00.000Z');
  });

  it('inboundPlacementSettings carries reopenLeadFrom = INBOUND_GRANT_REOPENABLE and supersedable = LOT_CLAIMABLE_BY_STUDIO', () => {
    const settings = inboundPlacementSettings(base);
    expect(settings.reopenLeadFrom).toBe(INBOUND_GRANT_REOPENABLE);
    expect(settings.supersedable).toBe(LOT_CLAIMABLE_BY_STUDIO);
    expect(settings.releaseAt(at('2026-11-29T08:30:00Z')).toISOString()).toBe(
      '2026-11-29T17:00:00.000Z',
    );
  });
});
