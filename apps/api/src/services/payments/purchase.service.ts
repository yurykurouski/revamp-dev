import type Stripe from 'stripe';
import type { IReservationView, IReserveLotResponse } from '@revamp/shared-types';
import {
  LotPurchaseError,
  appendLedgerEntry,
  attachPaymentIntent,
  cancelLotReservation,
  completeLotPurchase,
  markRefunded,
  reserveLot,
  type DeriveFromAudit,
  type ILotReservationDocument,
} from '@revamp/db';
import { StripePaymentIntentEventSchema, leadFieldsFromAudit } from '@revamp/validation';
import { env, purchaseSettings } from '../../config/env.js';
import { reservationByPaymentIntent } from '../../data/payment-lookup.js';
import { scopeFor, tenantIdOf, type TenantScope } from '../../data/tenant-scope.js';
import { AppError } from '../../middlewares/errorHandler.js';
import { addAiGenerationJob } from '../../queues/ai.queue.js';
import { addLotReservationExpiryJob } from '../../queues/lot-reservation.queue.js';
import { AUDIT_ENQUEUE_TIMEOUT_MS } from '../audit-enqueue.js';
import { withTimeout } from '../with-timeout.js';
import { getPaymentGateway, type PaymentGateway } from './stripe-gateway.js';

// REV-234: buying a lot. The transactions are in `@revamp/db` (`lot-purchase.ts`); this file is the API's side: it talks to
// Stripe through the gateway, queues the expiry and generation jobs and maps refusals to the one error format. Nothing
// here logs a key, a client secret or a signature.

const requireGateway = (): PaymentGateway => {
  const gateway = getPaymentGateway();
  if (!gateway) throw new AppError(503, 'PAYMENTS_NOT_CONFIGURED', 'Payments are not configured on this server');
  return gateway;
};

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Reserves an OPEN lot for the studio and creates its PaymentIntent. Without Stripe keys nothing is written (503). The
 * reservation is the idempotency key of the PaymentIntent; when Stripe fails the reservation is canceled and the lot
 * reopens (502). The client secret goes to the studio's browser once: it is never stored or logged.
 */
export async function reserveLotForStudio(scope: TenantScope, userId: string, lotId: string): Promise<IReserveLotResponse> {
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
      { amountCents: reservation.amountCents, currency: reservation.currency, reservationId, lotId, tenantId },
      `reserve-${reservationId}`,
    );
    if (!(await attachPaymentIntent(reservation._id, intent.id))) throw new Error('the reservation already has a payment');
  } catch (error) {
    console.error(`[Payments] Could not create the payment of reservation ${reservationId}: ${message(error)}`);
    await cancelLotReservation(reservation._id, tenantId).catch((cancelError: unknown) =>
      console.error(`[Payments] Could not cancel reservation ${reservationId}: ${message(cancelError)}`),
    );
    throw new AppError(502, 'PAYMENT_PROVIDER_ERROR', 'The payment provider could not start the payment. Try again.');
  }

  await appendLedgerEntry({
    tenantId,
    reservationId: reservation._id,
    lotId: reservation.lotId,
    type: 'PAYMENT_CREATED',
    amountCents: reservation.amountCents,
    currency: reservation.currency,
    paymentIntentId: intent.id,
  }).catch((error: unknown) => console.error(`[Payments] Could not write the ledger entry of reservation ${reservationId}: ${message(error)}`));

  // A lost job is covered by the workers' startup sweep and by the late-payment refund, so a failure is not fatal
  try {
    await withTimeout(
      addLotReservationExpiryJob({ reservationId, tenantId }, reservation.expiresAt.getTime() - Date.now()),
      AUDIT_ENQUEUE_TIMEOUT_MS,
      'Lot reservation queue',
    );
  } catch (error) {
    console.error(`[Payments] Could not queue the expiry of reservation ${reservationId}: ${message(error)}`);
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
export async function getReservationForStudio(scope: TenantScope, id: string): Promise<IReservationView> {
  const reservation = await ownReservation(scope, id);
  let clientSecret: string | undefined;
  if (reservation.status === 'PENDING' && reservation.paymentIntentId && reservation.expiresAt.getTime() > Date.now()) {
    const gateway = getPaymentGateway();
    if (gateway) {
      try {
        clientSecret = await gateway.retrieveClientSecret(reservation.paymentIntentId);
      } catch (error) {
        console.error(`[Payments] Could not read the payment of reservation ${id}: ${message(error)}`);
        throw new AppError(502, 'PAYMENT_PROVIDER_ERROR', 'The payment provider is not answering. Try again.');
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
    ...(clientSecret ? { clientSecret } : {}),
  };
}

/**
 * The studio gives its PENDING reservation up: the lot reopens and the PaymentIntent is canceled. A payment that still
 * succeeds (`already_succeeded`, or a cancel that failed) is refunded by the webhook (reason `canceled`).
 */
export async function cancelReservationForStudio(scope: TenantScope, id: string): Promise<{ status: 'CANCELED' }> {
  const reservation = await ownReservation(scope, id);
  const ended = await cancelLotReservation(reservation._id, tenantIdOf(scope));
  if (!ended.ended) throw new AppError(409, 'RESERVATION_NOT_PENDING', 'The reservation is not pending any more');
  const gateway = getPaymentGateway();
  if (gateway && ended.paymentIntentId) {
    await gateway.cancelPaymentIntent(ended.paymentIntentId).catch((error: unknown) =>
      console.error(`[Payments] Could not cancel the payment of reservation ${id}: ${message(error)}`),
    );
  }
  return { status: 'CANCELED' };
}

// ----- the Stripe webhook ---------------------------------------------------------------------------------------------

const clip = (text: unknown): string | undefined => (typeof text === 'string' && text.trim() ? text.trim().slice(0, 300) : undefined);

async function refundPayment(gateway: PaymentGateway, reservation: ILotReservationDocument, paymentIntentId: string): Promise<void> {
  // Stripe's idempotency key makes a retried refund return the same refund; the ledger entry is written once
  const refund = await gateway.refund(paymentIntentId, `refund-${String(reservation._id)}`);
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
  await markRefunded(reservation._id, refund.id);
}

/**
 * Handles one verified Stripe event. Every step is idempotent (compare-and-set in the database, Stripe idempotency keys,
 * ledger uniqueness), so a retried or duplicated event changes nothing the second time. An error is thrown, so the route
 * answers 500 and Stripe retries; events that are not ours are ignored.
 */
export async function handleStripeEvent(event: Stripe.Event, gateway: PaymentGateway): Promise<void> {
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
    const error = (event.data.object as { last_payment_error?: { message?: unknown } }).last_payment_error;
    const reason = clip(error?.message);
    await appendLedgerEntry({ ...base, type: 'PAYMENT_FAILED', ...(reason ? { reason } : {}) });
    return;
  }
  if (event.type === 'payment_intent.canceled') {
    const reason = clip((event.data.object as { cancellation_reason?: unknown }).cancellation_reason);
    await appendLedgerEntry({ ...base, type: 'PAYMENT_CANCELED', ...(reason ? { reason } : {}) });
    return;
  }

  const result = await completeLotPurchase({
    paymentIntentId: intent.data.id,
    eventId: event.id,
    amountCents: intent.data.amount,
    currency: intent.data.currency,
    durations: { rightDays: env.CONTACT_RIGHT_DAYS, cooldownDays: env.CONTACT_COOLDOWN_DAYS },
    deriveFromAudit: leadFieldsFromAudit as DeriveFromAudit,
  });
  if (result.outcome === 'granted') {
    // The MVP is generated only now, for the buyer. A failed enqueue leaves the lead AUDITED: the operator can press Generate
    try {
      await withTimeout(
        addAiGenerationJob({
          leadId: String(result.lead._id),
          tenantId: tenantIdOf(scopeFor(result.reservation.tenantId)),
          auditId: String(result.reservation.auditId),
        }),
        AUDIT_ENQUEUE_TIMEOUT_MS,
        'AI generation queue',
      );
    } catch (error) {
      console.error(`[Payments] Could not queue the MVP generation for lead ${String(result.lead._id)}: ${message(error)}`);
    }
    return;
  }
  if (result.outcome === 'refund') await refundPayment(gateway, result.reservation, intent.data.id);
}
