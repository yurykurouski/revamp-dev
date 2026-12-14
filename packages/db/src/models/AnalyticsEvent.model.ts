import mongoose, { Schema, Document, Model, Types } from 'mongoose';
import { IAnalyticsEvent, AnalyticsEventType } from '@revamp/shared-types';

export interface IAnalyticsEventDocument
  extends
    Omit<
      IAnalyticsEvent,
      '_id' | 'tenantId' | 'leadId' | 'campaignId' | 'mvpProjectId' | 'timestamp'
    >,
    Document {
  /** The studio of the lead or campaign the event belongs to (REV-209) */
  tenantId?: Types.ObjectId;
  leadId?: Types.ObjectId;
  campaignId?: Types.ObjectId;
  mvpProjectId?: Types.ObjectId;
  timestamp: Date;
  createdAt: Date;
  updatedAt: Date;
}

const AnalyticsEventSchema = new Schema<IAnalyticsEventDocument>(
  {
    // The studio of the lead (REV-209): every read of the API filters on it
    tenantId: { type: Schema.Types.ObjectId, ref: 'Organization', index: true },
    leadId: {
      type: Schema.Types.ObjectId,
      ref: 'Lead',
      index: true,
    },
    campaignId: {
      type: Schema.Types.ObjectId,
      ref: 'EmailCampaign',
      index: true,
    },
    mvpProjectId: {
      type: Schema.Types.ObjectId,
      ref: 'MvpProject',
      index: true,
    },
    trackingToken: {
      type: String,
      trim: true,
    },
    eventType: {
      type: String,
      enum: [
        'open',
        'click',
        'pageview',
        'dwell_time',
        'cta_click',
        'booking_intent',
        'scroll_depth',
        'token_usage',
        'unsubscribe',
      ] as AnalyticsEventType[],
      required: [true, 'Event type is required'],
    },
    dwellTimeSeconds: {
      type: Number,
      default: 0,
      min: 0,
    },
    scrollDepthPercent: {
      type: Number,
      min: 0,
      max: 100,
    },
    ipHash: {
      type: String,
      trim: true,
    },
    userAgent: {
      type: String,
      trim: true,
    },
    metadata: {
      type: Schema.Types.Mixed,
      default: () => ({}),
    },
    timestamp: {
      type: Date,
      default: Date.now,
    },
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

// REV-285: events are only written, so only the keys the demo seed's --reset filters on (leadId, campaignId,
// mvpProjectId) and the tenant migration's (tenantId) are indexed; a screen that reads events adds the compound it needs

export const AnalyticsEvent: Model<IAnalyticsEventDocument> =
  mongoose.models['AnalyticsEvent'] ||
  mongoose.model<IAnalyticsEventDocument>('AnalyticsEvent', AnalyticsEventSchema);
