import { createHmac } from 'node:crypto';
import { confirmOwnerAddress, listPlatformEmails, recordOwnerConfirmation } from '@revamp/db';
import type { IOwnerConfirmationRecorded, IPlatformEmailView } from '@revamp/shared-types';
import { isOwnerAddressAllowed, ownerRequestStatusesInto } from '@revamp/validation';
import { env } from '../config/env.js';
import { AppError } from '../middlewares/errorHandler.js';
import { Audit } from '../models/Audit.model.js';
import type { IPlatformEmailDocument } from '../models/PlatformEmail.model.js';
import {
  ownerConfirmationSubject,
  renderOwnerConfirmationEmail,
} from './owner-confirmation-email.js';
import { ipHashKey, loadOwnerRequest } from './owner-check.service.js';
import { startOwnerPreview, type OwnerPreviewDeps } from './owner-preview.service.js';

// REV-255: the owner picks an address of the business, the platform records a confirmation email with a single-use link
// in the simulated platform outbox (nothing is sent), and the link's token moves the request to CONFIRMED.

/** The rate-limit key of an address: an HMAC under the same key as the requester IP hash, so Redis never holds the address */
export const addressRateKey = (email: string): string =>
  `addr:${createHmac('sha256', ipHashKey()).update(email.trim().toLowerCase()).digest('hex')}`;

const appUrl = (): string => env.PUBLIC_APP_URL.replace(/\/+$/, '');
const confirmLink = (token: string): string => `${appUrl()}/check/confirm#${token}`;
/** REV-258: the token is in the fragment, so it never reaches a server log */
const withdrawLink = (token: string): string => `${appUrl()}/check/withdraw#${token}`;
/** REV-176: the public privacy notice */
const privacyLink = (): string => `${appUrl()}/privacy`;

/** Records the confirmation message for an address that belongs to the business; see the file header */
export async function requestOwnerConfirmation(
  viewToken: string,
  dto: { email: string },
  /** Runs after the state and the address rule passed and before anything is written: the per-request and per-address limits, so refused attempts never burn another's budget */
  beforeRecord?: () => Promise<void>,
): Promise<IOwnerConfirmationRecorded> {
  const into = ownerRequestStatusesInto('CONFIRMATION_SENT');
  const request = await loadOwnerRequest(viewToken);
  if (!into.includes(request.status))
    throw new AppError(
      409,
      'OWNER_REQUEST_WRONG_STATE',
      'This check cannot take a confirmation now',
      { status: request.status },
    );
  const audit = await Audit.findById(request.auditId, { extractedContacts: 1 }).lean().exec();
  if (!isOwnerAddressAllowed(dto.email, request.domain, audit?.extractedContacts?.email)) {
    throw new AppError(
      400,
      'OWNER_ADDRESS_NOT_ALLOWED',
      'This address does not belong to the business',
    );
  }
  await beforeRecord?.();
  const recorded = await recordOwnerConfirmation({
    requestId: request._id,
    email: dto.email,
    message: {
      from: env.PLATFORM_EMAIL_FROM,
      subject: ownerConfirmationSubject(request.domain),
      text: (token, expiresAt, withdrawToken) =>
        renderOwnerConfirmationEmail({
          link: confirmLink(token),
          withdrawLink: withdrawLink(withdrawToken),
          privacyLink: privacyLink(),
          domain: request.domain,
          expiresAt,
        }).text,
      html: (token, expiresAt, withdrawToken) =>
        renderOwnerConfirmationEmail({
          link: confirmLink(token),
          withdrawLink: withdrawLink(withdrawToken),
          privacyLink: privacyLink(),
          domain: request.domain,
          expiresAt,
        }).html,
    },
    ttlHours: env.OWNER_CONFIRMATION_HOURS,
    into,
  });
  if (!recorded) {
    // The request moved or expired since it was read
    let current: string | undefined;
    try {
      current = (await loadOwnerRequest(viewToken)).status;
    } catch {
      current = 'EXPIRED';
    }
    throw new AppError(
      409,
      'OWNER_REQUEST_WRONG_STATE',
      'This check cannot take a confirmation now',
      { status: current },
    );
  }
  const { confirmation } = recorded.request;
  return {
    status: 'CONFIRMATION_SENT',
    confirmation: { email: confirmation!.email, expiresAt: confirmation!.expiresAt.toISOString() },
  };
}

/** The one answer for an unknown, expired, used or wrong-state token */
export async function confirmOwnerAddressByToken(
  token: string,
  deps: OwnerPreviewDeps = {},
): Promise<{ status: 'CONFIRMED' }> {
  const request = await confirmOwnerAddress(token, { into: ownerRequestStatusesInto('CONFIRMED') });
  if (!request)
    throw new AppError(400, 'OWNER_CONFIRMATION_INVALID', 'This confirmation link is not valid');
  // REV-256: queue the platform's prototype; it never fails the confirmation (a queue that is down is stored on the request)
  await startOwnerPreview(request, deps);
  return { status: 'CONFIRMED' };
}

const emailView = (mail: IPlatformEmailDocument): IPlatformEmailView => ({
  id: String(mail._id),
  kind: mail.kind,
  deliveryMode: mail.deliveryMode,
  from: mail.from,
  to: mail.to,
  subject: mail.subject,
  text: mail.text,
  createdAt: mail.createdAt.toISOString(),
});

/** The platform outbox for the admin page, newest first */
export async function listOutbox(query: { page: number; limit: number }): Promise<{
  data: IPlatformEmailView[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}> {
  const { items, total } = await listPlatformEmails(query);
  return {
    data: items.map(emailView),
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}
