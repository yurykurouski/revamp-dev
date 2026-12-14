import Stripe from 'stripe';
import { appendLedgerEntry, markRefunded } from '@revamp/db';
import { env } from '../config/env.js';
import { LotReservation } from '../models/LotReservation.model.js';

// REV-235: the workers refund a paid reservation that cannot be granted (an invalid business). The idempotency key is the
// API's (`refund-<reservationId>`), so the two paths can never refund one payment twice. Never log the key.

export type RefundOutcome = 'refunded' | 'pending' | 'not_configured' | 'failed';

/**
 * REV-241: whether Stripe refused the request (a 4xx such as a disputed charge) rather than failed to answer. A refused retry
 * is a spent attempt. Connection errors (no status), 401 and 403 (the workers' key is wrong or restricted, which says nothing
 * about this charge), 429 (rate limit), 409 (the same key is still in flight, as when two sweeps race) and every 5xx are transient: nothing is written and the next sweep tries the same attempt with the same key.
 */
export function isRefusedByStripe(error: unknown): boolean {
  const status = (error as { statusCode?: unknown } | null)?.statusCode;
  return (
    typeof status === 'number' &&
    status >= 400 &&
    status < 500 &&
    ![401, 403, 409, 429].includes(status)
  );
}

export interface RefundOptions {
  /** 0 is the first refund (key `refund-<id>`); 1 to 3 are the retries of a failed one (key `refund-<id>-<n>`) */
  attempt?: number;
  secretKey?: string | undefined;
}

/**
 * Refunds the PaymentIntent in full, writes `REFUND_CREATED` once (a retry: `REFUND_RETRY_CREATED` with its `attempt`) and,
 * when Stripe says `succeeded`, finishes the reservation (REFUNDING to REFUNDED). A `pending` refund stays REFUNDING: the
 * `refund.updated` webhook finishes it. Without a Stripe key nothing is called and the reservation stays REFUNDING (the sweep
 * tries again). Any other Stripe error is thrown, except that a retry Stripe refuses (REV-241) is recorded as `REFUND_FAILED`
 * with its `attempt` and the Stripe error code, and answers `'failed'`.
 */
export async function refundPaymentIntent(
  paymentIntentId: string,
  reservationId: string,
  { attempt = 0, secretKey = env.STRIPE_SECRET_KEY }: RefundOptions = {},
): Promise<RefundOutcome> {
  if (!secretKey) {
    console.error(
      `[Purchase] reservation ${reservationId} needs a refund but the workers have no Stripe key`,
    );
    return 'not_configured';
  }
  const reservation = await LotReservation.findById(reservationId);
  if (!reservation) throw new Error(`Reservation ${reservationId} not found`);
  const stripe = new Stripe(secretKey);
  const entryBase = () => ({
    tenantId: reservation.tenantId,
    reservationId: reservation._id,
    lotId: reservation.lotId,
    amountCents: reservation.amountCents,
    currency: reservation.currency,
    paymentIntentId,
  });
  const recordCreated = (refundId: string) =>
    appendLedgerEntry({
      ...entryBase(),
      type: attempt === 0 ? 'REFUND_CREATED' : 'REFUND_RETRY_CREATED',
      ...(attempt === 0 ? {} : { attempt }),
      refundId,
      ...(reservation.refundReason ? { reason: reservation.refundReason } : {}),
    });
  let refund: { id: string; status: string | null };
  try {
    refund = await stripe.refunds.create(
      { payment_intent: paymentIntentId },
      {
        idempotencyKey:
          attempt === 0 ? `refund-${reservationId}` : `refund-${reservationId}-${attempt}`,
      },
    );
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    // After Stripe's 24 h idempotency window a retry finds the charge already refunded: finish with the refund that exists
    if (code !== 'charge_already_refunded') {
      if (attempt === 0 || !isRefusedByStripe(error)) throw error;
      await appendLedgerEntry({
        ...entryBase(),
        type: 'REFUND_FAILED',
        attempt,
        reason: (typeof code === 'string' && code ? code : 'stripe_error').slice(0, 300),
      });
      return 'failed';
    }
    const refunds = (await stripe.refunds.list({ payment_intent: paymentIntentId, limit: 100 }))
      .data;
    const existing = refunds.find((r) => r.status === 'succeeded');
    if (existing) {
      await markRefunded(reservation._id, existing.id);
      return 'refunded';
    }
    // A refund is under way: record it, so the sweep sees it and stops calling Stripe; the webhook finishes it
    const pending = refunds[0];
    if (pending) await recordCreated(pending.id);
    return 'pending';
  }
  await recordCreated(refund.id);
  if (refund.status === 'succeeded') {
    await markRefunded(reservation._id, refund.id);
    return 'refunded';
  }
  return 'pending';
}
