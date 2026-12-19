import mongoose, { Schema, Document, Model, Types } from 'mongoose';
import {
  IEmailCampaign,
  EmailCampaignStatus,
  EMAIL_DELIVERY_MODES,
  EMAIL_MARKETING_RULES,
  IOutboxMessage,
} from '@revamp/shared-types';

export interface IEmailCampaignDocument
  extends
    Omit<
      IEmailCampaign,
      | '_id'
      | 'leadId'
      | 'auditId'
      | 'mvpProjectId'
      | 'tenantId'
      | 'createdAt'
      | 'updatedAt'
      | 'scheduledAt'
      | 'sentAt'
      | 'approvedAt'
      | 'unsubscribedAt'
      | 'outbox'
      | 'legalBasis'
    >,
    Document {
  /** The studio of the lead (REV-209); absent on records made before the migration */
  tenantId?: Types.ObjectId;
  leadId: Types.ObjectId;
  auditId?: Types.ObjectId;
  mvpProjectId?: Types.ObjectId;
  /** The simulated message (REV-221); headers are a Map in the document */
  outbox?: Omit<IOutboxMessage, 'headers'> & { headers: Map<string, string> };
  /** REV-298: why the approval was allowed (the country's rule, the owner's consent or the operator's confirmation) */
  legalBasis?: {
    rule: (typeof EMAIL_MARKETING_RULES)[number];
    country?: string;
    recipientIsLegalPerson?: boolean;
    consentRequestId?: Types.ObjectId;
  };
  bouncedAt?: Date;
  bounceReason?: string;
  approvedAt?: Date;
  scheduledAt?: Date;
  sentAt?: Date;
  unsubscribedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const EmailMetricsSchema = new Schema(
  {
    openedAt: { type: Date },
    openCount: { type: Number, default: 0 },
    clickedAt: { type: Date },
    clickCount: { type: Number, default: 0 },
    demoVisitCount: { type: Number, default: 0 },
    totalDwellTimeSeconds: { type: Number, default: 0 },
  },
  { _id: false },
);

const LegalBasisSchema = new Schema(
  {
    rule: { type: String, enum: [...EMAIL_MARKETING_RULES], required: true },
    country: { type: String, match: /^[A-Z]{2}$/ },
    recipientIsLegalPerson: { type: Boolean },
    consentRequestId: { type: Schema.Types.ObjectId, ref: 'OwnerRequest' },
  },
  { _id: false },
);

const OutboxSchema = new Schema(
  {
    from: { type: String, required: true },
    to: { type: String, required: true },
    subject: { type: String, required: true },
    html: { type: String, required: true },
    text: { type: String, required: true },
    headers: { type: Map, of: String },
  },
  { _id: false },
);

const EmailCampaignSchema = new Schema<IEmailCampaignDocument>(
  {
    // The studio of the lead (REV-209): every read of the API filters on it
    tenantId: { type: Schema.Types.ObjectId, ref: 'Organization', index: true },
    // REV-201: one campaign per lead, enforced by the database (migrate:unique-lead-children builds it on old data)
    leadId: {
      type: Schema.Types.ObjectId,
      ref: 'Lead',
      required: [true, 'Lead ID is required'],
      unique: true,
    },
    auditId: {
      type: Schema.Types.ObjectId,
      ref: 'Audit',
    },
    mvpProjectId: {
      type: Schema.Types.ObjectId,
      ref: 'MvpProject',
    },
    status: {
      type: String,
      enum: [
        'DRAFT',
        'NEEDS_APPROVAL',
        'APPROVED',
        'SCHEDULED',
        'SENDING',
        'DELIVERED',
        'BOUNCED',
        'REJECTED',
        'UNSUBSCRIBED',
      ] as EmailCampaignStatus[],
      default: 'DRAFT',
    },
    senderEmail: {
      type: String,
      required: [true, 'Sender email is required'],
      trim: true,
    },
    senderName: { type: String, trim: true },
    deliveryMode: { type: String, enum: EMAIL_DELIVERY_MODES },
    outbox: { type: OutboxSchema },
    legalBasis: { type: LegalBasisSchema },
    recipientEmail: {
      type: String,
      required: [true, 'Recipient email is required'],
      trim: true,
      lowercase: true,
    },
    subject: {
      type: String,
      required: [true, 'Subject is required'],
      trim: true,
    },
    previewText: {
      type: String,
      trim: true,
    },
    bodyHtml: {
      type: String,
      required: [true, 'Body HTML is required'],
    },
    bodyPlainText: {
      type: String,
    },
    trackingToken: {
      type: String,
      required: [true, 'Tracking token is required'],
      unique: true,
      index: true,
    },
    requiresManualReview: {
      type: Boolean,
      default: true,
    },
    approvedBy: {
      type: String,
    },
    approvedAt: {
      type: Date,
    },
    scheduledAt: {
      type: Date,
    },
    sentAt: {
      type: Date,
    },
    bouncedAt: {
      type: Date,
    },
    bounceReason: {
      type: String,
    },
    unsubscribedAt: {
      type: Date,
    },
    metrics: {
      type: EmailMetricsSchema,
      default: () => ({
        openCount: 0,
        clickCount: 0,
        demoVisitCount: 0,
        totalDwellTimeSeconds: 0,
      }),
    },
  },
  {
    timestamps: true,
  },
);

export const EmailCampaign: Model<IEmailCampaignDocument> =
  mongoose.models['EmailCampaign'] ||
  mongoose.model<IEmailCampaignDocument>('EmailCampaign', EmailCampaignSchema);
