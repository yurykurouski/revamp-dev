/**
 * Platform scans (REV-237): settings, the scan state table and the admin request schemas.
 * A scan discovers businesses in one niche and city, audits each once and turns the audited ones into lots.
 */
import { z } from 'zod';
import { SCAN_STATUSES, type ScanStatus } from '@revamp/shared-types';

export interface ScanSettings {
  /** Distinct studios interested in a niche and a city that queue a scan */
  demandThreshold: number;
  /** No new demand scan of the same niche and city within this many days of the last one */
  repeatDays: number;
  /** A scan audits at most this many businesses (one Vision call each) */
  maxBusinesses: number;
  provider: 'osm' | 'google';
  /** The fixed UTC hours lots open at, ascending */
  releaseHoursUtc: number[];
  /** A scan lot opens at the first slot at least this many minutes ahead */
  releaseMinLeadMinutes: number;
  /** After a scan that failed for its own reasons, a demand scan of the area waits this many hours */
  failedBackoffHours: number;
  /** A QUEUED or RUNNING scan that has not moved for this many minutes is failed before the area's next request */
  staleMinutes: number;
}

export const DEFAULT_SCAN_SETTINGS: ScanSettings = {
  demandThreshold: 3,
  repeatDays: 7,
  maxBusinesses: 10,
  provider: 'osm',
  releaseHoursUtc: [9, 17],
  releaseMinLeadMinutes: 60,
  failedBackoffHours: 24,
  staleMinutes: 60,
};

const intInRange = (min: number, max: number) => z.number().int().min(min).max(max);

const HoursSchema = z
  .array(intInRange(0, 23))
  .min(1)
  .refine((hours) => new Set(hours).size === hours.length, 'hours must be distinct');

const ScanSettingsSchema = z.object({
  demandThreshold: intInRange(1, 100),
  repeatDays: intInRange(1, 90),
  maxBusinesses: intInRange(1, 100),
  provider: z.enum(['osm', 'google']),
  releaseHoursUtc: HoursSchema,
  releaseMinLeadMinutes: intInRange(0, 1440),
  failedBackoffHours: intInRange(1, 168),
  staleMinutes: intInRange(10, 1440),
});

/** Reads the SCAN_* and LOT_RELEASE_* variables; an empty string counts as unset. Throws a ZodError on a bad value. */
export function scanSettingsFromEnv(env: Record<string, string | undefined>): ScanSettings {
  const get = (name: string): string | undefined => {
    const v = env[name]?.trim();
    return v === undefined || v === '' ? undefined : v;
  };
  const num = (name: string, fallback: number): unknown => {
    const v = get(name);
    return v === undefined ? fallback : Number(v);
  };
  const hoursRaw = get('LOT_RELEASE_HOURS_UTC');
  const parsed = ScanSettingsSchema.parse({
    demandThreshold: num('SCAN_DEMAND_THRESHOLD', DEFAULT_SCAN_SETTINGS.demandThreshold),
    repeatDays: num('SCAN_REPEAT_DAYS', DEFAULT_SCAN_SETTINGS.repeatDays),
    maxBusinesses: num('SCAN_MAX_BUSINESSES', DEFAULT_SCAN_SETTINGS.maxBusinesses),
    provider: get('SCAN_PROVIDER') ?? DEFAULT_SCAN_SETTINGS.provider,
    releaseHoursUtc:
      hoursRaw === undefined
        ? DEFAULT_SCAN_SETTINGS.releaseHoursUtc
        : hoursRaw
            .split(',')
            .map((part) => (part.trim() === '' ? Number.NaN : Number(part.trim()))),
    releaseMinLeadMinutes: num(
      'LOT_RELEASE_MIN_LEAD_MINUTES',
      DEFAULT_SCAN_SETTINGS.releaseMinLeadMinutes,
    ),
    failedBackoffHours: num('SCAN_FAILED_BACKOFF_HOURS', DEFAULT_SCAN_SETTINGS.failedBackoffHours),
    staleMinutes: num('SCAN_STALE_MINUTES', DEFAULT_SCAN_SETTINGS.staleMinutes),
  });
  return { ...parsed, releaseHoursUtc: [...parsed.releaseHoursUtc].sort((a, b) => a - b) };
}

export const ScanStatusSchema = z.enum(SCAN_STATUSES);

/** QUEUED to RUNNING (a worker took it) or FAILED (could not be queued); RUNNING to DONE or FAILED; both ends are final */
export const SCAN_TRANSITIONS: Readonly<Record<ScanStatus, readonly ScanStatus[]>> = {
  QUEUED: ['RUNNING', 'FAILED'],
  RUNNING: ['DONE', 'FAILED'],
  DONE: [],
  FAILED: [],
};

export const isScanStatus = (status: unknown): status is ScanStatus =>
  (SCAN_STATUSES as readonly unknown[]).includes(status);

export function canScanTransition(from: string | null | undefined, to: ScanStatus): boolean {
  return isScanStatus(from) && SCAN_TRANSITIONS[from].includes(to);
}

/** The statuses a scan may move to `to` from, for an atomic `status: { $in: ... }` filter */
export function scanStatusesInto(to: ScanStatus): ScanStatus[] {
  return SCAN_STATUSES.filter((status) => canScanTransition(status, to));
}

/** The statuses of a scan that is still active: one per niche and city (partial unique index) */
export const SCAN_ACTIVE_STATUSES: readonly ScanStatus[] = ['QUEUED', 'RUNNING'];
