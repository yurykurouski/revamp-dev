import { describe, expect, it } from 'vitest';
import {
  AdminScansQuerySchema,
  CreateScanSchema,
  DEFAULT_SCAN_SETTINGS,
  SCAN_TRANSITIONS,
  canScanTransition,
  scanSettingsFromEnv,
} from '../src/index';

describe('scanSettingsFromEnv (REV-237)', () => {
  it('uses the defaults', () => {
    expect(scanSettingsFromEnv({})).toEqual({
      demandThreshold: 3,
      repeatDays: 7,
      maxBusinesses: 10,
      provider: 'osm',
      releaseHoursUtc: [9, 17],
      releaseMinLeadMinutes: 60,
      failedBackoffHours: 24,
      staleMinutes: 60,
    });
    expect(DEFAULT_SCAN_SETTINGS.demandThreshold).toBe(3);
  });

  it('reads every variable and treats an empty string as unset', () => {
    expect(
      scanSettingsFromEnv({
        SCAN_DEMAND_THRESHOLD: '2',
        SCAN_REPEAT_DAYS: '14',
        SCAN_MAX_BUSINESSES: '1',
        SCAN_PROVIDER: 'google',
        LOT_RELEASE_HOURS_UTC: ' 17 , 9 ',
        LOT_RELEASE_MIN_LEAD_MINUTES: '0',
        SCAN_FAILED_BACKOFF_HOURS: '48',
        SCAN_STALE_MINUTES: '120',
      }),
    ).toEqual({
      demandThreshold: 2,
      repeatDays: 14,
      maxBusinesses: 1,
      provider: 'google',
      releaseHoursUtc: [9, 17],
      releaseMinLeadMinutes: 0,
      failedBackoffHours: 48,
      staleMinutes: 120,
    });
    expect(
      scanSettingsFromEnv({ LOT_RELEASE_HOURS_UTC: '', SCAN_PROVIDER: ' ' }).releaseHoursUtc,
    ).toEqual([9, 17]);
  });

  it.each([
    ['SCAN_DEMAND_THRESHOLD', '0'],
    ['SCAN_DEMAND_THRESHOLD', '101'],
    ['SCAN_DEMAND_THRESHOLD', '2.5'],
    ['SCAN_REPEAT_DAYS', '91'],
    ['SCAN_REPEAT_DAYS', '0'],
    ['SCAN_MAX_BUSINESSES', '101'],
    ['SCAN_PROVIDER', 'bing'],
    ['SCAN_STALE_MINUTES', '9'],
    ['SCAN_STALE_MINUTES', '1441'],
    ['SCAN_FAILED_BACKOFF_HOURS', '0'],
    ['SCAN_FAILED_BACKOFF_HOURS', '169'],
    ['LOT_RELEASE_HOURS_UTC', '9,9'],
    ['LOT_RELEASE_HOURS_UTC', '24'],
    ['LOT_RELEASE_HOURS_UTC', '-1'],
    ['LOT_RELEASE_HOURS_UTC', '9,x'],
    ['LOT_RELEASE_MIN_LEAD_MINUTES', '1441'],
    ['LOT_RELEASE_MIN_LEAD_MINUTES', '-1'],
  ])('rejects %s=%s', (name, value) => {
    expect(() => scanSettingsFromEnv({ [name]: value })).toThrow();
  });

  it('accepts the bounds', () => {
    expect(
      scanSettingsFromEnv({
        SCAN_DEMAND_THRESHOLD: '1',
        SCAN_REPEAT_DAYS: '90',
        SCAN_MAX_BUSINESSES: '100',
        LOT_RELEASE_HOURS_UTC: '0,23',
        LOT_RELEASE_MIN_LEAD_MINUTES: '1440',
      }),
    ).toMatchObject({
      demandThreshold: 1,
      repeatDays: 90,
      maxBusinesses: 100,
      releaseHoursUtc: [0, 23],
      releaseMinLeadMinutes: 1440,
    });
  });
});

describe('SCAN_TRANSITIONS (REV-237)', () => {
  it('moves QUEUED to RUNNING or FAILED, RUNNING to DONE or FAILED, and nothing else', () => {
    expect(canScanTransition('QUEUED', 'RUNNING')).toBe(true);
    expect(canScanTransition('QUEUED', 'FAILED')).toBe(true);
    expect(canScanTransition('RUNNING', 'DONE')).toBe(true);
    expect(canScanTransition('RUNNING', 'FAILED')).toBe(true);
    expect(canScanTransition('QUEUED', 'DONE')).toBe(false);
    expect(canScanTransition('DONE', 'RUNNING')).toBe(false);
    expect(canScanTransition('FAILED', 'QUEUED')).toBe(false);
    expect(canScanTransition(undefined, 'RUNNING')).toBe(false);
    expect(SCAN_TRANSITIONS.DONE).toEqual([]);
    expect(SCAN_TRANSITIONS.FAILED).toEqual([]);
  });
});

describe('scan request schemas (REV-237)', () => {
  it('CreateScanSchema takes a niche and a trimmed city and nothing else', () => {
    expect(CreateScanSchema.parse({ niche: 'dental', city: ' Vilnius ' })).toEqual({
      niche: 'dental',
      city: 'Vilnius',
    });
    expect(CreateScanSchema.safeParse({ niche: 'nope', city: 'Vilnius' }).success).toBe(false);
    expect(CreateScanSchema.safeParse({ niche: 'dental', city: '  ' }).success).toBe(false);
    expect(CreateScanSchema.safeParse({ niche: 'dental', city: 'x'.repeat(101) }).success).toBe(
      false,
    );
    expect(CreateScanSchema.safeParse({ niche: 'dental', city: 'Vilnius', extra: 1 }).success).toBe(
      false,
    );
  });

  it('AdminScansQuerySchema defaults and bounds', () => {
    expect(AdminScansQuerySchema.parse({})).toEqual({ page: 1, limit: 20 });
    expect(AdminScansQuerySchema.parse({ status: 'DONE', limit: '100' })).toEqual({
      status: 'DONE',
      page: 1,
      limit: 100,
    });
    expect(AdminScansQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    expect(AdminScansQuerySchema.safeParse({ status: 'NOPE' }).success).toBe(false);
  });
});
