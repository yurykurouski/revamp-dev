import type Stripe from 'stripe';
import type { IReservationView, IReserveLotResponse } from '@revamp/shared-types';
import {
  LotPurchaseError,
  appendLedgerEntry,
  attachPaymentIntent,
  cancelLotReservation,
  markRefunded,
  markReservationPaid,
  markRightRefundFailed,
  markRightRefundSucceeded,
  reserveLot,
  type ILotReservationDocument,
  hasRefundCreated,
} from '@revamp/db';
import {
  StripePaymentIntentEventSchema,
  StripeRefundEventSchema,
  rightRefundStatusesInto,
  type StripeRefundEvent,
} from '@revamp/validation';
import { env, inboundPlacement, lotPriceDecayPercent, purchaseSettings } from '../../config/env.js';
import { reservationByPaymentIntent, rightRefundByRefundId } from '../../data/payment-lookup.js';
import { tenantIdOf, type TenantScope } from '../../data/tenant-scope.js';
import { AppError } from '../../middlewares/errorHandler.js';
import {
  addLotReservationExpiryJob,
  addPurchaseVerificationJob,
} from '../../queues/lot-reservation.queue.js';
import { AUDIT_ENQUEUE_TIMEOUT_MS } from '../audit-enqueue.js';
import { currentPriceOfLot } from '../lot.service.js';
import { withTimeout } from '../with-timeout.js';
import { getPaymentGateway, type PaymentGateway } from './stripe-gateway.js';

// REV-234: buying a lot. The transactions are in `@revamp/db` (`lot-purchase.ts`); this file is the API's side: it talks to
// Stripe through the gateway, queues the expiry and generation jobs and maps refusals to the one error format. Nothing
// here logs a key, a client secret or a signature.

const requireGateway = (): PaymentGateway => {
  const gateway = getPaymentGateway();
  if (!gateway)
    throw new AppError(
      503,
      'PAYMENTS_NOT_CONFIGURED',
      'Payments are not configured on this server',
    );
  return gateway;
};

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Reserves an OPEN lot for the studio and creates its PaymentIntent. Without Stripe keys nothing is written (503). The
 * reservation is the idempotency key of the PaymentIntent; when Stripe fails the reservation is canceled and the lot
 * reopens (502). The client secret goes to the studio's browser once: it is never stored or logged.
 */
export async function reserveLotForStudio(
  scope: TenantScope,
  userId: string,
  lotId: string,
  deps: { decayPercent?: number } = {},
): Promise<IReserveLotResponse> {
  const gateway = requireGateway();
  const tenantId = tenantIdOf(scope);
  let reserved;
  try {
    reserved = await reserveLot({
      lotId,
      tenantId,
      userId,
      minutes: purchaseSettings.reservationMinutes,
      maxPurchasedRights: purchaseSettings.maxPurchasedRights,
      // REV-242: the studio pays the price of this moment; it is stored on the reservation and never changes
      priceOf: (lot, now) => currentPriceOfLot(lot, now, deps.decayPercent ?? lotPriceDecayPercent),
    });
  } catch (error) {
    if (error instanceof LotPurchaseError) throw new AppError(409, error.code, error.message);
    throw error;
  }
  const { reservation } = reserved;
  const reservationId = String(reservation._id);

  let intent: { id: string; clientSecret: string };
  try {
    intent = await gateway.createPaymentIntent(
      {
        amountCents: reservation.amountCents,
        currency: reservation.currency,
        reservationId,
        lotId,
        tenantId,
      },
      `reserve-${reservationId}`,
    );
    if (!(await attachPaymentIntent(reservation._id, intent.id)))
      throw new Error('the reservation already has a payment');
  } catch (error) {
    console.error(
      `[Payments] Could not create the payment of reservation ${reservationId}: ${message(error)}`,
    );
    await cancelLotReservation(reservation._id, tenantId, { inbound: inboundPlacement }).catch(
      (cancelError: unknown) =>
        console.error(
          `[Payments] Could not cancel reservation ${reservationId}: ${message(cancelError)}`,
        ),
    );
    throw new AppError(
      502,
      'PAYMENT_PROVIDER_ERROR',
      'The payment provider could not start the payment. Try again.',
    );
  }

  await appendLedgerEntry({
    tenantId,
    reservationId: reservation._id,
    lotId: reservation.lotId,
    type: 'PAYMENT_CREATED',
    amountCents: reservation.amountCents,
    currency: reservation.currency,
    paymentIntentId: intent.id,
  }).catch((error: unknown) =>
    console.error(
      `[Payments] Could not write the ledger entry of reservation ${reservationId}: ${message(error)}`,
    ),
  );

  // A lost job is covered by the workers' startup sweep and by the late-payment refund, so a failure is not fatal
  try {
    await withTimeout(
      addLotReservationExpiryJob(
        { reservationId, tenantId },
        reservation.expiresAt.getTime() - Date.now(),
      ),
      AUDIT_ENQUEUE_TIMEOUT_MS,
      'Lot reservation queue',
    );
  } catch (error) {
    console.error(
      `[Payments] Could not queue the expiry of reservation ${reservationId}: ${message(error)}`,
    );
  }

  return {
    reservationId,
    clientSecret: intent.clientSecret,
    ...(env.STRIPE_PUBLISHABLE_KEY ? { publishableKey: env.STRIPE_PUBLISHABLE_KEY } : {}),
    expiresAt: reservation.expiresAt.toISOString(),
    amountCents: reservation.amountCents,
    currency: reservation.currency,
  };
}

async function ownReservation(scope: TenantScope, id: string): Promise<ILotReservationDocument> {
  const reservation = await scope.reservations.findById(id).exec();
  if (!reservation) throw new AppError(404, 'RESERVATION_NOT_FOUND', 'Reservation not found');
  return reservation;
}

/** The studio's own reservation; while PENDING and not over it carries a fresh client secret so a reloaded page can pay */
export async function getReservationForStudio(
  scope: TenantScope,
  id: string,
  canPay: boolean,
): Promise<IReservationView> {
  const reservation = await ownReservation(scope, id);
  let clientSecret: string | undefined;
  // Only a member who can pay (owner, operator) gets the client secret; a viewer reads the same body without it
  if (
    canPay &&
    reservation.status === 'PENDING' &&
    reservation.paymentIntentId &&
    reservation.expiresAt.getTime() > Date.now()
  ) {
    const gateway = getPaymentGateway();
    if (gateway) {
      try {
        clientSecret = await gateway.retrieveClientSecret(reservation.paymentIntentId);
      } catch (error) {
        console.error(
          `[Payments] Could not read the payment of reservation ${id}: ${message(error)}`,
        );
        throw new AppError(
          502,
          'PAYMENT_PROVIDER_ERROR',
          'The payment provider is not answering. Try again.',
        );
      }
    }
  }
  return {
    id: String(reservation._id),
    lotId: String(reservation.lotId),
    status: reservation.status,
    expiresAt: reservation.expiresAt.toISOString(),
    amountCents: reservation.amountCents,
    currency: reservation.currency,
    ...(reservation.leadId ? { leadId: String(reservation.leadId) } : {}),
    ...(reservation.refundReason ? { refundReason: reservation.refundReason } : {}),
    ...(reservation.invalidReason ? { invalidReason: reservation.invalidReason } : {}),
    ...(reservation.status === 'SUCCEEDED' && reservation.mvpQueued !== undefined
      ? { mvpQueued: reservation.mvpQueued }
      : {}),
    ...(clientSecret ? { clientSecret } : {}),
  };
}

/**
 * The studio gives its PENDING reservation up: the lot reopens and the PaymentIntent is canceled. A payment that still
 * succeeds (`already_succeeded`, or a cancel that failed) is refunded by the webhook (reason `canceled`).
 */
export async function cancelReservationForStudio(
  scope: TenantScope,
  id: string,
): Promise<{ status: 'CANCELED' }> {
  const reservation = await ownReservation(scope, id);
  const ended = await cancelLotReservation(reservation._id, tenantIdOf(scope), {
    inbound: inboundPlacement,
  });
  if (!ended.ended)
    throw new AppError(409, 'RESERVATION_NOT_PENDING', 'The reservation is not pending any more');
  const gateway = getPaymentGateway();
  if (gateway && ended.paymentIntentId) {
    await gateway
      .cancelPaymentIntent(ended.paymentIntentId)
      .catch((error: unknown) =>
        console.error(
          `[Payments] Could not cancel the payment of reservation ${id}: ${message(error)}`,
        ),
      );
  }
  return { status: 'CANCELED' };
}

// ----- the Stripe webhook ---------------------------------------------------------------------------------------------

const clip = (text: unknown): string | undefined =>
  typeof text === 'string' && text.trim() ? text.trim().slice(0, 300) : undefined;

async function refundPayment(
  gateway: PaymentGateway,
  reservation: ILotReservationDocument,
  paymentIntentId: string,
): Promise<void> {
  // REV-241: once the first refund was recorded the workers' sweep owns every retry (3 at most, an hour apart, each with its
  // own key and ledger entry); a call here would replay the failed refund or, after Stripe's 24 h window, make one the ledger
  // cannot record
  if (await hasRefundCreated(reservation._id)) return;
  let refund: { id: string; status: string };
  try {
    // Stripe's idempotency key makes a retried refund return the same refund; the ledger entry is written once
    refund = await gateway.refund(paymentIntentId, `refund-${String(reservation._id)}`);
  } catch (error) {
    // After Stripe's 24 h idempotency window a retry finds the charge already refunded: finish with the refund that exists
    if ((error as { code?: unknown } | null)?.code !== 'charge_already_refunded') throw error;
    const existing = (await gateway.listRefunds(paymentIntentId)).find(
      (r) => r.status === 'succeeded',
    );
    // None succeeded yet: nothing new to record, the refund.updated event finishes the reservation
    if (existing) await markRefunded(reservation._id, existing.id);
    return;
  }
  await appendLedgerEntry({
    tenantId: reservation.tenantId,
    reservationId: reservation._id,
    lotId: reservation.lotId,
    type: 'REFUND_CREATED',
    amountCents: reservation.amountCents,
    currency: reservation.currency,
    paymentIntentId,
    refundId: refund.id,
    ...(reservation.refundReason ? { reason: reservation.refundReason } : {}),
  });
  // A pending refund is finished by its refund.updated event
  if (refund.status === 'succeeded') await markRefunded(reservation._id, refund.id);
}

/**
 * REV-258: the event of a partial refund (the unused part of a purchased right). Succeeded and failed move the
 * `RightRefund` and write their ledger entry; the reservation is never touched, it stays SUCCEEDED.
 */
async function handlePartialRefundEvent(
  event: Stripe.Event,
  refund: StripeRefundEvent,
): Promise<void> {
  if (refund.status === 'succeeded') {
    await markRightRefundSucceeded({
      refundId: refund.id,
      stripeEventId: event.id,
      into: rightRefundStatusesInto('SUCCEEDED'),
    });
    return;
  }
  if (refund.status !== 'failed' && refund.status !== 'canceled') return;
  const failed = await markRightRefundFailed({
    refundId: refund.id,
    stripeEventId: event.id,
    failure: {
      code: `stripe_${refund.status}`,
      message: clip(refund.failure_reason) ?? `The refund was ${refund.status}`,
    },
    into: rightRefundStatusesInto('FAILED'),
  });
  if (failed)
    console.error(
      `[Payments] The partial refund ${String(failed._id)} of right ${String(failed.rightId)} ${refund.status}`,
    );
}

/** `refund.updated` / `refund.failed`: succeeded finishes the reservation; failed or canceled is recorded and left REFUNDING */
async function handleRefundEvent(event: Stripe.Event): Promise<void> {
  const refund = StripeRefundEventSchema.safeParse(event.data.object);
  if (!refund.success) return;
  // REV-258: a partial refund is found by its refund id first, or its event would be taken for a full refund of the reservation
  if (await rightRefundByRefundId(refund.data.id))
    return handlePartialRefundEvent(event, refund.data);
  // The worker made the refund but has not written CREATED yet: Stripe retries the event later
  if (refund.data.metadata?.['rightRefundId'])
    throw new Error('The partial refund is not recorded yet; Stripe will retry');
  const found = await reservationByPaymentIntent(refund.data.payment_intent);
  if (!found) return;
  if (refund.data.status === 'succeeded') {
    await markRefunded(found._id, refund.data.id);
    return;
  }
  if (refund.data.status !== 'failed' && refund.data.status !== 'canceled') return;
  await appendLedgerEntry({
    tenantId: found.tenantId,
    reservationId: found._id,
    lotId: found.lotId,
    type: 'REFUND_FAILED',
    amountCents: refund.data.amount,
    currency: refund.data.currency,
    paymentIntentId: refund.data.payment_intent,
    refundId: refund.data.id,
    stripeEventId: event.id,
    ...(clip(refund.data.failure_reason) ? { reason: clip(refund.data.failure_reason)! } : {}),
  });
  console.error(
    `[Payments] The refund of reservation ${String(found._id)} ${refund.data.status}; it stays REFUNDING`,
  );
}

/**
 * Handles one verified Stripe event. Every step is idempotent (compare-and-set in the database, Stripe idempotency keys,
 * ledger uniqueness), so a retried or duplicated event changes nothing the second time. An error is thrown, so the route
 * answers 500 and Stripe retries; events that are not ours are ignored.
 */
export async function handleStripeEvent(
  event: Stripe.Event,
  gateway: PaymentGateway,
): Promise<void> {
  // `refund.updated` is the event Stripe 23 documents for a Refund object (`charge.refund.updated` is the legacy charge-side one)
  if (event.type === 'refund.updated' || event.type === 'refund.failed')
    return handleRefundEvent(event);
  if (
    event.type !== 'payment_intent.succeeded' &&
    event.type !== 'payment_intent.payment_failed' &&
    event.type !== 'payment_intent.canceled'
  ) {
    return;
  }
  const intent = StripePaymentIntentEventSchema.safeParse(event.data.object);
  if (!intent.success) return;
  const found = await reservationByPaymentIntent(intent.data.id);
  if (!found || String(found._id) !== intent.data.metadata.reservationId) return;
  const base = {
    tenantId: found.tenantId,
    reservationId: found._id,
    lotId: found.lotId,
    amountCents: intent.data.amount,
    currency: intent.data.currency,
    paymentIntentId: intent.data.id,
    stripeEventId: event.id,
  };

  if (event.type === 'payment_intent.payment_failed') {
    const error = (event.data.object as { last_payment_error?: { message?: unknown } })
      .last_payment_error;
    const reason = clip(error?.message);
    await appendLedgerEntry({ ...base, type: 'PAYMENT_FAILED', ...(reason ? { reason } : {}) });
    return;
  }
  if (event.type === 'payment_intent.canceled') {
    const reason = clip(
      (event.data.object as { cancellation_reason?: unknown }).cancellation_reason,
    );
    await appendLedgerEntry({ ...base, type: 'PAYMENT_CANCELED', ...(reason ? { reason } : {}) });
    return;
  }

  // REV-235: the payment only moves the reservation to PAID; the workers re-check the business's site and then grant the
  // right (or refund). The webhook grants nothing and queues no MVP generation.
  const result = await markReservationPaid({
    paymentIntentId: intent.data.id,
    eventId: event.id,
    amountCents: intent.data.amount,
    currency: intent.data.currency,
    inbound: inboundPlacement,
  });
  if (result.outcome === 'paid') {
    // A lost job is covered by the workers' sweep (a PAID reservation without a check job is queued again), so a failure is not fatal
    const reservationId = String(result.reservation._id);
    try {
      await withTimeout(
        addPurchaseVerificationJob({
          reservationId,
          tenantId: String(result.reservation.tenantId),
        }),
        AUDIT_ENQUEUE_TIMEOUT_MS,
        'Lot reservation queue',
      );
    } catch (error) {
      console.error(
        `[Payments] Could not queue the site check of reservation ${reservationId}: ${message(error)}`,
      );
    }
    return;
  }
  if (result.outcome === 'refund') {
    await refundPayment(gateway, result.reservation, intent.data.id);
    return;
  }
  // Already PAID, SUCCEEDED or REFUNDED: nothing to do. A REFUNDING reservation whose refund failed is refunded again
  // (Stripe's idempotency key and the ledger make that safe), so a redelivered event still finishes it
  if (found.status === 'REFUNDING') await refundPayment(gateway, found, intent.data.id);
}
