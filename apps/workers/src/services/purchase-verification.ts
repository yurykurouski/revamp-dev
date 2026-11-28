import type { InvalidBusinessReason, SiteAssessmentFailure } from '@revamp/shared-types';
import { SITE_DATED_THRESHOLD } from '@revamp/validation';
import { env } from '../config/env.js';
import { AssessmentFailure, fetchHomePage, type FetchFn } from './site-assessment.service.js';
import { readSiteEra } from './site-era.service.js';

// REV-235: the re-check before a bought lot is granted. Deterministic code only (root AGENTS.md section 3.2.2): one plain
// HTTP fetch of the home page (`fetchHomePage`, REV-98) and the HTML-only site era (`readSiteEra`, REV-114). No browser,
// no model. A site we cannot read is never judged "fine" or "dead" on one failed request: transient failures ask for a retry.

export const VERIFY_TIMEOUT_MS = 15_000;

export type SiteVerification =
  | { valid: true }
  | { valid: false; reason: InvalidBusinessReason }
  /** A failure that may pass: the job retries, and treats it as `unreachable` on its last attempt */
  | { retry: true; failure: SiteAssessmentFailure };

export interface VerifyBusinessSiteInput {
  url: string;
  /** `Audit.siteEra.score` of the audit the lot was sold on; absent when the audit has no site era */
  auditSiteEraScore: number | undefined;
  now: Date;
  fetchFn?: FetchFn;
}

/**
 * - blocked host: invalid `blocked`; HTTP 404 or 410: invalid `closed`;
 * - timeout, unreachable, certificate, not HTML, any other HTTP error (5xx, 403, 429): retry;
 * - a page was fetched (a redirect to another domain counts: the business still exists): invalid `redesigned` when the audit
 *   saw a dated site (score >= SITE_DATED_THRESHOLD) and the fresh reading finds no dated sign at all; otherwise valid.
 */
export async function verifyBusinessSite(input: VerifyBusinessSiteInput): Promise<SiteVerification> {
  let html: string;
  try {
    const fetched = await fetchHomePage(input.url, {
      timeoutMs: VERIFY_TIMEOUT_MS,
      userAgent: env.DISCOVERY_USER_AGENT,
      ...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
    });
    html = fetched.html;
  } catch (error) {
    if (!(error instanceof AssessmentFailure)) throw error;
    if (error.failure === 'blocked_host') return { valid: false, reason: 'blocked' };
    if (error.failure === 'http_error' && (error.httpStatus === 404 || error.httpStatus === 410)) return { valid: false, reason: 'closed' };
    return { retry: true, failure: error.failure };
  }
  const fresh = readSiteEra({ html, now: input.now });
  if (input.auditSiteEraScore !== undefined && input.auditSiteEraScore >= SITE_DATED_THRESHOLD && fresh.score === 0) {
    return { valid: false, reason: 'redesigned' };
  }
  return { valid: true };
}
