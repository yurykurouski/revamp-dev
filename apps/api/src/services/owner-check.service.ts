import { syncOwnerRequestWithAudit, createOwnerRequest, findOwnerRequestByViewToken } from '@revamp/db';
import type { IOwnerAuditSummary, IOwnerCheckCreated, IOwnerCheckView, OwnerRequestStatus } from '@revamp/shared-types';
import {
  OWNER_REQUEST_EXPIRABLE,
  normalizeDomain,
  ownerRequestStatusesInto,
  type CreateOwnerCheck,
} from '@revamp/validation';
import { env } from '../config/env.js';
import { AppError } from '../middlewares/errorHandler.js';
import { Audit } from '../models/Audit.model.js';
import type { IOwnerRequestDocument } from '../models/OwnerRequest.model.js';
import { requestPlatformAudit } from './lot.service.js';

// REV-254: the public owner check. Platform-owned records; a response never says whether a studio holds a right for
// the business, or which one: it is built from the request and the audit's measurements only.

const AUDIT_UNAVAILABLE = 'The audit is not available';

/** A registrable-looking public name: dotted labels and a letter (or punycode) top level; not an IP, not a bare label */
const PUBLIC_DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;
/** Top levels that never name a public site */
const PRIVATE_TLDS = new Set(['local', 'localhost', 'internal', 'localdomain', 'lan', 'intranet']);

/**
 * The domain of a URL as the platform keys businesses (`normalizeDomain`), or undefined when it is not a public site
 * name: `localhost`, an IP address, a bare label (`http://a`) and private top levels. The check makes the crawler fetch
 * the URL for an anonymous caller, so it must never be pointed at the machine or the network it runs in.
 */
export function domainOfUrl(url: string): string | undefined {
  let domain: string | undefined;
  try {
    domain = normalizeDomain(new URL(url).hostname);
  } catch {
    return undefined;
  }
  if (!domain || !PUBLIC_DOMAIN.test(domain)) return undefined;
  return PRIVATE_TLDS.has(domain.slice(domain.lastIndexOf('.') + 1)) ? undefined : domain;
}

async function auditSummary(request: IOwnerRequestDocument): Promise<IOwnerAuditSummary> {
  const audit = await Audit.findById(request.auditId).lean().exec();
  if (!audit) return { status: 'FAILED', measurementErrors: [], errorMessage: AUDIT_UNAVAILABLE };
  const done = audit.status === 'COMPLETED';
  return {
    status: audit.status,
    // The audit's defaults hold a zero total before it ran; the scores and vitals are shown only once it completed
    ...(done && audit.scores ? { scores: audit.scores } : {}),
    ...(done && audit.webVitals ? { webVitals: audit.webVitals } : {}),
    measurementErrors: audit.measurementErrors ?? [],
    ...(audit.completedAt ? { completedAt: audit.completedAt.toISOString() } : {}),
    ...(audit.errorMessage ? { errorMessage: audit.errorMessage } : {}),
  };
}

async function viewOf(request: IOwnerRequestDocument, status: OwnerRequestStatus = request.status): Promise<IOwnerCheckView> {
  return {
    status,
    domain: request.domain,
    niche: request.niche,
    city: request.city,
    expiresAt: request.expiresAt.toISOString(),
    audit: await auditSummary(request),
  };
}

/** Starts or reuses the shared platform audit and records the owner's request; the raw view token is returned once */
export async function createOwnerCheck(dto: CreateOwnerCheck, requesterIp: string): Promise<IOwnerCheckCreated> {
  const domain = domainOfUrl(dto.url);
  if (!domain) throw new AppError(400, 'VALIDATION_ERROR', 'The URL is not valid');
  // A COMPLETED audit of the business is reused by `createPlatformAudit`, so a repeat check never re-audits; when the
  // queue is down this throws 503 before any request is written
  const audit = await requestPlatformAudit({ url: dto.url, businessName: domain, niche: dto.niche, city: dto.city });
  const { request, viewToken } = await createOwnerRequest({
    businessId: audit.businessId,
    auditId: audit.auditId,
    domain,
    niche: dto.niche,
    city: dto.city,
    auditStatus: audit.status,
    requesterIp,
    ttlDays: env.OWNER_REQUEST_REPEAT_DAYS,
  });
  return { ...(await viewOf(request)), viewToken };
}

/** The request behind a view token and its audit; an unknown or expired token is a 404 (one answer for both) */
export async function getOwnerCheck(viewToken: string): Promise<IOwnerCheckView> {
  let request = await findOwnerRequestByViewToken(viewToken, { expirable: OWNER_REQUEST_EXPIRABLE });
  if (!request) throw new AppError(404, 'OWNER_REQUEST_NOT_FOUND', 'Check not found');
  if (request.status === 'AUDITING') {
    const audit = await Audit.findById(request.auditId, { status: 1 }).lean().exec();
    if (audit) {
      const synced = await syncOwnerRequestWithAudit(request._id, audit.status, {
        AUDITED: ownerRequestStatusesInto('AUDITED'),
        FAILED: ownerRequestStatusesInto('FAILED'),
      });
      if (synced) request = synced;
    }
  }
  return viewOf(request);
}
