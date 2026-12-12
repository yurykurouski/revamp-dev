import mongoose, { type ClientSession, type Types } from 'mongoose';
import {
  PURCHASED_RIGHT_SOURCES,
  type RightRefundCause,
  type RightRefundStatus,
} from '@revamp/shared-types';
import { appendLedgerEntry } from './ledger.js';
import type { IContactRightDocument } from './models/ContactRight.model.js';
import { LotReservation } from './models/LotReservation.model.js';
import { RightRefund, type IRightRefundDocument } from './models/RightRefund.model.js';

// REV-258: the partial refund of a purchased right that ended early. A row is written PENDING inside the opt-out
// transaction (`optOutInSession`); a worker job makes the Stripe call after the commit; every move of `status` is one
// transaction with an atomic `status: { $in: into }` filter and its ledger entry. `@revamp/db` does not depend on
// `@revamp/validation`, so the caller passes `into` (`rightRefundStatusesInto(...)`).

/** REV-258: the unused part of a purchased right, in whole cents, rounded down (BigInt: price x ms can pass 2^53) */
export function proRataRefundCents(i: {
  priceCents: number;
  grantedAt: Date;
  expiresAt: Date;
  endedAt: Date;
}): number {
  const total = i.expiresAt.getTime() - i.grantedAt.getTime();
  if (!(total > 0) || !(i.priceCents > 0)) return 0;
  // Clamped to [0, total]: a clock that runs backwards gives the full price, never more
  const unused = Math.min(total, Math.max(0, i.expiresAt.getTime() - i.endedAt.getTime()));
  return Number((BigInt(Math.trunc(i.priceCents)) * BigInt(unused)) / BigInt(total));
}

/**
 * Writes the PENDING refund of a right that was just ended, inside the caller's transaction. Returns null (and writes
 * nothing) when the right was not bought, has no SUCCEEDED reservation (logged by id), has nothing left to refund or
 * already has a refund. It never calls Stripe.
 */
export async function writePendingRightRefund(i: {
  right: IContactRightDocument;
  endedAt: Date;
  cause: RightRefundCause;
  session: ClientSession;
}): Promise<IRightRefundDocument | null> {
  const { right, session } = i;
  if (!(PURCHASED_RIGHT_SOURCES as readonly string[]).includes(right.source)) return null;
  const reservation = await LotReservation.findOne(
    { rightId: right._id, status: 'SUCCEEDED' },
    null,
    { session },
  );
  if (!reservation) {
    console.error(
      `[Refund] Purchased right ${String(right._id)} has no SUCCEEDED reservation; no refund was written`,
    );
    return null;
  }
  const amountCents = proRataRefundCents({
    priceCents: reservation.amountCents,
    grantedAt: right.grantedAt,
    expiresAt: right.expiresAt,
    endedAt: i.endedAt,
  });
  if (amountCents < 1) return null;
  // The unique index on `rightId` is the second guard; a duplicate there would abort the transaction
  if (await RightRefund.exists({ rightId: right._id }).session(session)) return null;
  const [row] = await RightRefund.create(
    [
      {
        tenantId: right.tenantId,
        rightId: right._id,
        reservationId: reservation._id,
        lotId: reservation.lotId,
        businessId: right.businessId,
        paymentIntentId: reservation.paymentIntentId,
        amountCents,
        priceCents: reservation.amountCents,
        currency: reservation.currency,
        clock: { grantedAt: right.grantedAt, expiresAt: right.expiresAt, endedAt: i.endedAt },
        cause: i.cause,
        status: 'PENDING',
      },
    ],
    { session },
  );
  return row ?? null;
}

type RefundMove = {
  filter: Record<string, unknown>;
  into: readonly RightRefundStatus[];
  to: RightRefundStatus;
  set: (now: Date) => Record<string, unknown>;
  entry: (row: IRightRefundDocument) => {
    type: 'PARTIAL_REFUND_CREATED' | 'PARTIAL_REFUND_SUCCEEDED' | 'PARTIAL_REFUND_FAILED';
    reason?: string;
    refundId?: string;
  };
  stripeEventId?: string;
  now?: Date;
};

/** One compare-and-set of `status` and its ledger entry, in one transaction; null when the row was not in `into` */
async function moveRightRefund(move: RefundMove): Promise<IRightRefundDocument | null> {
  const now = move.now ?? new Date();
  let moved: IRightRefundDocument | null = null;
  await mongoose.connection.transaction(async (session) => {
    moved = null;
    const row = await RightRefund.findOneAndUpdate(
      { ...move.filter, status: { $in: [...move.into] } },
      { $set: { ...move.set(now), status: move.to } },
      { new: true, session },
    );
    if (!row) return;
    const entry = move.entry(row);
    // The compare-and-set guards the append: a duplicate here is a real bug and aborts the transaction
    await appendLedgerEntry(
      {
        tenantId: row.tenantId,
        reservationId: row.reservationId,
        lotId: row.lotId,
        type: entry.type,
        amountCents: row.amountCents,
        currency: row.currency,
        ...(row.paymentIntentId ? { paymentIntentId: row.paymentIntentId } : {}),
        ...((entry.refundId ?? row.refundId) ? { refundId: entry.refundId ?? row.refundId } : {}),
        ...(move.stripeEventId ? { stripeEventId: move.stripeEventId } : {}),
        ...(entry.reason ? { reason: entry.reason } : {}),
      },
      session,
    );
    moved = row;
  });
  return moved;
}

/** PENDING to CREATED: Stripe made the refund `refundId` */
export function markRightRefundCreated(i: {
  id: Types.ObjectId | string;
  refundId: string;
  into: readonly RightRefundStatus[];
  now?: Date;
}): Promise<IRightRefundDocument | null> {
  return moveRightRefund({
    filter: { _id: i.id },
    into: i.into,
    to: 'CREATED',
    set: (now) => ({ refundId: i.refundId, refundCreatedAt: now }),
    entry: (row) => ({ type: 'PARTIAL_REFUND_CREATED', reason: row.cause, refundId: i.refundId }),
    ...(i.now ? { now: i.now } : {}),
  });
}

/** CREATED to SUCCEEDED, found by Stripe's refund id */
export function markRightRefundSucceeded(i: {
  refundId: string;
  stripeEventId?: string;
  into: readonly RightRefundStatus[];
  now?: Date;
}): Promise<IRightRefundDocument | null> {
  return moveRightRefund({
    filter: { refundId: i.refundId },
    into: i.into,
    to: 'SUCCEEDED',
    set: (now) => ({ settledAt: now }),
    entry: () => ({ type: 'PARTIAL_REFUND_SUCCEEDED' }),
    ...(i.stripeEventId ? { stripeEventId: i.stripeEventId } : {}),
    ...(i.now ? { now: i.now } : {}),
  });
}

/** PENDING, CREATED or SUCCEEDED (a refund that later fails) to FAILED, found by row id (no refund exists yet) or by Stripe's refund id */
export function markRightRefundFailed(
  i: ({ id: Types.ObjectId | string } | { refundId: string }) & {
    failure: { code: string; message: string };
    stripeEventId?: string;
    into: readonly RightRefundStatus[];
    now?: Date;
  },
): Promise<IRightRefundDocument | null> {
  return moveRightRefund({
    filter: 'id' in i ? { _id: i.id } : { refundId: i.refundId },
    into: i.into,
    to: 'FAILED',
    set: (now) => ({
      settledAt: now,
      failure: {
        code: i.failure.code.slice(0, 100),
        message: i.failure.message.slice(0, 300),
        at: now,
      },
    }),
    entry: () => ({ type: 'PARTIAL_REFUND_FAILED', reason: i.failure.code.slice(0, 300) }),
    ...(i.stripeEventId ? { stripeEventId: i.stripeEventId } : {}),
    ...(i.now ? { now: i.now } : {}),
  });
}

/** Sweep (d): rows left CREATED since `olderThan` (the refund webhook never arrived); the worker asks Stripe for their status */
export async function createdRightRefundsToCheck(
  olderThan: Date,
  limit = 20,
): Promise<IRightRefundDocument[]> {
  if (limit < 1) return [];
  return RightRefund.find({ status: 'CREATED', updatedAt: { $lt: olderThan } })
    .sort({ updatedAt: 1 })
    .limit(limit);
}

/** The sweep's rows: PENDING and not touched since `olderThan`, oldest first */
export async function pendingRightRefundsToRequeue(
  olderThan: Date,
  limit = 100,
): Promise<IRightRefundDocument[]> {
  if (limit < 1) return [];
  return RightRefund.find({ status: 'PENDING', updatedAt: { $lt: olderThan } })
    .sort({ updatedAt: 1 })
    .limit(limit);
}
