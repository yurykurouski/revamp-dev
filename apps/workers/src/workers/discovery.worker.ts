import { Worker, Job, UnrecoverableError } from 'bullmq';
import {
  IDiscoveryJobData,
  IDiscoveryJobResult,
  IPlatformScanJobData,
  PLATFORM_SCAN_JOB_NAME,
} from '@revamp/shared-types';
import { failScan } from '@revamp/db';
import { countCandidatesByStatus, sanitizeAuditError } from '@revamp/validation';
import { redisConnection } from '../queues/connection.js';
import { QUEUE_NAMES } from '../queues/queue.constants.js';
import { PERMANENT_DISCOVERY_ERRORS } from '../services/discovery.constants.js';
import { runDiscovery } from '../services/discovery.service.js';
import { processPlatformScan } from './platform-scan.js';

export const createDiscoveryWorker = (): Worker => {
  const worker = new Worker<
    IDiscoveryJobData | IPlatformScanJobData,
    IDiscoveryJobResult | Record<string, unknown>
  >(
    QUEUE_NAMES.DISCOVERY,
    async (queued: Job<IDiscoveryJobData | IPlatformScanJobData>) => {
      // A platform scan (REV-237) carries no studio and writes only platform-owned records
      if (queued.name === PLATFORM_SCAN_JOB_NAME)
        return processPlatformScan(queued as Job<IPlatformScanJobData>);
      const job = queued as Job<IDiscoveryJobData>;
      const { provider, niche, location, keyword, limit, excludeDomains } = job.data;
      console.log(
        `[DiscoveryWorker] Job ${job.id}: ${provider} search for ${keyword ?? niche} in "${location}" (limit ${limit}` +
          `${excludeDomains?.length ? `, skipping ${excludeDomains.length} checked domain(s)` : ''})`,
      );

      try {
        const result = await runDiscovery(job.data);
        const counts = result.counts ?? countCandidatesByStatus(result.candidates);
        console.log(
          `[DiscoveryWorker] Job ${job.id} done after ${result.requests} request(s)` +
            `${result.exhausted ? ' (provider exhausted)' : ''}: found ${result.found}, new ${counts.new}, ` +
            `already leads ${counts.existing_lead}, duplicates ${counts.duplicate}, ` +
            `no website ${counts.no_website}, invalid ${counts.invalid}` +
            `${result.skippedChecked ? `, already checked ${result.skippedChecked}` : ''}`,
        );
        const assessments = result.candidates.flatMap((c) => (c.assessment ? [c.assessment] : []));
        if (assessments.length > 0) {
          const tally = (key: string) =>
            assessments.filter((a) => (a.outcome === 'assessed' ? a.verdict : 'failed') === key)
              .length;
          console.log(
            `[DiscoveryWorker] Job ${job.id} assessed ${assessments.length} site(s): good ${tally('good')}, ` +
              `maybe ${tally('maybe')}, poor ${tally('poor')}, could not assess ${tally('failed')}`,
          );
        }
        return result;
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[DiscoveryWorker] Job ${job.id} failed:`, message);
        if (PERMANENT_DISCOVERY_ERRORS.some((pattern) => pattern.test(message))) {
          throw new UnrecoverableError(message);
        }
        throw error;
      }
    },
    {
      connection: redisConnection,
      // Nominatim and Overpass fair-use policies allow roughly one request at a time
      concurrency: 1,
    },
  );

  worker.on('failed', async (job, err) => {
    console.error(
      `[DiscoveryWorker] Job ${job?.id} failed permanently or will retry:`,
      err.message,
    );
    // REV-237: a platform scan that has no attempts left (or failed for good) must not stay RUNNING and block its area,
    // also when the job stalled and the processor never got to fail it
    if (job?.name === PLATFORM_SCAN_JOB_NAME) {
      const exhausted =
        job.attemptsMade >= (job.opts?.attempts ?? 1) || err instanceof UnrecoverableError;
      const scanId = (job.data as IPlatformScanJobData).scanId;
      if (exhausted && scanId) {
        try {
          await failScan(scanId, sanitizeAuditError(err));
        } catch (writeError) {
          console.error(`[DiscoveryWorker] Could not fail scan ${scanId}:`, writeError);
        }
      }
    }
  });

  return worker;
};
