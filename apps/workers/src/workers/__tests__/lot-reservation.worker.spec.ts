import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Types } from 'mongoose';
import { QUEUE_NAMES } from '@revamp/shared-types';
import { inboundPlacement } from '../../config/env.js';

// REV-234: the expiry of an unpaid reservation. The transactions are tested against a real MongoDB in packages/db; here
// the database calls and Stripe are doubles and the worker's decisions are checked.
const expireLotReservation = vi.hoisted(() => vi.fn());
const completeLotPurchase = vi.hoisted(() => vi.fn());
const markReservationInvalid = vi.hoisted(() => vi.fn());
const pendingRightRefundsToRequeue = vi.hoisted(() => vi.fn());
const createdRightRefundsToCheck = vi.hoisted(() => vi.fn());
const listRefundsToRetry = vi.hoisted(() => vi.fn());
const reconcileCreatedPartialRefund = vi.hoisted(() => vi.fn());
const findById = vi.hoisted(() => vi.fn());
const find = vi.hoisted(() => vi.fn());
const updateOne = vi.hoisted(() => vi.fn());
vi.mock('@revamp/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@revamp/db')>()),
  expireLotReservation,
  completeLotPurchase,
  markReservationInvalid,
  pendingRightRefundsToRequeue,
  createdRightRefundsToCheck,
  listRefundsToRetry,
}));
vi.mock('../../models/LotReservation.model.js', () => ({
  LotReservation: { findById, find, updateOne },
}));
const auditFindById = vi.hoisted(() => vi.fn());
const businessFindById = vi.hoisted(() => vi.fn());
const ledgerCount = vi.hoisted(() => vi.fn());
vi.mock('../../models/Audit.model.js', () => ({ Audit: { findById: auditFindById } }));
vi.mock('../../models/Business.model.js', () => ({ Business: { findById: businessFindById } }));
vi.mock('../../models/LedgerEntry.model.js', () => ({
  LedgerEntry: { countDocuments: ledgerCount },
}));
const verifyBusinessSite = vi.hoisted(() => vi.fn());
vi.mock('../../services/purchase-verification.js', () => ({ verifyBusinessSite }));
const refundPaymentIntent = vi.hoisted(() => vi.fn());
vi.mock('../../services/stripe-refund.js', () => ({ refundPaymentIntent }));
const addAiGenerationJob = vi.hoisted(() => vi.fn());
vi.mock('../../queues/ai.queue.js', () => ({ addAiGenerationJob }));
const cancelStripePaymentIntent = vi.hoisted(() => vi.fn());
vi.mock('../../services/stripe-cancel.js', () => ({ cancelStripePaymentIntent }));
const addLotReservationExpiryJob = vi.hoisted(() => vi.fn());
const addPurchaseVerificationJob = vi.hoisted(() => vi.fn());
const addPartialRefundJob = vi.hoisted(() => vi.fn());
const processPartialRefundJob = vi.hoisted(() => vi.fn());
const registerSweepJob = vi.hoisted(() => vi.fn());
vi.mock('../../queues/lot-reservation.queue.js', () => ({
  addLotReservationExpiryJob,
  addPurchaseVerificationJob,
  addPartialRefundJob,
  registerSweepJob,
  SWEEP_JOB_NAME: 'sweep',
  VERIFY_JOB_NAME: 'verify-purchase',
  PARTIAL_REFUND_JOB_NAME: 'partial-refund',
}));
vi.mock('../../services/stripe-partial-refund.js', () => ({
  processPartialRefundJob,
  reconcileCreatedPartialRefund,
}));
vi.mock('../../queues/connection.js', () => ({ redisConnection: {} }));

let capturedQueueName: string | null = null;
let capturedProcessor: ((job: unknown, token?: string) => Promise<unknown>) | null = null;
vi.mock('bullmq', () => ({
  UnrecoverableError: class UnrecoverableError extends Error {},
  DelayedError: class DelayedError extends Error {},
  Worker: vi.fn().mockImplementation(function (
    queueName: string,
    processor: (job: unknown, token?: string) => Promise<unknown>,
  ) {
    capturedQueueName = queueName;
    capturedProcessor = processor;
    return { on: vi.fn(), close: vi.fn() };
  }),
}));

const {
  createLotReservationWorker,
  processLotReservationJob,
  processPurchaseVerificationJob,
  warnWithoutStripeKey,
  sweepLotReservations,
  sweepPaidReservations,
  sweepStuckRefunds,
  sweepFailedRefunds,
  sweepPendingPartialRefunds,
  sweepCreatedPartialRefunds,
} = await import('../lot-reservation.worker.js');

const TENANT = '5eed00000000000000000001';
const ID = '64f8a1234567890123456789';
const now = new Date('2026-11-01T00:20:00Z');
const reservation = (over: Record<string, unknown> = {}) => ({
  _id: new Types.ObjectId(ID),
  tenantId: new Types.ObjectId(TENANT),
  status: 'PENDING',
  expiresAt: new Date('2026-11-01T00:10:00Z'),
  paymentIntentId: 'pi_1',
  ...over,
});
const lean = <T>(value: T) => ({
  lean: () => Promise.resolve(value),
  exec: () => Promise.resolve(value),
  then: (r: (v: T) => unknown) => Promise.resolve(value).then(r),
});

beforeEach(() => {
  vi.clearAllMocks();
  pendingRightRefundsToRequeue.mockResolvedValue([]);
  createdRightRefundsToCheck.mockResolvedValue([]);
  listRefundsToRetry.mockResolvedValue([]);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  findById.mockReturnValue(lean(reservation()));
  expireLotReservation.mockResolvedValue({
    ended: true,
    paymentIntentId: 'pi_1',
    status: 'EXPIRED',
  });
  cancelStripePaymentIntent.mockResolvedValue('canceled');
  addLotReservationExpiryJob.mockResolvedValue({});
  addPurchaseVerificationJob.mockResolvedValue(true);
  updateOne.mockResolvedValue({});
  refundPaymentIntent.mockResolvedValue('refunded');
  addAiGenerationJob.mockResolvedValue({});
  registerSweepJob.mockResolvedValue(undefined);
});

describe('processLotReservationJob (REV-234)', () => {
  const run = (
    data: Record<string, unknown> = { reservationId: ID, tenantId: TENANT },
    deps: Record<string, unknown> = {},
  ) =>
    processLotReservationJob(data as never, { now: () => now, requeue: vi.fn(), ...deps } as never);

  it('expires the reservation, reopens the lot and cancels the PaymentIntent', async () => {
    expect(await run()).toEqual({ outcome: 'expired' });
    expect(expireLotReservation).toHaveBeenCalledWith(ID, { now, inbound: inboundPlacement });
    expect(cancelStripePaymentIntent).toHaveBeenCalledWith('pi_1');
  });

  it('writes and cancels nothing when the reservation was already paid, expired or canceled (a repeated or late job)', async () => {
    for (const status of ['SUCCEEDED', 'EXPIRED', 'CANCELED', 'REFUNDING']) {
      expireLotReservation.mockResolvedValueOnce({
        ended: false,
        status,
        paymentIntentId: 'pi_1',
        expiresAt: new Date('2026-11-01T00:10:00Z'),
      });
      findById.mockReturnValueOnce(lean(reservation({ status })));
      expect(await run()).toEqual({ outcome: 'noop' });
    }
    expect(cancelStripePaymentIntent).not.toHaveBeenCalled();
    expect(addLotReservationExpiryJob).not.toHaveBeenCalled();
  });

  it('does nothing for a reservation that does not exist', async () => {
    findById.mockReturnValueOnce(lean(null));
    expect(await run()).toEqual({ outcome: 'missing' });
    expect(expireLotReservation).not.toHaveBeenCalled();
  });

  it.each([[{ reservationId: ID }], [{ reservationId: ID, tenantId: 'nope' }]])(
    'refuses %j as unrecoverable and reads nothing',
    async (data) => {
      await expect(run(data)).rejects.toThrow(/tenantId/);
      expect(findById).not.toHaveBeenCalled();
      expect(expireLotReservation).not.toHaveBeenCalled();
    },
  );

  it("refuses a job whose studio is not the reservation's and writes nothing", async () => {
    await expect(run({ reservationId: ID, tenantId: '5eed00000000000000000002' })).rejects.toThrow(
      /another studio/,
    );
    expect(expireLotReservation).not.toHaveBeenCalled();
    expect(cancelStripePaymentIntent).not.toHaveBeenCalled();
  });

  it('asks to be run again with the remaining delay when the reservation is not due yet (clock skew)', async () => {
    const requeue = vi.fn().mockResolvedValue(undefined);
    expireLotReservation.mockResolvedValueOnce({
      ended: false,
      status: 'PENDING',
      expiresAt: new Date('2026-11-01T00:20:30Z'),
    });
    expect(await run(undefined, { requeue })).toEqual({ outcome: 'requeued' });
    expect(requeue).toHaveBeenCalledWith(30_000);
    expect(cancelStripePaymentIntent).not.toHaveBeenCalled();
  });

  it('leaves a PaymentIntent that was paid in the meantime to the webhook, which refunds it', async () => {
    cancelStripePaymentIntent.mockResolvedValueOnce('already_succeeded');
    expect(await run()).toEqual({ outcome: 'expired' });
  });

  it('expires without canceling when Stripe is not configured, and says so', async () => {
    cancelStripePaymentIntent.mockResolvedValueOnce('not_configured');
    expect(await run()).toEqual({ outcome: 'expired' });
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('not canceled'));
  });

  it('keeps the expiry when Stripe fails: logs it and does not retry the job (a late payment is refunded)', async () => {
    cancelStripePaymentIntent.mockRejectedValueOnce(new Error('stripe down'));
    expect(await run()).toEqual({ outcome: 'expired' });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('stripe down'));
  });

  it('cancels nothing for a reservation that never got a PaymentIntent', async () => {
    expireLotReservation.mockResolvedValueOnce({ ended: true, status: 'EXPIRED' });
    expect(await run()).toEqual({ outcome: 'expired' });
    expect(cancelStripePaymentIntent).not.toHaveBeenCalled();
  });
});

describe('the placement of an owner consent (REV-257)', () => {
  it('the expiry job and the sweep pass inboundPlacement to expireLotReservation', async () => {
    await processLotReservationJob(
      { reservationId: ID, tenantId: TENANT } as never,
      { now: () => now, requeue: vi.fn() } as never,
    );
    expect(expireLotReservation.mock.calls[0]![1].inbound).toBe(inboundPlacement);
    expireLotReservation.mockClear();
    const overdue = reservation({ _id: new Types.ObjectId('64f8a1234567890123456701') });
    find.mockReturnValue(lean([overdue]));
    findById.mockReturnValue(lean(overdue));
    await sweepLotReservations(now);
    expect(expireLotReservation.mock.calls[0]![1].inbound).toBe(inboundPlacement);
  });
});

describe('createLotReservationWorker (REV-234)', () => {
  it('listens on the lot reservation queue and runs the job', async () => {
    createLotReservationWorker();
    expect(registerSweepJob).toHaveBeenCalledTimes(1);
    expect(capturedQueueName).toBe(QUEUE_NAMES.LOT_RESERVATION);
    const result = await capturedProcessor!({ data: { reservationId: ID, tenantId: TENANT } });
    expect(result).toEqual({ outcome: 'expired' });
  });
});

describe('the repeating sweep (REV-234)', () => {
  it('runs the sweep for a job named sweep, which carries no tenant, and reads no reservation by id', async () => {
    createLotReservationWorker();
    find.mockReturnValue(lean([]));
    const result = await capturedProcessor!({ name: 'sweep', data: {} });
    expect(result).toEqual({
      outcome: 'swept',
      expired: 0,
      requeued: 0,
      reverified: 0,
      refundsRetried: 0,
      refundsReattempted: 0,
      partialRefundsQueued: 0,
      partialRefundsChecked: 0,
    });
    expect(find).toHaveBeenCalledWith({ status: 'PENDING' });
    expect(findById).not.toHaveBeenCalled();
  });

  it('still processes an expiry job by name', async () => {
    createLotReservationWorker();
    expect(
      await capturedProcessor!({
        name: 'expire-reservation',
        data: { reservationId: ID, tenantId: TENANT },
      }),
    ).toEqual({ outcome: 'expired' });
  });

  it('expires an overdue PENDING reservation on the next sweep even when its own expiry job failed', async () => {
    const overdue = reservation();
    find.mockReturnValue(lean([overdue]));
    expect(await sweepLotReservations(now)).toEqual({ expired: 1, requeued: 0 });
    expect(expireLotReservation).toHaveBeenCalledWith(String(overdue._id), {
      now,
      inbound: inboundPlacement,
    });
  });

  it('asks only for PENDING reservations: SUCCEEDED, EXPIRED and CANCELED are never read, and a not-due one is only re-queued', async () => {
    const later = reservation({ expiresAt: new Date('2026-11-01T00:25:00Z') });
    find.mockReturnValue(lean([later]));
    await sweepLotReservations(now);
    expect(find).toHaveBeenCalledWith({ status: 'PENDING' });
    expect(expireLotReservation).not.toHaveBeenCalled();
    expect(addLotReservationExpiryJob).toHaveBeenCalledTimes(1);
  });
});

describe('sweepLotReservations (REV-234)', () => {
  it('expires the overdue PENDING reservations and re-queues the expiry of the rest', async () => {
    const overdue = reservation({ _id: new Types.ObjectId('64f8a1234567890123456701') });
    const later = reservation({
      _id: new Types.ObjectId('64f8a1234567890123456702'),
      expiresAt: new Date('2026-11-01T00:25:00Z'),
    });
    find.mockReturnValue(lean([overdue, later]));
    findById.mockImplementation((id: unknown) =>
      lean(String(id) === String(overdue._id) ? overdue : later),
    );
    expireLotReservation.mockImplementation(async (id: string) =>
      id === String(overdue._id)
        ? { ended: true, paymentIntentId: 'pi_1', status: 'EXPIRED' }
        : { ended: false, status: 'PENDING', expiresAt: later.expiresAt },
    );
    const result = await sweepLotReservations(now);
    expect(find).toHaveBeenCalledWith({ status: 'PENDING' });
    expect(result).toEqual({ expired: 1, requeued: 1 });
    expect(expireLotReservation).toHaveBeenCalledTimes(1);
    expect(expireLotReservation).toHaveBeenCalledWith(String(overdue._id), {
      now,
      inbound: inboundPlacement,
    });
    expect(addLotReservationExpiryJob).toHaveBeenCalledTimes(1);
    expect(addLotReservationExpiryJob).toHaveBeenCalledWith(
      { reservationId: String(later._id), tenantId: TENANT },
      5 * 60_000,
    );
    expect(cancelStripePaymentIntent).toHaveBeenCalledTimes(1);
  });

  it('reports zeros when nothing is pending and survives a failing reservation', async () => {
    find.mockReturnValue(lean([]));
    expect(await sweepLotReservations(now)).toEqual({ expired: 0, requeued: 0 });
    find.mockReturnValue(lean([reservation()]));
    expireLotReservation.mockRejectedValueOnce(new Error('boom'));
    expect(await sweepLotReservations(now)).toEqual({ expired: 0, requeued: 0 });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('boom'));
  });
});

// ----- REV-235: the site re-check before the grant ---------------------------------------------------------------------

const paid = (over: Record<string, unknown> = {}) =>
  reservation({
    status: 'PAID',
    auditId: new Types.ObjectId('64f8a1234567890123456711'),
    businessId: new Types.ObjectId('64f8a1234567890123456722'),
    paidAt: new Date('2026-11-01T00:05:00Z'),
    ...over,
  });
const leanSelect = <T>(value: T) => ({
  select: () => ({ lean: () => Promise.resolve(value) }),
  lean: () => Promise.resolve(value),
});
const granted = (status = 'AUDITED') => ({
  outcome: 'granted',
  reservation: {
    _id: new Types.ObjectId(ID),
    tenantId: new Types.ObjectId(TENANT),
    auditId: new Types.ObjectId('64f8a1234567890123456711'),
  },
  lead: { _id: new Types.ObjectId('64f8a1234567890123456733'), status },
  right: {},
});

describe('processPurchaseVerificationJob (REV-235)', () => {
  const run = (
    over: Record<string, unknown> = {},
    data: Record<string, unknown> = { reservationId: ID, tenantId: TENANT },
  ) =>
    processPurchaseVerificationJob(
      data as never,
      { now: () => now, isLastAttempt: false, ...over } as never,
    );

  beforeEach(() => {
    findById.mockReturnValue(lean(paid()));
    auditFindById.mockReturnValue(
      leanSelect({ siteEra: { score: 4, signs: ['table_layout', 'no_viewport'] } }),
    );
    businessFindById.mockReturnValue(
      leanSelect({ originalUrl: 'https://biz.example', domain: 'biz.example' }),
    );
    verifyBusinessSite.mockResolvedValue({ valid: true });
    completeLotPurchase.mockResolvedValue(granted());
    markReservationInvalid.mockResolvedValue({
      moved: true,
      reservation: paid({ status: 'REFUNDING' }),
    });
  });

  it('grants a valid business, queues the MVP generation for an AUDITED lead and records mvpQueued', async () => {
    expect(await run()).toEqual({ outcome: 'granted' });
    expect(verifyBusinessSite).toHaveBeenCalledWith({
      url: 'https://biz.example',
      businessDomain: 'biz.example',
      auditSiteEra: { signs: ['table_layout', 'no_viewport'] },
      now,
    });
    expect(completeLotPurchase).toHaveBeenCalledWith(
      expect.objectContaining({ reservationId: ID, inbound: inboundPlacement }),
    );
    expect(addAiGenerationJob).toHaveBeenCalledWith({
      leadId: '64f8a1234567890123456733',
      tenantId: TENANT,
      auditId: '64f8a1234567890123456711',
    });
    expect(updateOne).toHaveBeenCalledWith(
      { _id: expect.anything(), tenantId: expect.anything() },
      { $set: { mvpQueued: true } },
    );
    expect(markReservationInvalid).not.toHaveBeenCalled();
    expect(refundPaymentIntent).not.toHaveBeenCalled();
  });

  it('queues no MVP generation for a lead the generator would ignore', async () => {
    completeLotPurchase.mockResolvedValueOnce(granted('REJECTED'));
    await run();
    expect(addAiGenerationJob).not.toHaveBeenCalled();
    expect(updateOne).toHaveBeenCalledWith(expect.anything(), { $set: { mvpQueued: false } });
  });

  it('keeps the grant when the MVP enqueue fails and records mvpQueued false', async () => {
    addAiGenerationJob.mockRejectedValueOnce(new Error('redis down'));
    expect(await run()).toEqual({ outcome: 'granted' });
    expect(updateOne).toHaveBeenCalledWith(expect.anything(), { $set: { mvpQueued: false } });
  });

  it('REV-257: an inbound purchase whose lead returned from UNSUBSCRIBED (now AUDITED) queues the MVP generation', async () => {
    const bought = granted('AUDITED');
    completeLotPurchase.mockResolvedValueOnce({
      ...bought,
      lead: { ...bought.lead, ownerRequestId: new Types.ObjectId() },
    });
    expect(await run()).toEqual({ outcome: 'granted' });
    expect(addAiGenerationJob).toHaveBeenCalledTimes(1);
  });

  it('REV-257: the check passes the inbound placement to completeLotPurchase and to markReservationInvalid', async () => {
    await run();
    expect(completeLotPurchase.mock.calls[0]![0].inbound).toBe(inboundPlacement);
    verifyBusinessSite.mockResolvedValueOnce({ valid: false, reason: 'closed' });
    await run();
    expect(markReservationInvalid.mock.calls[0]![0].inbound).toBe(inboundPlacement);
  });

  it('refunds when the grant itself answers refund (lot withdrawn during the check)', async () => {
    completeLotPurchase.mockResolvedValueOnce({
      outcome: 'refund',
      reservation: paid({ status: 'REFUNDING' }),
      reason: 'opted_out',
    });
    expect(await run()).toEqual({ outcome: 'invalid' });
    expect(refundPaymentIntent).toHaveBeenCalledWith('pi_1', ID);
  });

  it.each([['closed'], ['blocked'], ['redesigned']])(
    'marks a %s business invalid and refunds exactly once',
    async (reason) => {
      verifyBusinessSite.mockResolvedValueOnce({ valid: false, reason });
      expect(await run()).toEqual({ outcome: 'invalid' });
      expect(markReservationInvalid).toHaveBeenCalledWith({
        reservationId: ID,
        reason,
        now,
        inbound: inboundPlacement,
      });
      expect(refundPaymentIntent).toHaveBeenCalledTimes(1);
      expect(refundPaymentIntent).toHaveBeenCalledWith('pi_1', ID);
      expect(completeLotPurchase).not.toHaveBeenCalled();
      expect(addAiGenerationJob).not.toHaveBeenCalled();
    },
  );

  it('retries a transient failure (throws) before the last attempt and writes nothing', async () => {
    verifyBusinessSite.mockResolvedValueOnce({ retry: true, failure: 'unreachable' });
    await expect(run()).rejects.toThrow(/unreachable/);
    expect(markReservationInvalid).not.toHaveBeenCalled();
    expect(completeLotPurchase).not.toHaveBeenCalled();
    expect(refundPaymentIntent).not.toHaveBeenCalled();
  });

  it('grants when the first attempt was unreachable and the second fetches a valid page: no refund, no BUSINESS_INVALID', async () => {
    verifyBusinessSite
      .mockResolvedValueOnce({ retry: true, failure: 'timeout' })
      .mockResolvedValueOnce({ valid: true });
    await expect(run()).rejects.toThrow();
    expect(await run({ isLastAttempt: false })).toEqual({ outcome: 'granted' });
    expect(markReservationInvalid).not.toHaveBeenCalled();
    expect(refundPaymentIntent).not.toHaveBeenCalled();
  });

  it('treats a transient failure on the last attempt as unreachable and refunds once', async () => {
    verifyBusinessSite.mockResolvedValueOnce({ retry: true, failure: 'http_error' });
    expect(await run({ isLastAttempt: true })).toEqual({ outcome: 'invalid' });
    expect(markReservationInvalid).toHaveBeenCalledWith({
      reservationId: ID,
      reason: 'unreachable',
      now,
      inbound: inboundPlacement,
    });
    expect(refundPaymentIntent).toHaveBeenCalledTimes(1);
  });

  it('on an unexpected error before the last attempt rethrows and writes nothing', async () => {
    auditFindById.mockImplementationOnce(() => {
      throw new Error('mongo down');
    });
    await expect(run()).rejects.toThrow('mongo down');
    expect(markReservationInvalid).not.toHaveBeenCalled();
    expect(refundPaymentIntent).not.toHaveBeenCalled();
  });

  it('on an unexpected error on the last attempt refunds as verification_failed (no invalid reason): money is never kept without a right', async () => {
    auditFindById.mockImplementationOnce(() => {
      throw new Error('mongo down');
    });
    expect(await run({ isLastAttempt: true })).toEqual({ outcome: 'invalid' });
    expect(markReservationInvalid).toHaveBeenCalledWith({
      reservationId: ID,
      now,
      inbound: inboundPlacement,
    });
    expect(refundPaymentIntent).toHaveBeenCalledTimes(1);
  });

  it('on a grant error on the last attempt also refunds as verification_failed', async () => {
    completeLotPurchase.mockRejectedValueOnce(new Error('transaction failed'));
    expect(await run({ isLastAttempt: true })).toEqual({ outcome: 'invalid' });
    expect(markReservationInvalid).toHaveBeenCalledWith({
      reservationId: ID,
      now,
      inbound: inboundPlacement,
    });
  });

  it('logs and leaves the refund to the sweep when Stripe fails (the reservation is already REFUNDING)', async () => {
    verifyBusinessSite.mockResolvedValueOnce({ valid: false, reason: 'closed' });
    refundPaymentIntent.mockRejectedValueOnce(new Error('stripe down'));
    expect(await run()).toEqual({ outcome: 'invalid' });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('stripe down'));
  });

  it('changes nothing when the job runs again after the verdict: not PAID, so no check, no write, no second refund', async () => {
    for (const status of ['SUCCEEDED', 'REFUNDING', 'REFUNDED', 'PENDING', 'EXPIRED']) {
      findById.mockReturnValueOnce(lean(paid({ status })));
      expect(await run()).toEqual({ outcome: 'noop' });
    }
    expect(verifyBusinessSite).not.toHaveBeenCalled();
    expect(markReservationInvalid).not.toHaveBeenCalled();
    expect(refundPaymentIntent).not.toHaveBeenCalled();
  });

  it('does nothing for a reservation that does not exist', async () => {
    findById.mockReturnValueOnce(lean(null));
    expect(await run()).toEqual({ outcome: 'missing' });
  });

  it('refuses a job for another studio before any write', async () => {
    await expect(
      run({}, { reservationId: ID, tenantId: '5eed00000000000000000002' }),
    ).rejects.toThrow(/another studio/);
    expect(verifyBusinessSite).not.toHaveBeenCalled();
    expect(markReservationInvalid).not.toHaveBeenCalled();
    expect(refundPaymentIntent).not.toHaveBeenCalled();
  });

  it('refuses a job without a valid tenantId', async () => {
    await expect(run({}, { reservationId: ID })).rejects.toThrow(/tenantId/);
    expect(findById).not.toHaveBeenCalled();
  });

  it('passes no audit era when the audit has no site era (never redesigned)', async () => {
    auditFindById.mockReturnValueOnce(leanSelect({}));
    await run();
    expect(verifyBusinessSite).toHaveBeenCalledWith({
      url: 'https://biz.example',
      businessDomain: 'biz.example',
      auditSiteEra: undefined,
      now,
    });
  });

  it('does not refund a reservation the verdict did not move (the grant won the race)', async () => {
    verifyBusinessSite.mockResolvedValueOnce({ valid: false, reason: 'closed' });
    markReservationInvalid.mockResolvedValueOnce({
      moved: false,
      reservation: paid({ status: 'SUCCEEDED' }),
    });
    expect(await run()).toEqual({ outcome: 'noop' });
    expect(refundPaymentIntent).not.toHaveBeenCalled();
  });

  it('is dispatched by job name with the attempt number', async () => {
    createLotReservationWorker();
    verifyBusinessSite.mockResolvedValueOnce({ retry: true, failure: 'timeout' });
    const job = {
      name: 'verify-purchase',
      data: { reservationId: ID, tenantId: TENANT },
      attemptsMade: 3,
      opts: { attempts: 4 },
    };
    expect(await capturedProcessor!(job)).toEqual({ outcome: 'invalid' });
    expect(markReservationInvalid).toHaveBeenCalledWith({
      reservationId: ID,
      reason: 'unreachable',
      now: expect.any(Date),
      inbound: inboundPlacement,
    });
    verifyBusinessSite.mockResolvedValueOnce({ retry: true, failure: 'timeout' });
    await expect(capturedProcessor!({ ...job, attemptsMade: 0 })).rejects.toThrow();
  });
});

describe('sweepPaidReservations (REV-235)', () => {
  it('queues the check again for a PAID reservation older than two minutes whose job is gone', async () => {
    const stuck = paid({ paidAt: new Date('2026-11-01T00:10:00Z') });
    find.mockReturnValue(lean([stuck]));
    expect(await sweepPaidReservations(now)).toEqual({ reverified: 1 });
    expect(find).toHaveBeenCalledWith({
      status: 'PAID',
      paidAt: { $lte: new Date('2026-11-01T00:18:00Z') },
    });
    expect(addPurchaseVerificationJob).toHaveBeenCalledWith({
      reservationId: ID,
      tenantId: TENANT,
    });
  });

  it('counts only the reservations for which a job was actually added, not those whose job is still live', async () => {
    find.mockReturnValue(
      lean([
        paid({ _id: new Types.ObjectId('64f8a1234567890123456801') }),
        paid({ _id: new Types.ObjectId('64f8a1234567890123456802') }),
      ]),
    );
    addPurchaseVerificationJob.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await sweepPaidReservations(now)).toEqual({ reverified: 1 });
    expect(addPurchaseVerificationJob).toHaveBeenCalledTimes(2);
  });

  it('does nothing when no PAID reservation is stuck and survives a failing add', async () => {
    find.mockReturnValue(lean([]));
    expect(await sweepPaidReservations(now)).toEqual({ reverified: 0 });
    find.mockReturnValue(lean([paid()]));
    addPurchaseVerificationJob.mockRejectedValueOnce(new Error('redis'));
    expect(await sweepPaidReservations(now)).toEqual({ reverified: 0 });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('redis'));
  });
});

describe('sweepStuckRefunds (REV-235)', () => {
  const refunding = (over: Record<string, unknown> = {}) =>
    paid({ status: 'REFUNDING', updatedAt: new Date('2026-11-01T00:10:00Z'), ...over });

  it('refunds a REFUNDING reservation older than two minutes whose ledger has no REFUND_CREATED', async () => {
    find.mockReturnValue(lean([refunding()]));
    ledgerCount.mockResolvedValue(0);
    expect(await sweepStuckRefunds(now)).toEqual({ refundsRetried: 1 });
    expect(find).toHaveBeenCalledWith({
      status: 'REFUNDING',
      updatedAt: { $lte: new Date('2026-11-01T00:18:00Z') },
      paymentIntentId: { $exists: true },
    });
    expect(ledgerCount).toHaveBeenCalledWith({
      reservationId: expect.anything(),
      type: 'REFUND_CREATED',
    });
    expect(refundPaymentIntent).toHaveBeenCalledWith('pi_1', ID);
  });

  it('leaves a reservation whose refund was already created to the refund.updated webhook', async () => {
    find.mockReturnValue(lean([refunding()]));
    ledgerCount.mockResolvedValue(1);
    expect(await sweepStuckRefunds(now)).toEqual({ refundsRetried: 0 });
    expect(refundPaymentIntent).not.toHaveBeenCalled();
  });

  it('logs a failing refund and goes on', async () => {
    find.mockReturnValue(lean([refunding()]));
    ledgerCount.mockResolvedValue(0);
    refundPaymentIntent.mockRejectedValueOnce(new Error('stripe down'));
    expect(await sweepStuckRefunds(now)).toEqual({ refundsRetried: 0 });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('stripe down'));
  });

  it('counts a reservation as retried only when the workers could call Stripe', async () => {
    find.mockReturnValue(lean([refunding()]));
    ledgerCount.mockResolvedValue(0);
    refundPaymentIntent.mockResolvedValueOnce('not_configured');
    expect(await sweepStuckRefunds(now)).toEqual({ refundsRetried: 0 });
  });
});

describe('sweepFailedRefunds (REV-241)', () => {
  const due = (attempt: number, id = ID) => ({
    reservationId: id,
    paymentIntentId: 'pi_1',
    attempt,
  });

  it('retries each due reservation with its attempt number and counts the calls that reached Stripe', async () => {
    listRefundsToRetry.mockResolvedValueOnce([due(1), due(2, '64f8a1234567890123456700')]);
    expect(await sweepFailedRefunds(now)).toEqual({ refundsReattempted: 2 });
    expect(listRefundsToRetry).toHaveBeenCalledWith(now);
    expect(refundPaymentIntent).toHaveBeenNthCalledWith(1, 'pi_1', ID, { attempt: 1 });
    expect(refundPaymentIntent).toHaveBeenNthCalledWith(2, 'pi_1', '64f8a1234567890123456700', {
      attempt: 2,
    });
  });

  it('retries nothing when no refund is due (one under an hour, pending or exhausted is not listed)', async () => {
    expect(await sweepFailedRefunds(now)).toEqual({ refundsReattempted: 0 });
    expect(refundPaymentIntent).not.toHaveBeenCalled();
  });

  it('does not count a reservation the workers could not call Stripe for', async () => {
    listRefundsToRetry.mockResolvedValueOnce([due(1)]);
    refundPaymentIntent.mockResolvedValueOnce('not_configured');
    expect(await sweepFailedRefunds(now)).toEqual({ refundsReattempted: 0 });
  });

  it('logs the exhausted refund once, when the third retry is refused', async () => {
    listRefundsToRetry.mockResolvedValueOnce([due(3)]);
    refundPaymentIntent.mockResolvedValueOnce('failed');
    expect(await sweepFailedRefunds(now)).toEqual({ refundsReattempted: 1 });
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(
      `[Purchase] refund of reservation ${ID} exhausted after 3 retries`,
    );
  });

  it('does not log exhaustion for a refused first or second retry', async () => {
    listRefundsToRetry.mockResolvedValueOnce([due(1), due(2, '64f8a1234567890123456700')]);
    refundPaymentIntent.mockResolvedValue('failed');
    await sweepFailedRefunds(now);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('logs a failing retry (a transient Stripe error) and goes on with the next one', async () => {
    listRefundsToRetry.mockResolvedValueOnce([due(1), due(1, '64f8a1234567890123456700')]);
    refundPaymentIntent.mockRejectedValueOnce(new Error('stripe 503'));
    expect(await sweepFailedRefunds(now)).toEqual({ refundsReattempted: 1 });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('stripe 503'));
  });

  it('two sweeps at once ask Stripe for the same attempt, so the same idempotency key', async () => {
    listRefundsToRetry.mockResolvedValue([due(2)]);
    await Promise.all([sweepFailedRefunds(now), sweepFailedRefunds(now)]);
    expect(refundPaymentIntent.mock.calls.map((c) => c[2])).toEqual([
      { attempt: 2 },
      { attempt: 2 },
    ]);
  });

  it('the sweep job runs it, reports the count and a failing one does not skip the other sweeps', async () => {
    createLotReservationWorker();
    find.mockReturnValue(lean([]));
    listRefundsToRetry.mockResolvedValueOnce([due(1)]);
    expect(await capturedProcessor!({ name: 'sweep', data: {} })).toMatchObject({
      outcome: 'swept',
      refundsReattempted: 1,
    });
    listRefundsToRetry.mockRejectedValueOnce(new Error('retry sweep broke'));
    expect(await capturedProcessor!({ name: 'sweep', data: {} })).toMatchObject({
      outcome: 'swept',
      refundsReattempted: 0,
    });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('retry sweep broke'));
    expect(createdRightRefundsToCheck).toHaveBeenCalled();
  });
});

describe('the sweep job runs every sweep even when one throws (REV-235)', () => {
  it('still runs the PAID and REFUNDING sweeps when the expiry sweep fails, and reports zeros for the failed one', async () => {
    createLotReservationWorker();
    find.mockImplementation((q: { status: string }) => {
      if (q.status === 'PENDING') throw new Error('pending sweep broke');
      return lean([]);
    });
    const result = await capturedProcessor!({ name: 'sweep', data: {} });
    expect(result).toEqual({
      outcome: 'swept',
      expired: 0,
      requeued: 0,
      reverified: 0,
      refundsRetried: 0,
      refundsReattempted: 0,
      partialRefundsQueued: 0,
      partialRefundsChecked: 0,
    });
    expect(find).toHaveBeenCalledWith(expect.objectContaining({ status: 'PAID' }));
    expect(find).toHaveBeenCalledWith(expect.objectContaining({ status: 'REFUNDING' }));
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('pending sweep broke'));
  });

  it('keeps the counts of the sweeps that worked when a later one fails', async () => {
    createLotReservationWorker();
    find.mockImplementation((q: { status: string }) => {
      if (q.status === 'PAID') return lean([paid({ paidAt: new Date('2026-11-01T00:00:00Z') })]);
      if (q.status === 'REFUNDING') throw new Error('refund sweep broke');
      return lean([]);
    });
    expect(await capturedProcessor!({ name: 'sweep', data: {} })).toEqual({
      outcome: 'swept',
      expired: 0,
      requeued: 0,
      reverified: 1,
      refundsRetried: 0,
      refundsReattempted: 0,
      partialRefundsQueued: 0,
      partialRefundsChecked: 0,
    });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('refund sweep broke'));
  });
});

describe('partial refunds (REV-258)', () => {
  const row = (id: string) => ({
    _id: new Types.ObjectId(id),
    tenantId: new Types.ObjectId(TENANT),
  });

  it('the worker runs a partial-refund job by its name', async () => {
    createLotReservationWorker();
    processPartialRefundJob.mockResolvedValueOnce({ outcome: 'created' });
    const data = { tenantId: TENANT, rightRefundId: ID };
    expect(await capturedProcessor!({ name: 'partial-refund', data })).toEqual({
      outcome: 'created',
    });
    expect(processPartialRefundJob).toHaveBeenCalledWith(data);
    expect(findById).not.toHaveBeenCalled();
  });

  it('the sweep queues every PENDING row older than two minutes and counts them; a live job is not doubled', async () => {
    pendingRightRefundsToRequeue.mockResolvedValueOnce([
      row('64f8a1234567890123456701'),
      row('64f8a1234567890123456702'),
    ]);
    addPartialRefundJob.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await sweepPendingPartialRefunds(now)).toEqual({ partialRefundsQueued: 1 });
    expect(pendingRightRefundsToRequeue).toHaveBeenCalledWith(new Date(now.getTime() - 2 * 60_000));
    expect(addPartialRefundJob).toHaveBeenCalledWith({
      tenantId: TENANT,
      rightRefundId: '64f8a1234567890123456701',
    });
    expect(addPartialRefundJob).toHaveBeenCalledTimes(2);
  });

  it('one row that cannot be queued is logged and does not stop the others', async () => {
    pendingRightRefundsToRequeue.mockResolvedValueOnce([
      row('64f8a1234567890123456701'),
      row('64f8a1234567890123456702'),
    ]);
    addPartialRefundJob.mockRejectedValueOnce(new Error('redis down')).mockResolvedValueOnce(true);
    expect(await sweepPendingPartialRefunds(now)).toEqual({ partialRefundsQueued: 1 });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('64f8a1234567890123456701'));
  });

  it('the sweep job reports the count, and a failing partial sweep does not stop the other sweeps', async () => {
    createLotReservationWorker();
    find.mockReturnValue(lean([]));
    pendingRightRefundsToRequeue.mockResolvedValueOnce([row('64f8a1234567890123456701')]);
    addPartialRefundJob.mockResolvedValueOnce(true);
    expect(await capturedProcessor!({ name: 'sweep', data: {} })).toMatchObject({
      outcome: 'swept',
      partialRefundsQueued: 1,
    });

    pendingRightRefundsToRequeue.mockRejectedValueOnce(new Error('partial sweep broke'));
    expect(await capturedProcessor!({ name: 'sweep', data: {} })).toEqual({
      outcome: 'swept',
      expired: 0,
      requeued: 0,
      reverified: 0,
      refundsRetried: 0,
      refundsReattempted: 0,
      partialRefundsQueued: 0,
      partialRefundsChecked: 0,
    });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('partial sweep broke'));
    expect(find).toHaveBeenCalledWith(expect.objectContaining({ status: 'REFUNDING' }));
  });

  it('sweep (d) checks every CREATED row older than an hour with Stripe and counts the settled ones (item 4)', async () => {
    createdRightRefundsToCheck.mockResolvedValueOnce([
      row('64f8a1234567890123456701'),
      row('64f8a1234567890123456702'),
    ]);
    reconcileCreatedPartialRefund
      .mockResolvedValueOnce('succeeded')
      .mockResolvedValueOnce('pending');
    expect(await sweepCreatedPartialRefunds(now)).toEqual({ partialRefundsChecked: 1 });
    expect(createdRightRefundsToCheck).toHaveBeenCalledWith(new Date(now.getTime() - 60 * 60_000));
    expect(reconcileCreatedPartialRefund).toHaveBeenCalledTimes(2);
  });

  it('a row Stripe cannot be asked about is logged and does not stop the others', async () => {
    createdRightRefundsToCheck.mockResolvedValueOnce([
      row('64f8a1234567890123456701'),
      row('64f8a1234567890123456702'),
    ]);
    reconcileCreatedPartialRefund
      .mockRejectedValueOnce(new Error('stripe down'))
      .mockResolvedValueOnce('failed');
    expect(await sweepCreatedPartialRefunds(now)).toEqual({ partialRefundsChecked: 1 });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('64f8a1234567890123456701'));
  });

  it('the startup warning names partial refunds', () => {
    warnWithoutStripeKey(undefined);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('partial refunds'));
  });
});

describe('warnWithoutStripeKey (REV-235)', () => {
  const MESSAGE =
    '[Purchase] STRIPE_SECRET_KEY is not set in the workers: invalid businesses cannot be refunded, partial refunds cannot be made and PaymentIntents cannot be canceled';
  it('logs once when the key is absent', () => {
    warnWithoutStripeKey(undefined);
    warnWithoutStripeKey('');
    expect(console.error).toHaveBeenCalledTimes(2);
    expect(console.error).toHaveBeenCalledWith(MESSAGE);
  });
  it('is silent with a key', () => {
    warnWithoutStripeKey('sk_test_x');
    expect(console.error).not.toHaveBeenCalled();
  });
  it('runs when the worker is created', () => {
    createLotReservationWorker();
    expect(console.error).toHaveBeenCalledWith(MESSAGE);
  });
});
