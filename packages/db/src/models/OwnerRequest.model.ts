import mongoose, { Schema, Document, Model, Types } from 'mongoose';
import {
  OWNER_PREVIEW_FAILURE_CODES,
  OWNER_PREVIEW_STATUSES,
  OWNER_REQUEST_STATUSES,
  type NicheType,
  type OwnerPreviewFailureCode,
  type OwnerPreviewStatus,
  type OwnerRequestStatus,
} from '@revamp/shared-types';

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
  /** REV-256: the platform's prototype, set when the address is confirmed */
  preview?: IOwnerPreview;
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

/** REV-256: the prototype page the platform designs for a confirmed owner; every write is an atomic compare-and-set on `status` */
export interface IOwnerPreview {
  status: OwnerPreviewStatus;
  /** Generations started; grows only when a run claims the preview, so a retry that never reaches the worker is not counted */
  attempts: number;
  queuedAt: Date;
  startedAt?: Date;
  readyAt?: Date;
  /** While WAITING: when the platform's daily limit resets */
  waitingUntil?: Date;
  /** `owner-previews/<requestId>/<nonce>/index.html` in the demos bucket */
  storagePath?: string;
  url?: string;
  /** The earlier request whose ready prototype was copied (same business, within the repeat window) */
  reusedFromRequestId?: Types.ObjectId;
  /** Kept for the operator; the owner's view shows a fixed message instead */
  error?: { code: OwnerPreviewFailureCode; message: string; at: Date };
  deletedAt?: Date;
}

const PreviewSchema = new Schema<IOwnerPreview>(
  {
    status: { type: String, enum: [...OWNER_PREVIEW_STATUSES], required: true },
    attempts: { type: Number, min: 0, default: 0 },
    queuedAt: { type: Date, required: true },
    startedAt: { type: Date },
    readyAt: { type: Date },
    waitingUntil: { type: Date },
    storagePath: { type: String, maxlength: 300, match: /^owner-previews\/[a-f0-9]{24}\/[A-Za-z0-9_-]{22}\/index\.html$/ },
    url: { type: String, maxlength: 2048 },
    reusedFromRequestId: { type: Schema.Types.ObjectId, ref: 'OwnerRequest' },
    error: {
      type: new Schema(
        {
          code: { type: String, enum: [...OWNER_PREVIEW_FAILURE_CODES], required: true },
          message: { type: String, required: true, maxlength: 300 },
          at: { type: Date, required: true },
        },
        { _id: false },
      ),
    },
    deletedAt: { type: Date },
  },
  { _id: false },
);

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
    preview: { type: PreviewSchema },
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
// The reuse lookup: the business's ready prototypes, newest first (REV-256)
OwnerRequestSchema.index({ businessId: 1, 'preview.status': 1, 'preview.readyAt': -1 });

export const OwnerRequest: Model<IOwnerRequestDocument> =
  (mongoose.models.OwnerRequest as Model<IOwnerRequestDocument>) ||
  mongoose.model<IOwnerRequestDocument>('OwnerRequest', OwnerRequestSchema);
