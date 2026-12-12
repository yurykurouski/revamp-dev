import mongoose, { Schema, Document, Model, Types } from 'mongoose';
import {
  INVALID_BUSINESS_REASONS,
  RESERVATION_STATUSES,
  REFUND_REASONS,
  type InvalidBusinessReason,
  type RefundReason,
  type ReservationStatus,
} from '@revamp/shared-types';

/**
 * REV-234: one studio's short reservation of an OPEN lot while it pays. Tenant-owned. Created by `reserveLot` and moved
 * only by the transactions in `lot-purchase.ts` (a compare-and-set on `status`, see `RESERVATION_TRANSITIONS`).
 * At most one PENDING reservation per lot (partial unique index): the second guard behind the lot's own compare-and-set.
 */
export interface ILotReservationDocument extends Document {
  tenantId: Types.ObjectId;
  lotId: Types.ObjectId;
  businessId: Types.ObjectId;
  auditId: Types.ObjectId;
  /** Who reserved */
  userId: Types.ObjectId;
  amountCents: number;
  currency: string;
  status: ReservationStatus;
  /** Stripe's id; set once, after the PaymentIntent was created */
  paymentIntentId?: string;
  expiresAt: Date;
  leadId?: Types.ObjectId;
  rightId?: Types.ObjectId;
  refundReason?: RefundReason;
  /** REV-235: when the payment arrived (PENDING to PAID); the sweep re-queues a PAID reservation whose check job is gone */
  paidAt?: Date;
  /** REV-235: why the re-check judged the business invalid (absent for `verification_failed`) */
  invalidReason?: InvalidBusinessReason;
  /** Set after the purchase: whether the MVP generation job was queued (false: the lead kept a status the generator ignores, or the enqueue failed) */
  mvpQueued?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const LotReservationSchema = new Schema<ILotReservationDocument>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    lotId: { type: Schema.Types.ObjectId, ref: 'Lot', required: true },
    businessId: { type: Schema.Types.ObjectId, ref: 'Business', required: true },
    auditId: { type: Schema.Types.ObjectId, ref: 'Audit', required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    amountCents: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true, uppercase: true, trim: true },
    status: { type: String, enum: [...RESERVATION_STATUSES], default: 'PENDING' },
    paymentIntentId: { type: String },
    expiresAt: { type: Date, required: true },
    leadId: { type: Schema.Types.ObjectId, ref: 'Lead' },
    rightId: { type: Schema.Types.ObjectId, ref: 'ContactRight' },
    refundReason: { type: String, enum: [...REFUND_REASONS] },
    paidAt: { type: Date },
    invalidReason: { type: String, enum: [...INVALID_BUSINESS_REASONS] },
    mvpQueued: { type: Boolean },
  },
  { timestamps: true },
);

LotReservationSchema.index(
  { lotId: 1 },
  { unique: true, partialFilterExpression: { status: 'PENDING' } },
);
LotReservationSchema.index({ paymentIntentId: 1 }, { unique: true, sparse: true });
LotReservationSchema.index({ tenantId: 1, status: 1 });
// The startup sweep of overdue PENDING reservations
LotReservationSchema.index({ status: 1, expiresAt: 1 });
// The sweeps of PAID reservations whose check job is gone (REV-235)
LotReservationSchema.index({ status: 1, paidAt: 1 });
// The right a purchase granted: the partial refund finds the paid reservation by it (REV-258)
LotReservationSchema.index({ rightId: 1 }, { sparse: true });

export const LotReservation: Model<ILotReservationDocument> =
  (mongoose.models.LotReservation as Model<ILotReservationDocument>) ||
  mongoose.model<ILotReservationDocument>('LotReservation', LotReservationSchema);
