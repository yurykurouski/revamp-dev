import type { Types } from 'mongoose';
import type { IPlatformScanCounts, NicheType, ScanTrigger } from '@revamp/shared-types';
import { PlatformScan, type IPlatformScanDocument } from './models/PlatformScan.model.js';

// REV-237: platform scans. Status writes are compare-and-set on the source status (the table is `SCAN_TRANSITIONS` in
// `@revamp/validation`, which `@revamp/db` does not depend on): QUEUED to RUNNING or FAILED, RUNNING to DONE or FAILED.

const DAY_MS = 24 * 60 * 60 * 1000;

/** The `error` of a scan whose job could not be queued: it did no work, so it never backs the area off */
export const SCAN_STALE_ERROR = 'The scan stopped before it finished';

export const SCAN_QUEUE_ERROR = 'Could not queue the scan';

export type ScanErrorCode = 'SCAN_ALREADY_ACTIVE' | 'SCAN_TOO_RECENT';

export class ScanError extends Error {
  constructor(
    readonly code: ScanErrorCode,
    message?: string,
    readonly details?: { availableAt: Date },
  ) {
    super(message ?? code);
    this.name = 'ScanError';
  }
}

export interface RequestScanInput {
  niche: NicheType;
  city: string;
  /** `normalizeCityKey(city)`: the caller passes it, this package does not depend on `@revamp/validation` */
  cityKey: string;
  trigger: ScanTrigger;
  requestedBy?: Types.ObjectId | string;
  /** Distinct studios interested at the time of a demand trigger */
  demandStudios?: number;
  now: Date;
  repeatDays: number;
  /** Hours a demand scan waits after the area's latest scan failed for its own reasons (not a queue failure) */
  failedBackoffHours?: number;
  /** Fails the area's QUEUED or RUNNING scans that have not been updated for this many minutes before anything else */
  staleMinutes?: number;
}

/**
 * Creates a QUEUED scan of an area. `SCAN_ALREADY_ACTIVE`: a scan of the area is QUEUED or RUNNING (decided by the
 * unique index, so concurrent calls have one winner). `SCAN_TOO_RECENT` (`details.availableAt`): the area's latest scan failed for its own reasons less than `failedBackoffHours` ago, or a scan of the area was
 * created within `repeatDays` and did not fail; an admin request skips this check, never the active one.
 */
export async function requestScan(input: RequestScanInput): Promise<IPlatformScanDocument> {
  if (input.staleMinutes) {
    // A scan whose job or worker was lost would otherwise block its area for ever (REV-237 review)
    await PlatformScan.updateMany(
      {
        niche: input.niche,
        cityKey: input.cityKey,
        status: { $in: ['QUEUED', 'RUNNING'] },
        updatedAt: { $lt: new Date(input.now.getTime() - input.staleMinutes * 60_000) },
      },
      { $set: { status: 'FAILED', error: SCAN_STALE_ERROR, finishedAt: input.now } },
      { timestamps: false },
    );
  }
  const since = new Date(input.now.getTime() - input.repeatDays * DAY_MS);
  const recent = await PlatformScan.findOne({
    niche: input.niche,
    cityKey: input.cityKey,
    status: { $ne: 'FAILED' },
    createdAt: { $gte: since },
  })
    .sort({ createdAt: -1 })
    .lean();
  if (recent) {
    if (recent.status === 'QUEUED' || recent.status === 'RUNNING')
      throw new ScanError('SCAN_ALREADY_ACTIVE', 'A scan of this area is already running');
    if (input.trigger !== 'admin') {
      throw new ScanError('SCAN_TOO_RECENT', 'This area was scanned recently', {
        availableAt: new Date(recent.createdAt.getTime() + input.repeatDays * DAY_MS),
      });
    }
  }
  if (input.trigger !== 'admin' && input.failedBackoffHours) {
    const latest = await PlatformScan.findOne({ niche: input.niche, cityKey: input.cityKey })
      .sort({ createdAt: -1 })
      .lean();
    if (latest?.status === 'FAILED' && latest.error !== SCAN_QUEUE_ERROR && latest.finishedAt) {
      const availableAt = new Date(
        latest.finishedAt.getTime() + input.failedBackoffHours * 3600_000,
      );
      if (availableAt.getTime() > input.now.getTime())
        throw new ScanError(
          'SCAN_TOO_RECENT',
          'The last scan of this area failed; it waits before the next',
          { availableAt },
        );
    }
  }
  try {
    return await PlatformScan.create({
      niche: input.niche,
      city: input.city,
      cityKey: input.cityKey,
      trigger: input.trigger,
      ...(input.requestedBy ? { requestedBy: input.requestedBy } : {}),
      ...(input.demandStudios === undefined ? {} : { demandStudios: input.demandStudios }),
      status: 'QUEUED',
      createdAt: input.now,
    });
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 11000)
      throw new ScanError('SCAN_ALREADY_ACTIVE', 'A scan of this area is already running');
    throw error;
  }
}

/**
 * QUEUED to RUNNING; `null` when the scan is in another status. With `retry` (a job attempt after the first) a
 * RUNNING scan is taken back too and nothing is written for it, so a thrown run does not strand the area; a DONE or
 * FAILED scan is never taken.
 */
export async function startScan(
  scanId: Types.ObjectId | string,
  options: { now?: Date; retry?: boolean } = {},
): Promise<IPlatformScanDocument | null> {
  const now = options.now ?? new Date();
  const started = await PlatformScan.findOneAndUpdate(
    { _id: scanId, status: 'QUEUED' },
    { $set: { status: 'RUNNING', startedAt: now } },
    { new: true },
  );
  if (started || !options.retry) return started;
  return PlatformScan.findOne({ _id: scanId, status: 'RUNNING' });
}

/** Adds to the counters atomically, so audits that finish concurrently count correctly */
export async function incrementScanCounts(
  scanId: Types.ObjectId | string,
  counts: Partial<IPlatformScanCounts>,
): Promise<void> {
  const $inc: Record<string, number> = {};
  for (const [key, value] of Object.entries(counts)) if (value) $inc[`counts.${key}`] = value;
  if (Object.keys($inc).length === 0) return;
  await PlatformScan.updateOne({ _id: scanId }, { $inc });
}

/** RUNNING to DONE, adding `counts` to the counters (`null` for any other status) */
export async function finishScan(
  scanId: Types.ObjectId | string,
  counts: Partial<IPlatformScanCounts>,
  now: Date = new Date(),
): Promise<IPlatformScanDocument | null> {
  const $inc: Record<string, number> = {};
  for (const [key, value] of Object.entries(counts)) if (value) $inc[`counts.${key}`] = value;
  return PlatformScan.findOneAndUpdate(
    { _id: scanId, status: 'RUNNING' },
    {
      $set: { status: 'DONE', finishedAt: now },
      ...(Object.keys($inc).length > 0 ? { $inc } : {}),
    },
    { new: true },
  );
}

/** QUEUED or RUNNING to FAILED with a short, sanitized `error` (`null` for any other status) */
export async function failScan(
  scanId: Types.ObjectId | string,
  error: string,
  now: Date = new Date(),
): Promise<IPlatformScanDocument | null> {
  return PlatformScan.findOneAndUpdate(
    { _id: scanId, status: { $in: ['QUEUED', 'RUNNING'] } },
    { $set: { status: 'FAILED', error: error.slice(0, 500), finishedAt: now } },
    { new: true },
  );
}
