import { z } from 'zod';
import { RESERVATION_STATUSES, type ReservationStatus } from '@revamp/shared-types';

// Buying a lot (REV-234). The reservation state machine is one table, like LOT_TRANSITIONS: every write of
// `LotReservation.status` is a compare-and-set on `status: { $in: reservationStatusesInto(to) }`.

/**
 * - PENDING: reserved, waiting for the payment. PAID (REV-235): paid, the site is being re-checked; never expires.
 * - SUCCEEDED: re-check passed and the right granted (final).
 * - EXPIRED / CANCELED: the reservation ended unpaid; a payment that arrives later goes to REFUNDING.
 * - REFUNDING: a paid reservation that could not grant; REFUNDED (final) once Stripe confirmed.
 */
export const RESERVATION_TRANSITIONS: Readonly<
  Record<ReservationStatus, readonly ReservationStatus[]>
> = {
  PENDING: ['PAID', 'EXPIRED', 'CANCELED', 'REFUNDING'],
  PAID: ['SUCCEEDED', 'REFUNDING'],
  SUCCEEDED: [],
  EXPIRED: ['REFUNDING'],
  CANCELED: ['REFUNDING'],
  REFUNDING: ['REFUNDED'],
  REFUNDED: [],
};

const isReservationStatus = (status: unknown): status is ReservationStatus =>
  (RESERVATION_STATUSES as readonly unknown[]).includes(status);

/** True when a reservation in `from` may move to `to` */
export function canReservationTransition(
  from: string | null | undefined,
  to: ReservationStatus,
): boolean {
  return isReservationStatus(from) && RESERVATION_TRANSITIONS[from].includes(to);
}

/** The statuses a reservation may move to `to` from, for an atomic `status: { $in: ... }` filter */
export function reservationStatusesInto(to: ReservationStatus): ReservationStatus[] {
  return RESERVATION_STATUSES.filter((status) => canReservationTransition(status, to));
}

const objectIdString = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');

export const LotIdParamsSchema = z.object({ id: objectIdString });

export const ReservationIdParamsSchema = z.object({ id: objectIdString });

/** The fields the webhook reads from a PaymentIntent in `event.data.object`; anything else is ignored */
export const StripePaymentIntentEventSchema = z.object({
  id: z.string().min(1),
  amount: z.number().int().min(0),
  currency: z.string().min(3).max(3),
  metadata: z.object({ reservationId: objectIdString }),
});
export type StripePaymentIntentEvent = z.infer<typeof StripePaymentIntentEventSchema>;

/** The fields the webhook reads from a Refund in `refund.updated` / `refund.failed`; the reservation is found by the PaymentIntent */
export const StripeRefundEventSchema = z.object({
  id: z.string().min(1),
  status: z.string().min(1),
  payment_intent: z.string().min(1),
  amount: z.number().int().min(0),
  currency: z.string().min(3).max(3),
  failure_reason: z.string().nullish(),
  /** REV-258: a partial refund carries `rightRefundId` and `rightId` */
  metadata: z.record(z.string(), z.string()).nullish(),
});
export type StripeRefundEvent = z.infer<typeof StripeRefundEventSchema>;

export interface PurchaseSettings {
  /** How long an unpaid reservation holds the lot */
  reservationMinutes: number;
  /** The most purchased rights (active) plus pending reservations one studio may have at once */
  maxPurchasedRights: number;
}

export const DEFAULT_PURCHASE_SETTINGS: PurchaseSettings = {
  reservationMinutes: 10,
  maxPurchasedRights: 10,
};

const PurchaseSettingsSchema = z.object({
  reservationMinutes: z.number().int().min(2).max(60),
  maxPurchasedRights: z.number().int().min(1).max(1000),
});

/** Reads LOT_RESERVATION_MINUTES and MAX_PURCHASED_RIGHTS_PER_STUDIO; an empty string counts as unset. Throws on a bad value. */
export function purchaseSettingsFromEnv(env: Record<string, string | undefined>): PurchaseSettings {
  const num = (name: string, fallback: number): number => {
    const v = env[name]?.trim();
    return v === undefined || v === '' ? fallback : Number(v);
  };
  return PurchaseSettingsSchema.parse({
    reservationMinutes: num(
      'LOT_RESERVATION_MINUTES',
      DEFAULT_PURCHASE_SETTINGS.reservationMinutes,
    ),
    maxPurchasedRights: num(
      'MAX_PURCHASED_RIGHTS_PER_STUDIO',
      DEFAULT_PURCHASE_SETTINGS.maxPurchasedRights,
    ),
  });
}
