/**
 * Release slots of lots (REV-237): the fixed UTC hours at which a lot opens for every studio at once.
 * Pure and deterministic; UTC only, so daylight saving never moves a slot.
 */

import { INBOUND_GRANT_REOPENABLE } from './lead-status.js';
import { LOT_CLAIMABLE_BY_STUDIO } from './lot-status.js';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export interface NextReleaseTimesInput {
  now: Date;
  hoursUtc: readonly number[];
  count: number;
  /** A slot must be at least this many minutes after `now` */
  minLeadMinutes: number;
}

/** The next `count` instants at minute 0 of a listed UTC hour, each at or after `now + minLeadMinutes`, ascending */
export function nextReleaseTimes({
  now,
  hoursUtc,
  count,
  minLeadMinutes,
}: NextReleaseTimesInput): Date[] {
  const hours = [...new Set(hoursUtc)].sort((a, b) => a - b);
  if (hours.length === 0 || count <= 0) return [];
  const earliest = now.getTime() + minLeadMinutes * MINUTE_MS;
  const firstDay = Math.floor(earliest / DAY_MS) * DAY_MS;
  const slots: Date[] = [];
  for (let day = firstDay; slots.length < count; day += DAY_MS) {
    for (const hour of hours) {
      const at = day + hour * 60 * MINUTE_MS;
      if (at >= earliest) {
        slots.push(new Date(at));
        if (slots.length === count) break;
      }
    }
  }
  return slots;
}

/** True when `date` is exactly minute 0 of a listed UTC hour */
export function isReleaseSlot(date: Date, hoursUtc: readonly number[]): boolean {
  return (
    date.getUTCMinutes() === 0 &&
    date.getUTCSeconds() === 0 &&
    date.getUTCMilliseconds() === 0 &&
    hoursUtc.includes(date.getUTCHours())
  );
}

const HOUR_MS = 60 * MINUTE_MS;

/** Number of slots `s` with `from < s <= to` (REV-242); arithmetic, not a day-by-day walk */
export function releaseSlotsBetween(from: Date, to: Date, hoursUtc: readonly number[]): number {
  const hours = [...new Set(hoursUtc)];
  if (hours.length === 0 || to.getTime() <= from.getTime()) return 0;
  const upTo = (t: number): number => {
    const day = Math.floor(t / DAY_MS);
    const dayStart = day * DAY_MS;
    return day * hours.length + hours.filter((h) => dayStart + h * HOUR_MS <= t).length;
  };
  return upTo(to.getTime()) - upTo(from.getTime());
}

/**
 * REV-257: the opening slot of an inbound lot made at `now`: the first slot at or after both `now + minLeadMinutes` and
 * `notBefore` (the end of the business's cooldown). `scanSettingsFromEnv` refuses an empty hour list, so a slot exists.
 */
export function inboundReleaseAt(i: {
  now: Date;
  notBefore?: Date;
  hoursUtc: readonly number[];
  minLeadMinutes: number;
}): Date {
  const earliest = Math.max(
    i.now.getTime() + i.minLeadMinutes * MINUTE_MS,
    i.notBefore?.getTime() ?? 0,
  );
  const slot = nextReleaseTimes({
    now: new Date(earliest),
    hoursUtc: i.hoursUtc,
    count: 1,
    minLeadMinutes: 0,
  })[0];
  if (!slot) throw new Error('No release hours are configured');
  return slot;
}

/** What `@revamp/db` needs to place an owner's consent; it does not depend on this package, so each app passes it */
export function inboundPlacementSettings(s: {
  hoursUtc: readonly number[];
  minLeadMinutes: number;
}) {
  return {
    releaseAt: (now: Date, notBefore?: Date): Date => inboundReleaseAt({ now, notBefore, ...s }),
    reopenLeadFrom: INBOUND_GRANT_REOPENABLE,
    supersedable: LOT_CLAIMABLE_BY_STUDIO,
  };
}
