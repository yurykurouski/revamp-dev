import {
  STANDARDS_CHECKS,
  STANDARDS_POINTS,
  type IStandardsChecks,
  type IStandardsFix,
  type IStandardsOffer,
  type StandardsCheck,
} from '@revamp/shared-types';
import { StandardsOfferSchema } from '@revamp/validation';
import { escapeHtml } from '../templates/html.js';
import {
  localBusinessJsonLdTag,
  metaDescriptionTag,
  openGraphTags,
} from '../templates/shared/seo.js';
import { withHtmlDocument } from './html-document.js';
import { seoContext, type PageLead, type SeoAudit } from './mvp-page-publish.js';
import { comparableStandardsScore } from './mvp-standards.js';
import { readStandardsInDocument } from './standards.page.js';

// REV-124: the SEO and web-standards offer of a complex site. Built by code only: every value is the audit's verified
// data or the lead's own name and address, and a fix with no source is advice, never invented. Each snippet is read
// back with the audit's own reader before it is offered.

/** The longest snippet `StandardsOfferSchema` accepts; a longer one is advice only */
const SNIPPET_MAX = 4000;

const VIEWPORT_TAG = '<meta name="viewport" content="width=device-width, initial-scale=1">';

/** The snippet for one failed check, or undefined when the data to build it is missing (advice only) */
function snippetFor(
  check: StandardsCheck,
  lead: PageLead,
  ctx: ReturnType<typeof seoContext>,
): string | undefined {
  const { seo, brief } = ctx;
  const name = lead.businessName.trim();
  switch (check) {
    case 'viewport':
      return VIEWPORT_TAG;
    case 'title':
      return name ? `<title>${escapeHtml(name)}</title>` : undefined;
    case 'metaDescription':
      return seo.description ? metaDescriptionTag(seo.description).trim() : undefined;
    case 'favicon': {
      const logo = brief.brand.logoUrl;
      return logo && /^https?:\/\//i.test(logo)
        ? `<link rel="icon" href="${escapeHtml(logo)}">`
        : undefined;
    }
    case 'structuredData':
      return seo.localBusiness ? localBusinessJsonLdTag(seo.localBusiness).trim() : undefined;
    case 'openGraph': {
      const tags = openGraphTags(seo, name, seo.description).trim();
      return name && tags ? tags : undefined;
    }
    // https is hosting, and the single h1 is body markup: advice only
    case 'https':
    case 'singleH1':
      return undefined;
  }
}

/** True when the audit's own reader finds the fixed check in a head holding only the snippet */
function verifies(check: StandardsCheck, snippet: string): boolean {
  return withHtmlDocument(
    `<!doctype html><html><head>${snippet}</head><body></body></html>`,
    (doc) => {
      const read = readStandardsInDocument(doc);
      return check === 'favicon'
        ? read.faviconLink
        : check === 'https' || check === 'singleH1'
          ? false
          : read[check];
    },
  );
}

/**
 * The offer for a site that is not redesigned: the checks the audit read as failed, a verified `<head>` fix for each
 * where the data allows, and the standards score before and after. A check the audit did not read (an audit from
 * before REV-118) is neither failed nor fixed.
 */
export function buildStandardsOffer(lead: PageLead, audit: SeoAudit): IStandardsOffer {
  const checks: Partial<IStandardsChecks> = audit.standardsChecks ?? {};
  const failed = STANDARDS_CHECKS.filter((check) => checks[check] === false);
  // Contacts come from the audit only: the lead's own email or phone may be a discovery guess (REV-124)
  const auditedLead: PageLead = { ...lead };
  delete auditedLead.contactEmail;
  delete auditedLead.contactPhone;
  const ctx = seoContext(auditedLead, audit);
  const fixes: IStandardsFix[] = failed.map((check) => {
    const snippet = snippetFor(check, lead, ctx);
    return snippet && snippet.length <= SNIPPET_MAX && verifies(check, snippet)
      ? { check, snippet }
      : { check };
  });
  const scoreBefore = comparableStandardsScore(audit.standardsChecks);
  const scoreAfter =
    scoreBefore === undefined
      ? undefined
      : scoreBefore +
        fixes.reduce((sum, fix) => sum + (fix.snippet ? STANDARDS_POINTS[fix.check] : 0), 0);
  return StandardsOfferSchema.parse({
    checks,
    failed,
    fixes,
    ...(scoreBefore !== undefined ? { scoreBefore } : {}),
    ...(scoreAfter !== undefined ? { scoreAfter } : {}),
  }) as IStandardsOffer;
}
