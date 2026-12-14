import type { Types } from 'mongoose';
import type { LedgerEntryType } from '@revamp/shared-types';
import { LedgerEntry } from './models/LedgerEntry.model.js';
import { LotReservation } from './models/LotReservation.model.js';

// REV-241: a full refund that Stripe reports failed is retried, three times at most and at least an hour apart, and is then
// listed for the platform admin. This file only reads: the Stripe calls are the workers' (`stripe-refund.ts`), every attempt
// is one append-only ledger entry (`REFUND_RETRY_CREATED`, or `REFUND_FAILED` when Stripe refuses the request) with its
// `attempt`, and the unique index `refund_attempt_once` writes each once. Cross-tenant on purpose: the API's tenant guard
// keeps `LotReservation` and `LedgerEntry` out of the API, so its admin route reads the exhausted list through here.

/** Retries after the first refund; the ticket fixes it */
export const REFUND_RETRY_LIMIT = 3;
/** The least time between a failure and the next attempt */
export const REFUND_RETRY_SPACING_MS = 3_600_000;

const REFUND_ENTRY_TYPES: LedgerEntryType[] = [
  'REFUND_CREATED',
  'REFUND_RETRY_CREATED',
  'REFUND_FAILED',
];

/** The part of a ledger entry the retry rule reads */
export interface RefundEntryLike {
  _id?: unknown;
  type: string;
  createdAt: Date;
  attempt?: number | null;
  refundId?: string | null;
  reason?: string | null;
}

export interface RefundRetryState {
  /** The highest `attempt` among the entries (0 when none): the current attempt, retries that reached Stripe or were refused */
  attemptsMade: number;
  /** The failure entry of the current attempt, if it failed (the admin's reason and time come from it) */
  failure: RefundEntryLike | null;
  /** Due now: the first refund exists, the current attempt failed, the newest refund entry is at least an hour old and fewer than three retries were made */
  due: boolean;
  /** The current attempt failed and three retries were made: nobody retries it, the admin sees it */
  exhausted: boolean;
}

const idText = (id: unknown): string => String(id ?? '');
const byTime = (a: RefundEntryLike, b: RefundEntryLike): number =>
  a.createdAt.getTime() - b.createdAt.getTime() || idText(a._id).localeCompare(idText(b._id));

/**
 * The retry state of one reservation from its ledger entries (any order, any type: other types are ignored). The current
 * attempt is the highest `attempt` (0 is the `REFUND_CREATED`). It failed when its created entry's `refundId` has a
 * `REFUND_FAILED` of the same refund in any order (the webhook can be written before the worker's entry, and a late failure
 * of an older refund must not fail a newer pending one), or when Stripe refused the attempt's request (a `REFUND_FAILED` with
 * that `attempt` and no created entry).
 */
export function refundRetryState(entries: RefundEntryLike[], now: Date): RefundRetryState {
  const refundEntries = entries
    .filter((e) => REFUND_ENTRY_TYPES.includes(e.type as LedgerEntryType))
    .sort(byTime);
  const newest = refundEntries[refundEntries.length - 1] ?? null;
  const attemptsMade = refundEntries.reduce((max, e) => Math.max(max, e.attempt ?? 0), 0);
  const hasCreated = refundEntries.some((e) => e.type === 'REFUND_CREATED');
  const created = refundEntries.find((e) =>
    attemptsMade === 0
      ? e.type === 'REFUND_CREATED'
      : e.type === 'REFUND_RETRY_CREATED' && e.attempt === attemptsMade,
  );
  const failures = refundEntries.filter((e) => e.type === 'REFUND_FAILED');
  const failure =
    (created
      ? created.refundId
        ? failures.filter((f) => f.refundId === created.refundId).pop()
        : undefined
      : attemptsMade > 0
        ? failures.filter((f) => f.attempt === attemptsMade).pop()
        : undefined) ?? null;
  const oldEnough =
    newest !== null && now.getTime() - newest.createdAt.getTime() >= REFUND_RETRY_SPACING_MS;
  return {
    attemptsMade,
    failure,
    due: hasCreated && failure !== null && oldEnough && attemptsMade < REFUND_RETRY_LIMIT,
    exhausted: failure !== null && attemptsMade >= REFUND_RETRY_LIMIT,
  };
}

async function refundingWithEntries(): Promise<
  {
    reservation: {
      _id: Types.ObjectId;
      tenantId: Types.ObjectId;
      lotId: Types.ObjectId;
      amountCents: number;
      currency: string;
      paymentIntentId?: string;
    };
    entries: RefundEntryLike[];
  }[]
> {
  const reservations = await LotReservation.find({
    status: 'REFUNDING',
    paymentIntentId: { $exists: true },
  }).lean();
  if (reservations.length === 0) return [];
  const entries = await LedgerEntry.find({
    reservationId: { $in: reservations.map((r) => r._id) },
    type: { $in: REFUND_ENTRY_TYPES },
  })
    .sort({ createdAt: 1, _id: 1 })
    .lean();
  const byReservation = new Map<string, RefundEntryLike[]>();
  for (const e of entries) {
    const key = String(e.reservationId);
    byReservation.set(key, [...(byReservation.get(key) ?? []), e]);
  }
  return reservations.map((reservation) => ({
    reservation,
    entries: byReservation.get(String(reservation._id)) ?? [],
  }));
}

export interface RefundToRetry {
  reservationId: string;
  paymentIntentId: string;
  /** 1 to 3: the next attempt, `refund-<reservationId>-<attempt>` is its idempotency key */
  attempt: number;
}

/** REFUNDING reservations whose refund failed over an hour ago and have retries left, with the attempt to make */
export async function listRefundsToRetry(now: Date = new Date()): Promise<RefundToRetry[]> {
  const result: RefundToRetry[] = [];
  for (const { reservation, entries } of await refundingWithEntries()) {
    const state = refundRetryState(entries, now);
    if (state.due)
      result.push({
        reservationId: String(reservation._id),
        paymentIntentId: reservation.paymentIntentId!,
        attempt: state.attemptsMade + 1,
      });
  }
  return result;
}

/** One failed refund for the platform admin: no card data, the PaymentIntent id is what the admin looks for in Stripe */
export interface ExhaustedRefund {
  reservationId: string;
  tenantId: string;
  lotId: string;
  amountCents: number;
  currency: string;
  /** Retries made (3) */
  attempts: number;
  /** The current attempt failure's reason (Stripe's error code, or the event's failure reason), if it has one */
  reason?: string;
  lastFailedAt: Date;
  paymentIntentId: string;
}

/** REFUNDING reservations whose refund failed and whose three retries are spent, the newest failure first */
export async function listExhaustedRefunds(): Promise<ExhaustedRefund[]> {
  const result: ExhaustedRefund[] = [];
  for (const { reservation, entries } of await refundingWithEntries()) {
    const state = refundRetryState(entries, new Date());
    if (!state.exhausted || !state.failure) continue;
    result.push({
      reservationId: String(reservation._id),
      tenantId: String(reservation.tenantId),
      lotId: String(reservation.lotId),
      amountCents: reservation.amountCents,
      currency: reservation.currency,
      attempts: state.attemptsMade,
      ...(state.failure.reason ? { reason: state.failure.reason } : {}),
      lastFailedAt: state.failure.createdAt,
      paymentIntentId: reservation.paymentIntentId!,
    });
  }
  return result.sort((a, b) => b.lastFailedAt.getTime() - a.lastFailedAt.getTime());
}

/** Whether the first refund of the reservation was recorded: the API then leaves every retry to the workers' sweep */
export async function hasRefundCreated(reservationId: Types.ObjectId | string): Promise<boolean> {
  return (await LedgerEntry.countDocuments({ reservationId, type: 'REFUND_CREATED' })) > 0;
}
