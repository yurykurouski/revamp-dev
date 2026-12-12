import {
  businessHasDemoLead,
  failOwnerPreview,
  queueOwnerPreview,
  retryOwnerPreview,
} from '@revamp/db';
import {
  OWNER_PREVIEW_MAX_ATTEMPTS,
  type IOwnerPreviewView,
  type OwnerPreviewStatus,
} from '@revamp/shared-types';
import {
  OWNER_PREVIEW_REQUEST_STATUSES,
  OWNER_REQUEST_EXPIRABLE,
  ownerPreviewStatusesInto,
} from '@revamp/validation';
import { AppError } from '../middlewares/errorHandler.js';
import type { IOwnerRequestDocument } from '../models/OwnerRequest.model.js';
import { redisStatus } from '../queues/connection.js';
import { addOwnerPreviewJob } from '../queues/owner-preview.queue.js';
import { AUDIT_ENQUEUE_TIMEOUT_MS } from './audit-enqueue.js';
import { loadOwnerRequest } from './owner-check.service.js';
import { ownerPreviewView } from './owner-preview-view.js';
import { withTimeout } from './with-timeout.js';

// REV-256: the owner's prototype is queued when the address is confirmed and again on the owner's retry. The job is the
// platform's: no studio, no `tenantId`. The worker designs the page (apps/workers/AGENTS.md); the API only queues it.

// A failure written by the API moves only a QUEUED preview (the one it just queued): a worker that already took it is never overwritten
const FROM_QUEUED: readonly OwnerPreviewStatus[] = ['QUEUED'];

export interface OwnerPreviewDeps {
  enqueue?: typeof addOwnerPreviewJob;
  timeoutMs?: number;
}

/** Queues the job; Redis down or silent past the timeout is an error (the connection retries forever otherwise) */
async function enqueue(
  request: IOwnerRequestDocument | { _id: unknown },
  deps: OwnerPreviewDeps,
): Promise<void> {
  // A command sent while Redis is down would run on reconnect, next to the owner's retry: do not send it
  if (!deps.enqueue && redisStatus() !== 'ready') throw new Error(`Redis is ${redisStatus()}`);
  const add = deps.enqueue ?? addOwnerPreviewJob;
  const added = await withTimeout(
    add({ ownerRequestId: String(request._id) }),
    deps.timeoutMs ?? AUDIT_ENQUEUE_TIMEOUT_MS,
    'Owner preview queue',
  );
  // false: a live job with the id exists and BullMQ ignored the add, so nothing would run this QUEUED preview
  if (added === false) throw new Error('A job with the same id is still live');
}

/**
 * Starts the prototype of a request whose address was just confirmed: stores `preview` as QUEUED (once, an atomic
 * filter) and queues the job. It never throws: a queue that is down is stored as a failed preview the owner can retry,
 * because undoing a confirmed address over a Redis outage would be worse. A business with a seeded demo lead is never
 * queued (REV-204): the preview is stored as a `demo_data` failure, which is not retryable.
 */
export async function startOwnerPreview(
  request: IOwnerRequestDocument,
  deps: OwnerPreviewDeps = {},
): Promise<void> {
  try {
    const queued = await queueOwnerPreview(request._id, {
      requestStatuses: OWNER_PREVIEW_REQUEST_STATUSES,
      expirable: OWNER_REQUEST_EXPIRABLE,
    });
    // A null result: the preview already exists (a repeat), or the request moved on or expired
    if (!queued) return;
    if (await businessHasDemoLead(request.businessId)) {
      await failOwnerPreview(request._id, {
        code: 'demo_data',
        message: 'The business belongs to the seeded demo data',
        into: FROM_QUEUED,
      });
      return;
    }
    try {
      await enqueue(request, deps);
    } catch (queueError) {
      console.error(
        `[OwnerPreview] Could not queue the prototype of request ${String(request._id)}:`,
        queueError,
      );
      await failOwnerPreview(request._id, {
        code: 'queue_unavailable',
        message: 'The preview queue was unavailable',
        into: FROM_QUEUED,
      });
    }
  } catch (error) {
    console.error(
      `[OwnerPreview] Could not start the prototype of request ${String(request._id)}:`,
      error,
    );
  }
}

/**
 * The owner's retry of a failed prototype. Only FAILED retries, below `OWNER_PREVIEW_MAX_ATTEMPTS` generations and never a
 * `demo_data` failure; a second call while QUEUED answers 409. A queue failure answers 503, stores the failure again and
 * does not count the attempt (it only grows when a worker claims the preview).
 */
export async function retryOwnerPreviewByToken(
  viewToken: string,
  deps: OwnerPreviewDeps = {},
): Promise<IOwnerPreviewView> {
  const request = await loadOwnerRequest(viewToken);
  const retried = await retryOwnerPreview(request._id, {
    into: ownerPreviewStatusesInto('QUEUED'),
    requestStatuses: OWNER_PREVIEW_REQUEST_STATUSES,
    expirable: OWNER_REQUEST_EXPIRABLE,
    maxAttempts: OWNER_PREVIEW_MAX_ATTEMPTS,
  });
  if (!retried) {
    // Read again: the state may have moved since the first read
    const current = await loadOwnerRequest(viewToken);
    const preview = current.preview;
    if (preview?.status === 'FAILED' && preview.attempts >= OWNER_PREVIEW_MAX_ATTEMPTS) {
      throw new AppError(
        409,
        'OWNER_PREVIEW_RETRY_LIMIT',
        'The prototype was already tried the most times allowed',
        { attempts: preview.attempts },
      );
    }
    throw new AppError(
      409,
      'OWNER_PREVIEW_NOT_RETRYABLE',
      'The prototype cannot be retried now', // A withdrawn request shows nothing of its preview
      current.status === 'WITHDRAWN' ? undefined : { status: preview?.status ?? current.status },
    );
  }
  try {
    await enqueue(retried, deps);
  } catch (queueError) {
    console.error(
      `[OwnerPreview] Could not queue the retry of request ${String(retried._id)}:`,
      queueError,
    );
    await failOwnerPreview(retried._id, {
      code: 'queue_unavailable',
      message: 'The preview queue was unavailable',
      into: FROM_QUEUED,
    });
    throw new AppError(
      503,
      'OWNER_PREVIEW_QUEUE_UNAVAILABLE',
      'The prototype could not be queued. Try again in a moment.',
    );
  }
  return ownerPreviewView(retried.preview!);
}
