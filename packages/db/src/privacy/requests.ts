import { Types } from 'mongoose';
import type {
  IPrivacyEraseCount,
  IPrivacyEraseResult,
  IPrivacyExport,
  IPrivacyLookup,
  IPrivacyMatch,
  IPrivacySubject,
  LeadStatus,
  PrivacyCollection,
  PrivacyRetainedCollection,
} from '@revamp/shared-types';
import { PRIVACY_COLLECTIONS, PRIVACY_RETAINED_COLLECTIONS } from '@revamp/shared-types';
import { PrivacyRequest } from '../models/PrivacyRequest.model.js';
import { Audit } from '../models/Audit.model.js';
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
  userBlockReasons,
  type EraseDelta,
} from './erase.js';
import { exportSubjectData } from './export.js';
import { findSubjectData, type SubjectData } from './find.js';
import {
  PrivacyEraseBlockedError,
  normaliseSubject,
  privacySubjectHash,
  type StorageDeleter,
  type StorageTarget,
} from './subject.js';

/** REV-295: every call below writes one `privacyrequests` record: the hash of the subject, the actor, counts and ids */

const MATCH_IDS_LIMIT = 50;

type Collection = PrivacyCollection | PrivacyRetainedCollection;

export interface PrivacyContext {
  /** The HMAC key of `privacySubjectHash`, derived from `JWT_SECRET` by the API */
  subjectKey: string;
  actorUserId: Types.ObjectId | string;
}

const matchesOf = (data: SubjectData): { matches: IPrivacyMatch[]; retained: IPrivacyMatch[] } => {
  const toMatch = (collection: Collection, ids: Types.ObjectId[]): IPrivacyMatch => ({
    collection,
    count: ids.length,
    ids: ids.slice(0, MATCH_IDS_LIMIT).map(String),
  });
  const matches = PRIVACY_COLLECTIONS.flatMap((collection): IPrivacyMatch[] => {
    if (collection === 'suppressedaddresses')
      return data.suppressed > 0 ? [{ collection, count: data.suppressed, ids: [] }] : [];
    const ids = data.matches[collection];
    return ids.length > 0 ? [toMatch(collection, ids)] : [];
  });
  const retained = PRIVACY_RETAINED_COLLECTIONS.flatMap((collection) =>
    data.retained[collection].length > 0 ? [toMatch(collection, data.retained[collection])] : [],
  );
  return { matches, retained };
};

const matchedCount = (data: SubjectData, collection: Collection): number => {
  if (collection === 'suppressedaddresses') return data.suppressed;
  if ((PRIVACY_RETAINED_COLLECTIONS as readonly string[]).includes(collection))
    return data.retained[collection as PrivacyRetainedCollection].length;
  return data.matches[collection as Exclude<PrivacyCollection, 'suppressedaddresses'>].length;
};

const countsOf = (data: SubjectData, delta?: EraseDelta): IPrivacyEraseCount[] =>
  [...PRIVACY_COLLECTIONS, ...PRIVACY_RETAINED_COLLECTIONS].flatMap((collection) => {
    const matched = matchedCount(data, collection);
    const deleted = delta?.deleted[collection]?.length ?? 0;
    const anonymised = delta?.anonymised[collection]?.length ?? 0;
    // Everything an erasure did not delete or anonymise is retained: kept on purpose (accounting, opt-out, the business)
    // or not changed because it matched only as a related record
    const retained = delta ? Math.max(0, matched - deleted - anonymised) : matched;
    return matched + deleted + anonymised > 0
      ? [{ collection, matched, deleted, anonymised, retained }]
      : [];
  });

async function writeRequest(
  kind: 'lookup' | 'export' | 'erase',
  subject: IPrivacySubject,
  context: PrivacyContext,
  counts: IPrivacyEraseCount[],
  extra: { erasedIds?: EraseDelta; storageFailed?: StorageTarget[]; error?: string } = {},
  id?: Types.ObjectId,
) {
  const erasedIds = (['deleted', 'anonymised'] as const).flatMap((mode) =>
    Object.entries(extra.erasedIds?.[mode] ?? {}).map(([collection, ids]) => ({
      collectionName: collection as Collection,
      mode,
      ids: ids ?? [],
    })),
  );
  const fields = {
    kind,
    subjectKind: subject.kind,
    subjectHash: privacySubjectHash(subject, context.subjectKey),
    actorUserId: new Types.ObjectId(String(context.actorUserId)),
    counts: counts.map(({ collection, ...rest }) => ({ ...rest, collectionName: collection })),
    erasedIds,
    storageFailed: extra.storageFailed ?? [],
    completedAt: new Date(),
    ...(extra.error ? { error: extra.error.slice(0, 500) } : {}),
  };
  if (id) {
    await PrivacyRequest.updateOne({ _id: id }, { $set: fields });
    return id;
  }
  return (await PrivacyRequest.create(fields))._id as Types.ObjectId;
}

/** Lists what holds the subject, per collection; records a `lookup` */
export async function lookupSubject(
  input: IPrivacySubject,
  context: PrivacyContext,
): Promise<IPrivacyLookup> {
  const subject = normaliseSubject(input);
  const data = await findSubjectData(subject);
  const { matches, retained } = matchesOf(data);
  const id = await writeRequest('lookup', subject, context, countsOf(data));
  return { requestId: String(id), subject, matches, retained };
}

/** The personal fields of everything that holds the subject; records an `export` */
export async function exportSubject(
  input: IPrivacySubject,
  context: PrivacyContext,
): Promise<IPrivacyExport> {
  const subject = normaliseSubject(input);
  const data = await findSubjectData(subject);
  const body = await exportSubjectData(data);
  const id = await writeRequest('export', subject, context, countsOf(data));
  return { requestId: String(id), ...body };
}

export interface EraseSubjectOptions {
  deleteStorage: StorageDeleter;
  /** `leadStatusesInto('REJECTED')`, see `EraseLeadOptions` */
  rejectableStatuses?: readonly LeadStatus[];
  now?: Date;
}

/** Tries again the stored objects an earlier erase of the same subject could not delete */
async function retryStorage(subjectHash: string, deleteStorage: StorageDeleter): Promise<void> {
  const pending = await PrivacyRequest.find({
    kind: 'erase',
    subjectHash,
    'storageFailed.0': { $exists: true },
  }).exec();
  for (const record of pending) {
    const failed = await deleteStorage(
      record.storageFailed.map((t) => ({
        bucket: t.bucket,
        ...(t.key ? { key: t.key } : {}),
        ...(t.prefix ? { prefix: t.prefix } : {}),
      })),
    );
    await PrivacyRequest.updateOne({ _id: record._id }, { $set: { storageFailed: failed } });
  }
}

/**
 * Erases the subject: its accounts, leads, owner requests and their children, per the rules of `erase.ts`. Nothing
 * changes when an account is blocked (`PrivacyEraseBlockedError`, recorded as an error). Idempotent. Stored objects are
 * deleted after the database work; the ones that fail are kept on the record and tried again by the next erase of the
 * same subject.
 */
export async function eraseSubject(
  input: IPrivacySubject,
  context: PrivacyContext,
  options: EraseSubjectOptions,
): Promise<IPrivacyEraseResult> {
  const subject = normaliseSubject(input);
  const subjectHash = privacySubjectHash(subject, context.subjectKey);
  const data = await findSubjectData(subject);

  const blockers = (
    await Promise.all(
      data.matches.users.map(async (userId) =>
        (await userBlockReasons(userId, context.actorUserId)).map((reason) => ({
          userId: String(userId),
          reason,
        })),
      ),
    )
  ).flat();
  if (blockers.length > 0) {
    await writeRequest('erase', subject, context, countsOf(data), {
      error: `PRIVACY_ERASE_BLOCKED: ${blockers.map((b) => b.reason).join(', ')}`,
    });
    throw new PrivacyEraseBlockedError(blockers);
  }

  await retryStorage(subjectHash, options.deleteStorage);
  const delta = emptyDelta();
  try {
    for (const userId of data.matches.users) mergeDelta(delta, await anonymiseUser(userId));
    for (const leadId of data.matches.leads)
      mergeDelta(
        delta,
        await eraseLead(leadId, { rejectableStatuses: options.rejectableStatuses }),
      );
    for (const requestId of data.matches.ownerrequests)
      mergeDelta(delta, await eraseOwnerRequest(requestId, options.now));
    // A domain request clears the registry business; an address request only the platform audits that held it
    const businessIds =
      subject.kind === 'domain'
        ? data.matches.businesses
        : (
            await Audit.find(
              { _id: { $in: data.matches.audits }, leadId: { $exists: false } },
              { businessId: 1 },
            ).lean()
          ).flatMap((audit) => (audit.businessId ? [audit.businessId] : []));
    for (const businessId of new Set(businessIds.map(String)))
      mergeDelta(delta, await anonymiseBusiness(businessId));
    mergeDelta(delta, await erasePlatformEmails(data.matches.platformemails));
    mergeDelta(delta, await eraseInvitations(data.matches.invitations));
    for (const organizationId of data.matches.organizations)
      mergeDelta(delta, await eraseOrganizationSender(organizationId));
  } catch (error) {
    await writeRequest('erase', subject, context, countsOf(data, delta), {
      erasedIds: delta,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }

  const failed = delta.storage.length > 0 ? await options.deleteStorage(delta.storage) : [];
  const counts = countsOf(data, delta);
  const requestId = await writeRequest('erase', subject, context, counts, {
    erasedIds: delta,
    storageFailed: failed,
  });
  return {
    requestId: String(requestId),
    subject,
    counts,
    storageFailed: failed,
    completedAt: new Date().toISOString(),
  };
}
