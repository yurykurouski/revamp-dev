import { DelayedError, UnrecoverableError, Worker, type Job } from 'bullmq';
import {
  completeLotPurchase,
  expireLotReservation,
  markReservationInvalid,
  createdRightRefundsToCheck,
  listRefundsToRetry,
  pendingRightRefundsToRequeue,
  REFUND_RETRY_LIMIT,
  type DeriveFromAudit,
} from '@revamp/db';
import type {
  ILotReservationJobData,
  IPartialRefundJobData,
  InvalidBusinessReason,
  SiteDatedSign,
} from '@revamp/shared-types';
import { leadFieldsFromAudit } from '@revamp/validation';
import { env, inboundPlacement } from '../config/env.js';
import { Audit } from '../models/Audit.model.js';
import { Business } from '../models/Business.model.js';
import { LedgerEntry } from '../models/LedgerEntry.model.js';
import { LotReservation } from '../models/LotReservation.model.js';
import { addAiGenerationJob } from '../queues/ai.queue.js';
import {
  PARTIAL_REFUND_JOB_NAME,
  SWEEP_JOB_NAME,
  VERIFY_JOB_NAME,
  addLotReservationExpiryJob,
  addPartialRefundJob,
  addPurchaseVerificationJob,
  registerSweepJob,
} from '../queues/lot-reservation.queue.js';
import { redisConnection } from '../queues/connection.js';
import { QUEUE_NAMES } from '../queues/queue.constants.js';
import { verifyBusinessSite } from '../services/purchase-verification.js';
import { cancelStripePaymentIntent } from '../services/stripe-cancel.js';
import {
  processPartialRefundJob,
  reconcileCreatedPartialRefund,
  type PartialRefundOutcome,
} from '../services/stripe-partial-refund.js';
import { refundPaymentIntent } from '../services/stripe-refund.js';
import { jobTenant } from '../tenant.js';

const STUCK_AFTER_MS = 2 * 60_000;

export type LotReservationJobOutcome = 'expired' | 'noop' | 'missing' | 'requeued';

export interface LotReservationJobDeps {
  now?: () => Date;
  /** Runs the job again after `delayMs` (the worker moves the job to the delayed set) */
  requeue: (delayMs: number) => Promise<void>;
}

/** Cancels the PaymentIntent of a reservation this call expired. A failure is logged: a late payment is refunded by the webhook */
async function cancelPayment(
  reservationId: string,
  paymentIntentId: string | undefined,
): Promise<void> {
  if (!paymentIntentId) return;
  try {
    const result = await cancelStripePaymentIntent(paymentIntentId);
    if (result === 'not_configured') {
      console.warn(
        `[LotReservationWorker] Reservation ${reservationId} expired but its payment was not canceled: Stripe is not configured here`,
      );
    }
    // already_succeeded: the payment came in first, the webhook sees an expired reservation and refunds it
  } catch (error) {
    console.error(
      `[LotReservationWorker] Reservation ${reservationId} expired but its payment could not be canceled: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Expires an unpaid reservation (REV-234): the reservation moves PENDING to EXPIRED, the lot RESERVED to OPEN (one
 * transaction, compare-and-set on both) and the PaymentIntent is canceled. Idempotent: a repeated job, or one that runs
 * after the payment, finds the reservation not PENDING and writes and cancels nothing. A job for another studio's
 * reservation is refused before anything is written.
 */
export async function processLotReservationJob(
  data: ILotReservationJobData,
  deps: LotReservationJobDeps,
): Promise<{ outcome: LotReservationJobOutcome }> {
  const now = (deps.now ?? (() => new Date()))();
  const tenant = jobTenant(data.tenantId);
  const found = await LotReservation.findById(data.reservationId).lean();
  if (!found) {
    console.warn(
      `[LotReservationWorker] Reservation ${data.reservationId} does not exist; nothing to expire`,
    );
    return { outcome: 'missing' };
  }
  if (String(found.tenantId) !== String(tenant)) {
    throw new UnrecoverableError(
      'The job belongs to another studio than its reservation; nothing was written',
    );
  }

  const result = await expireLotReservation(data.reservationId, { now, inbound: inboundPlacement });
  if (result.ended) {
    console.log(
      `[LotReservationWorker] Reservation ${data.reservationId} expired; the lot is open again`,
    );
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
export async function sweepLotReservations(
  now: Date = new Date(),
): Promise<{ expired: number; requeued: number }> {
  const summary = { expired: 0, requeued: 0 };
  const pending = await LotReservation.find({ status: 'PENDING' }).lean();
  for (const reservation of pending) {
    const id = String(reservation._id);
    try {
      if (reservation.expiresAt.getTime() <= now.getTime()) {
        const result = await expireLotReservation(id, { now, inbound: inboundPlacement });
        if (result.ended) {
          summary.expired++;
          await cancelPayment(id, result.paymentIntentId);
        }
      } else {
        await addLotReservationExpiryJob(
          { reservationId: id, tenantId: String(reservation.tenantId) },
          reservation.expiresAt.getTime() - now.getTime(),
        );
        summary.requeued++;
      }
    } catch (error) {
      console.error(
        `[LotReservationWorker] Sweep of reservation ${id} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (summary.expired > 0 || summary.requeued > 0) {
    console.log(
      `[LotReservationWorker] Sweep: ${summary.expired} reservations expired, ${summary.requeued} expiries queued again`,
    );
  }
  return summary;
}

export type PurchaseVerificationOutcome = 'granted' | 'invalid' | 'noop' | 'missing';

export interface PurchaseVerificationDeps {
  now?: () => Date;
  /** The job's last BullMQ attempt: a transient failure then counts as `unreachable` and an error as `verification_failed` */
  isLastAttempt: boolean;
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Refunds a reservation that is REFUNDING. A failure is logged, not thrown: the reservation is already REFUNDING and the sweep retries it */
async function refundReservation(
  reservationId: string,
  paymentIntentId: string | undefined,
): Promise<void> {
  if (!paymentIntentId) {
    console.error(`[Purchase] reservation ${reservationId} needs a refund but has no payment`);
    return;
  }
  try {
    await refundPaymentIntent(paymentIntentId, reservationId);
  } catch (error) {
    console.error(
      `[Purchase] The refund of reservation ${reservationId} failed and is retried by the sweep: ${errorText(error)}`,
    );
  }
}

/** The verdict: PAID to REFUNDING, lot withdrawn, ledger entry, then the refund. Writes and refunds nothing when the reservation is not PAID any more */
async function rejectPurchase(
  reservationId: string,
  paymentIntentId: string | undefined,
  reason: InvalidBusinessReason | undefined,
  now: Date,
): Promise<PurchaseVerificationOutcome> {
  const verdict = await markReservationInvalid({
    reservationId,
    ...(reason ? { reason } : {}),
    now,
    inbound: inboundPlacement,
  });
  if (!verdict.moved) return 'noop';
  console.log(
    `[Purchase] reservation ${reservationId} refunded: ${reason ?? 'verification_failed'}`,
  );
  await refundReservation(reservationId, paymentIntentId);
  return 'invalid';
}

/**
 * The site check of a paid lot (REV-235), deterministic code only: one fetch of the business's home page and a fresh site-era
 * reading (`verifyBusinessSite`). Valid: the right is granted (`completeLotPurchase`) and the MVP generation is queued for an
 * AUDITED lead. Invalid: the reservation is refunded in full, the lot withdrawn and the reason recorded. A transient failure
 * retries (BullMQ); on the last attempt it counts as `unreachable`, and an unexpected error as `verification_failed`: the
 * money is never kept without a right. Idempotent: a job that finds the reservation not PAID changes nothing.
 */
export async function processPurchaseVerificationJob(
  data: ILotReservationJobData,
  deps: PurchaseVerificationDeps,
): Promise<{ outcome: PurchaseVerificationOutcome }> {
  const now = (deps.now ?? (() => new Date()))();
  const tenant = jobTenant(data.tenantId);
  const reservationId = data.reservationId;
  const found = await LotReservation.findById(reservationId).lean();
  if (!found) {
    console.warn(`[Purchase] Reservation ${reservationId} does not exist; nothing to check`);
    return { outcome: 'missing' };
  }
  if (String(found.tenantId) !== String(tenant)) {
    throw new UnrecoverableError(
      'The job belongs to another studio than its reservation; nothing was written',
    );
  }
  if (found.status !== 'PAID') return { outcome: 'noop' };
  const paymentIntentId = found.paymentIntentId;

  try {
    const [audit, business] = await Promise.all([
      Audit.findById(found.auditId).select('siteEra').lean(),
      Business.findById(found.businessId).select('originalUrl domain').lean(),
    ]);
    if (!business) throw new Error(`Business ${String(found.businessId)} not found`);
    const era = (audit as { siteEra?: { signs?: unknown } } | null)?.siteEra;
    const verification = await verifyBusinessSite({
      url: business.originalUrl,
      businessDomain: business.domain,
      auditSiteEra:
        era && Array.isArray(era.signs) ? { signs: era.signs as SiteDatedSign[] } : undefined,
      now,
    });

    if ('retry' in verification) {
      if (!deps.isLastAttempt)
        throw new Error(`The site check could not finish (${verification.failure}); retrying`);
      return { outcome: await rejectPurchase(reservationId, paymentIntentId, 'unreachable', now) };
    }
    if (!verification.valid)
      return {
        outcome: await rejectPurchase(reservationId, paymentIntentId, verification.reason, now),
      };

    const result = await completeLotPurchase({
      reservationId,
      durations: { rightDays: env.CONTACT_RIGHT_DAYS, cooldownDays: env.CONTACT_COOLDOWN_DAYS },
      deriveFromAudit: leadFieldsFromAudit as DeriveFromAudit,
      now,
      inbound: inboundPlacement,
    });
    if (result.outcome === 'already_done') return { outcome: 'noop' };
    if (result.outcome === 'refund') {
      console.log(`[Purchase] reservation ${reservationId} refunded: ${result.reason}`);
      await refundReservation(reservationId, paymentIntentId);
      return { outcome: 'invalid' };
    }

    const leadId = String(result.lead._id);
    let mvpQueued = false;
    if (result.lead.status !== 'AUDITED') {
      // An existing studio lead the generator would ignore: a job would do nothing
      console.log(
        `[Purchase] lead ${leadId} kept its status ${result.lead.status}; no MVP generation queued`,
      );
    } else {
      // A failed enqueue leaves the lead AUDITED: the operator can press Generate
      try {
        await addAiGenerationJob({
          leadId,
          tenantId: String(result.reservation.tenantId),
          auditId: String(result.reservation.auditId),
        });
        mvpQueued = true;
      } catch (error) {
        console.error(
          `[Purchase] Could not queue the MVP generation for lead ${leadId}: ${errorText(error)}`,
        );
      }
    }
    await LotReservation.updateOne(
      { _id: result.reservation._id, tenantId: tenant },
      { $set: { mvpQueued } },
    ).catch((error: unknown) =>
      console.error(
        `[Purchase] Could not record mvpQueued of reservation ${reservationId}: ${errorText(error)}`,
      ),
    );
    return { outcome: 'granted' };
  } catch (error) {
    if (!deps.isLastAttempt || error instanceof UnrecoverableError) throw error;
    console.error(
      `[Purchase] The check of reservation ${reservationId} failed on its last attempt: ${errorText(error)}`,
    );
    return { outcome: await rejectPurchase(reservationId, paymentIntentId, undefined, now) };
  }
}

/** Sweep (a), REV-235: a PAID reservation older than two minutes whose check job is gone is queued again (a live job is kept) */
export async function sweepPaidReservations(
  now: Date = new Date(),
): Promise<{ reverified: number }> {
  const summary = { reverified: 0 };
  const stuck = await LotReservation.find({
    status: 'PAID',
    paidAt: { $lte: new Date(now.getTime() - STUCK_AFTER_MS) },
  }).lean();
  for (const reservation of stuck) {
    const id = String(reservation._id);
    try {
      // Only a job that was actually added counts: a live one means the check is still on its way
      if (
        await addPurchaseVerificationJob({
          reservationId: id,
          tenantId: String(reservation.tenantId),
        })
      )
        summary.reverified++;
    } catch (error) {
      console.error(
        `[LotReservationWorker] Sweep could not queue the check of reservation ${id}: ${errorText(error)}`,
      );
    }
  }
  return summary;
}

/** Sweep (b), REV-235: a REFUNDING reservation older than two minutes with no `REFUND_CREATED` entry (the refund call failed) is refunded again */
export async function sweepStuckRefunds(
  now: Date = new Date(),
): Promise<{ refundsRetried: number }> {
  const summary = { refundsRetried: 0 };
  const stuck = await LotReservation.find({
    status: 'REFUNDING',
    updatedAt: { $lte: new Date(now.getTime() - STUCK_AFTER_MS) },
    paymentIntentId: { $exists: true },
  }).lean();
  for (const reservation of stuck) {
    const id = String(reservation._id);
    try {
      if (
        (await LedgerEntry.countDocuments({
          reservationId: reservation._id,
          type: 'REFUND_CREATED',
        })) > 0
      )
        continue;
      if ((await refundPaymentIntent(reservation.paymentIntentId!, id)) !== 'not_configured')
        summary.refundsRetried++;
    } catch (error) {
      console.error(
        `[LotReservationWorker] Sweep could not refund reservation ${id}: ${errorText(error)}`,
      );
    }
  }
  return summary;
}

/**
 * Sweep (e), REV-241: a REFUNDING reservation whose refund Stripe reported failed over an hour ago, with fewer than three
 * retries made, is refunded again with the key `refund-<id>-<attempt>`; an attempt Stripe cannot answer (a transient error)
 * is thrown, logged and tried again next sweep with the same key. The third refused retry is logged as exhausted: from then
 * on only the admin's list (`GET /admin/refunds/failed`) shows it. Counts the reservations Stripe was called for.
 */
export async function sweepFailedRefunds(
  now: Date = new Date(),
): Promise<{ refundsReattempted: number }> {
  const summary = { refundsReattempted: 0 };
  for (const { reservationId, paymentIntentId, attempt } of await listRefundsToRetry(now)) {
    try {
      const outcome = await refundPaymentIntent(paymentIntentId, reservationId, { attempt });
      if (outcome !== 'not_configured') summary.refundsReattempted++;
      if (outcome === 'failed' && attempt >= REFUND_RETRY_LIMIT)
        console.error(
          `[Purchase] refund of reservation ${reservationId} exhausted after ${REFUND_RETRY_LIMIT} retries`,
        );
    } catch (error) {
      console.error(
        `[LotReservationWorker] Sweep could not retry the refund of reservation ${reservationId}: ${errorText(error)}`,
      );
    }
  }
  return summary;
}

/** Sweep (c), REV-258: a partial refund row left PENDING for over two minutes (the API's enqueue failed, or the job ran out of attempts) is queued again; a live job is kept */
export async function sweepPendingPartialRefunds(
  now: Date = new Date(),
): Promise<{ partialRefundsQueued: number }> {
  const summary = { partialRefundsQueued: 0 };
  for (const row of await pendingRightRefundsToRequeue(new Date(now.getTime() - STUCK_AFTER_MS))) {
    const id = String(row._id);
    try {
      if (await addPartialRefundJob({ tenantId: String(row.tenantId), rightRefundId: id }))
        summary.partialRefundsQueued++;
    } catch (error) {
      console.error(
        `[LotReservationWorker] Sweep could not queue the partial refund ${id}: ${errorText(error)}`,
      );
    }
  }
  return summary;
}

/** Sweep (d), REV-258: a partial refund left CREATED for over an hour is asked about at Stripe and settled like the webhook would; counts the settled ones */
export async function sweepCreatedPartialRefunds(
  now: Date = new Date(),
): Promise<{ partialRefundsChecked: number }> {
  const summary = { partialRefundsChecked: 0 };
  for (const row of await createdRightRefundsToCheck(new Date(now.getTime() - 60 * 60_000))) {
    try {
      const outcome = await reconcileCreatedPartialRefund(row);
      if (outcome === 'succeeded' || outcome === 'failed') summary.partialRefundsChecked++;
    } catch (error) {
      console.error(
        `[LotReservationWorker] Sweep could not check the partial refund ${String(row._id)}: ${errorText(error)}`,
      );
    }
  }
  return summary;
}

type WorkerResult =
  | { outcome: LotReservationJobOutcome }
  | { outcome: PurchaseVerificationOutcome }
  | { outcome: PartialRefundOutcome }
  | {
      outcome: 'swept';
      expired: number;
      requeued: number;
      reverified: number;
      refundsRetried: number;
      refundsReattempted: number;
      partialRefundsQueued: number;
      partialRefundsChecked: number;
    };

/** At startup: without a Stripe key the workers can neither refund an invalid business nor cancel a PaymentIntent */
export function warnWithoutStripeKey(secretKey: string | undefined = env.STRIPE_SECRET_KEY): void {
  if (!secretKey) {
    console.error(
      '[Purchase] STRIPE_SECRET_KEY is not set in the workers: invalid businesses cannot be refunded, partial refunds cannot be made and PaymentIntents cannot be canceled',
    );
  }
}

export const createLotReservationWorker = (): Worker => {
  warnWithoutStripeKey();
  const worker = new Worker<ILotReservationJobData | IPartialRefundJobData, WorkerResult>(
    QUEUE_NAMES.LOT_RESERVATION,
    async (
      job: Job<ILotReservationJobData | IPartialRefundJobData>,
      token?: string,
    ): Promise<WorkerResult> => {
      // The repeating sweep (every minute) is the backstop for stranded reservations; it has no studio and touches only
      // overdue PENDING reservations through the same compare-and-set functions
      if (job.name === SWEEP_JOB_NAME) {
        // Each sweep has its own try/catch: one that fails does not skip the others
        const expiry = await sweepLotReservations().catch((error: unknown) => {
          console.error(`[LotReservationWorker] The expiry sweep failed: ${errorText(error)}`);
          return { expired: 0, requeued: 0 };
        });
        const paidSweep = await sweepPaidReservations().catch((error: unknown) => {
          console.error(
            `[LotReservationWorker] The paid-reservation sweep failed: ${errorText(error)}`,
          );
          return { reverified: 0 };
        });
        const refundSweep = await sweepStuckRefunds().catch((error: unknown) => {
          console.error(`[LotReservationWorker] The refund sweep failed: ${errorText(error)}`);
          return { refundsRetried: 0 };
        });
        const retrySweep = await sweepFailedRefunds().catch((error: unknown) => {
          console.error(
            `[LotReservationWorker] The refund retry sweep failed: ${errorText(error)}`,
          );
          return { refundsReattempted: 0 };
        });
        const partialSweep = await sweepPendingPartialRefunds().catch((error: unknown) => {
          console.error(
            `[LotReservationWorker] The partial refund sweep failed: ${errorText(error)}`,
          );
          return { partialRefundsQueued: 0 };
        });
        const createdSweep = await sweepCreatedPartialRefunds().catch((error: unknown) => {
          console.error(
            `[LotReservationWorker] The CREATED partial refund sweep failed: ${errorText(error)}`,
          );
          return { partialRefundsChecked: 0 };
        });
        return {
          outcome: 'swept',
          ...expiry,
          ...paidSweep,
          ...refundSweep,
          ...retrySweep,
          ...partialSweep,
          ...createdSweep,
        };
      }
      // REV-258: the Stripe call of a partial refund, queued after an opt-out ended a purchased right
      if (job.name === PARTIAL_REFUND_JOB_NAME)
        return processPartialRefundJob(job.data as IPartialRefundJobData);
      if (job.name === VERIFY_JOB_NAME) {
        return processPurchaseVerificationJob(job.data as ILotReservationJobData, {
          isLastAttempt: job.attemptsMade + 1 >= (job.opts?.attempts ?? 1),
        });
      }
      return processLotReservationJob(job.data as ILotReservationJobData, {
        requeue: async (delayMs) => {
          await job.moveToDelayed(Date.now() + delayMs, token);
          throw new DelayedError();
        },
      });
    },
    { connection: redisConnection, concurrency: 2 },
  );

  registerSweepJob().catch((error: unknown) =>
    console.error(
      `[LotReservationWorker] Could not register the repeating sweep: ${error instanceof Error ? error.message : String(error)}`,
    ),
  );

  worker.on('failed', (job, err) => {
    console.error(`[LotReservationWorker] Job ${job?.id} failed: ${err.message}`);
  });

  return worker;
};
