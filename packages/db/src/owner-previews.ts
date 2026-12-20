import type { QueryFilter, Types } from 'mongoose';
import type {
  IStandardsOffer,
  OwnerPreviewFailureCode,
  OwnerPreviewStatus,
  OwnerRequestStatus,
} from '@revamp/shared-types';
import { OwnerRequest, type IOwnerRequestDocument } from './models/OwnerRequest.model.js';
import { Lead } from './models/Lead.model.js';
import { DEMO_SEED_TAG } from './demo-tag.js';

/**
 * REV-256: every write of `OwnerRequest.preview`. `@revamp/db` does not depend on `@revamp/validation`, so each caller
 * passes the status sets of the tables (`ownerPreviewStatusesInto`, `ownerRequestStatusesInto`) and the state machine
 * stays the one source. Each function is one atomic `findOneAndUpdate`; null means nothing was written.
 */

type RequestId = Types.ObjectId | string;
type PreviewInto = readonly OwnerPreviewStatus[];

/**
 * REV-257: a request is live while it is before `expiresAt` or in a status that never expires (CONSENTED: the owner's
 * consent outlives the window, so its prototype keeps being made). `expirable` is `OWNER_REQUEST_EXPIRABLE`, passed by
 * the caller; together with the `requestStatuses` filter this keeps the expiry for CONFIRMED and drops it for CONSENTED.
 */
const liveRequest = (now: Date, expirable: readonly OwnerRequestStatus[]) => ({
  $or: [{ expiresAt: { $gt: now } }, { status: { $nin: [...expirable] } }],
});

const ERROR_MESSAGE_MAX = 300;

/** Sets `preview = QUEUED` once: only when the request has no preview, is in `requestStatuses` and is not past `expiresAt` */
export async function queueOwnerPreview(
  requestId: RequestId,
  opts: {
    requestStatuses: readonly OwnerRequestStatus[];
    expirable: readonly OwnerRequestStatus[];
    now?: Date;
  },
): Promise<IOwnerRequestDocument | null> {
  const now = opts.now ?? new Date();
  return OwnerRequest.findOneAndUpdate(
    {
      _id: requestId,
      preview: { $exists: false },
      status: { $in: [...opts.requestStatuses] },
      ...liveRequest(now, opts.expirable),
    },
    { $set: { preview: { status: 'QUEUED', attempts: 0, queuedAt: now } } },
    { new: true },
  ).exec();
}

/** The owner's retry: FAILED (a status of `into`) to QUEUED below `maxAttempts`; a `demo_data` or `offer_invalid` failure never retries */
export async function retryOwnerPreview(
  requestId: RequestId,
  opts: {
    into: PreviewInto;
    requestStatuses: readonly OwnerRequestStatus[];
    expirable: readonly OwnerRequestStatus[];
    maxAttempts: number;
    now?: Date;
  },
): Promise<IOwnerRequestDocument | null> {
  const now = opts.now ?? new Date();
  return OwnerRequest.findOneAndUpdate(
    {
      _id: requestId,
      'preview.status': { $in: [...opts.into] },
      'preview.attempts': { $lt: opts.maxAttempts },
      'preview.error.code': { $nin: ['demo_data', 'offer_invalid'] },
      status: { $in: [...opts.requestStatuses] },
      ...liveRequest(now, opts.expirable),
    },
    {
      $set: { 'preview.status': 'QUEUED', 'preview.queuedAt': now },
      $unset: { 'preview.error': '', 'preview.waitingUntil': '' },
    },
    { new: true },
  ).exec();
}

/** A run starts: to GENERATING, one more attempt */
export async function claimOwnerPreview(
  requestId: RequestId,
  opts: {
    into: PreviewInto;
    requestStatuses: readonly OwnerRequestStatus[];
    expirable: readonly OwnerRequestStatus[];
    now?: Date;
  },
): Promise<IOwnerRequestDocument | null> {
  const now = opts.now ?? new Date();
  return OwnerRequest.findOneAndUpdate(
    {
      _id: requestId,
      'preview.status': { $in: [...opts.into] },
      status: { $in: [...opts.requestStatuses] },
      ...liveRequest(now, opts.expirable),
    },
    {
      $set: { 'preview.status': 'GENERATING', 'preview.startedAt': now },
      $inc: { 'preview.attempts': 1 },
      $unset: { 'preview.waitingUntil': '' },
    },
    { new: true },
  ).exec();
}

/** The daily limit is used up: the job waits until `waitingUntil` */
export async function markOwnerPreviewWaiting(
  requestId: RequestId,
  waitingUntil: Date,
  opts: { into: PreviewInto },
): Promise<IOwnerRequestDocument | null> {
  return OwnerRequest.findOneAndUpdate(
    { _id: requestId, 'preview.status': { $in: [...opts.into] } },
    { $set: { 'preview.status': 'WAITING', 'preview.waitingUntil': waitingUntil } },
    { new: true },
  ).exec();
}

/** The page is stored: READY. Null when the request expired or moved on meanwhile; the caller then deletes the file */
export async function finishOwnerPreview(
  requestId: RequestId,
  opts: {
    storagePath: string;
    url: string;
    reusedFromRequestId?: RequestId;
    into: PreviewInto;
    requestStatuses: readonly OwnerRequestStatus[];
    expirable: readonly OwnerRequestStatus[];
    now?: Date;
  },
): Promise<IOwnerRequestDocument | null> {
  const now = opts.now ?? new Date();
  return OwnerRequest.findOneAndUpdate(
    {
      _id: requestId,
      'preview.status': { $in: [...opts.into] },
      status: { $in: [...opts.requestStatuses] },
      ...liveRequest(now, opts.expirable),
    },
    {
      $set: {
        'preview.status': 'READY',
        'preview.readyAt': now,
        'preview.storagePath': opts.storagePath,
        'preview.url': opts.url,
        ...(opts.reusedFromRequestId
          ? { 'preview.reusedFromRequestId': opts.reusedFromRequestId }
          : {}),
      },
      $unset: { 'preview.error': '', 'preview.waitingUntil': '' },
    },
    { new: true },
  ).exec();
}

/**
 * REV-302: a COMPLEX site gets the SEO and web-standards offer instead of a page: READY with `kind: 'standards'`, no
 * `storagePath` or `url`. Same filter as `finishOwnerPreview`; null when the request expired or moved on meanwhile.
 * `standards` is a Mixed value: the caller parses it with `StandardsOfferSchema` (`@revamp/db` does not depend on
 * `@revamp/validation`).
 */
export async function finishOwnerStandardsOffer(
  requestId: RequestId,
  opts: {
    reasons: string[];
    standards: IStandardsOffer;
    into: PreviewInto;
    requestStatuses: readonly OwnerRequestStatus[];
    expirable: readonly OwnerRequestStatus[];
    now?: Date;
  },
): Promise<IOwnerRequestDocument | null> {
  const now = opts.now ?? new Date();
  return OwnerRequest.findOneAndUpdate(
    {
      _id: requestId,
      'preview.status': { $in: [...opts.into] },
      status: { $in: [...opts.requestStatuses] },
      ...liveRequest(now, opts.expirable),
    },
    {
      $set: {
        'preview.status': 'READY',
        'preview.readyAt': now,
        'preview.kind': 'standards',
        'preview.reasons': opts.reasons,
        'preview.standards': opts.standards,
      },
      $unset: { 'preview.error': '', 'preview.waitingUntil': '' },
    },
    { new: true },
  ).exec();
}

/** A failure is stored with its reason; the message is cut to 300 characters */
export async function failOwnerPreview(
  requestId: RequestId,
  opts: { code: OwnerPreviewFailureCode; message: string; into: PreviewInto; now?: Date },
): Promise<IOwnerRequestDocument | null> {
  const now = opts.now ?? new Date();
  return OwnerRequest.findOneAndUpdate(
    { _id: requestId, 'preview.status': { $in: [...opts.into] } },
    {
      $set: {
        'preview.status': 'FAILED',
        'preview.error': {
          code: opts.code,
          message: opts.message.slice(0, ERROR_MESSAGE_MAX),
          at: now,
        },
      },
      $unset: { 'preview.waitingUntil': '' },
    },
    { new: true },
  ).exec();
}

/**
 * The newest request of the business, other than `excludeRequestId`, whose prototype is READY since `since`, still has
 * its file and is not expired. Its page is copied for a later request of the same business.
 */
export async function findReusableOwnerPreview(opts: {
  businessId: RequestId;
  excludeRequestId: RequestId;
  since: Date;
  now?: Date;
}): Promise<IOwnerRequestDocument | null> {
  const now = opts.now ?? new Date();
  return OwnerRequest.findOne({
    businessId: opts.businessId,
    _id: { $ne: opts.excludeRequestId },
    status: { $ne: 'EXPIRED' },
    expiresAt: { $gt: now },
    'preview.status': 'READY',
    'preview.readyAt': { $gte: opts.since },
    'preview.storagePath': { $exists: true },
  })
    .sort({ 'preview.readyAt': -1 })
    .exec();
}

/** Marks every request in `expirable` past `expiresAt` as EXPIRED; returns how many. A CONSENTED request never expires. */
export async function expireOwnerRequests(opts: {
  expirable: readonly OwnerRequestStatus[];
  now?: Date;
}): Promise<number> {
  const now = opts.now ?? new Date();
  const result = await OwnerRequest.updateMany(
    { status: { $in: [...opts.expirable] }, expiresAt: { $lte: now } },
    { $set: { status: 'EXPIRED' } },
  ).exec();
  return result.modifiedCount;
}

/** Requests in `requestStatuses` (`OWNER_PREVIEW_DELETABLE_REQUEST_STATUSES`: EXPIRED and WITHDRAWN, REV-258) whose files are still in storage */
export async function ownerPreviewsToDelete(
  limit: number,
  opts: { requestStatuses: readonly OwnerRequestStatus[] },
): Promise<IOwnerRequestDocument[]> {
  return OwnerRequest.find({
    status: { $in: [...opts.requestStatuses] },
    'preview.storagePath': { $exists: true },
    'preview.status': { $ne: 'DELETED' },
  })
    .sort({ expiresAt: 1 })
    .limit(limit)
    .exec();
}

/** The file is gone from storage: DELETED, no URL */
export async function markOwnerPreviewDeleted(
  requestId: RequestId,
  opts: { into: PreviewInto; now?: Date },
): Promise<IOwnerRequestDocument | null> {
  const now = opts.now ?? new Date();
  return OwnerRequest.findOneAndUpdate(
    { _id: requestId, 'preview.status': { $in: [...opts.into] } },
    {
      $set: { 'preview.status': 'DELETED', 'preview.deletedAt': now },
      $unset: { 'preview.url': '', 'preview.waitingUntil': '' },
    },
    { new: true },
  ).exec();
}

/** The previews the workers' startup recovery queues again: a request in `requestStatuses`, not expired unless its status never expires (REV-257), a preview in `previewStatuses` (the callers pass the tables' sets) */
export function ownerPreviewRecoveryFilter(
  now: Date,
  opts: {
    previewStatuses: readonly OwnerPreviewStatus[];
    requestStatuses: readonly OwnerRequestStatus[];
    expirable: readonly OwnerRequestStatus[];
  },
): QueryFilter<IOwnerRequestDocument> {
  return {
    status: { $in: [...opts.requestStatuses] },
    'preview.status': { $in: [...opts.previewStatuses] },
    ...liveRequest(now, opts.expirable),
  };
}

/** True when a studio's seeded demo lead (`demo-seed`, REV-204) exists for the business: no paid model call for it */
export async function businessHasDemoLead(businessId: RequestId): Promise<boolean> {
  return (await Lead.exists({ businessId, tags: DEMO_SEED_TAG }).exec()) !== null;
}
