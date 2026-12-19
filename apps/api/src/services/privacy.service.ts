import { PrivacyEraseBlockedError, eraseSubject, exportSubject, lookupSubject } from '@revamp/db';
import type { IPrivacyEraseResult, IPrivacyExport, IPrivacyLookup } from '@revamp/shared-types';
import { leadStatusesInto, privacySubjectOf } from '@revamp/validation';
import { AppError } from '../middlewares/errorHandler.js';
import { privacySubjectKey } from './ip-hash.js';
import { createStorageDeleter } from './storage.service.js';

// REV-295: the data-subject tool behind `/admin/privacy/*` (platform admins only). The work is in `@revamp/db`
// (`packages/db/src/privacy`), which also records one `privacyrequests` document per call; this layer supplies the
// hashing key, the storage deleter and the API error for a blocked erasure. It reads and writes the studios' records
// across tenants on purpose, so it never goes through `scopeFor()` and is mounted only behind `requirePlatformAdmin`.

type SubjectBody = { email?: string; domain?: string };

const context = (actorUserId: string) => ({ subjectKey: privacySubjectKey(), actorUserId });

export const lookupPrivacySubject = (
  body: SubjectBody,
  actorUserId: string,
): Promise<IPrivacyLookup> => lookupSubject(privacySubjectOf(body), context(actorUserId));

export const exportPrivacySubject = (
  body: SubjectBody,
  actorUserId: string,
): Promise<IPrivacyExport> => exportSubject(privacySubjectOf(body), context(actorUserId));

export async function erasePrivacySubject(
  body: SubjectBody,
  actorUserId: string,
  deleteStorage = createStorageDeleter(),
): Promise<IPrivacyEraseResult> {
  try {
    return await eraseSubject(privacySubjectOf(body), context(actorUserId), {
      deleteStorage,
      rejectableStatuses: leadStatusesInto('REJECTED'),
    });
  } catch (error) {
    if (error instanceof PrivacyEraseBlockedError)
      throw new AppError(
        409,
        'PRIVACY_ERASE_BLOCKED',
        'Some accounts cannot be erased yet; nothing was changed',
        { blockers: error.blockers },
      );
    throw error;
  }
}
