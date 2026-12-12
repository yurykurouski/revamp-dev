import mongoose, { Schema, Document, Model, Types } from 'mongoose';
import { IMvpProject } from '@revamp/shared-types';

export interface IMvpProjectDocument
  extends
    Omit<IMvpProject, '_id' | 'leadId' | 'auditId' | 'tenantId' | 'createdAt' | 'updatedAt'>,
    Document {
  /** The studio of the lead (REV-209); absent on records made before the migration */
  tenantId?: Types.ObjectId;
  leadId: Types.ObjectId;
  auditId: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const MvpProjectSchema = new Schema<IMvpProjectDocument>(
  {
    // The studio of the lead (REV-209): every read of the API filters on it
    tenantId: { type: Schema.Types.ObjectId, ref: 'Organization', index: true },
    // REV-201: one MVP per lead, enforced by the database (migrate:unique-lead-children builds it on old data)
    leadId: {
      type: Schema.Types.ObjectId,
      ref: 'Lead',
      required: true,
      unique: true,
    },
    auditId: {
      type: Schema.Types.ObjectId,
      ref: 'Audit',
      required: true,
      index: true,
    },
    previewSlug: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    fullPreviewUrl: {
      type: String,
      required: true,
    },
    storageHtmlPath: {
      type: String,
      required: true,
    },
    comparisonBannerUrl: {
      type: String,
    },
    isPublished: {
      type: Boolean,
      default: true,
    },
    // REV-31: regeneration replaces the project in place; these record the latest run
    generatedAt: {
      type: Date,
    },
    generationCount: {
      type: Number,
      default: 0,
    },
    // REV-36: the MVP compared with the original site's key business data
    completenessReport: {
      type: Schema.Types.Mixed,
    },
    // Provider and model that wrote the copy, and the operator's choice for the run (REV-32)
    provider: { type: String },
    modelUsed: { type: String },
    requestedProvider: { type: String },
    requestedModel: { type: String },
    // REV-85: when an operator's free-text change was last applied and re-published
    editedAt: { type: Date },
    // REV-118: the published page's standards checks and score (MvpStandardsSchema), re-checked on every publish
    standards: { type: Schema.Types.Mixed },
    // REV-119: the published page's web vitals (MvpPerformanceSchema), measured on every publish
    performance: { type: Schema.Types.Mixed },
    // REV-138: the model's page (placeholders unfilled), its theme, the operator's controls, grounding flags, versions
    page: { type: String },
    theme: { type: Schema.Types.Mixed },
    controls: { type: Schema.Types.Mixed },
    grounding: { type: Schema.Types.Mixed },
    versions: { type: Schema.Types.Mixed },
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

export const MvpProject: Model<IMvpProjectDocument> =
  mongoose.models['MvpProject'] ||
  mongoose.model<IMvpProjectDocument>('MvpProject', MvpProjectSchema);
