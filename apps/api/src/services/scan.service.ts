import {
  SCAN_QUEUE_ERROR,
  ScanError,
  failScan,
  requestScan,
  type IPlatformScanDocument,
} from '@revamp/db';
import type { NicheType } from '@revamp/shared-types';
import {
  normalizeCityKey,
  type AdminScansQuerySchema,
  type CreateScanInput,
} from '@revamp/validation';
import type { z } from 'zod';
import { scanSettings } from '../config/env.js';
import { demandFor } from '../data/interest-demand.js';
import { AppError } from '../middlewares/errorHandler.js';
import { PlatformScan } from '../models/PlatformScan.model.js';
import { addPlatformScanJob } from '../queues/discovery.queue.js';
import { redisStatus } from '../queues/connection.js';
import { AUDIT_ENQUEUE_TIMEOUT_MS } from './audit-enqueue.js';
import { withTimeout } from './with-timeout.js';

// REV-237: platform scans. A scan is queued when enough distinct studios want one niche and city, or when a platform
// admin asks; the demand count is the only thing read about studios and nothing about it reaches a studio.

/** Queues the scan's job; on failure the scan is FAILED (so the area is free again) and the error is thrown */
async function queueScan(scan: IPlatformScanDocument, timeoutMs: number): Promise<void> {
  const scanId = String(scan._id);
  try {
    if (redisStatus() !== 'ready') throw new Error(`Redis is ${redisStatus()}`);
    await withTimeout(addPlatformScanJob({ scanId }), timeoutMs, 'Discovery queue');
  } catch (queueError) {
    console.error(`[ScanQueue] Could not queue scan ${scanId}:`, queueError);
    await failScan(scanId, SCAN_QUEUE_ERROR).catch((updateError: unknown) =>
      console.error(`[ScanQueue] Could not mark scan ${scanId} as failed:`, updateError),
    );
    throw queueError;
  }
}

/**
 * After a studio's interest was saved: when `SCAN_DEMAND_THRESHOLD` distinct studios want the niche and city, queue one
 * scan. An active scan of the area or one within `SCAN_REPEAT_DAYS` means nothing happens. Returns the scan queued, if any.
 */
export async function maybeTriggerDemandScan(
  niche: NicheType,
  cityKey: string,
  city: string,
  timeoutMs: number = AUDIT_ENQUEUE_TIMEOUT_MS,
): Promise<IPlatformScanDocument | null> {
  const studios = await demandFor(niche, cityKey);
  if (studios < scanSettings.demandThreshold) return null;
  let scan: IPlatformScanDocument;
  try {
    scan = await requestScan({
      niche,
      city,
      cityKey,
      trigger: 'demand',
      demandStudios: studios,
      now: new Date(),
      repeatDays: scanSettings.repeatDays,
      failedBackoffHours: scanSettings.failedBackoffHours,
      staleMinutes: scanSettings.staleMinutes,
    });
  } catch (error) {
    if (error instanceof ScanError) return null;
    throw error;
  }
  await queueScan(scan, timeoutMs);
  return scan;
}

const pending = new Set<Promise<unknown>>();

/**
 * Runs the demand trigger without holding the studio's request: the interest is already saved and its answer does not
 * depend on a scan, so an error here is logged and never reaches the studio.
 */
export function triggerDemandScanInBackground(
  niche: NicheType,
  cityKey: string,
  city: string,
): void {
  const run = maybeTriggerDemandScan(niche, cityKey, city).then(
    () => undefined,
    (error: unknown) =>
      console.error(`[Scan] Demand check for ${niche} in "${city}" failed:`, error),
  );
  pending.add(run);
  void run.finally(() => pending.delete(run));
}

/** Waits for the background demand checks started so far (tests; a shutdown could use it too) */
export async function settleScanTriggers(): Promise<void> {
  while (pending.size > 0) await Promise.all([...pending]);
}

/** A platform admin's scan of one niche and city: `409 SCAN_ALREADY_ACTIVE` while one runs, `503` when it cannot be queued */
export async function requestAdminScan(
  input: CreateScanInput,
  adminUserId: string,
  timeoutMs: number = AUDIT_ENQUEUE_TIMEOUT_MS,
) {
  let scan: IPlatformScanDocument;
  try {
    scan = await requestScan({
      niche: input.niche,
      city: input.city,
      cityKey: normalizeCityKey(input.city),
      trigger: 'admin',
      requestedBy: adminUserId,
      now: new Date(),
      repeatDays: scanSettings.repeatDays,
      failedBackoffHours: scanSettings.failedBackoffHours,
      staleMinutes: scanSettings.staleMinutes,
    });
  } catch (error) {
    if (error instanceof ScanError)
      throw new AppError(
        409,
        error.code,
        error.message,
        error.details ? { availableAt: error.details.availableAt.toISOString() } : undefined,
      );
    throw error;
  }
  try {
    await queueScan(scan, timeoutMs);
  } catch {
    throw new AppError(503, 'AUDIT_QUEUE_UNAVAILABLE', 'The scan could not be queued; try again', {
      scanId: String(scan._id),
    });
  }
  return scan.toObject();
}

export async function listScans(query: z.infer<typeof AdminScansQuerySchema>) {
  const filter = query.status ? { status: query.status } : {};
  const [data, total] = await Promise.all([
    PlatformScan.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean()
      .exec(),
    PlatformScan.countDocuments(filter).exec(),
  ]);
  return {
    data,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}
