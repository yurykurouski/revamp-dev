import { Types } from 'mongoose';
import type { LeadStatus } from '@revamp/shared-types';
import { Business } from '../models/Business.model.js';
import { PrivacyRequest } from '../models/PrivacyRequest.model.js';
import { SuppressedAddress } from '../models/SuppressedAddress.model.js';
import {
  anonymiseBusiness,
  anonymiseUser,
  emptyDelta,
  eraseInvitations,
  eraseLead,
  eraseOrganizationSender,
  eraseOwnerRequest,
  erasePlatformEmails,
  mergeDelta,
} from './erase.js';
import type { StorageDeleter, StorageTarget } from './subject.js';

/**
 * REV-299: erasures and opt-outs survive a restore. `deploy/restore.sh` first exports, from the LIVE database, what was
 * recorded after the backup was taken (`exportReapplyFile`), replaces the database with the backup, then applies the
 * file (`applyReapplyFile`): every erasure recorded in `privacyrequests` is run again by id (the erase functions are
 * idempotent and do nothing for a record the backup does not have), every suppression entry is inserted again and every
 * business that opted out is flagged again. The file holds ids, hashes and times only, never an address or a name.
 *
 * An opt-out is replayed as the flag and the suppression hash only (what blocks every studio): the money side of an
 * opt-out (a refund of a purchased right, a withdrawn lot) is not repeated, because the payment provider may have
 * acted on it already; the operator reconciles those with the provider after a restore.
 */

export const REAPPLY_FILE_VERSION = 1;

export interface ReapplyErasure {
  requestId: string;
  createdAt: string;
  erased: { collectionName: string; mode: 'deleted' | 'anonymised'; ids: string[] }[];
}

export interface ReapplyFile {
  version: typeof REAPPLY_FILE_VERSION;
  /** The backup's time: only what happened at or after it is in the file */
  since: string;
  exportedAt: string;
  erasures: ReapplyErasure[];
  suppressedHashes: string[];
  optOuts: { businessId: string; optedOutAt: string }[];
}

export class ReapplyFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReapplyFileError';
  }
}

/** Reads what the live database recorded at or after `since`; writes nothing */
export async function exportReapplyFile(since: Date, now: Date = new Date()): Promise<ReapplyFile> {
  if (Number.isNaN(since.getTime())) throw new ReapplyFileError('since is not a valid time');
  const requests = await PrivacyRequest.find(
    { kind: 'erase', createdAt: { $gte: since }, 'erasedIds.0': { $exists: true } },
    { erasedIds: 1, createdAt: 1 },
  )
    .sort({ createdAt: 1, _id: 1 })
    .lean();
  const suppressed = await SuppressedAddress.find({ createdAt: { $gte: since } }, { hash: 1 })
    .sort({ _id: 1 })
    .lean();
  const businesses = await Business.find({ optedOutAt: { $gte: since } }, { optedOutAt: 1 })
    .sort({ _id: 1 })
    .lean();
  return {
    version: REAPPLY_FILE_VERSION,
    since: since.toISOString(),
    exportedAt: now.toISOString(),
    erasures: requests.map((request) => ({
      requestId: String(request._id),
      createdAt: request.createdAt.toISOString(),
      erased: request.erasedIds.map((entry) => ({
        collectionName: entry.collectionName,
        mode: entry.mode,
        ids: entry.ids.map(String),
      })),
    })),
    suppressedHashes: suppressed.map((entry) => entry.hash),
    optOuts: businesses.map((business) => ({
      businessId: String(business._id),
      optedOutAt: (business.optedOutAt as Date).toISOString(),
    })),
  };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{24}$/.test(value);
const isTime = (value: unknown): value is string =>
  typeof value === 'string' && !Number.isNaN(new Date(value).getTime());

/** Checks the shape of a file read from disk; nothing is applied from a file that fails */
export function parseReapplyFile(raw: unknown): ReapplyFile {
  const fail = (what: string): never => {
    throw new ReapplyFileError(`Invalid re-apply file: ${what}`);
  };
  if (!isObject(raw) || raw.version !== REAPPLY_FILE_VERSION) return fail('unknown version');
  if (!isTime(raw.since) || !isTime(raw.exportedAt)) return fail('since and exportedAt are times');
  if (!Array.isArray(raw.erasures)) return fail('erasures is a list');
  if (!Array.isArray(raw.suppressedHashes)) return fail('suppressedHashes is a list');
  if (!Array.isArray(raw.optOuts)) return fail('optOuts is a list');
  for (const erasure of raw.erasures as unknown[]) {
    if (!isObject(erasure) || !isId(erasure.requestId) || !isTime(erasure.createdAt))
      return fail('an erasure has no valid requestId and createdAt');
    if (!Array.isArray(erasure.erased)) return fail('an erasure has no erased list');
    for (const entry of erasure.erased as unknown[]) {
      if (
        !isObject(entry) ||
        typeof entry.collectionName !== 'string' ||
        (entry.mode !== 'deleted' && entry.mode !== 'anonymised') ||
        !Array.isArray(entry.ids) ||
        !entry.ids.every(isId)
      )
        return fail('an erased entry is malformed');
    }
  }
  if (
    !(raw.suppressedHashes as unknown[]).every(
      (h) => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h),
    )
  )
    return fail('a suppression hash is not 64 hex characters');
  for (const optOut of raw.optOuts as unknown[])
    if (!isObject(optOut) || !isId(optOut.businessId) || !isTime(optOut.optedOutAt))
      return fail('an opt-out has no valid businessId and optedOutAt');
  return raw as unknown as ReapplyFile;
}

export interface ApplyReapplyOptions {
  deleteStorage: StorageDeleter;
  /** `leadStatusesInto('REJECTED')`, see `EraseLeadOptions` */
  rejectableStatuses?: readonly LeadStatus[];
}

export interface ReapplyReport {
  /** Records the erase functions found and changed this time (a second run reports zero) */
  changed: Record<string, number>;
  suppressionsAdded: number;
  optOutsFlagged: number;
  storageFailed: StorageTarget[];
}

const countOf = (delta: ReturnType<typeof emptyDelta>): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const mode of ['deleted', 'anonymised'] as const)
    for (const [collection, ids] of Object.entries(delta[mode]))
      counts[collection] = (counts[collection] ?? 0) + (ids?.length ?? 0);
  return counts;
};

/**
 * Applies a file after a restore. Idempotent: the erase functions find nothing to change the second time, a suppression
 * hash is an upsert and an opt-out flag is set only on a business that has none. A record the backup does not hold
 * (created after it) is simply not found. Children (audits, MVPs, campaigns, events, memberships) go with their parent,
 * as in the original erasure, so only the parents are named here.
 */
export async function applyReapplyFile(
  file: ReapplyFile,
  options: ApplyReapplyOptions,
): Promise<ReapplyReport> {
  const delta = emptyDelta();
  const ids = (collection: string): string[] => {
    const found = new Set<string>();
    for (const erasure of file.erasures)
      for (const entry of erasure.erased)
        if (entry.collectionName === collection) for (const id of entry.ids) found.add(id);
    return [...found];
  };

  for (const userId of ids('users')) mergeDelta(delta, await anonymiseUser(userId));
  for (const leadId of ids('leads'))
    mergeDelta(delta, await eraseLead(leadId, { rejectableStatuses: options.rejectableStatuses }));
  for (const requestId of ids('ownerrequests'))
    mergeDelta(delta, await eraseOwnerRequest(requestId));
  for (const businessId of ids('businesses'))
    mergeDelta(delta, await anonymiseBusiness(businessId));
  mergeDelta(delta, await erasePlatformEmails(ids('platformemails')));
  mergeDelta(delta, await eraseInvitations(ids('invitations')));
  for (const organizationId of ids('organizations'))
    mergeDelta(delta, await eraseOrganizationSender(organizationId));

  let suppressionsAdded = 0;
  for (const hash of new Set(file.suppressedHashes)) {
    const result = await SuppressedAddress.updateOne(
      { hash },
      { $setOnInsert: { hash } },
      { upsert: true },
    );
    if (result.upsertedCount > 0) suppressionsAdded += 1;
  }

  let optOutsFlagged = 0;
  for (const optOut of file.optOuts) {
    const result = await Business.updateOne(
      { _id: new Types.ObjectId(optOut.businessId), optedOutAt: { $exists: false } },
      { $set: { optedOutAt: new Date(optOut.optedOutAt) } },
    );
    optOutsFlagged += result.modifiedCount;
  }

  const storageFailed = delta.storage.length > 0 ? await options.deleteStorage(delta.storage) : [];
  return { changed: countOf(delta), suppressionsAdded, optOutsFlagged, storageFailed };
}
