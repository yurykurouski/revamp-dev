import { Queue } from 'bullmq';
import type { ILotReservationJobData, IPartialRefundJobData } from '@revamp/shared-types';
import { redisConnection } from './connection.js';
import { QUEUE_NAMES } from './queue.constants.js';

/** The repeating sweep job carries no data and no studio */
export type LotReservationSweepJobData = Record<string, never>;

export const SWEEP_JOB_NAME = 'sweep';
export const VERIFY_JOB_NAME = 'verify-purchase';
/** REV-258: the Stripe call of a partial refund */
export const PARTIAL_REFUND_JOB_NAME = 'partial-refund';
export const SWEEP_SCHEDULER_ID = 'lot-reservation-sweep';
export const SWEEP_EVERY_MS = 60_000;

// REV-234: the sweep re-queues the expiry of a pending reservation whose delayed job was lost with Redis. The job id is
// the reservation's, the same as the API's, so a job that still exists is not added twice.
export const lotReservationQueue = new Queue<
  ILotReservationJobData | IPartialRefundJobData | LotReservationSweepJobData
>(QUEUE_NAMES.LOT_RESERVATION, {
  connection: redisConnection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 3000 },
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 500 },
  },
});

/**
 * Queues the expiry job to run `delayMs` from now. BullMQ ignores an add whose id exists in any state, so a failed or
 * completed job with this reservation's id is removed first; a live (waiting or delayed) one is kept.
 */
export async function addLotReservationExpiryJob(data: ILotReservationJobData, delayMs: number) {
  const jobId = `reservation-expiry-${data.reservationId}`;
  const old = await lotReservationQueue.getJob(jobId);
  if (old && ((await old.isFailed()) || (await old.isCompleted()))) await old.remove();
  return lotReservationQueue.add('expire-reservation', data, {
    jobId,
    delay: Math.max(0, delayMs),
  });
}

/**
 * REV-235: queues the site check of a PAID reservation (the API queues it from the webhook; the sweep queues it again when
 * the job is gone). Four attempts with a 60 s exponential backoff (about 1, 2 and 4 minutes between them). The id is the
 * reservation's, so a live job is not doubled; a failed or completed one is removed first or BullMQ would ignore the add.
 * Returns whether a job was added (false: a live one exists).
 */
export async function addPurchaseVerificationJob(data: ILotReservationJobData) {
  const jobId = `verify-${data.reservationId}`;
  const old = await lotReservationQueue.getJob(jobId);
  if (old) {
    // A live (waiting, active or delayed) job is kept: nothing was added
    if (!((await old.isFailed()) || (await old.isCompleted()))) return false;
    await old.remove();
  }
  await lotReservationQueue.add(VERIFY_JOB_NAME, data, {
    jobId,
    attempts: 4,
    backoff: { type: 'exponential', delay: 60_000 },
  });
  return true;
}

/**
 * REV-258: queues the Stripe call of a partial refund (the API queues it after an opt-out; the sweep queues a row left
 * PENDING again). The id and the options are the API's: five attempts, exponential backoff from 30 s. A live job is not
 * doubled; a failed or completed one is removed first or BullMQ would ignore the add. Returns whether a job was added.
 */
export async function addPartialRefundJob(data: IPartialRefundJobData) {
  const jobId = `partial-refund-${data.rightRefundId}`;
  const old = await lotReservationQueue.getJob(jobId);
  if (old) {
    if (!((await old.isFailed()) || (await old.isCompleted()))) return false;
    await old.remove();
  }
  await lotReservationQueue.add(PARTIAL_REFUND_JOB_NAME, data, {
    jobId,
    attempts: 5,
    backoff: { type: 'exponential', delay: 30_000 },
  });
  return true;
}

/** Registers the repeating sweep once: the scheduler id is stable, so every worker start upserts the same schedule */
export const registerSweepJob = () =>
  lotReservationQueue.upsertJobScheduler(
    SWEEP_SCHEDULER_ID,
    { every: SWEEP_EVERY_MS },
    { name: SWEEP_JOB_NAME, data: {} },
  );
