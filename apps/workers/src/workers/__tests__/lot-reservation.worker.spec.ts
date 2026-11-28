import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Types } from 'mongoose';
import { QUEUE_NAMES } from '@revamp/shared-types';

// REV-234: the expiry of an unpaid reservation. The transactions are tested against a real MongoDB in packages/db; here
// the database calls and Stripe are doubles and the worker's decisions are checked.
const expireLotReservation = vi.hoisted(() => vi.fn());
const findById = vi.hoisted(() => vi.fn());
const find = vi.hoisted(() => vi.fn());
vi.mock('@revamp/db', async (importOriginal) => ({ ...(await importOriginal<typeof import('@revamp/db')>()), expireLotReservation }));
vi.mock('../../models/LotReservation.model.js', () => ({ LotReservation: { findById, find } }));
const cancelStripePaymentIntent = vi.hoisted(() => vi.fn());
vi.mock('../../services/stripe-cancel.js', () => ({ cancelStripePaymentIntent }));
const addLotReservationExpiryJob = vi.hoisted(() => vi.fn());
const registerSweepJob = vi.hoisted(() => vi.fn());
vi.mock('../../queues/lot-reservation.queue.js', () => ({ addLotReservationExpiryJob, registerSweepJob, SWEEP_JOB_NAME: 'sweep' }));
vi.mock('../../queues/connection.js', () => ({ redisConnection: {} }));

let capturedQueueName: string | null = null;
let capturedProcessor: ((job: unknown, token?: string) => Promise<unknown>) | null = null;
vi.mock('bullmq', () => ({
  UnrecoverableError: class UnrecoverableError extends Error {},
  DelayedError: class DelayedError extends Error {},
  Worker: vi.fn().mockImplementation(function (queueName: string, processor: (job: unknown, token?: string) => Promise<unknown>) {
    capturedQueueName = queueName;
    capturedProcessor = processor;
    return { on: vi.fn(), close: vi.fn() };
  }),
}));

const { createLotReservationWorker, processLotReservationJob, sweepLotReservations } = await import('../lot-reservation.worker.js');

const TENANT = '5eed00000000000000000001';
const ID = '64f8a1234567890123456789';
const now = new Date('2026-11-01T00:20:00Z');
const reservation = (over: Record<string, unknown> = {}) => ({ _id: new Types.ObjectId(ID), tenantId: new Types.ObjectId(TENANT), status: 'PENDING', expiresAt: new Date('2026-11-01T00:10:00Z'), paymentIntentId: 'pi_1', ...over });
const lean = <T>(value: T) => ({ lean: () => Promise.resolve(value), exec: () => Promise.resolve(value), then: (r: (v: T) => unknown) => Promise.resolve(value).then(r) });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  findById.mockReturnValue(lean(reservation()));
  expireLotReservation.mockResolvedValue({ ended: true, paymentIntentId: 'pi_1', status: 'EXPIRED' });
  cancelStripePaymentIntent.mockResolvedValue('canceled');
  addLotReservationExpiryJob.mockResolvedValue({});
  registerSweepJob.mockResolvedValue(undefined);
});

describe('processLotReservationJob (REV-234)', () => {
  const run = (data: Record<string, unknown> = { reservationId: ID, tenantId: TENANT }, deps: Record<string, unknown> = {}) =>
    processLotReservationJob(data as never, { now: () => now, requeue: vi.fn(), ...deps } as never);

  it('expires the reservation, reopens the lot and cancels the PaymentIntent', async () => {
    expect(await run()).toEqual({ outcome: 'expired' });
    expect(expireLotReservation).toHaveBeenCalledWith(ID, now);
    expect(cancelStripePaymentIntent).toHaveBeenCalledWith('pi_1');
  });

  it('writes and cancels nothing when the reservation was already paid, expired or canceled (a repeated or late job)', async () => {
    for (const status of ['SUCCEEDED', 'EXPIRED', 'CANCELED', 'REFUNDING']) {
      expireLotReservation.mockResolvedValueOnce({ ended: false, status, paymentIntentId: 'pi_1', expiresAt: new Date('2026-11-01T00:10:00Z') });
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

  it.each([[{ reservationId: ID }], [{ reservationId: ID, tenantId: 'nope' }]])('refuses %j as unrecoverable and reads nothing', async (data) => {
    await expect(run(data)).rejects.toThrow(/tenantId/);
    expect(findById).not.toHaveBeenCalled();
    expect(expireLotReservation).not.toHaveBeenCalled();
  });

  it('refuses a job whose studio is not the reservation\'s and writes nothing', async () => {
    await expect(run({ reservationId: ID, tenantId: '5eed00000000000000000002' })).rejects.toThrow(/another studio/);
    expect(expireLotReservation).not.toHaveBeenCalled();
    expect(cancelStripePaymentIntent).not.toHaveBeenCalled();
  });

  it('asks to be run again with the remaining delay when the reservation is not due yet (clock skew)', async () => {
    const requeue = vi.fn().mockResolvedValue(undefined);
    expireLotReservation.mockResolvedValueOnce({ ended: false, status: 'PENDING', expiresAt: new Date('2026-11-01T00:20:30Z') });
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
    expect(result).toEqual({ outcome: 'swept', expired: 0, requeued: 0 });
    expect(find).toHaveBeenCalledWith({ status: 'PENDING' });
    expect(findById).not.toHaveBeenCalled();
  });

  it('still processes an expiry job by name', async () => {
    createLotReservationWorker();
    expect(await capturedProcessor!({ name: 'expire-reservation', data: { reservationId: ID, tenantId: TENANT } })).toEqual({ outcome: 'expired' });
  });

  it('expires an overdue PENDING reservation on the next sweep even when its own expiry job failed', async () => {
    const overdue = reservation();
    find.mockReturnValue(lean([overdue]));
    expect(await sweepLotReservations(now)).toEqual({ expired: 1, requeued: 0 });
    expect(expireLotReservation).toHaveBeenCalledWith(String(overdue._id), now);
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
    const later = reservation({ _id: new Types.ObjectId('64f8a1234567890123456702'), expiresAt: new Date('2026-11-01T00:25:00Z') });
    find.mockReturnValue(lean([overdue, later]));
    findById.mockImplementation((id: unknown) => lean(String(id) === String(overdue._id) ? overdue : later));
    expireLotReservation.mockImplementation(async (id: string) => (id === String(overdue._id) ? { ended: true, paymentIntentId: 'pi_1', status: 'EXPIRED' } : { ended: false, status: 'PENDING', expiresAt: later.expiresAt }));
    const result = await sweepLotReservations(now);
    expect(find).toHaveBeenCalledWith({ status: 'PENDING' });
    expect(result).toEqual({ expired: 1, requeued: 1 });
    expect(expireLotReservation).toHaveBeenCalledTimes(1);
    expect(expireLotReservation).toHaveBeenCalledWith(String(overdue._id), now);
    expect(addLotReservationExpiryJob).toHaveBeenCalledTimes(1);
    expect(addLotReservationExpiryJob).toHaveBeenCalledWith({ reservationId: String(later._id), tenantId: TENANT }, 5 * 60_000);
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
