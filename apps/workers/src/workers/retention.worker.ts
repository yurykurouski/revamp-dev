import { Worker } from 'bullmq';
import {
  applyRetention,
  type RetentionCounts,
  type RetentionSettings,
  type StorageDeleter,
} from '@revamp/db';
import { QUEUE_NAMES } from '@revamp/shared-types';
import { leadStatusesInto } from '@revamp/validation';
import { retentionSettings } from '../config/env.js';
import { redisConnection } from '../queues/connection.js';
import { scheduleRetentionSweep } from '../queues/retention.queue.js';
import { createStorageDeleter } from '../services/privacy-storage.js';

// REV-294: the daily retention sweep. It calls no model and sends no email: it deletes what the Privacy Notice's periods
// have outlived (owner requests, leads) through the REV-295 erase functions, and logs counts, never an address. The job has
// no `tenantId`: it spans every studio and reads only expiry dates (the REV-210 exception, like the owner preview sweep).

export interface RetentionDeps {
  settings?: RetentionSettings;
  deleteStorage?: StorageDeleter;
  now?: () => Date;
}

/** One run: applies every code-enforced rule once and logs the counts. Never throws for one record's failure */
export async function sweepRetention(deps: RetentionDeps = {}): Promise<RetentionCounts> {
  const counts = await applyRetention(
    (deps.now ?? (() => new Date()))(),
    deps.settings ?? retentionSettings,
    {
      deleteStorage: deps.deleteStorage ?? createStorageDeleter(),
      rejectableStatuses: leadStatusesInto('REJECTED'),
      warn: (message) => console.warn(`[Retention] ${message}`),
    },
  );
  console.log(
    `[Retention] Sweep finished: ${counts.unconfirmedRequests} unconfirmed owner requests, ` +
      `${counts.consentRequests} consent records, ${counts.leads} inactive leads erased; ` +
      `${counts.failed} failed, ${counts.storageFailed} stored objects not deleted.`,
  );
  return counts;
}

export const createRetentionWorker = (): Worker => {
  const worker = new Worker(QUEUE_NAMES.RETENTION, async () => sweepRetention(), {
    connection: redisConnection,
    concurrency: 1,
  });
  scheduleRetentionSweep().catch((error: unknown) =>
    console.error(
      `[Retention] Could not register the daily sweep: ${error instanceof Error ? error.message : String(error)}`,
    ),
  );
  worker.on('failed', (job, err) =>
    console.error(`[Retention] Job ${job?.id} failed: ${err.message}`),
  );
  return worker;
};
