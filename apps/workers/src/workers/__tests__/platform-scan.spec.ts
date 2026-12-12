import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Types } from 'mongoose';
import type {
  IDiscoveryCandidate,
  IDiscoveryJobResult,
  ISiteAssessment,
} from '@revamp/shared-types';

// REV-237: the platform scan job. Discovery, the database and the queues are doubles: no network, no model.
const startScan = vi.hoisted(() => vi.fn());
const finishScan = vi.hoisted(() => vi.fn());
const failScan = vi.hoisted(() => vi.fn());
const createPlatformAudit = vi.hoisted(() => vi.fn());
vi.mock('@revamp/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@revamp/db')>()),
  startScan,
  finishScan,
  failScan,
  createPlatformAudit,
}));
const businessFindOne = vi.hoisted(() => vi.fn());
const leadExists = vi.hoisted(() => vi.fn());
const lotExists = vi.hoisted(() => vi.fn());
vi.mock('../../models/Business.model.js', () => ({ Business: { findOne: businessFindOne } }));
vi.mock('../../models/Lead.model.js', () => ({ Lead: { exists: leadExists } }));
vi.mock('../../models/Lot.model.js', () => ({ Lot: { exists: lotExists } }));
const runDiscovery = vi.hoisted(() => vi.fn());
vi.mock('../../services/discovery.service.js', () => ({ runDiscovery }));
const createScanLot = vi.hoisted(() => vi.fn());
vi.mock('../../services/scan-lot.js', () => ({ createScanLot }));
const addPlatformAuditJob = vi.hoisted(() => vi.fn());
vi.mock('../../queues/audit.queue.js', () => ({ addPlatformAuditJob }));
vi.mock('../../queues/connection.js', () => ({ redisConnection: {} }));
vi.mock('../../config/env.js', () => ({
  env: {},
  scanSettings: {
    demandThreshold: 3,
    repeatDays: 7,
    maxBusinesses: 2,
    provider: 'osm',
    releaseHoursUtc: [9, 17],
    releaseMinLeadMinutes: 60,
  },
}));
vi.mock('bullmq', () => ({ UnrecoverableError: class UnrecoverableError extends Error {} }));

const { processPlatformScan } = await import('../platform-scan.js');
const { UnrecoverableError } = await import('bullmq');

const SCAN_ID = new Types.ObjectId().toString();
const now = new Date('2026-12-01T08:00:00Z');
const job = (over: Record<string, unknown> = {}) =>
  ({
    id: `scan-${SCAN_ID}`,
    name: 'platform-scan',
    attemptsMade: 0,
    opts: { attempts: 2 },
    data: { scanId: SCAN_ID },
    ...over,
  }) as never;

const assessed = (verdict: 'good' | 'maybe' | 'poor'): ISiteAssessment =>
  ({ outcome: 'assessed', verdict }) as never;
const cand = (n: number, over: Partial<IDiscoveryCandidate> = {}): IDiscoveryCandidate => ({
  provider: 'osm',
  externalId: `node/${n}`,
  name: `Clinic ${n}`,
  status: 'new',
  website: `https://clinic${n}.example/`,
  domain: `clinic${n}.example`,
  assessment: assessed('good'),
  ...over,
});
const result = (
  candidates: IDiscoveryCandidate[],
  found = candidates.length,
): IDiscoveryJobResult => ({ found, candidates, requests: 1, exhausted: true });
const lean = <T>(value: T) => ({ lean: () => Promise.resolve(value) });
const bizId = () => new Types.ObjectId();

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  startScan.mockResolvedValue({
    _id: new Types.ObjectId(SCAN_ID),
    niche: 'dental',
    city: 'Vilnius',
    status: 'RUNNING',
  });
  finishScan.mockResolvedValue({});
  failScan.mockResolvedValue({});
  businessFindOne.mockReturnValue(lean(null));
  leadExists.mockResolvedValue(null);
  lotExists.mockResolvedValue(null);
  runDiscovery.mockResolvedValue(result([cand(1)]));
  createPlatformAudit.mockImplementation(async ({ domain }: { domain: string }) => ({
    business: { _id: bizId() },
    audit: { _id: new Types.ObjectId(), status: 'QUEUED', businessId: bizId() },
    queued: true,
    domain,
  }));
  addPlatformAuditJob.mockResolvedValue({});
  createScanLot.mockResolvedValue('opened');
});

const run = (j = job(), deps = { now: () => now }) => processPlatformScan(j, deps);

describe('processPlatformScan (REV-237)', () => {
  it('discovers the area with no studio and the configured provider and cap, queues one audit per eligible site and finishes', async () => {
    runDiscovery.mockResolvedValue(result([cand(1), cand(2)], 7));
    const outcome = await run();

    expect(runDiscovery).toHaveBeenCalledTimes(1);
    const data = runDiscovery.mock.calls[0]![0];
    expect(data).toEqual({ provider: 'osm', niche: 'dental', location: 'Vilnius', limit: 6 });
    expect(data).not.toHaveProperty('tenantId');
    expect(createPlatformAudit).toHaveBeenCalledTimes(2);
    expect(createPlatformAudit).toHaveBeenCalledWith({
      domain: 'clinic1.example',
      originalUrl: 'https://clinic1.example/',
      businessName: 'Clinic 1',
      niche: 'dental',
      city: 'Vilnius',
    });
    expect(addPlatformAuditJob).toHaveBeenCalledTimes(2);
    expect(addPlatformAuditJob.mock.calls[0]![0]).toMatchObject({
      scanId: SCAN_ID,
      niche: 'dental',
      url: 'https://clinic1.example/',
    });
    expect(addPlatformAuditJob.mock.calls[0]![0]).not.toHaveProperty('tenantId');
    expect(finishScan).toHaveBeenCalledWith(
      expect.anything(),
      { found: 7, eligible: 2, audited: 2, skipped: 0 },
      now,
    );
    expect(outcome).toMatchObject({ success: true, audited: 2 });
  });

  it('gives the business the city the listing says, and the scan area when the listing has none (REV-237)', async () => {
    runDiscovery.mockResolvedValue(result([cand(1, { city: 'Vilnius' }), cand(2)]));
    await run();
    expect(createPlatformAudit.mock.calls.map((c) => c[0].city)).toEqual(['Vilnius', 'Vilnius']);
    startScan.mockResolvedValue({
      _id: new Types.ObjectId(SCAN_ID),
      niche: 'dental',
      city: 'vilnius',
      status: 'RUNNING',
    });
    createPlatformAudit.mockClear();
    runDiscovery.mockResolvedValue(result([cand(1, { city: 'Antakalnis' }), cand(2)]));
    await run();
    expect(createPlatformAudit.mock.calls.map((c) => c[0].city)).toEqual(['Antakalnis', 'vilnius']);
  });

  it('keeps only sites assessed good or maybe, drops poor ones and failed assessments, and takes them in discovery order', async () => {
    runDiscovery.mockResolvedValue(
      result([
        cand(1, { assessment: assessed('poor') }),
        cand(2, { assessment: { outcome: 'failed', reason: 'timeout' } as never }),
        cand(3, { assessment: undefined }),
        cand(4, { status: 'duplicate' }),
        cand(5, { status: 'no_website', website: undefined, domain: undefined }),
        cand(6, { assessment: assessed('maybe') }),
        cand(7, { assessment: assessed('good') }),
      ]),
    );
    await run();
    expect(createPlatformAudit.mock.calls.map((c) => c[0].domain)).toEqual([
      'clinic6.example',
      'clinic7.example',
    ]);
    expect(finishScan).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ eligible: 2, audited: 2 }),
      now,
    );
  });

  it('audits at most SCAN_MAX_BUSINESSES businesses', async () => {
    runDiscovery.mockResolvedValue(result([cand(1), cand(2), cand(3), cand(4)]));
    await run();
    expect(createPlatformAudit).toHaveBeenCalledTimes(2);
    expect(addPlatformAuditJob).toHaveBeenCalledTimes(2);
  });

  it('does not audit a business again: a completed audit becomes a lot right away, with no job', async () => {
    const completed = { _id: new Types.ObjectId(), status: 'COMPLETED', businessId: bizId() };
    createPlatformAudit.mockResolvedValueOnce({
      business: { _id: bizId() },
      audit: completed,
      queued: false,
    });
    runDiscovery.mockResolvedValue(result([cand(1)]));
    await run();
    expect(addPlatformAuditJob).not.toHaveBeenCalled();
    expect(createScanLot).toHaveBeenCalledWith(completed._id.toString(), SCAN_ID);
    expect(finishScan).toHaveBeenCalledWith(
      expect.anything(),
      { found: 1, eligible: 1, audited: 0, skipped: 0 },
      now,
    );
  });

  it("leaves the clock of a reused audit's lot to the moment the lot is made, not the job start (REV-237)", async () => {
    const completed = { _id: new Types.ObjectId(), status: 'COMPLETED', businessId: bizId() };
    createPlatformAudit.mockResolvedValueOnce({
      business: { _id: bizId() },
      audit: completed,
      queued: false,
    });
    await run();
    // no `now` argument: createScanLot reads the clock itself
    expect(createScanLot.mock.calls[0]).toHaveLength(2);
  });

  it('does not queue a second job for an audit that is already waiting, and counts it as skipped', async () => {
    createPlatformAudit.mockResolvedValueOnce({
      business: { _id: bizId() },
      audit: { _id: new Types.ObjectId(), status: 'PROCESSING' },
      queued: false,
    });
    await run();
    expect(addPlatformAuditJob).not.toHaveBeenCalled();
    expect(createScanLot).not.toHaveBeenCalled();
    expect(finishScan).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ audited: 0, skipped: 1 }),
      now,
    );
  });

  it.each([
    ['opted out', { optedOutAt: new Date('2026-01-01') }, null, null],
    ['held by a studio', { contactHold: { cooldownUntil: new Date('2026-12-10') } }, null, null],
    ['has a live lot', {}, { _id: 1 }, null],
    ['has a lead tagged demo-seed', {}, null, { _id: 1 }],
  ])('skips and counts a business that is %s', async (_label, business, lot, lead) => {
    businessFindOne.mockReturnValue(lean({ _id: bizId(), domain: 'clinic1.example', ...business }));
    lotExists.mockResolvedValue(lot);
    leadExists.mockResolvedValue(lead);
    await run();
    expect(createPlatformAudit).not.toHaveBeenCalled();
    expect(addPlatformAuditJob).not.toHaveBeenCalled();
    expect(finishScan).toHaveBeenCalledWith(
      expect.anything(),
      { found: 1, eligible: 1, audited: 0, skipped: 1 },
      now,
    );
  });

  it('does not skip a business whose cooldown has ended', async () => {
    businessFindOne.mockReturnValue(
      lean({ _id: bizId(), contactHold: { cooldownUntil: new Date('2026-11-01') } }),
    );
    await run();
    expect(createPlatformAudit).toHaveBeenCalledTimes(1);
  });

  it('looks for the demo-seed tag on the business leads', async () => {
    const id = bizId();
    businessFindOne.mockReturnValue(lean({ _id: id }));
    await run();
    expect(leadExists).toHaveBeenCalledWith({ businessId: id, tags: 'demo-seed' });
    expect(lotExists).toHaveBeenCalledWith({ businessId: id, live: true });
  });

  it('finishes a scan that found nothing', async () => {
    runDiscovery.mockResolvedValue(result([], 0));
    await run();
    expect(finishScan).toHaveBeenCalledWith(
      expect.anything(),
      { found: 0, eligible: 0, audited: 0, skipped: 0 },
      now,
    );
  });

  it('does nothing for a scan that is not queued (a retried job after DONE)', async () => {
    startScan.mockResolvedValue(null);
    expect(await run()).toMatchObject({ success: false, skipped: true });
    expect(runDiscovery).not.toHaveBeenCalled();
    expect(createPlatformAudit).not.toHaveBeenCalled();
    expect(finishScan).not.toHaveBeenCalled();
  });

  it('takes a RUNNING scan back on any later start of the job, also one recovered after a stall (REV-237)', async () => {
    await run(job({ attemptsMade: 0, attemptsStarted: 2 }));
    expect(startScan).toHaveBeenCalledWith(SCAN_ID, expect.objectContaining({ retry: true }));
    await run(job({ attemptsMade: 1, attemptsStarted: 2 }));
    expect(startScan).toHaveBeenLastCalledWith(SCAN_ID, expect.objectContaining({ retry: true }));
    await run(job({ attemptsMade: 0, attemptsStarted: 1 }));
    expect(startScan).toHaveBeenLastCalledWith(SCAN_ID, expect.objectContaining({ retry: false }));
  });

  it('a failure with attempts left rethrows and leaves the scan RUNNING for the retry', async () => {
    runDiscovery.mockRejectedValue(new Error('Overpass timed out'));
    await expect(run(job({ attemptsMade: 0 }))).rejects.toThrow('Overpass timed out');
    expect(failScan).not.toHaveBeenCalled();
  });

  it('a failure on the last attempt fails the scan with a sanitized error', async () => {
    runDiscovery.mockRejectedValue(new Error('Overpass timed out\n    at stack line'));
    await expect(run(job({ attemptsMade: 1 }))).rejects.toThrow('Overpass timed out');
    expect(failScan).toHaveBeenCalledWith(expect.anything(), 'Overpass timed out', now);
  });

  it('a permanent discovery error fails the scan at once and is not retried', async () => {
    runDiscovery.mockRejectedValue(new Error('Location not found: Nowhereville'));
    const error = await run(job({ attemptsMade: 0 })).catch((e) => e);
    expect(error).toBeInstanceOf(UnrecoverableError);
    expect(failScan).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('Location not found'),
      now,
    );
  });
});
