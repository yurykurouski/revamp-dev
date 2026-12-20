import mongoose, { Schema, Document, Model, Types } from 'mongoose';
import {
  ILead,
  NicheType,
  LEAD_OUTREACH_ERROR_CODES,
  LEAD_STATUSES,
  LeadSource,
  OPERATOR_LOCALES,
  SITE_COMPLEXITY_CLASSES,
} from '@revamp/shared-types';

export interface ILeadDocument
  extends
    Omit<
      ILead,
      | '_id'
      | 'tenantId'
      | 'businessId'
      | 'outreachError'
      | 'outreachDraft'
      | 'ownerRequestId'
      | 'ownerConsentedAt'
      | 'createdAt'
      | 'updatedAt'
    >,
    Document {
  /** The `id` virtual (the `_id` as a string); mongoose 9 no longer types it on `Document` */
  id: string;
  /** The studio (organization) this lead belongs to (REV-208); absent on leads made before the split until REV-210 */
  tenantId?: Types.ObjectId;
  /** The shared business this lead pursues (REV-208); absent until the backfill */
  businessId?: Types.ObjectId;
  /** Why an approved send was returned to review (REV-226) */
  outreachError?: { code: (typeof LEAD_OUTREACH_ERROR_CODES)[number]; message: string; at: Date };
  /** REV-196: the operator's saved outreach draft (template text, not rendered); never read by the send */
  outreachDraft?: { subject: string; preheader?: string; body: string; savedAt: Date };
  /** REV-257: the owner consent this lead's studio holds the right under (never another studio's lead) */
  ownerRequestId?: Types.ObjectId;
  ownerConsentedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const LeadSchema = new Schema<ILeadDocument>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Organization' },
    businessId: { type: Schema.Types.ObjectId, ref: 'Business', index: true },
    businessName: {
      type: String,
      required: [true, 'Business name is required'],
      trim: true,
      maxlength: 100,
    },
    originalUrl: {
      type: String,
      required: [true, 'Original URL is required'],
      trim: true,
    },
    domain: {
      type: String,
      required: [true, 'Domain is required'],
      trim: true,
      lowercase: true,
      index: true,
    },
    niche: {
      type: String,
      enum: [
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
      ] as NicheType[],
      default: 'other',
    },
    city: {
      type: String,
      trim: true,
      maxlength: 100,
    },
    // Optional: filled from the site by the audit when the operator gives none (REV-45)
    contactEmail: {
      type: String,
      trim: true,
      lowercase: true,
    },
    contactPhone: {
      type: String,
      trim: true,
      maxlength: 30,
    },
    // REV-35: identity used to recognise a business discovery has already imported
    phoneE164: {
      type: String,
      index: true,
    },
    source: {
      type: String,
      enum: ['manual', 'osm', 'google'] as LeadSource[],
    },
    externalId: {
      type: String,
      index: true,
    },
    // REV-162: the dashboard language of the operator who added the lead, for the first MVP's design changes
    operatorLocale: {
      type: String,
      enum: OPERATOR_LOCALES,
    },
    ownerName: {
      type: String,
      trim: true,
      maxlength: 100,
    },
    // REV-298: ISO 3166-1 alpha-2, from the discovery result, the extracted address or the domain's TLD (never a model);
    // absent when none gave one. Decides the country's e-marketing rule at approval
    countryCode: { type: String, uppercase: true, trim: true, match: /^[A-Z]{2}$/ },
    status: {
      type: String,
      enum: [...LEAD_STATUSES],
      default: 'QUEUED',
      index: true,
    },
    totalScore: {
      type: Number,
      min: 0,
      max: 100,
    },
    tags: {
      type: [String],
      default: [],
    },
    previewUrl: {
      type: String,
      trim: true,
    },
    comparisonBannerUrl: {
      type: String,
      trim: true,
    },
    // REV-31: preview cache-busting and the last generation failure shown to the operator
    mvpGeneratedAt: {
      type: Date,
    },
    generationError: {
      type: String,
    },
    // REV-132: the code and reason of a generation the model could not make; Mixed, so leads failed by the
    // previous generator (REV-141) keep their old codes
    generationFailure: { type: Schema.Types.Mixed },
    // REV-44: why the last audit failed for good; shown on the card with a retry action
    auditError: {
      type: String,
    },
    // REV-226: why the approved send was returned to review; cleared by the next approval
    outreachError: {
      type: new Schema(
        {
          code: { type: String, enum: [...LEAD_OUTREACH_ERROR_CODES], required: true },
          message: { type: String, required: true, maxlength: 500 },
          at: { type: Date, required: true },
        },
        { _id: false },
      ),
    },
    // REV-196: the saved draft; the editor's template text with its {{variables}}, so approval still takes what the editor shows
    outreachDraft: {
      type: new Schema(
        {
          subject: { type: String, default: '', maxlength: 300 },
          preheader: { type: String, maxlength: 300 },
          body: { type: String, default: '', maxlength: 20000 },
          savedAt: { type: Date, required: true },
        },
        { _id: false },
      ),
    },
    // REV-257: the owner's consent; ownerConsentEmail is the confirmed address, kept in plain text for the one studio with the right
    ownerRequestId: { type: Schema.Types.ObjectId, ref: 'OwnerRequest' },
    ownerConsentedAt: { type: Date },
    ownerConsentEmail: { type: String, lowercase: true, trim: true, maxlength: 254 },
    // REV-38: complexity class from the latest audit; one-page brochure sites sort first
    siteComplexity: {
      type: String,
      enum: [...SITE_COMPLEXITY_CLASSES],
    },
    onePageBrochure: {
      type: Boolean,
    },
    // REV-124: redesign MVP or the code-built standards offer; Mixed, parsed with `LeadOfferSchema` where it is built
    offer: { type: Schema.Types.Mixed },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (_doc, ret: Record<string, unknown>) => {
        ret['id'] = ret['_id'];
        delete ret['__v'];
        return ret;
      },
    },
  },
);

// A studio sees only its own leads (REV-209): its list in the default order (REV-38: one-page brochure sites first,
// newest first within each group), and its status filter. Every list is scoped, so there is no unscoped list index
LeadSchema.index({ tenantId: 1, onePageBrochure: -1, createdAt: -1 });
LeadSchema.index({ tenantId: 1, status: 1 });

// A studio has at most one lead per business (REV-208). Partial, so leads made before the split (no tenant or no
// business yet) are not restricted until they are migrated
LeadSchema.index(
  { tenantId: 1, businessId: 1 },
  {
    unique: true,
    partialFilterExpression: { tenantId: { $type: 'objectId' }, businessId: { $type: 'objectId' } },
  },
);

export const Lead: Model<ILeadDocument> =
  mongoose.models['Lead'] || mongoose.model<ILeadDocument>('Lead', LeadSchema);
