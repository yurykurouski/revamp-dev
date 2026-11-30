import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { Types } from 'mongoose';
import type { AuditStatus, NicheType, OwnerRequestStatus } from '@revamp/shared-types';
import { OwnerRequest, type IOwnerRequestDocument } from './models/OwnerRequest.model.js';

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
export async function createOwnerRequest(input: CreateOwnerRequestInput): Promise<{ request: IOwnerRequestDocument; viewToken: string }> {
  const now = input.now ?? new Date();
  const viewToken = generateOwnerToken();
  const status: OwnerRequestStatus = input.auditStatus === 'COMPLETED' ? 'AUDITED' : input.auditStatus === 'FAILED' ? 'FAILED' : 'AUDITING';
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
    await OwnerRequest.updateOne({ _id: request._id, status: { $in: [...opts.expirable] } }, { $set: { status: 'EXPIRED' } }).exec();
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
  const to = auditStatus === 'COMPLETED' ? 'AUDITED' : auditStatus === 'FAILED' ? 'FAILED' : undefined;
  if (to) {
    await OwnerRequest.updateOne({ _id: requestId, status: { $in: [...into[to]] } }, { $set: { status: to } }).exec();
  }
  return OwnerRequest.findById(requestId).exec();
}
