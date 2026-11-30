import mongoose, { Schema, Document, Model, Types } from 'mongoose';
import { OWNER_REQUEST_STATUSES, type NicheType, type OwnerRequestStatus } from '@revamp/shared-types';

/** The same list as `Business.niche` */
const NICHES: NicheType[] = ['dental', 'auto', 'legal', 'beauty', 'construction', 'medical', 'restaurant', 'fitness', 'real_estate', 'other'];

/**
 * REV-254: a business owner's request from the public check. Platform-owned: no `tenantId`, and no studio's route reads it.
 * The view token is never stored, only its SHA-256; later tickets add the confirmation, the preview and the consent.
 */
export interface IOwnerRequestDocument extends Document {
  businessId: Types.ObjectId;
  auditId: Types.ObjectId;
  domain: string;
  niche: NicheType;
  city: string;
  status: OwnerRequestStatus;
  /** SHA-256 of the private view token returned once by the POST */
  viewTokenHash: string;
  /** HMAC-SHA256 of the requester's IP, keyed by a secret derived from JWT_SECRET (kept for abuse review, never the address itself) */
  requesterIpHash: string;
  /** REV-255: the address the owner picked and its single-use token; a resend replaces it */
  confirmation?: IOwnerConfirmation;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface IOwnerConfirmation {
  /** Lowercased; stored in plain text because the consent and the studio's contact (REV-257) need the address */
  email: string;
  /** SHA-256 of the confirmation token; the raw token exists only in the platform outbox message */
  tokenHash: string;
  expiresAt: Date;
  sentAt: Date;
  confirmedAt?: Date;
}

const ConfirmationSchema = new Schema<IOwnerConfirmation>(
  {
    email: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
    tokenHash: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
    expiresAt: { type: Date, required: true },
    sentAt: { type: Date, required: true },
    confirmedAt: { type: Date },
  },
  { _id: false },
);

const OwnerRequestSchema = new Schema<IOwnerRequestDocument>(
  {
    businessId: { type: Schema.Types.ObjectId, ref: 'Business', required: true },
    auditId: { type: Schema.Types.ObjectId, ref: 'Audit', required: true },
    domain: { type: String, required: true, trim: true, lowercase: true, maxlength: 253 },
    niche: { type: String, enum: NICHES, required: true },
    city: { type: String, required: true, trim: true, maxlength: 100 },
    status: { type: String, enum: [...OWNER_REQUEST_STATUSES], default: 'AUDITING' },
    viewTokenHash: { type: String, required: true, unique: true, match: /^[a-f0-9]{64}$/ },
    requesterIpHash: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
    confirmation: { type: ConfirmationSchema },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

// The business's requests, newest first (later tickets: the consent and the studio side)
OwnerRequestSchema.index({ businessId: 1, createdAt: -1 });
// A confirmation token is looked up by its hash and is unique (REV-255)
OwnerRequestSchema.index({ 'confirmation.tokenHash': 1 }, { unique: true, sparse: true });
// The expiry sweep finds requests by status and age
OwnerRequestSchema.index({ status: 1, expiresAt: 1 });

export const OwnerRequest: Model<IOwnerRequestDocument> =
  (mongoose.models.OwnerRequest as Model<IOwnerRequestDocument>) ||
  mongoose.model<IOwnerRequestDocument>('OwnerRequest', OwnerRequestSchema);
