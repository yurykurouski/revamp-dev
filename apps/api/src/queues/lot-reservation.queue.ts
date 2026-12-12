import { Queue } from 'bullmq';
import type { ILotReservationJobData, IPartialRefundJobData } from '@revamp/shared-types';
import { redisConnection } from './connection.js';
import { QUEUE_NAMES } from './queue.constants.js';

// REV-234: delayed jobs that expire an unpaid reservation (REV-235: and the job that re-checks the site of a paid one). The job is idempotent and the workers' startup sweep covers
// jobs lost with Redis, so a failed enqueue is logged, not fatal.
export const lotReservationQueue = new Queue<ILotReservationJobData | IPartialRefundJobData>(
  QUEUE_NAMES.LOT_RESERVATION,
  {
    connection: redisConnection,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 3000 },
      removeOnComplete: { count: 100 },
      removeOnFail: { count: 500 },
    },
  },
);

/**
 * Queues the expiry job to run `delayMs` from now; the job id is the reservation's, so a repeat adds nothing. BullMQ
 * ignores an add whose id exists in any state, so a failed or completed job with the id is removed first.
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
 * REV-235: queues the site check of a PAID reservation under the job id `verify-<reservationId>` (the workers' sweep uses the
 * same id, so a job that exists is not doubled): four attempts, exponential backoff from 60 s. A failed or completed job with
 * the id is removed first or BullMQ would ignore the add.
 */
export async function addPurchaseVerificationJob(data: ILotReservationJobData) {
  const jobId = `verify-${data.reservationId}`;
  const old = await lotReservationQueue.getJob(jobId);
  if (old && ((await old.isFailed()) || (await old.isCompleted()))) await old.remove();
  return lotReservationQueue.add('verify-purchase', data, {
    jobId,
    attempts: 4,
    backoff: { type: 'exponential', delay: 60_000 },
  });
}

/**
 * REV-258: queues the Stripe call of a partial refund under the job id `partial-refund-<rightRefundId>` (the workers' sweep
 * uses the same id, so a job that exists is not doubled): five attempts, exponential backoff from 30 s. A failed or completed
 * job with the id is removed first or BullMQ would ignore the add.
 */
export async function addPartialRefundJob(data: IPartialRefundJobData) {
  const jobId = `partial-refund-${data.rightRefundId}`;
  const old = await lotReservationQueue.getJob(jobId);
  if (old && ((await old.isFailed()) || (await old.isCompleted()))) await old.remove();
  return lotReservationQueue.add('partial-refund', data, {
    jobId,
    attempts: 5,
    backoff: { type: 'exponential', delay: 30_000 },
  });
}
