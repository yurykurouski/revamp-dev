import { Queue } from 'bullmq';
import { AUDIT_JOB_NAMES, type IPlatformAuditJobData } from '@revamp/shared-types';
import { redisConnection } from './connection.js';
import { QUEUE_NAMES } from './queue.constants.js';

// REV-237: a platform scan queues the platform audits of the businesses it found. The queue, job name and job id are the
// API's (`addPlatformAuditJob`), so a repeated add is deduplicated by audit.
export const auditQueue = new Queue<IPlatformAuditJobData>(QUEUE_NAMES.AUDIT, {
  connection: redisConnection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 3000 },
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 500 },
  },
});

/** The platform audit job of a business no studio owns yet: no `tenantId`, one job id per audit */
export const addPlatformAuditJob = async (data: IPlatformAuditJobData) =>
  auditQueue.add(AUDIT_JOB_NAMES.PLATFORM, data, {
    jobId: `platform-audit-${data.auditId}`,
    // An audit a scan queued is never retried: a failure is skipped and counted, so one business costs at most one Vision call
    ...(data.scanId ? { attempts: 1 } : {}),
  });
