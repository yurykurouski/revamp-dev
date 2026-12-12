import mongoose, { Schema, Document, Model, Types } from 'mongoose';
import { SCAN_STATUSES, SCAN_TRIGGERS } from '@revamp/shared-types';
import type {
  IPlatformScan,
  IPlatformScanCounts,
  NicheType,
  ScanStatus,
  ScanTrigger,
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

export interface IPlatformScanDocument
  extends
    Omit<
      IPlatformScan,
      | '_id'
      | 'niche'
      | 'trigger'
      | 'status'
      | 'counts'
      | 'startedAt'
      | 'finishedAt'
      | 'createdAt'
      | 'updatedAt'
    >,
    Document {
  niche: NicheType;
  /** `normalizeCityKey(city)` (`@revamp/validation`), the key the one-active-scan index and the repeat window use */
  cityKey: string;
  trigger: ScanTrigger;
  /** The platform admin who asked for it (trigger `admin`) */
  requestedBy?: Types.ObjectId;
  status: ScanStatus;
  counts: IPlatformScanCounts;
  startedAt?: Date;
  finishedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const CountsSchema = new Schema<IPlatformScanCounts>(
  {
    found: { type: Number, default: 0, min: 0 },
    eligible: { type: Number, default: 0, min: 0 },
    audited: { type: Number, default: 0, min: 0 },
    skipped: { type: Number, default: 0, min: 0 },
    lots: { type: Number, default: 0, min: 0 },
  },
  { _id: false },
);

/**
 * REV-237: one platform scan of a niche and a city. It is platform-owned (no `tenantId`): it discovers businesses,
 * queues one platform audit for each eligible one and turns the audited ones into lots. At most one scan per area is
 * QUEUED or RUNNING (partial unique index). The status moves in `SCAN_TRANSITIONS` (`@revamp/validation`).
 */
const PlatformScanSchema = new Schema<IPlatformScanDocument>(
  {
    niche: { type: String, enum: NICHES, required: true },
    city: { type: String, required: true, trim: true, maxlength: 100 },
    cityKey: { type: String, required: true },
    trigger: { type: String, enum: SCAN_TRIGGERS, required: true },
    requestedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    demandStudios: { type: Number, min: 0 },
    status: { type: String, enum: SCAN_STATUSES, default: 'QUEUED' },
    counts: { type: CountsSchema, default: () => ({}) },
    error: { type: String, maxlength: 500 },
    startedAt: { type: Date },
    finishedAt: { type: Date },
  },
  { timestamps: true },
);

PlatformScanSchema.index(
  { niche: 1, cityKey: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ['QUEUED', 'RUNNING'] } } },
);
PlatformScanSchema.index({ niche: 1, cityKey: 1, createdAt: -1 });
PlatformScanSchema.index({ status: 1, createdAt: -1 });

export const PlatformScan: Model<IPlatformScanDocument> =
  (mongoose.models.PlatformScan as Model<IPlatformScanDocument>) ||
  mongoose.model<IPlatformScanDocument>('PlatformScan', PlatformScanSchema);
