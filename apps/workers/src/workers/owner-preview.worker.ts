import { DelayedError, Worker, type Job } from 'bullmq';
import {
  businessHasDemoLead,
  claimOwnerPreview,
  expireOwnerRequests,
  failOwnerPreview,
  finishOwnerPreview,
  finishOwnerStandardsOffer,
  findReusableOwnerPreview,
  markOwnerPreviewDeleted,
  markOwnerPreviewWaiting,
  ownerPreviewRecoveryFilter,
  ownerPreviewsToDelete,
} from '@revamp/db';
import {
  OWNER_PREVIEW_JOB_NAMES,
  QUEUE_NAMES,
  type IAudit,
  type IOwnerPreviewJobData,
  type OwnerPreviewFailureCode,
  type OwnerPreviewStatus,
} from '@revamp/shared-types';
import {
  OWNER_PREVIEW_DELETABLE_REQUEST_STATUSES,
  OWNER_PREVIEW_PENDING,
  OWNER_PREVIEW_REQUEST_STATUSES,
  OWNER_REQUEST_EXPIRABLE,
  OfferReasonsSchema,
  StandardsOfferSchema,
  decideOffer,
  ownerPreviewStatusesInto,
} from '@revamp/validation';
import { env } from '../config/env.js';
import { Audit } from '../models/Audit.model.js';
import { Business } from '../models/Business.model.js';
import { OwnerRequest } from '../models/OwnerRequest.model.js';
import { addOwnerPreviewJob, scheduleOwnerPreviewSweep } from '../queues/owner-preview.queue.js';
import { redisConnection } from '../queues/connection.js';
import { desktopCapture } from '../services/desktop-capture.js';
import { finishMvpPage } from '../services/mvp-page-finish.js';
import { MvpPageGenerator, defaultPageGenerator } from '../services/mvp-page-generator.js';
import { buildStandardsOffer } from '../services/standards-offer.js';
import { pageContext, type PageLead } from '../services/mvp-page-publish.js';
import {
  ownerPreviewDayKey,
  takeOwnerPreviewSlot,
  type CapRedis,
} from '../services/owner-preview-cap.js';
import { ownerPreviewKey, storageService } from '../services/storage.service.js';

// REV-256: the platform's prototype for a confirmed owner (REV-302: for a COMPLEX site, the standards offer instead, no
// model call and no slot). The job carries no `tenantId` (no studio owns the request) and
// writes only `OwnerRequest` and the request's own files. It never writes a lead, an MVP project or a campaign, and it
// never shows a stand-in page: at the daily cap the request waits, a failure is stored and shown as a failure.

const DAY_MS = 24 * 60 * 60 * 1000;
const REQUEST_OK = OWNER_PREVIEW_REQUEST_STATUSES;
// A failure moves a preview out of the one status it is in: a run's failure out of GENERATING, a failure before the claim
// out of QUEUED or WAITING. A late or stale write never overwrites a preview that moved on.
const FROM_GENERATING: readonly OwnerPreviewStatus[] = ['GENERATING'];
const IN = {
  waiting: ownerPreviewStatusesInto('WAITING'),
  generating: ownerPreviewStatusesInto('GENERATING'),
  ready: ownerPreviewStatusesInto('READY'),
  failed: ownerPreviewStatusesInto('FAILED'),
  deleted: ownerPreviewStatusesInto('DELETED'),
} as const;

export type OwnerPreviewOutcome = {
  outcome: 'ready' | 'reused' | 'standards' | 'waiting' | 'failed' | 'skipped';
  reason?: string;
};

type PreviewStorage = Pick<
  typeof storageService,
  'uploadOwnerPreview' | 'copyObject' | 'deleteObject' | 'getPublicUrl'
>;

export interface OwnerPreviewDeps {
  generator?: Pick<MvpPageGenerator, 'generate'>;
  redis?: CapRedis;
  storage?: PreviewStorage;
  capture?: typeof desktopCapture;
  now?: () => Date;
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export async function processOwnerPreviewJob(
  job: Pick<Job<IOwnerPreviewJobData>, 'id' | 'data' | 'moveToDelayed'>,
  token: string | undefined,
  deps: OwnerPreviewDeps = {},
): Promise<OwnerPreviewOutcome> {
  const { ownerRequestId } = job.data;
  const storage = deps.storage ?? storageService;
  const now = deps.now ?? (() => new Date());
  const fail = async (
    code: OwnerPreviewFailureCode,
    message: string,
    from: readonly OwnerPreviewStatus[] = FROM_GENERATING,
  ): Promise<OwnerPreviewOutcome> => {
    await failOwnerPreview(ownerRequestId, { code, message, into: from, now: now() });
    console.warn(`[OwnerPreview] Request ${ownerRequestId} failed (${code}): ${message}`);
    return { outcome: 'failed', reason: code };
  };

  // 1. A repeated, stale or late job changes nothing
  const request = await OwnerRequest.findById(ownerRequestId).exec();
  const status = request?.preview?.status;
  // A CONSENTED request never expires (REV-257), so its prototype is made past `expiresAt` too
  const expired =
    OWNER_REQUEST_EXPIRABLE.includes(request?.status as never) &&
    (request?.expiresAt.getTime() ?? 0) <= now().getTime();
  if (!request || !REQUEST_OK.includes(request.status) || expired) {
    return { outcome: 'skipped', reason: 'not waiting' };
  }
  // A job that finds its preview GENERATING is a run that stalled and was handed out again: that run's work is lost, so it
  // is stored as a failure the owner can retry (no retries of ours: the daily cap counts every run that reaches the model)
  if (status === 'GENERATING')
    return fail('stalled', 'The run stopped before it finished', FROM_GENERATING);
  if (!status || !OWNER_PREVIEW_PENDING.includes(status))
    return { outcome: 'skipped', reason: 'not waiting' };

  // 2. The shared audit and the business, before the decision, a copy or a slot: a request without them never spends one
  const [audit, business] = await Promise.all([
    Audit.findById(request.auditId).exec(),
    Business.findById(request.businessId).exec(),
  ]);
  if (!audit || audit.status !== 'COMPLETED' || !business)
    return fail(
      'audit_missing',
      'The audit or the business of the request is missing',
      OWNER_PREVIEW_PENDING,
    );
  const auditData = (audit.toObject ? audit.toObject() : audit) as unknown as IAudit;

  // 3. REV-302: a COMPLEX site gets the code-built SEO and web-standards offer instead of a prototype (REV-124's one rule).
  // It is decided before reuse, the cap and the claim: no copy of an earlier prototype, no slot, no model call
  const decision = decideOffer({ complexity: auditData.siteComplexity });
  if (decision.kind === 'standards') {
    let standards;
    let reasons;
    try {
      reasons = OfferReasonsSchema.parse(decision.reasons);
      standards = StandardsOfferSchema.parse(
        buildStandardsOffer(
          {
            businessName: business.businessName || request.domain,
            niche: request.niche,
            city: request.city,
            originalUrl: business.originalUrl,
          } as PageLead,
          auditData,
        ),
      );
    } catch (error) {
      // Not retryable (`offer_invalid`): the same audit builds the same offer again
      return fail('offer_invalid', messageOf(error), OWNER_PREVIEW_PENDING);
    }
    const done = await finishOwnerStandardsOffer(request._id, {
      reasons,
      standards,
      into: IN.ready,
      requestStatuses: REQUEST_OK,
      expirable: OWNER_REQUEST_EXPIRABLE,
      now: now(),
    });
    if (!done) return { outcome: 'skipped', reason: 'request changed' };
    console.log(
      `[OwnerPreview] Request ${ownerRequestId}: standards offer, no prototype (${decision.reasons.join(', ')})`,
    );
    return { outcome: 'standards' };
  }

  // 4. Reuse: a ready prototype of the same business made within the repeat window is copied (own files per request, so
  // deleting an expired request's files never breaks another). A copy that fails (the source expired) falls through
  const source = await findReusableOwnerPreview({
    businessId: request.businessId,
    excludeRequestId: request._id,
    since: new Date(now().getTime() - env.OWNER_REQUEST_REPEAT_DAYS * DAY_MS),
    now: now(),
  });
  if (source?.preview?.storagePath) {
    const key = ownerPreviewKey(ownerRequestId);
    let copied = false;
    try {
      await storage.copyObject(source.preview.storagePath, key);
      copied = true;
      const url = storage.getPublicUrl(env.S3_BUCKET_DEMOS, key);
      const done = await finishOwnerPreview(request._id, {
        storagePath: key,
        url,
        reusedFromRequestId: source._id,
        into: IN.ready,
        requestStatuses: REQUEST_OK,
        expirable: OWNER_REQUEST_EXPIRABLE,
        now: now(),
      });
      if (done) return { outcome: 'reused' };
      await storage
        .deleteObject(key)
        .catch((error: unknown) =>
          console.warn(`[OwnerPreview] Copy ${key} was not deleted:`, error),
        );
      return { outcome: 'skipped', reason: 'request changed' };
    } catch (error) {
      // A finish that threw after the copy leaves the file behind: remove it (never masking the original error)
      if (copied)
        await storage
          .deleteObject(key)
          .catch((cleanup: unknown) =>
            console.warn(`[OwnerPreview] Copy ${key} was not deleted:`, cleanup),
          );
      console.warn(
        `[OwnerPreview] Reuse of ${source.preview.storagePath} failed; generating instead: ${messageOf(error)}`,
      );
    }
  }

  // 5. The daily cap: at the limit the request waits for the next UTC day, with no model call and no stand-in page
  const redis = deps.redis ?? redisConnection;
  const slotAt = now();
  const slot = await takeOwnerPreviewSlot(redis, env.OWNER_PREVIEW_DAILY_LIMIT, slotAt);
  if (!slot.ok) {
    await markOwnerPreviewWaiting(request._id, slot.waitingUntil, { into: IN.waiting });
    await job.moveToDelayed(slot.waitingUntil.getTime(), token);
    throw new DelayedError();
  }

  // 6. This run starts: GENERATING, one more attempt. A claim that finds the request changed gives the slot back
  const claimed = await claimOwnerPreview(request._id, {
    into: IN.generating,
    requestStatuses: REQUEST_OK,
    expirable: OWNER_REQUEST_EXPIRABLE,
    now: now(),
  });
  if (!claimed) {
    await redis
      .decr(ownerPreviewDayKey(slotAt))
      .catch((error: unknown) =>
        console.warn(`[OwnerPreview] Slot was not given back: ${messageOf(error)}`),
      );
    return { outcome: 'skipped', reason: 'request changed' };
  }

  // 7. The brief and the finishing context from the audit alone (no lead): contacts are the audit's verified ones, no tracker
  const { brief, finish } = pageContext(
    {
      businessName: business.businessName || request.domain,
      niche: request.niche,
      city: request.city,
      originalUrl: business.originalUrl,
    },
    auditData,
    { tracker: false },
  );

  // 8. The model designs the page; `generate` already runs `checkMvpPage`. No self-review, no completeness judge (paid calls)
  let result;
  try {
    const screenshot = await (deps.capture ?? desktopCapture)(
      auditData.screenshotUrls?.desktopFull,
    );
    result = await (deps.generator ?? defaultPageGenerator()).generate({
      brief,
      ...(screenshot ? { screenshot } : {}),
    });
  } catch (error) {
    return fail('call_failed', messageOf(error));
  }
  if (!result.ok) return fail(result.reason, result.message);

  // 9. Finish, publish, record. Nothing is published unless the checks accepted the page
  let uploaded: { key: string; url: string };
  try {
    const html = finishMvpPage(result.page, { ...finish, theme: result.theme });
    uploaded = await storage.uploadOwnerPreview(ownerRequestId, html);
  } catch (error) {
    return fail('publish_failed', messageOf(error));
  }
  let done;
  try {
    done = await finishOwnerPreview(request._id, {
      storagePath: uploaded.key,
      url: uploaded.url,
      into: IN.ready,
      requestStatuses: REQUEST_OK,
      expirable: OWNER_REQUEST_EXPIRABLE,
      now: now(),
    });
  } catch (error) {
    // The page is uploaded but not recorded: it would be an orphan, so it goes (never masking the original error)
    await storage
      .deleteObject(uploaded.key)
      .catch((cleanup: unknown) =>
        console.warn(`[OwnerPreview] Page ${uploaded.key} was not deleted:`, cleanup),
      );
    throw error;
  }
  if (!done) {
    // The request expired (or the sweep ran) while the model worked: no READY preview may exist on it, so the file goes
    await storage
      .deleteObject(uploaded.key)
      .catch((error: unknown) =>
        console.warn(`[OwnerPreview] Page ${uploaded.key} was not deleted:`, error),
      );
    return { outcome: 'skipped', reason: 'request changed' };
  }
  return { outcome: 'ready' };
}

/**
 * BullMQ failed the job (stalled, or an error thrown past the processor): the preview is stored as FAILED so the owner can
 * retry, only from a working status (a READY or DELETED preview is never touched)
 */
export async function handleOwnerPreviewJobFailed(
  job: Pick<Job<IOwnerPreviewJobData>, 'data'> | undefined,
  err: Error,
): Promise<void> {
  const id = job?.data?.ownerRequestId;
  if (!id) return;
  const code: OwnerPreviewFailureCode = /stalled/i.test(err.message) ? 'stalled' : 'call_failed';
  await failOwnerPreview(id, { code, message: err.message, into: IN.failed });
}

/**
 * The hourly sweep: expires the requests past `expiresAt` (a request is otherwise EXPIRED only when its link is read, so an
 * unread one would keep its files forever) and deletes their prototypes from storage. A failed delete is logged, counted and
 * tried again by the next sweep. Never throws.
 */
export async function sweepOwnerPreviews(
  deps: { storage?: Pick<PreviewStorage, 'deleteObject'>; now?: () => Date; batch?: number } = {},
): Promise<{ expired: number; deleted: number; failed: number }> {
  const storage = deps.storage ?? storageService;
  const now = deps.now ?? (() => new Date());
  const counts = { expired: 0, deleted: 0, failed: 0 };
  try {
    counts.expired = await expireOwnerRequests({ expirable: OWNER_REQUEST_EXPIRABLE, now: now() });
    for (const request of await ownerPreviewsToDelete(deps.batch ?? 100, {
      requestStatuses: OWNER_PREVIEW_DELETABLE_REQUEST_STATUSES,
    })) {
      const key = request.preview?.storagePath;
      if (!key) continue;
      try {
        await storage.deleteObject(key);
        await markOwnerPreviewDeleted(request._id, { into: IN.deleted, now: now() });
        counts.deleted += 1;
      } catch (error) {
        counts.failed += 1;
        console.warn(
          `[OwnerPreview] Prototype ${key} was not deleted; the next sweep tries again: ${messageOf(error)}`,
        );
      }
    }
  } catch (error) {
    console.error(`[OwnerPreview] Sweep failed: ${messageOf(error)}`);
  }
  return counts;
}

/**
 * Startup recovery: queues again the prototypes of CONFIRMED and CONSENTED requests that are QUEUED or WAITING (a job lost with Redis),
 * with the API's job id so a live job is not doubled. A business with a seeded demo lead is skipped like every automatic
 * job (REV-204): a seeded database must start no paid model calls.
 */
export async function recoverOwnerPreviews(
  deps: { enqueue?: (data: IOwnerPreviewJobData) => Promise<unknown>; now?: () => Date } = {},
): Promise<{ queued: number; skippedDemo: number }> {
  const enqueue = deps.enqueue ?? addOwnerPreviewJob;
  const now = deps.now ?? (() => new Date());
  const counts = { queued: 0, skippedDemo: 0 };
  for (const request of await OwnerRequest.find(
    ownerPreviewRecoveryFilter(now(), {
      previewStatuses: OWNER_PREVIEW_PENDING,
      requestStatuses: REQUEST_OK,
      expirable: OWNER_REQUEST_EXPIRABLE,
    }),
  ).exec()) {
    if (await businessHasDemoLead(request.businessId)) {
      counts.skippedDemo += 1;
      continue;
    }
    await enqueue({ ownerRequestId: String(request._id) });
    counts.queued += 1;
  }
  return counts;
}

export const createOwnerPreviewWorker = (): Worker => {
  const worker = new Worker<IOwnerPreviewJobData | Record<string, never>>(
    QUEUE_NAMES.OWNER_PREVIEW,
    async (job, token) => {
      if (job.name === OWNER_PREVIEW_JOB_NAMES.SWEEP) return sweepOwnerPreviews();
      return processOwnerPreviewJob(job as Job<IOwnerPreviewJobData>, token);
    },
    // maxStalledCount 0: a stalled run goes straight to the failed handler (stored as `stalled`); a re-run would find GENERATING
    { connection: redisConnection, concurrency: env.AI_CONCURRENCY, maxStalledCount: 0 },
  );

  scheduleOwnerPreviewSweep().catch((error: unknown) =>
    console.error(`[OwnerPreview] Could not register the repeating sweep: ${messageOf(error)}`),
  );

  // A delayed job (the daily cap) is not a failure: BullMQ does not report a DelayedError here
  worker.on('failed', (job, err) => {
    console.error(`[OwnerPreview] Job ${job?.id} failed: ${err.message}`);
    if (job?.name === OWNER_PREVIEW_JOB_NAMES.GENERATE) {
      handleOwnerPreviewJobFailed(job as Job<IOwnerPreviewJobData>, err).catch((error: unknown) =>
        console.error(
          `[OwnerPreview] Could not store the failure of job ${job.id}: ${messageOf(error)}`,
        ),
      );
    }
  });

  return worker;
};
