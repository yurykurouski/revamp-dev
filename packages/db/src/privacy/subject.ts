import { createHmac } from 'node:crypto';
import type { IPrivacyStorageTarget, IPrivacySubject } from '@revamp/shared-types';

/**
 * REV-295: the subject of a data-subject request. An email is normalised exactly as the code normalises an address
 * everywhere else (`hashAddress`: trim, lowercase). A domain is lowercased and loses a leading `www.`; the API runs
 * `normalizeDomain` of `@revamp/validation` first (`@revamp/db` does not depend on it), so leads, businesses and owner
 * requests, which all store that canonical form, are found by equality.
 */
export function normaliseSubject(subject: IPrivacySubject): IPrivacySubject {
  const value = subject.value.trim().toLowerCase();
  return {
    kind: subject.kind,
    value: subject.kind === 'domain' ? value.replace(/^www\./, '') : value,
  };
}

/**
 * The only form of the subject a `privacyrequests` record keeps: an HMAC-SHA-256 under a key the caller derives from
 * `JWT_SECRET` (a label of its own, like the IP hashes of REV-296), never the plain address or domain.
 */
export function privacySubjectHash(subject: IPrivacySubject, key: string): string {
  const normalised = normaliseSubject(subject);
  return createHmac('sha256', key).update(`${normalised.kind}:${normalised.value}`).digest('hex');
}

/** A string that matches only `text` (any case) inside a `$regex` */
export const exactCaseInsensitive = (text: string): RegExp =>
  new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');

/** The assets and demos buckets are named by the caller's settings; a target names only which of the two */
export type StorageTarget = IPrivacyStorageTarget;

/** Removes the stored objects; resolves with the targets it could not delete. Must not throw */
export type StorageDeleter = (targets: StorageTarget[]) => Promise<StorageTarget[]>;

export class PrivacyEraseBlockedError extends Error {
  readonly blockers: {
    userId: string;
    reason: 'sole_owner_with_members' | 'live_reservations' | 'self';
  }[];
  constructor(blockers: PrivacyEraseBlockedError['blockers']) {
    super('Some accounts cannot be erased yet');
    this.name = 'PrivacyEraseBlockedError';
    this.blockers = blockers;
  }
}
