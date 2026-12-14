import mongoose, { Schema, Document, Model, Types } from 'mongoose';
import { LEDGER_ENTRY_TYPES, type LedgerEntryType } from '@revamp/shared-types';

/**
 * REV-234: one payment event, append-only. Entries are never updated or deleted: the hooks below refuse every update and
 * delete path of Mongoose, and `appendLedgerEntry` (`ledger.ts`) is the only writer. Tenant-owned.
 */
export interface ILedgerEntryDocument extends Document {
  tenantId: Types.ObjectId;
  reservationId: Types.ObjectId;
  lotId: Types.ObjectId;
  type: LedgerEntryType;
  amountCents: number;
  currency: string;
  paymentIntentId?: string;
  refundId?: string;
  /** Stripe's event id: a replayed event writes nothing (unique) */
  stripeEventId?: string;
  reason?: string;
  /** REV-241: the retry number (1 to 3) of a full refund: on `REFUND_RETRY_CREATED`, and on the `REFUND_FAILED` a refused retry writes */
  attempt?: number;
  createdAt: Date;
}

/** Thrown by every Mongoose update or delete of a ledger entry */
export class LedgerAppendOnlyError extends Error {
  constructor(operation: string) {
    super(`Ledger entries are append-only: ${operation} is not allowed`);
    this.name = 'LedgerAppendOnlyError';
  }
}

const LedgerEntrySchema = new Schema<ILedgerEntryDocument>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    reservationId: { type: Schema.Types.ObjectId, ref: 'LotReservation', required: true },
    lotId: { type: Schema.Types.ObjectId, ref: 'Lot', required: true },
    type: { type: String, enum: [...LEDGER_ENTRY_TYPES], required: true },
    amountCents: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true, uppercase: true, trim: true },
    paymentIntentId: { type: String },
    refundId: { type: String },
    stripeEventId: { type: String },
    reason: { type: String, maxlength: 300 },
    attempt: { type: Number, min: 1, max: 3, validate: Number.isInteger },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

const BLOCKED_QUERY_OPERATIONS = [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'findOneAndReplace',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
] as const;

for (const operation of BLOCKED_QUERY_OPERATIONS) {
  LedgerEntrySchema.pre(operation, function () {
    throw new LedgerAppendOnlyError(operation);
  });
}
// Document forms: `doc.deleteOne()` and `doc.save()` on an entry that already exists
LedgerEntrySchema.pre('deleteOne', { document: true, query: false }, function () {
  throw new LedgerAppendOnlyError('deleteOne');
});
LedgerEntrySchema.pre('save', function () {
  if (!this.isNew) throw new LedgerAppendOnlyError('save of an existing entry');
});

LedgerEntrySchema.index({ tenantId: 1, createdAt: -1 });
LedgerEntrySchema.index({ reservationId: 1, createdAt: 1 });
LedgerEntrySchema.index({ stripeEventId: 1 }, { unique: true, sparse: true });
// A reservation has one PaymentIntent: its creation, success and refund are written once (a retried job writes nothing twice)
LedgerEntrySchema.index(
  { reservationId: 1, type: 1 },
  {
    unique: true,
    partialFilterExpression: {
      type: {
        $in: [
          'PAYMENT_CREATED',
          'PAYMENT_SUCCEEDED',
          'BUSINESS_INVALID',
          'REFUND_CREATED',
          'REFUND_SUCCEEDED',
        ],
      },
    },
  },
);

// REV-258: the partial refund of one reservation, once each. A second index with another key order, because Mongoose
// cannot change the index above once it exists in a database
LedgerEntrySchema.index(
  { type: 1, reservationId: 1 },
  {
    name: 'partial_refund_once',
    unique: true,
    partialFilterExpression: {
      type: {
        $in: ['PARTIAL_REFUND_CREATED', 'PARTIAL_REFUND_SUCCEEDED', 'PARTIAL_REFUND_FAILED'],
      },
    },
  },
);

// REV-241: each retry of a failed full refund, once. A third index (the first cannot change once it exists): the key adds
// `attempt`, and the filter keeps out the webhook's `REFUND_FAILED` (one per Stripe event, it carries no `attempt`)
LedgerEntrySchema.index(
  { reservationId: 1, type: 1, attempt: 1 },
  {
    name: 'refund_attempt_once',
    unique: true,
    partialFilterExpression: {
      type: { $in: ['REFUND_RETRY_CREATED', 'REFUND_FAILED'] },
      attempt: { $exists: true },
    },
  },
);

export const LedgerEntry: Model<ILedgerEntryDocument> =
  (mongoose.models.LedgerEntry as Model<ILedgerEntryDocument>) ||
  mongoose.model<ILedgerEntryDocument>('LedgerEntry', LedgerEntrySchema);
