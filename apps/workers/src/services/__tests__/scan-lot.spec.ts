import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Types } from 'mongoose';

// REV-237: the lot a scan makes from a completed platform audit. The database writes are doubles (the real ones are
// tested against MongoDB in packages/db); the decisions are checked here.
const createLot = vi.hoisted(() => vi.fn());
const transitionLot = vi.hoisted(() => vi.fn());
const incrementScanCounts = vi.hoisted(() => vi.fn());
vi.mock('@revamp/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@revamp/db')>()),
  createLot,
  transitionLot,
  incrementScanCounts,
}));
const auditFindById = vi.hoisted(() => vi.fn());
vi.mock('../../models/Audit.model.js', () => ({ Audit: { findById: auditFindById } }));
vi.mock('../../config/env.js', () => ({
  env: {},
  lotPriceSettings: {
    floorCents: 1000,
    capCents: 5000,
    stepCents: 100,
    currency: 'EUR',
    weights: { siteEra: 1, accessibility: 1, standards: 1, lcp: 1 },
  },
  scanSettings: {
    demandThreshold: 3,
    repeatDays: 7,
    maxBusinesses: 10,
    provider: 'osm',
    releaseHoursUtc: [9, 17],
    releaseMinLeadMinutes: 60,
  },
}));

const { createScanLot } = await import('../scan-lot.js');
const { LotError } = await import('@revamp/db');

const AUDIT_ID = new Types.ObjectId();
const BUSINESS_ID = new Types.ObjectId();
const SCAN_ID = new Types.ObjectId().toString();
const now = new Date('2026-12-01T08:30:00Z');
const lean = <T>(value: T) => ({ lean: () => Promise.resolve(value) });
const pricedAudit = (over: Record<string, unknown> = {}) => ({
  _id: AUDIT_ID,
  businessId: BUSINESS_ID,
  status: 'COMPLETED',
  webVitals: { lcp: 6000 },
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  auditFindById.mockReturnValue(lean(pricedAudit()));
  createLot.mockResolvedValue({ _id: new Types.ObjectId() });
  transitionLot.mockResolvedValue({ _id: 'lot' });
  incrementScanCounts.mockResolvedValue(undefined);
});

describe('createScanLot (REV-237)', () => {
  it('prices the audit, creates the lot and opens it at the next slot at least the lead time ahead', async () => {
    const outcome = await createScanLot(AUDIT_ID.toString(), SCAN_ID, now);

    expect(outcome).toBe('opened');
    expect(createLot).toHaveBeenCalledWith(
      expect.objectContaining({
        businessId: BUSINESS_ID,
        auditId: AUDIT_ID,
        price: expect.objectContaining({ currency: 'EUR', band: 'A', need: expect.any(Number) }),
      }),
    );
    // 08:30 + 60 minutes lead = 09:30, so the 17:00 slot
    expect(transitionLot).toHaveBeenCalledWith(expect.anything(), 'OPEN', {
      allowedFrom: ['DRAFT'],
      set: { releaseAt: new Date('2026-12-01T17:00:00.000Z') },
    });
    expect(incrementScanCounts).toHaveBeenCalledWith(SCAN_ID, { lots: 1 });
  });

  it('reads the clock when it is called without one: the slot is computed when the lot is made (REV-237)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-01T09:30:00Z'));
      await createScanLot(AUDIT_ID.toString(), SCAN_ID);
      // 09:30 + 60 minutes lead = 10:30, so the 17:00 slot
      expect(transitionLot).toHaveBeenCalledWith(expect.anything(), 'OPEN', {
        allowedFrom: ['DRAFT'],
        set: { releaseAt: new Date('2026-12-01T17:00:00.000Z') },
      });
      vi.setSystemTime(new Date('2026-12-01T16:30:00Z'));
      await createScanLot(AUDIT_ID.toString(), SCAN_ID);
      // 16:30 + 60 = 17:30, so the next day's 09:00
      expect(transitionLot).toHaveBeenLastCalledWith(expect.anything(), 'OPEN', {
        allowedFrom: ['DRAFT'],
        set: { releaseAt: new Date('2026-12-02T09:00:00.000Z') },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips an audit that measured no price signal and writes no lot', async () => {
    auditFindById.mockReturnValue(lean(pricedAudit({ webVitals: {} })));
    expect(await createScanLot(AUDIT_ID.toString(), SCAN_ID, now)).toBe('skipped');
    expect(createLot).not.toHaveBeenCalled();
    expect(incrementScanCounts).toHaveBeenCalledWith(SCAN_ID, { skipped: 1 });
  });

  it('skips a business the lot cannot be made for (opted out, held, live lot)', async () => {
    createLot.mockRejectedValue(new LotError('LOT_NOT_ELIGIBLE'));
    expect(await createScanLot(AUDIT_ID.toString(), SCAN_ID, now)).toBe('skipped');
    expect(transitionLot).not.toHaveBeenCalled();
    expect(incrementScanCounts).toHaveBeenCalledWith(SCAN_ID, { skipped: 1 });

    createLot.mockRejectedValue(new LotError('LOT_ALREADY_LIVE'));
    expect(await createScanLot(AUDIT_ID.toString(), SCAN_ID, now)).toBe('skipped');
  });

  it('lets any other error through', async () => {
    createLot.mockRejectedValue(new Error('connection lost'));
    await expect(createScanLot(AUDIT_ID.toString(), SCAN_ID, now)).rejects.toThrow(
      'connection lost',
    );
  });

  it('skips an audit that is missing, not completed or has no business', async () => {
    auditFindById.mockReturnValue(lean(null));
    expect(await createScanLot(AUDIT_ID.toString(), SCAN_ID, now)).toBe('skipped');
    auditFindById.mockReturnValue(lean(pricedAudit({ status: 'FAILED' })));
    expect(await createScanLot(AUDIT_ID.toString(), SCAN_ID, now)).toBe('skipped');
    auditFindById.mockReturnValue(lean(pricedAudit({ businessId: undefined })));
    expect(await createScanLot(AUDIT_ID.toString(), SCAN_ID, now)).toBe('skipped');
    expect(createLot).not.toHaveBeenCalled();
  });

  it('counts nothing as opened when the lot was taken out of DRAFT by someone else', async () => {
    transitionLot.mockResolvedValue(null);
    expect(await createScanLot(AUDIT_ID.toString(), SCAN_ID, now)).toBe('skipped');
    expect(incrementScanCounts).toHaveBeenCalledWith(SCAN_ID, { skipped: 1 });
  });
});
