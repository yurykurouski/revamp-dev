import { DelayedError, UnrecoverableError, Worker, type Job } from 'bullmq';
import { expireLotReservation } from '@revamp/db';
import type { ILotReservationJobData } from '@revamp/shared-types';
import { LotReservation } from '../models/LotReservation.model.js';
import { SWEEP_JOB_NAME, addLotReservationExpiryJob, registerSweepJob } from '../queues/lot-reservation.queue.js';
import { redisConnection } from '../queues/connection.js';
import { QUEUE_NAMES } from '../queues/queue.constants.js';
import { cancelStripePaymentIntent } from '../services/stripe-cancel.js';
import { jobTenant } from '../tenant.js';

export type LotReservationJobOutcome = 'expired' | 'noop' | 'missing' | 'requeued';

export interface LotReservationJobDeps {
  now?: () => Date;
  /** Runs the job again after `delayMs` (the worker moves the job to the delayed set) */
  requeue: (delayMs: number) => Promise<void>;
}

/** Cancels the PaymentIntent of a reservation this call expired. A failure is logged: a late payment is refunded by the webhook */
async function cancelPayment(reservationId: string, paymentIntentId: string | undefined): Promise<void> {
  if (!paymentIntentId) return;
  try {
    const result = await cancelStripePaymentIntent(paymentIntentId);
    if (result === 'not_configured') {
      console.warn(`[LotReservationWorker] Reservation ${reservationId} expired but its payment was not canceled: Stripe is not configured here`);
    }
    // already_succeeded: the payment came in first, the webhook sees an expired reservation and refunds it
  } catch (error) {
    console.error(`[LotReservationWorker] Reservation ${reservationId} expired but its payment could not be canceled: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Expires an unpaid reservation (REV-234): the reservation moves PENDING to EXPIRED, the lot RESERVED to OPEN (one
 * transaction, compare-and-set on both) and the PaymentIntent is canceled. Idempotent: a repeated job, or one that runs
 * after the payment, finds the reservation not PENDING and writes and cancels nothing. A job for another studio's
 * reservation is refused before anything is written.
 */
export async function processLotReservationJob(data: ILotReservationJobData, deps: LotReservationJobDeps): Promise<{ outcome: LotReservationJobOutcome }> {
  const now = (deps.now ?? (() => new Date()))();
  const tenant = jobTenant(data.tenantId);
  const found = await LotReservation.findById(data.reservationId).lean();
  if (!found) {
    console.warn(`[LotReservationWorker] Reservation ${data.reservationId} does not exist; nothing to expire`);
    return { outcome: 'missing' };
  }
  if (String(found.tenantId) !== String(tenant)) {
    throw new UnrecoverableError('The job belongs to another studio than its reservation; nothing was written');
  }

  const result = await expireLotReservation(data.reservationId, now);
  if (result.ended) {
    console.log(`[LotReservationWorker] Reservation ${data.reservationId} expired; the lot is open again`);
    await cancelPayment(data.reservationId, result.paymentIntentId);
    return { outcome: 'expired' };
  }
  if (result.status === 'PENDING' && result.expiresAt) {
    // Not due yet (the clock of the queue and of the database differ): run again when it is
    await deps.requeue(Math.max(1000, result.expiresAt.getTime() - now.getTime()));
    return { outcome: 'requeued' };
  }
  return { outcome: 'noop' };
}

/**
 * At startup: expires every overdue PENDING reservation (the worker was down, or its delayed job was lost with Redis) and
 * queues the expiry of the others again (the job id is the reservation's, so an existing job is not doubled).
 * Reservations carry no `demo-seed` tag and the seed makes none.
 */
export async function sweepLotReservations(now: Date = new Date()): Promise<{ expired: number; requeued: number }> {
  const summary = { expired: 0, requeued: 0 };
  const pending = await LotReservation.find({ status: 'PENDING' }).lean();
  for (const reservation of pending) {
    const id = String(reservation._id);
    try {
      if (reservation.expiresAt.getTime() <= now.getTime()) {
        const result = await expireLotReservation(id, now);
        if (result.ended) {
          summary.expired++;
          await cancelPayment(id, result.paymentIntentId);
        }
      } else {
        await addLotReservationExpiryJob({ reservationId: id, tenantId: String(reservation.tenantId) }, reservation.expiresAt.getTime() - now.getTime());
        summary.requeued++;
      }
    } catch (error) {
      console.error(`[LotReservationWorker] Sweep of reservation ${id} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (summary.expired > 0 || summary.requeued > 0) {
    console.log(`[LotReservationWorker] Sweep: ${summary.expired} reservations expired, ${summary.requeued} expiries queued again`);
  }
  return summary;
}

type WorkerResult = { outcome: LotReservationJobOutcome } | { outcome: 'swept'; expired: number; requeued: number };

export const createLotReservationWorker = (): Worker => {
  const worker = new Worker<ILotReservationJobData, WorkerResult>(
    QUEUE_NAMES.LOT_RESERVATION,
    async (job: Job<ILotReservationJobData>, token?: string): Promise<WorkerResult> => {
      // The repeating sweep (every minute) is the backstop for stranded reservations; it has no studio and touches only
      // overdue PENDING reservations through the same compare-and-set functions
      if (job.name === SWEEP_JOB_NAME) return { outcome: 'swept', ...(await sweepLotReservations()) };
      return processLotReservationJob(job.data, {
        requeue: async (delayMs) => {
          await job.moveToDelayed(Date.now() + delayMs, token);
          throw new DelayedError();
        },
      });
    },
    { connection: redisConnection, concurrency: 2 },
  );

  registerSweepJob().catch((error: unknown) =>
    console.error(`[LotReservationWorker] Could not register the repeating sweep: ${error instanceof Error ? error.message : String(error)}`),
  );

  worker.on('failed', (job, err) => {
    console.error(`[LotReservationWorker] Job ${job?.id} failed: ${err.message}`);
  });

  return worker;
};
