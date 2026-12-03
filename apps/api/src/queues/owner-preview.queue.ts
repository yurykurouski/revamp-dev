import { Queue } from 'bullmq';
import { OWNER_PREVIEW_JOB_NAMES, type IOwnerPreviewJobData } from '@revamp/shared-types';
import { redisConnection } from './connection.js';
import { QUEUE_NAMES } from './queue.constants.js';

// REV-256: the platform's prototype for a confirmed owner. No BullMQ retries: every failure is stored on the request and
// the owner decides to retry, which keeps the daily cap's count honest.
export const ownerPreviewQueue = new Queue<IOwnerPreviewJobData>(QUEUE_NAMES.OWNER_PREVIEW, {
  connection: redisConnection,
  defaultJobOptions: {
    attempts: 1,
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 500 },
  },
});

/**
 * Queues the prototype of a request under the job id `owner-preview-<id>` (the workers' recovery uses the same id, so a
 * live job is not doubled). BullMQ ignores an add whose id exists in any state, so a failed or completed job with the id
 * is removed first. The payload has no `tenantId`: no studio owns the request.
 */
export async function addOwnerPreviewJob(data: IOwnerPreviewJobData) {
  const jobId = `owner-preview-${data.ownerRequestId}`;
  const old = await ownerPreviewQueue.getJob(jobId);
  if (old && ((await old.isFailed()) || (await old.isCompleted()))) await old.remove();
  return ownerPreviewQueue.add(OWNER_PREVIEW_JOB_NAMES.GENERATE, data, { jobId });
}
