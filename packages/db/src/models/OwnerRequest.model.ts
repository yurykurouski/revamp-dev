import mongoose, { Schema, Document, Model, Types } from 'mongoose';
import {
  LOT_BANDS,
  OFFER_KINDS,
  OPERATOR_LOCALES,
  OWNER_CONSENT_PLACEMENTS,
  OWNER_CONSENT_SOURCES,
  OWNER_CONSENT_TEXT_VERSIONS,
  OWNER_PREVIEW_FAILURE_CODES,
  OWNER_PREVIEW_STATUSES,
  OWNER_REQUEST_STATUSES,
  type IStandardsOffer,
  type LotBandCode,
  type NicheType,
  type OfferKind,
  type OperatorLocale,
  type OwnerConsentPlacement,
  type OwnerConsentTextVersion,
  type OwnerPreviewFailureCode,
  type OwnerPreviewStatus,
  type OwnerRequestStatus,
} from '@revamp/shared-types';

/** The same list as `Business.niche` */
const NICHES: NicheType[] = [
  'dental',
  'auto',
  'legal',
  'beauty',
  'construction',
  'medical',
  'restaurant',
  'fitness',
  'real_estate',
  'other',
];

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
  /** REV-257: the owner's explicit consent to be contacted by one studio; set once, with the status CONSENTED */
  consent?: IOwnerConsent;
  /** REV-257: the inbound lot this consent made or joined */
  lotId?: Types.ObjectId;
  /** REV-257: the right the consent was linked to (the holder's) or that the inbound sale granted */
  rightId?: Types.ObjectId;
  /** REV-295: an erasure request replaced the addresses by `erased:<hash>` and removed the prototype; the consent proof stays */
  erasedAt?: Date;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

/** The price of the inbound lot a consent makes, computed by the API from the request's audit when the owner consents */
export interface IOwnerConsentLotPrice {
  amountCents: number;
  currency: string;
  need: number;
  band: LotBandCode;
  signals: { signal: string; value: number; need: number; weight: number }[];
}

export interface IOwnerConsent {
  at: Date;
  textVersion: OwnerConsentTextVersion;
  /** REV-176: the language the text was shown in; missing on the v1 and v2 consents made before it (English) */
  language?: OperatorLocale;
  /** The exact text the owner saw, rendered with the confirmed address */
  text: string;
  /** Lowercased confirmed address, in plain text: the one studio with the right contacts it */
  email: string;
  source: (typeof OWNER_CONSENT_SOURCES)[number];
  /** HMAC of the requester's IP (same key as `requesterIpHash`); never the address */
  ipHash: string;
  /** When the business was opted out and this consent lifted it */
  liftedOptOutAt?: Date;
  lotPrice: IOwnerConsentLotPrice;
  placement: OwnerConsentPlacement;
  placedAt?: Date;
  /** REV-258: when the owner took the consent back (status WITHDRAWN) */
  withdrawnAt?: Date;
}

export interface IOwnerConfirmation {
  /** Lowercased; stored in plain text because the consent and the studio's contact (REV-257) need the address */
  email: string;
  /** SHA-256 of the confirmation token; the raw token exists only in the platform outbox message */
  tokenHash: string;
  expiresAt: Date;
  sentAt: Date;
  confirmedAt?: Date;
  /**
   * REV-258: SHA-256 of the withdrawal token, made with each confirmation; the raw token exists only in the outbox
   * message. A resend replaces it. Missing on requests confirmed before REV-258.
   */
  withdrawTokenHash?: string;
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
  /**
   * REV-302: `standards` when the site is COMPLEX and the platform made the SEO and web-standards offer instead of a
   * page (no `storagePath`, no `url`); absent = a prototype page
   */
  kind?: OfferKind;
  /** REV-302: `complexity:<reason>` codes of the decision, with `kind` */
  reasons?: string[];
  /** REV-302: the offer, built by code from the audit and parsed with `StandardsOfferSchema` by the worker */
  standards?: IStandardsOffer;
}

const PreviewSchema = new Schema<IOwnerPreview>(
  {
    status: { type: String, enum: [...OWNER_PREVIEW_STATUSES], required: true },
    attempts: { type: Number, min: 0, default: 0 },
    queuedAt: { type: Date, required: true },
    startedAt: { type: Date },
    readyAt: { type: Date },
    waitingUntil: { type: Date },
    storagePath: {
      type: String,
      maxlength: 300,
      match: /^owner-previews\/[a-f0-9]{24}\/[A-Za-z0-9_-]{22}\/index\.html$/,
    },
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
    kind: { type: String, enum: [...OFFER_KINDS] },
    reasons: { type: [String], default: undefined },
    standards: { type: Schema.Types.Mixed },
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
    withdrawTokenHash: { type: String, match: /^[a-f0-9]{64}$/ },
  },
  { _id: false },
);

const ConsentSchema = new Schema<IOwnerConsent>(
  {
    at: { type: Date, required: true },
    textVersion: { type: String, enum: [...OWNER_CONSENT_TEXT_VERSIONS], required: true },
    language: { type: String, enum: [...OPERATOR_LOCALES] },
    text: { type: String, required: true, maxlength: 2000 },
    email: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
    source: { type: String, enum: [...OWNER_CONSENT_SOURCES], required: true },
    ipHash: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
    liftedOptOutAt: { type: Date },
    lotPrice: {
      type: new Schema(
        {
          amountCents: { type: Number, required: true, min: 0 },
          currency: { type: String, required: true, uppercase: true, trim: true },
          need: { type: Number, required: true, min: 0, max: 1 },
          band: { type: String, enum: [...LOT_BANDS], required: true },
          signals: {
            type: [
              new Schema(
                {
                  signal: { type: String, required: true },
                  value: { type: Number, required: true },
                  need: { type: Number, required: true },
                  weight: { type: Number, required: true },
                },
                { _id: false },
              ),
            ],
            default: [],
          },
        },
        { _id: false },
      ),
      required: true,
    },
    placement: { type: String, enum: [...OWNER_CONSENT_PLACEMENTS], required: true },
    placedAt: { type: Date },
    withdrawnAt: { type: Date },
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
    consent: { type: ConsentSchema },
    lotId: { type: Schema.Types.ObjectId, ref: 'Lot' },
    rightId: { type: Schema.Types.ObjectId, ref: 'ContactRight' },
    erasedAt: { type: Date },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

// The business's requests, newest first (later tickets: the consent and the studio side)
OwnerRequestSchema.index({ businessId: 1, createdAt: -1 });
// A confirmation token is looked up by its hash and is unique (REV-255)
OwnerRequestSchema.index({ 'confirmation.tokenHash': 1 }, { unique: true, sparse: true });
// The withdrawal link is looked up by the hash of its token (REV-258)
OwnerRequestSchema.index({ 'confirmation.withdrawTokenHash': 1 }, { unique: true, sparse: true });
// The expiry sweep finds requests by status and age
OwnerRequestSchema.index({ status: 1, expiresAt: 1 });
// The reuse lookup: the business's ready prototypes, newest first (REV-256)
OwnerRequestSchema.index({ businessId: 1, 'preview.status': 1, 'preview.readyAt': -1 });

// The hook's lookup: the business's consented requests whose placement waits for a reservation (REV-257)
OwnerRequestSchema.index({ businessId: 1, status: 1, 'consent.placement': 1 });

export const OwnerRequest: Model<IOwnerRequestDocument> =
  (mongoose.models.OwnerRequest as Model<IOwnerRequestDocument>) ||
  mongoose.model<IOwnerRequestDocument>('OwnerRequest', OwnerRequestSchema);
