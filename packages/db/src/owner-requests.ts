import { createHash, createHmac, randomBytes } from 'node:crypto';
import mongoose, { type Types } from 'mongoose';
import type { AuditStatus, NicheType, OwnerRequestStatus } from '@revamp/shared-types';
import { OwnerRequest, type IOwnerRequestDocument } from './models/OwnerRequest.model.js';
import { PlatformEmail, type IPlatformEmailDocument } from './models/PlatformEmail.model.js';

/**
 * REV-254: the owner's request of the public check. `@revamp/db` does not depend on `@revamp/validation`, so callers
 * pass the status sets of the table (`ownerRequestStatusesInto`) and the state machine stays the one source.
 */

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
const DAY_MS = 24 * 60 * 60 * 1000;

export const hashOwnerToken = (token: string): string => sha256(token);

/** 32 random bytes as base64url: 43 characters */
export const generateOwnerToken = (): string => randomBytes(32).toString('base64url');

export interface CreateOwnerRequestInput {
  businessId: Types.ObjectId | string;
  auditId: Types.ObjectId | string;
  domain: string;
  niche: NicheType;
  city: string;
  /** The status of the (maybe reused) platform audit: a COMPLETED one starts the request AUDITED, a FAILED one FAILED */
  auditStatus: AuditStatus;
  /** The caller's IP in its rate-limit form (an IPv6 address as its /64); stored only as a keyed hash */
  requesterIp: string;
  /** The secret the IP is hashed under (HMAC-SHA256), so the stored hash cannot be reversed by hashing every address */
  ipHashKey: string;
  ttlDays: number;
  now?: Date;
}

/** Creates the request and returns it with the raw view token, which is not stored and cannot be read again */
export async function createOwnerRequest(
  input: CreateOwnerRequestInput,
): Promise<{ request: IOwnerRequestDocument; viewToken: string }> {
  const now = input.now ?? new Date();
  const viewToken = generateOwnerToken();
  const status: OwnerRequestStatus =
    input.auditStatus === 'COMPLETED'
      ? 'AUDITED'
      : input.auditStatus === 'FAILED'
        ? 'FAILED'
        : 'AUDITING';
  const request = await OwnerRequest.create({
    businessId: input.businessId,
    auditId: input.auditId,
    domain: input.domain,
    niche: input.niche,
    city: input.city,
    status,
    viewTokenHash: hashOwnerToken(viewToken),
    requesterIpHash: createHmac('sha256', input.ipHashKey).update(input.requesterIp).digest('hex'),
    expiresAt: new Date(now.getTime() + input.ttlDays * DAY_MS),
  });
  return { request, viewToken };
}

/**
 * The request a view token belongs to. An unknown token, an EXPIRED request and one past `expiresAt` answer null; the
 * last one is set to EXPIRED (atomically, only from `expirable`) so a stored status never lags behind. A request in a
 * status outside `expirable` (CONSENTED) is returned past its date: consent outlives the window.
 */
export async function findOwnerRequestByViewToken(
  viewToken: string,
  opts: { expirable: readonly OwnerRequestStatus[]; now?: Date },
): Promise<IOwnerRequestDocument | null> {
  const now = opts.now ?? new Date();
  const request = await OwnerRequest.findOne({ viewTokenHash: hashOwnerToken(viewToken) }).exec();
  if (!request || request.status === 'EXPIRED') return null;
  if (request.expiresAt.getTime() <= now.getTime() && opts.expirable.includes(request.status)) {
    await OwnerRequest.updateOne(
      { _id: request._id, status: { $in: [...opts.expirable] } },
      { $set: { status: 'EXPIRED' } },
    ).exec();
    return null;
  }
  return request;
}

/**
 * Moves an AUDITING request along with its audit: COMPLETED to AUDITED, FAILED to FAILED, each with an atomic
 * `$in` filter. Returns the request as it is stored afterwards.
 */
export async function syncOwnerRequestWithAudit(
  requestId: Types.ObjectId | string,
  auditStatus: AuditStatus,
  into: { AUDITED: readonly OwnerRequestStatus[]; FAILED: readonly OwnerRequestStatus[] },
): Promise<IOwnerRequestDocument | null> {
  const to =
    auditStatus === 'COMPLETED' ? 'AUDITED' : auditStatus === 'FAILED' ? 'FAILED' : undefined;
  if (to) {
    await OwnerRequest.updateOne(
      { _id: requestId, status: { $in: [...into[to]] } },
      { $set: { status: to } },
    ).exec();
  }
  return OwnerRequest.findById(requestId).exec();
}

const HOUR_MS = 60 * 60 * 1000;

export interface RecordOwnerConfirmationInput {
  requestId: Types.ObjectId | string;
  /** Already validated and lowercased by the caller */
  email: string;
  /** The text and html are built from the raw token, which exists only inside this call and the stored message */
  /** REV-258: `withdrawToken` is the raw withdrawal token made with the confirmation token; the message carries both links */
  message: {
    from: string;
    subject: string;
    text: (token: string, expiresAt: Date, withdrawToken: string) => string;
    html: (token: string, expiresAt: Date, withdrawToken: string) => string;
  };
  ttlHours: number;
  /** `ownerRequestStatusesInto('CONFIRMATION_SENT')` */
  into: readonly OwnerRequestStatus[];
  now?: Date;
}

/**
 * REV-255: records a confirmation for the request in one transaction: a new token (its hash replaces any previous one,
 * so an old link stops working), the status CONFIRMATION_SENT and the simulated outbox message. Returns null when the
 * request is not in a status of `into` or is past `expiresAt`; nothing is written then.
 */
export async function recordOwnerConfirmation(
  input: RecordOwnerConfirmationInput,
): Promise<{ request: IOwnerRequestDocument; email: IPlatformEmailDocument } | null> {
  const now = input.now ?? new Date();
  let result: { request: IOwnerRequestDocument; email: IPlatformEmailDocument } | null = null;
  await mongoose.connection.transaction(async (session) => {
    result = null;
    const token = generateOwnerToken();
    // Made with each confirmation, so a resend replaces it: the first address can no longer withdraw a consent given for the second
    const withdrawToken = generateOwnerToken();
    const confirmationExpiresAt = new Date(now.getTime() + input.ttlHours * HOUR_MS);
    const request = await OwnerRequest.findOneAndUpdate(
      { _id: input.requestId, status: { $in: [...input.into] }, expiresAt: { $gt: now } },
      {
        $set: {
          status: 'CONFIRMATION_SENT',
          confirmation: {
            email: input.email,
            tokenHash: hashOwnerToken(token),
            withdrawTokenHash: hashOwnerToken(withdrawToken),
            expiresAt: confirmationExpiresAt,
            sentAt: now,
          },
        },
      },
      { new: true, session },
    ).exec();
    if (!request) return;
    const [email] = await PlatformEmail.create(
      [
        {
          kind: 'OWNER_CONFIRMATION',
          deliveryMode: 'SIMULATED',
          from: input.message.from,
          to: input.email,
          subject: input.message.subject,
          text: input.message.text(token, confirmationExpiresAt, withdrawToken),
          html: input.message.html(token, confirmationExpiresAt, withdrawToken),
          ownerRequestId: request._id,
          createdAt: now,
        },
      ],
      { session },
    );
    result = { request, email: email! };
  });
  return result;
}

/**
 * REV-255: confirms the address behind a token. One atomic update: the token is the request's current one, not yet used
 * and not expired, the request is not past `expiresAt` and is in a status of `into`. Null otherwise, whatever the reason.
 */
export async function confirmOwnerAddress(
  token: string,
  opts: { into: readonly OwnerRequestStatus[]; now?: Date },
): Promise<IOwnerRequestDocument | null> {
  const now = opts.now ?? new Date();
  return OwnerRequest.findOneAndUpdate(
    {
      'confirmation.tokenHash': hashOwnerToken(token),
      'confirmation.confirmedAt': { $exists: false },
      'confirmation.expiresAt': { $gt: now },
      expiresAt: { $gt: now },
      status: { $in: [...opts.into] },
    },
    { $set: { status: 'CONFIRMED', 'confirmation.confirmedAt': now } },
    { new: true },
  ).exec();
}

/** The platform outbox, newest first */
export async function listPlatformEmails(opts: {
  page: number;
  limit: number;
}): Promise<{ items: IPlatformEmailDocument[]; total: number }> {
  const [items, total] = await Promise.all([
    PlatformEmail.find({})
      .sort({ createdAt: -1, _id: -1 })
      .skip((opts.page - 1) * opts.limit)
      .limit(opts.limit)
      .exec(),
    PlatformEmail.countDocuments({}).exec(),
  ]);
  return { items, total };
}
