import { Queue } from 'bullmq';
import { RETENTION_JOB_NAMES } from '@revamp/shared-types';
import { redisConnection } from './connection.js';
import { QUEUE_JOB_OPTIONS, QUEUE_NAMES } from './queue.constants.js';

/** The repeating sweep job carries no data and no studio */
export type RetentionJobData = Record<string, never>;

export const RETENTION_SCHEDULER_ID = 'retention-sweep';
/** Daily at 03:00 UTC, when the studios are idle; a pattern (not `every`) so a restart never moves the hour */
export const RETENTION_CRON = '0 3 * * *';

export const retentionQueue = new Queue<RetentionJobData>(QUEUE_NAMES.RETENTION, {
  connection: redisConnection,
  defaultJobOptions: QUEUE_JOB_OPTIONS[QUEUE_NAMES.RETENTION],
});

/** Registers the daily sweep once: the scheduler id is stable, so every worker start upserts the same schedule */
export const scheduleRetentionSweep = () =>
  retentionQueue.upsertJobScheduler(
    RETENTION_SCHEDULER_ID,
    { pattern: RETENTION_CRON, tz: 'UTC' },
    { name: RETENTION_JOB_NAMES.SWEEP, data: {} },
  );
