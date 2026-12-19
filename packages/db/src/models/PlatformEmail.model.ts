import mongoose, { Schema, Document, Model, Types } from 'mongoose';
import {
  EMAIL_DELIVERY_MODES,
  PLATFORM_EMAIL_KINDS,
  type EmailDeliveryMode,
  type PlatformEmailKind,
} from '@revamp/shared-types';
import { PLATFORM_EMAIL_TTL_SECONDS } from '../retention-periods.js';

/**
 * REV-255: the platform outbox. Mail the platform itself would send (today the owner's address confirmation) is rendered
 * and recorded here with `deliveryMode: 'SIMULATED'`; nothing is sent. Platform-owned: no `tenantId`, only a platform
 * admin reads it. The message holds the raw confirmation token in its link, so it is the only place that token exists;
 * a replaced or used token leaves its message as history and the link simply stops working.
 */
export interface IPlatformEmailDocument extends Document {
  kind: PlatformEmailKind;
  deliveryMode: EmailDeliveryMode;
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  ownerRequestId: Types.ObjectId;
  createdAt: Date;
}

const PlatformEmailSchema = new Schema<IPlatformEmailDocument>(
  {
    kind: { type: String, enum: [...PLATFORM_EMAIL_KINDS], required: true },
    deliveryMode: { type: String, enum: [...EMAIL_DELIVERY_MODES], required: true },
    from: { type: String, required: true, maxlength: 320 },
    to: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
    subject: { type: String, required: true, maxlength: 998 },
    text: { type: String, required: true, maxlength: 20000 },
    html: { type: String, required: true, maxlength: 20000 },
    ownerRequestId: { type: Schema.Types.ObjectId, ref: 'OwnerRequest', required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

// The admin outbox, newest first: the list sorts on createdAt then _id (a stable page order), so the index has both keys
// and no SORT stage is needed (REV-285)
PlatformEmailSchema.index({ createdAt: -1, _id: -1 });
// REV-294: a message is deleted 90 days after it was written (Privacy Notice section 5): it holds an address and a token link
PlatformEmailSchema.index({ createdAt: 1 }, { expireAfterSeconds: PLATFORM_EMAIL_TTL_SECONDS });

export const PlatformEmail: Model<IPlatformEmailDocument> =
  (mongoose.models.PlatformEmail as Model<IPlatformEmailDocument>) ||
  mongoose.model<IPlatformEmailDocument>('PlatformEmail', PlatformEmailSchema);
