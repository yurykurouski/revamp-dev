import { z } from 'zod';
import {
  OPERATOR_LOCALES,
  OWNER_CONSENT_TEXT_VERSIONS,
  OWNER_PREVIEW_STATUSES,
  OWNER_REQUEST_STATUSES,
  type OwnerPreviewStatus,
  type OwnerRequestStatus,
} from '@revamp/shared-types';

// The owner's request of the public check (REV-254). Its state machine is one table, like LOT_TRANSITIONS: every write
// of `OwnerRequest.status` is an atomic `status: { $in: ownerRequestStatusesInto(to) }` filter.

export const OwnerRequestStatusSchema = z.enum(OWNER_REQUEST_STATUSES);

/**
 * - AUDITING: the shared platform audit runs (or is waiting). AUDITED: it completed. FAILED: it failed (it may only expire).
 * - CONFIRMATION_SENT, CONFIRMED, CONSENTED: the later tickets' steps. WITHDRAWN: the owner took the consent back.
 * - EXPIRED: the request ran out before consent; CONSENTED never expires, consent outlives the window.
 */
export const OWNER_REQUEST_TRANSITIONS: Readonly<
  Record<OwnerRequestStatus, readonly OwnerRequestStatus[]>
> = {
  AUDITING: ['AUDITED', 'FAILED', 'EXPIRED'],
  AUDITED: ['CONFIRMATION_SENT', 'EXPIRED'],
  // The self-edge is a resend (REV-255): a new token replaces the old one
  CONFIRMATION_SENT: ['CONFIRMATION_SENT', 'CONFIRMED', 'EXPIRED'],
  CONFIRMED: ['CONSENTED', 'EXPIRED'],
  CONSENTED: ['WITHDRAWN'],
  WITHDRAWN: [],
  FAILED: ['EXPIRED'],
  EXPIRED: [],
};

export const isOwnerRequestStatus = (status: unknown): status is OwnerRequestStatus =>
  (OWNER_REQUEST_STATUSES as readonly unknown[]).includes(status);

/** True when a request in `from` may move to `to` */
export function canOwnerRequestTransition(
  from: string | null | undefined,
  to: OwnerRequestStatus,
): boolean {
  return isOwnerRequestStatus(from) && OWNER_REQUEST_TRANSITIONS[from].includes(to);
}

/** The statuses a request may move to `to` from, for an atomic `status: { $in: ... }` update filter */
export function ownerRequestStatusesInto(to: OwnerRequestStatus): OwnerRequestStatus[] {
  return OWNER_REQUEST_STATUSES.filter((status) => canOwnerRequestTransition(status, to));
}

/** The statuses that run out at `expiresAt` */
export const OWNER_REQUEST_EXPIRABLE: readonly OwnerRequestStatus[] =
  ownerRequestStatusesInto('EXPIRED');

/** REV-257: the statuses a request may consent from (CONFIRMED only; a ready prototype is not required) */
export const OWNER_CONSENTABLE: readonly OwnerRequestStatus[] =
  ownerRequestStatusesInto('CONSENTED');

/**
 * Body of `POST /public/checks/:viewToken/consent`: the owner accepts the shown text version, in the language the page
 * showed it in (REV-176; `en` when missing), nothing else
 */
export const OwnerConsentSchema = z
  .object({
    accepted: z.literal(true),
    textVersion: z.enum(OWNER_CONSENT_TEXT_VERSIONS),
    language: z.enum(OPERATOR_LOCALES).optional(),
  })
  .strict();
export type OwnerConsent = z.infer<typeof OwnerConsentSchema>;

/**
 * REV-256: the owner prototype of a request (`OwnerRequest.preview.status`). A missing `preview` is the start state
 * (`$exists: false` in `@revamp/db`), not an entry. QUEUED to READY is a reuse; the self-edges are a waiting job that
 * waits again and a stalled run that starts again; FAILED to QUEUED is the owner's retry; any state may be DELETED
 * when the request expires, and READY may only be deleted.
 */
export const OWNER_PREVIEW_TRANSITIONS: Readonly<
  Record<OwnerPreviewStatus, readonly OwnerPreviewStatus[]>
> = {
  QUEUED: ['WAITING', 'GENERATING', 'READY', 'FAILED', 'DELETED'],
  WAITING: ['WAITING', 'GENERATING', 'READY', 'FAILED', 'DELETED'],
  GENERATING: ['GENERATING', 'READY', 'FAILED', 'DELETED'],
  READY: ['DELETED'],
  FAILED: ['QUEUED', 'DELETED'],
  DELETED: [],
};

export const isOwnerPreviewStatus = (status: unknown): status is OwnerPreviewStatus =>
  (OWNER_PREVIEW_STATUSES as readonly unknown[]).includes(status);

/** True when a preview in `from` may move to `to` */
export function canOwnerPreviewTransition(
  from: string | null | undefined,
  to: OwnerPreviewStatus,
): boolean {
  return isOwnerPreviewStatus(from) && OWNER_PREVIEW_TRANSITIONS[from].includes(to);
}

/** The statuses a preview may move to `to` from, for an atomic `'preview.status': { $in: ... }` update filter */
export function ownerPreviewStatusesInto(to: OwnerPreviewStatus): OwnerPreviewStatus[] {
  return OWNER_PREVIEW_STATUSES.filter((status) => canOwnerPreviewTransition(status, to));
}

/** The previews a run starts from (QUEUED or WAITING): a job that finds any other status has nothing to start, and startup recovery queues these again */
export const OWNER_PREVIEW_PENDING: readonly OwnerPreviewStatus[] = ownerPreviewStatusesInto(
  'GENERATING',
).filter((status) => status !== 'GENERATING');

/**
 * The request statuses the prototype is made and shown in: from the confirmed address on. WITHDRAWN is left out on
 * purpose (REV-258): the view stops showing the prototype and no job claims it; the hourly deletion removes it.
 */
export const OWNER_PREVIEW_REQUEST_STATUSES: readonly OwnerRequestStatus[] = [
  'CONFIRMED',
  'CONSENTED',
];

/** REV-258: the request statuses whose prototype the hourly sweep deletes (both final) */
export const OWNER_PREVIEW_DELETABLE_REQUEST_STATUSES: readonly OwnerRequestStatus[] = [
  'EXPIRED',
  'WITHDRAWN',
];

/** REV-258: the statuses a request may be withdrawn from (CONSENTED only) */
export const OWNER_WITHDRAWABLE: readonly OwnerRequestStatus[] =
  ownerRequestStatusesInto('WITHDRAWN');

/** Body of `POST /public/withdrawals` and `/lookup` (REV-258): the withdrawal token, 32 random bytes as base64url */
export const OwnerWithdrawalTokenSchema = z
  .object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Invalid token') })
  .strict();
export type OwnerWithdrawalToken = z.infer<typeof OwnerWithdrawalTokenSchema>;

/** Query of `GET /public/checks/:viewToken` (REV-176): the language the consent offer is rendered in */
export const OwnerCheckQuerySchema = z.object({ lang: z.enum(OPERATOR_LOCALES).default('en') });
export type OwnerCheckQuery = z.infer<typeof OwnerCheckQuerySchema>;

/** A view token: 32 random bytes as base64url, 43 characters */
export const OwnerViewTokenParamsSchema = z.object({
  viewToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Invalid token'),
});

/** The confirmation token of `POST /public/confirm`: 32 random bytes as base64url, 43 characters */
export const ConfirmOwnerAddressSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Invalid token'),
});
export type ConfirmOwnerAddress = z.infer<typeof ConfirmOwnerAddressSchema>;

/** Query of `GET /admin/platform-emails` (REV-255) */
export const AdminPlatformEmailsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
