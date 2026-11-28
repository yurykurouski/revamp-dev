import { Queue } from 'bullmq';
import type { ILotReservationJobData } from '@revamp/shared-types';
import { redisConnection } from './connection.js';
import { QUEUE_NAMES } from './queue.constants.js';

// REV-234: the startup sweep re-queues the expiry of a pending reservation whose delayed job was lost with Redis. The job
// id is the reservation's, the same as the API's, so a job that still exists is not added twice.
export const lotReservationQueue = new Queue<ILotReservationJobData>(QUEUE_NAMES.LOT_RESERVATION, {
  connection: redisConnection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 3000 },
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 500 },
  },
});

export const addLotReservationExpiryJob = (data: ILotReservationJobData, delayMs: number) =>
  lotReservationQueue.add('expire-reservation', data, { jobId: `reservation-expiry-${data.reservationId}`, delay: Math.max(0, delayMs) });
