import Stripe from 'stripe';
import { appendLedgerEntry, markRefunded } from '@revamp/db';
import { env } from '../config/env.js';
import { LotReservation } from '../models/LotReservation.model.js';

// REV-235: the workers refund a paid reservation that cannot be granted (an invalid business). The idempotency key is the
// API's (`refund-<reservationId>`), so the two paths can never refund one payment twice. Never log the key.

export type RefundOutcome = 'refunded' | 'pending' | 'not_configured';

/**
 * Refunds the PaymentIntent in full, writes `REFUND_CREATED` once and, when Stripe says `succeeded`, finishes the reservation
 * (REFUNDING to REFUNDED). A `pending` refund stays REFUNDING: the `refund.updated` webhook finishes it. Without a Stripe key
 * nothing is called and the reservation stays REFUNDING (the sweep tries again). Any other Stripe error is thrown.
 */
export async function refundPaymentIntent(
  paymentIntentId: string,
  reservationId: string,
  secretKey: string | undefined = env.STRIPE_SECRET_KEY,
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
  const recordCreated = (refundId: string) =>
    appendLedgerEntry({
      tenantId: reservation.tenantId,
      reservationId: reservation._id,
      lotId: reservation.lotId,
      type: 'REFUND_CREATED',
      amountCents: reservation.amountCents,
      currency: reservation.currency,
      paymentIntentId,
      refundId,
      ...(reservation.refundReason ? { reason: reservation.refundReason } : {}),
    });
  let refund: { id: string; status: string | null };
  try {
    refund = await stripe.refunds.create(
      { payment_intent: paymentIntentId },
      { idempotencyKey: `refund-${reservationId}` },
    );
  } catch (error) {
    // After Stripe's 24 h idempotency window a retry finds the charge already refunded: finish with the refund that exists
    if ((error as { code?: unknown } | null)?.code !== 'charge_already_refunded') throw error;
    const refunds = (await stripe.refunds.list({ payment_intent: paymentIntentId, limit: 100 }))
      .data;
    const existing = refunds.find((r) => r.status === 'succeeded');
    if (existing) {
      await markRefunded(reservation._id, existing.id);
      return 'refunded';
    }
    // A refund is under way: record it, so the sweep sees `REFUND_CREATED` and stops calling Stripe; the webhook finishes it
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
