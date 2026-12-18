import { Queue, type Job } from 'bullmq';
import {
  IDiscoveryJobData,
  IDiscoveryJobResult,
  IPlatformScanJobData,
  PLATFORM_SCAN_JOB_NAME,
} from '@revamp/shared-types';
import { redisConnection } from './connection.js';
import { QUEUE_JOB_OPTIONS, QUEUE_NAMES } from './queue.constants.js';

export const discoveryQueue = new Queue<
  IDiscoveryJobData | IPlatformScanJobData,
  IDiscoveryJobResult
>(QUEUE_NAMES.DISCOVERY, {
  connection: redisConnection,
  defaultJobOptions: QUEUE_JOB_OPTIONS[QUEUE_NAMES.DISCOVERY],
});

export const addDiscoveryJob = async (data: IDiscoveryJobData) => {
  return (await discoveryQueue.add('discover-businesses', data)) as Job<
    IDiscoveryJobData,
    IDiscoveryJobResult
  >;
};

/** A studio's discovery job; a platform scan (REV-237) shares the queue but has no `tenantId`, so no studio is ever shown it */
export const getDiscoveryJob = async (jobId: string) => {
  return (await discoveryQueue.getJob(jobId)) as
    Job<IDiscoveryJobData, IDiscoveryJobResult> | undefined;
};

/** A platform scan (REV-237): no `tenantId`, one job id per scan so a repeated add is deduplicated */
export const addPlatformScanJob = async (data: IPlatformScanJobData) => {
  return await discoveryQueue.add(PLATFORM_SCAN_JOB_NAME, data, { jobId: `scan-${data.scanId}` });
};
