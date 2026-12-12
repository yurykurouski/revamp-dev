import { UnrecoverableError } from 'bullmq';
import Stripe from 'stripe';
import {
  markRightRefundCreated,
  markRightRefundFailed,
  markRightRefundSucceeded,
  type IRightRefundDocument,
} from '@revamp/db';
import type { IPartialRefundJobData } from '@revamp/shared-types';
import { rightRefundStatusesInto } from '@revamp/validation';
import { env } from '../config/env.js';
import { RightRefund } from '../models/RightRefund.model.js';
import { jobTenant } from '../tenant.js';

// REV-258: the Stripe call of a partial refund, the unused part of a purchased right that ended early. The opt-out wrote the
// `RightRefund` row PENDING in its own transaction; this job runs after the commit, never inside a transaction. Never log
// the key or the idempotency key. Logs name ids only.

export type PartialRefundOutcome =
  'created' | 'succeeded' | 'failed' | 'not_configured' | 'noop' | 'missing';

export interface PartialRefundDeps {
  secretKey?: string | undefined;
  stripe?: Pick<Stripe, 'refunds'>;
}

const clip = (text: unknown, max = 300): string =>
  typeof text === 'string' && text.trim() ? text.trim().slice(0, max) : '';

/**
 * Makes the refund of one row. Order: the row (missing is not an error), the tenant (a job for another studio's row is refused
 * before anything is written), the status (not PENDING is a noop: a retry after CREATED never calls Stripe), the key (without
 * one the row stays PENDING and the sweep tries again), the payment, then Stripe. Idempotent twice over: the key
 * `partial-refund-<rightId>` inside Stripe's 24 h window, and the refund's metadata after it (the job lists the
 * PaymentIntent's refunds and adopts the one that carries this row's id). A refusal by Stripe is FAILED; any other error is
 * thrown so BullMQ retries it, and after the last attempt the sweep queues the row again.
 */
export async function processPartialRefundJob(
  data: IPartialRefundJobData,
  deps: PartialRefundDeps = {},
): Promise<{ outcome: PartialRefundOutcome }> {
  const tenant = jobTenant(data.tenantId);
  const row = await RightRefund.findById(data.rightRefundId);
  if (!row) {
    console.warn(`[PartialRefund] Refund ${data.rightRefundId} does not exist; nothing to do`);
    return { outcome: 'missing' };
  }
  if (String(row.tenantId) !== String(tenant)) {
    throw new UnrecoverableError(
      'The job belongs to another studio than its refund; nothing was written',
    );
  }
  if (row.status !== 'PENDING') return { outcome: 'noop' };
  const id = String(row._id);

  const secretKey = 'secretKey' in deps ? deps.secretKey : env.STRIPE_SECRET_KEY;
  if (!secretKey) {
    console.error(`[PartialRefund] Refund ${id} is waiting but the workers have no Stripe key`);
    return { outcome: 'not_configured' };
  }
  const failInto = rightRefundStatusesInto('FAILED');
  if (!row.paymentIntentId) {
    await markRightRefundFailed({
      id: row._id,
      failure: { code: 'no_payment', message: 'The right was bought without a recorded payment' },
      into: failInto,
    });
    console.error(`[PartialRefund] Refund ${id} has no payment; it is FAILED`);
    return { outcome: 'failed' };
  }

  const stripe = deps.stripe ?? new Stripe(secretKey);
  let refund: { id: string; status: string | null; failure_reason?: string | null };
  try {
    const existing = (
      await stripe.refunds.list({ payment_intent: row.paymentIntentId, limit: 100 })
    ).data.find((r) => r.metadata?.['rightRefundId'] === id);
    refund =
      existing ??
      (await stripe.refunds.create(
        {
          payment_intent: row.paymentIntentId,
          amount: row.amountCents,
          metadata: { rightRefundId: id, rightId: String(row.rightId) },
        },
        { idempotencyKey: `partial-refund-${String(row.rightId)}` },
      ));
  } catch (error) {
    const failure = error as { type?: unknown; code?: unknown; message?: unknown } | null;
    if (failure?.type !== 'StripeInvalidRequestError') throw error;
    const code =
      typeof failure.code === 'string' && failure.code
        ? failure.code.slice(0, 100)
        : 'stripe_refused';
    await markRightRefundFailed({
      id: row._id,
      failure: { code, message: clip(failure.message) || 'Stripe refused the refund' },
      into: failInto,
    });
    console.error(`[PartialRefund] Stripe refused refund ${id}: ${code}`);
    return { outcome: 'failed' };
  }

  await markRightRefundCreated({
    id: row._id,
    refundId: refund.id,
    into: rightRefundStatusesInto('CREATED'),
  });
  if (refund.status === 'succeeded') {
    await markRightRefundSucceeded({
      refundId: refund.id,
      into: rightRefundStatusesInto('SUCCEEDED'),
    });
    console.log(`[PartialRefund] Refund ${id} succeeded`);
    return { outcome: 'succeeded' };
  }
  if (refund.status === 'failed' || refund.status === 'canceled') {
    await markRightRefundFailed({
      refundId: refund.id,
      failure: {
        code: `stripe_${refund.status}`,
        message: clip(refund.failure_reason) || `The refund was ${refund.status}`,
      },
      into: failInto,
    });
    return { outcome: 'failed' };
  }
  console.log(`[PartialRefund] Refund ${id} created`);
  return { outcome: 'created' };
}

/**
 * Sweep (d): a row left CREATED (the `refund.updated` webhook never arrived). Asks Stripe for the refund by id and applies its
 * status through the same compare-and-set functions as the webhook, so the two can never both win. Without a key it does nothing.
 */
export async function reconcileCreatedPartialRefund(
  row: Pick<IRightRefundDocument, 'refundId'>,
  deps: PartialRefundDeps = {},
): Promise<'succeeded' | 'failed' | 'pending' | 'not_configured'> {
  const secretKey = 'secretKey' in deps ? deps.secretKey : env.STRIPE_SECRET_KEY;
  if (!secretKey || !row.refundId) return 'not_configured';
  const refund = await (deps.stripe ?? new Stripe(secretKey)).refunds.retrieve(row.refundId);
  if (refund.status === 'succeeded') {
    await markRightRefundSucceeded({
      refundId: refund.id,
      into: rightRefundStatusesInto('SUCCEEDED'),
    });
    return 'succeeded';
  }
  if (refund.status === 'failed' || refund.status === 'canceled') {
    await markRightRefundFailed({
      refundId: refund.id,
      failure: {
        code: `stripe_${refund.status}`,
        message: clip(refund.failure_reason) || `The refund was ${refund.status}`,
      },
      into: rightRefundStatusesInto('FAILED'),
    });
    return 'failed';
  }
  return 'pending';
}
