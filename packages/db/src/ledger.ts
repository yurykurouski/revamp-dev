import type { ClientSession, Types } from 'mongoose';
import type { LedgerEntryType } from '@revamp/shared-types';
import { LedgerEntry, type ILedgerEntryDocument } from './models/LedgerEntry.model.js';

// REV-234: the one writer of the append-only payment ledger. Outside this file and the tests, code may only `create`,
// `find` and `countDocuments` on `LedgerEntry` (a static test checks it).

export interface LedgerEntryInput {
  tenantId: Types.ObjectId | string;
  reservationId: Types.ObjectId | string;
  lotId: Types.ObjectId | string;
  type: LedgerEntryType;
  amountCents: number;
  currency: string;
  paymentIntentId?: string;
  refundId?: string;
  stripeEventId?: string;
  reason?: string;
  /** REV-241: 1 to 3, only on the entries of a retried full refund */
  attempt?: number;
}

export type AppendLedgerResult =
  { duplicate: false; entry: ILedgerEntryDocument } | { duplicate: true };

/**
 * Inserts one entry. A replayed Stripe event (same `stripeEventId`) or a second creation, success or refund entry of one
 * reservation is `{ duplicate: true }` and writes nothing. Inside a transaction (`session`) a duplicate aborts the
 * transaction, so a caller in one guards it first (the reservation's compare-and-set does) and a duplicate there throws.
 */
export async function appendLedgerEntry(
  entry: LedgerEntryInput,
  session?: ClientSession,
): Promise<AppendLedgerResult> {
  try {
    const [created] = await LedgerEntry.create([entry], { session });
    return { duplicate: false, entry: created! };
  } catch (error) {
    if (!session && (error as { code?: unknown } | null)?.code === 11000)
      return { duplicate: true };
    throw error;
  }
}
