import mongoose, { Schema, Document, Model, Types } from 'mongoose';
import type { NicheType } from '@revamp/shared-types';

/** Same list as `Business.niche` */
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
 * REV-236: a studio's private interest in a niche and a city. It gives no right, priority or reserved lot. `city` is
 * the spelling the studio typed; `cityKey` is `normalizeCityKey(city)` (`@revamp/validation`), the key the unique
 * index and the demand count use.
 */
export interface IInterestDocument extends Document {
  /** The `id` virtual (the `_id` as a string); mongoose 9 no longer types it on `Document` */
  id: string;
  tenantId: Types.ObjectId;
  niche: NicheType;
  city: string;
  cityKey: string;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const InterestSchema = new Schema<IInterestDocument>(
  {
    tenantId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    niche: { type: String, enum: NICHES, required: true },
    city: { type: String, required: true, trim: true, minlength: 1, maxlength: 100 },
    cityKey: { type: String, required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);

InterestSchema.index({ tenantId: 1, niche: 1, cityKey: 1 }, { unique: true });
InterestSchema.index({ niche: 1, cityKey: 1 });

export const Interest: Model<IInterestDocument> =
  (mongoose.models.Interest as Model<IInterestDocument>) ||
  mongoose.model<IInterestDocument>('Interest', InterestSchema);
