import mongoose, { Schema, Document, Model, Types } from 'mongoose';
import {
  RIGHT_REFUND_CAUSES,
  RIGHT_REFUND_STATUSES,
  type RightRefundCause,
  type RightRefundStatus,
} from '@revamp/shared-types';

/**
 * REV-258: the refund of the unused part of a purchased right that ended early. Tenant-owned (the buyer's studio).
 * Written PENDING only inside the opt-out transaction (`optOutInSession`), then moved only by `right-refunds.ts`, each
 * move a compare-and-set on `status`. The Stripe call is made by a worker job, never inside a transaction.
 */
export interface IRightRefundDocument extends Document {
  tenantId: Types.ObjectId;
  /** One refund per right (unique) */
  rightId: Types.ObjectId;
  reservationId: Types.ObjectId;
  lotId: Types.ObjectId;
  businessId: Types.ObjectId;
  paymentIntentId?: string;
  /** What the buyer gets back: floor(priceCents x unused / total), at least 1 */
  amountCents: number;
  /** What the buyer paid (the reservation's amount) */
  priceCents: number;
  currency: string;
  /** The clock the amount was computed from */
  clock: { grantedAt: Date; expiresAt: Date; endedAt: Date };
  cause: RightRefundCause;
  status: RightRefundStatus;
  /** Stripe's refund id, set with CREATED */
  refundId?: string;
  refundCreatedAt?: Date;
  settledAt?: Date;
  failure?: { code: string; message: string; at: Date };
  createdAt: Date;
  updatedAt: Date;
}

const RightRefundSchema = new Schema<IRightRefundDocument>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    rightId: { type: Schema.Types.ObjectId, ref: 'ContactRight', required: true },
    reservationId: { type: Schema.Types.ObjectId, ref: 'LotReservation', required: true },
    lotId: { type: Schema.Types.ObjectId, ref: 'Lot', required: true },
    businessId: { type: Schema.Types.ObjectId, ref: 'Business', required: true },
    paymentIntentId: { type: String },
    amountCents: { type: Number, required: true, min: 1 },
    priceCents: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true, uppercase: true, trim: true },
    clock: {
      type: new Schema(
        {
          grantedAt: { type: Date, required: true },
          expiresAt: { type: Date, required: true },
          endedAt: { type: Date, required: true },
        },
        { _id: false },
      ),
      required: true,
    },
    cause: { type: String, enum: [...RIGHT_REFUND_CAUSES], required: true },
    status: { type: String, enum: [...RIGHT_REFUND_STATUSES], default: 'PENDING' },
    refundId: { type: String },
    refundCreatedAt: { type: Date },
    settledAt: { type: Date },
    failure: {
      type: new Schema(
        {
          code: { type: String, required: true, maxlength: 100 },
          message: { type: String, required: true, maxlength: 300 },
          at: { type: Date, required: true },
        },
        { _id: false },
      ),
    },
  },
  { timestamps: true },
);

RightRefundSchema.index({ rightId: 1 }, { unique: true });
RightRefundSchema.index({ refundId: 1 }, { unique: true, sparse: true });
// The workers' sweep of rows left PENDING
RightRefundSchema.index({ status: 1, updatedAt: 1 });
RightRefundSchema.index({ tenantId: 1, createdAt: -1 });

export const RightRefund: Model<IRightRefundDocument> =
  (mongoose.models.RightRefund as Model<IRightRefundDocument>) ||
  mongoose.model<IRightRefundDocument>('RightRefund', RightRefundSchema);
