import { createHmac } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { getDomain } from 'tldts';
import {
  syncOwnerRequestWithAudit,
  createOwnerRequest,
  findOwnerRequestByViewToken,
} from '@revamp/db';
import {
  OWNER_CONSENT_TEXT_VERSION,
  renderOwnerConsentText,
  type IOwnerAuditSummary,
  type IOwnerCheckCreated,
  type IOwnerCheckView,
  type OperatorLocale,
  type OwnerRequestStatus,
} from '@revamp/shared-types';
import {
  OWNER_PREVIEW_REQUEST_STATUSES,
  OWNER_REQUEST_EXPIRABLE,
  isPublicDomainName,
  normalizeDomain,
  ownerRequestStatusesInto,
  type CreateOwnerCheck,
} from '@revamp/validation';
import { env } from '../config/env.js';
import { AppError } from '../middlewares/errorHandler.js';
import { Audit } from '../models/Audit.model.js';
import type { IOwnerRequestDocument } from '../models/OwnerRequest.model.js';
import { AUDIT_ENQUEUE_TIMEOUT_MS } from './audit-enqueue.js';
import { ownerPreviewView } from './owner-preview-view.js';
import { isBlockedAddress, rateLimitIpKey } from './ip-address.js';
import { requestPlatformAudit } from './lot.service.js';

// REV-254: the public owner check. Platform-owned records; a response never says whether a studio holds a right for
// the business, or which one: it is built from the request and the audit's measurements only.

/** The only failure text the owner sees: the stored message can name hosts, ports and internals of the crawler */
export const OWNER_AUDIT_FAILED_MESSAGE = 'The audit of this site could not be completed';

export type HostLookup = (host: string) => Promise<Array<{ address: string; family: number }>>;
const resolveHost: HostLookup = (host) => dnsLookup(host, { all: true });

/** The secret the requester IP is hashed under, derived from JWT_SECRET so it needs no setting of its own */
export const ipHashKey = (): string =>
  createHmac('sha256', env.JWT_SECRET).update('owner-ip-hash').digest('hex');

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
  return domain && isPublicDomainName(domain) ? domain : undefined;
}

/**
 * REV-261: the registrable domain (eTLD+1, public suffix list) of a site name, the unit of the per-domain limit. A
 * wildcard DNS record would otherwise give every `a1.example.com`, `a2.example.com`... a fresh budget. The private
 * section of the list counts (`clinic-a.github.io` and `clinic-b.wixsite.com` are each their own domain), so
 * businesses on shared website builders do not starve each other. When the list gives none (the host is itself a
 * public suffix, or unusual), the host is the key, so the request is still counted.
 */
export function registrableDomainOf(domain: string): string {
  return getDomain(domain, { allowPrivateDomains: true }) ?? domain;
}

/** REV-261: the key of the per-domain limiter: `registrableDomainOf(domainOfUrl(url))`, undefined for a non-public name */
export function rateLimitDomainOfUrl(url: string): string | undefined {
  const domain = domainOfUrl(url);
  return domain === undefined ? undefined : registrableDomainOf(domain);
}

type AuditRecord = Awaited<ReturnType<typeof findAudit>>;
const findAudit = (request: IOwnerRequestDocument) => Audit.findById(request.auditId).lean().exec();

function auditSummary(audit: AuditRecord): IOwnerAuditSummary {
  if (!audit)
    return { status: 'FAILED', measurementErrors: [], errorMessage: OWNER_AUDIT_FAILED_MESSAGE };
  const done = audit.status === 'COMPLETED';
  return {
    status: audit.status,
    // The audit's defaults hold a zero total before it ran; the scores and vitals are shown only once it completed
    ...(done && audit.scores ? { scores: audit.scores } : {}),
    ...(done && audit.webVitals ? { webVitals: audit.webVitals } : {}),
    measurementErrors: audit.measurementErrors ?? [],
    ...(audit.completedAt ? { completedAt: audit.completedAt.toISOString() } : {}),
    ...(audit.status === 'FAILED' ? { errorMessage: OWNER_AUDIT_FAILED_MESSAGE } : {}),
  };
}

/** The statuses with a finished audit, in which the owner may pick an address (REV-255) */
const WITH_CONTACT_OPTIONS: readonly OwnerRequestStatus[] = [
  'AUDITED',
  'CONFIRMATION_SENT',
  'CONFIRMED',
  'CONSENTED',
  'WITHDRAWN',
];

async function viewOf(
  request: IOwnerRequestDocument,
  language: OperatorLocale = 'en',
): Promise<IOwnerCheckView> {
  const audit = await findAudit(request);
  const siteEmail = audit?.extractedContacts?.email;
  const confirmation = request.confirmation;
  return {
    status: request.status,
    domain: request.domain,
    niche: request.niche,
    city: request.city,
    expiresAt: request.expiresAt.toISOString(),
    audit: auditSummary(audit),
    ...(WITH_CONTACT_OPTIONS.includes(request.status)
      ? { contactOptions: { ...(siteEmail ? { siteEmail } : {}), domain: request.domain } }
      : {}),
    ...(confirmation
      ? {
          confirmation: {
            email: confirmation.email,
            expiresAt: confirmation.expiresAt.toISOString(),
            ...(confirmation.confirmedAt
              ? { confirmedAt: confirmation.confirmedAt.toISOString() }
              : {}),
          },
        }
      : {}),
    ...(request.preview && OWNER_PREVIEW_REQUEST_STATUSES.includes(request.status)
      ? { preview: ownerPreviewView(request.preview) }
      : {}),
    // REV-257: the offer only while CONFIRMED, with the exact text that is stored on consent; the consent from then on.
    // Never a placement, lot, right or studio: the answer is the same whatever the consent did
    ...(request.status === 'CONFIRMED' && confirmation
      ? {
          canConsent: true,
          consentOffer: {
            textVersion: OWNER_CONSENT_TEXT_VERSION,
            language,
            text: renderOwnerConsentText(OWNER_CONSENT_TEXT_VERSION, confirmation.email, language),
          },
        }
      : {}),
    ...(request.consent && (request.status === 'CONSENTED' || request.status === 'WITHDRAWN')
      ? {
          consent: {
            at: request.consent.at.toISOString(),
            textVersion: request.consent.textVersion,
            ...(request.consent.language ? { language: request.consent.language } : {}),
            email: request.consent.email,
            text: request.consent.text,
            ...(request.consent.withdrawnAt
              ? { withdrawnAt: request.consent.withdrawnAt.toISOString() }
              : {}),
          },
        }
      : {}),
    // REV-258: tells the request page to point the owner to the emailed withdrawal link (it cannot withdraw itself)
    ...(request.status === 'CONSENTED' ? { canWithdraw: true } : {}),
  };
}

const invalidSite = (message = 'The URL is not valid') =>
  new AppError(400, 'VALIDATION_ERROR', message);

/**
 * What the owner may point the audit at: the origin of an http or https URL, on port 80 or 443 (or none), without user
 * info, whose name resolves only to public addresses. Anything else is a 400 before an audit or a request is written.
 * The origin (scheme and host, no path, query or port) is what is stored as the business's URL, so a crafted URL cannot
 * be planted in the catalog.
 */
export async function ownerSiteOrigin(
  rawUrl: string,
  lookup: HostLookup = resolveHost,
): Promise<{ origin: string; domain: string }> {
  const domain = domainOfUrl(rawUrl);
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw invalidSite();
  }
  if (
    !domain ||
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.username ||
    url.password ||
    !['', '80', '443'].includes(url.port)
  ) {
    throw invalidSite();
  }
  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(url.hostname);
  } catch {
    throw invalidSite('The site address could not be found');
  }
  if (addresses.length === 0) throw invalidSite('The site address could not be found');
  if (addresses.some(({ address }) => isBlockedAddress(address))) throw invalidSite();
  return { origin: `${url.protocol}//${url.hostname}/`, domain };
}

/** Starts or reuses the shared platform audit and records the owner's request; the raw view token is returned once */
export async function createOwnerCheck(
  dto: CreateOwnerCheck,
  requesterIp: string,
  deps: { lookup?: HostLookup } = {},
): Promise<IOwnerCheckCreated> {
  const { origin, domain } = await ownerSiteOrigin(dto.url, deps.lookup);
  // Only an audit an earlier owner check used is reused (never a studio's lead audit or an admin or scan audit); when
  // the queue is down this throws 503 before any request is written, without the audit id the error carries
  const audit = await requestPlatformAudit(
    { url: origin, businessName: domain, niche: dto.niche, city: dto.city },
    AUDIT_ENQUEUE_TIMEOUT_MS,
    {
      reuseCompleted: 'owner-checks',
    },
  ).catch((error: unknown) => {
    if (error instanceof AppError && error.statusCode === 503)
      throw new AppError(503, error.code as 'AUDIT_QUEUE_UNAVAILABLE', error.message);
    throw error;
  });
  const { request, viewToken } = await createOwnerRequest({
    businessId: audit.businessId,
    auditId: audit.auditId,
    domain,
    niche: dto.niche,
    city: dto.city,
    auditStatus: audit.status,
    requesterIp: rateLimitIpKey(requesterIp),
    ipHashKey: ipHashKey(),
    ttlDays: env.OWNER_REQUEST_REPEAT_DAYS,
  });
  return { ...(await viewOf(request)), viewToken };
}

/**
 * The request behind a view token, moved along with its audit when it was AUDITING; an unknown or expired token is a 404
 * (one answer for both)
 */
export async function loadOwnerRequest(viewToken: string): Promise<IOwnerRequestDocument> {
  let request = await findOwnerRequestByViewToken(viewToken, {
    expirable: OWNER_REQUEST_EXPIRABLE,
  });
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
  return request;
}

/** The request behind a view token and its audit; an unknown or expired token is a 404 (one answer for both) */
export async function getOwnerCheck(
  viewToken: string,
  language: OperatorLocale = 'en',
): Promise<IOwnerCheckView> {
  return viewOf(await loadOwnerRequest(viewToken), language);
}
