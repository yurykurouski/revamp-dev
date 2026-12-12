import { Queue } from 'bullmq';
import { OWNER_PREVIEW_JOB_NAMES, type IOwnerPreviewJobData } from '@revamp/shared-types';
import { redisConnection } from './connection.js';
import { QUEUE_NAMES } from './queue.constants.js';

/** The repeating sweep job carries no data and no studio */
export type OwnerPreviewSweepJobData = Record<string, never>;

export const OWNER_PREVIEW_SWEEP_SCHEDULER_ID = 'owner-preview-sweep';
export const OWNER_PREVIEW_SWEEP_EVERY_MS = 60 * 60 * 1000;

// REV-256: no BullMQ retries; a failure is stored on the request and the owner decides to retry (keeps the daily cap's count honest)
export const ownerPreviewQueue = new Queue<IOwnerPreviewJobData | OwnerPreviewSweepJobData>(
  QUEUE_NAMES.OWNER_PREVIEW,
  {
    connection: redisConnection,
    defaultJobOptions: {
      attempts: 1,
      removeOnComplete: { count: 100 },
      removeOnFail: { count: 500 },
    },
  },
);

/**
 * Queues the prototype of a request under the id `owner-preview-<id>`, the API's id, so a live job (waiting, active or
 * delayed) is not doubled; a failed or completed one is removed first or BullMQ would ignore the add. Returns whether a
 * job was added.
 */
export async function addOwnerPreviewJob(data: IOwnerPreviewJobData): Promise<boolean> {
  const jobId = `owner-preview-${data.ownerRequestId}`;
  const old = await ownerPreviewQueue.getJob(jobId);
  if (old) {
    if (!((await old.isFailed()) || (await old.isCompleted()))) return false;
    await old.remove();
  }
  await ownerPreviewQueue.add(OWNER_PREVIEW_JOB_NAMES.GENERATE, data, { jobId });
  return true;
}

/** Registers the hourly expiry sweep once: the scheduler id is stable, so every worker start upserts the same schedule */
export const scheduleOwnerPreviewSweep = () =>
  ownerPreviewQueue.upsertJobScheduler(
    OWNER_PREVIEW_SWEEP_SCHEDULER_ID,
    { every: OWNER_PREVIEW_SWEEP_EVERY_MS },
    { name: OWNER_PREVIEW_JOB_NAMES.SWEEP, data: {} },
  );
