import { Queue } from 'bullmq';
import type { ILotReservationJobData } from '@revamp/shared-types';
import { redisConnection } from './connection.js';
import { QUEUE_NAMES } from './queue.constants.js';

// REV-234: delayed jobs that expire an unpaid reservation. The job is idempotent and the workers' startup sweep covers
// jobs lost with Redis, so a failed enqueue is logged, not fatal.
export const lotReservationQueue = new Queue<ILotReservationJobData>(QUEUE_NAMES.LOT_RESERVATION, {
  connection: redisConnection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 3000 },
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 500 },
  },
});

/** Queues the expiry job to run `delayMs` from now; the job id is the reservation's, so a repeat adds nothing */
export const addLotReservationExpiryJob = (data: ILotReservationJobData, delayMs: number) =>
  lotReservationQueue.add('expire-reservation', data, { jobId: `reservation-expiry-${data.reservationId}`, delay: Math.max(0, delayMs) });
