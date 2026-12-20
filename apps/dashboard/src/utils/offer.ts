import type { TFunction } from 'i18next';
import { STANDARDS_CHECKS, type StandardsCheck } from '@revamp/shared-types';

// REV-124: the SEO and web-standards offer a complex site gets instead of a redesign MVP

/** The check names of the default email, in English: it is copy for the business owner, not the operator's UI language */
export const STANDARDS_CHECK_EMAIL_LABEL: Record<StandardsCheck, string> = {
  https: 'HTTPS (a secure connection)',
  viewport: 'Mobile viewport',
  title: 'Page title',
  metaDescription: 'Meta description',
  singleH1: 'One h1 heading',
  favicon: 'Favicon',
  structuredData: 'Schema.org data',
  openGraph: 'OpenGraph tags',
};

/** True for a lead whose offer is the standards offer, not a redesign MVP */
export const hasStandardsOffer = (lead: { offer?: { kind: string } }): boolean =>
  lead.offer?.kind === 'standards';

/**
 * One reason of an offer in words. Reasons are codes: `complexity:<class reason>` (`internal_pages:32`, `ecommerce`,
 * `login`, `app_shell`) or `forced`; a code this version does not know reads as a complex site, never as a raw code.
 */
export function offerReasonLabel(t: TFunction, reason: string): string {
  if (reason === 'forced') return t('offer.reason.forced');
  const [code, value] = reason.replace(/^complexity:/, '').split(':');
  switch (code) {
    case 'internal_pages': {
      const count = Number(value);
      return Number.isFinite(count) && count > 0
        ? t('offer.reason.internal_pages', { count })
        : t('offer.reason.other');
    }
    case 'ecommerce':
      return t('offer.reason.ecommerce');
    case 'login':
      return t('offer.reason.login');
    case 'app_shell':
      return t('offer.reason.app_shell');
    default:
      return t('offer.reason.other');
  }
}

/** The reasons of an offer as one sentence part, without repeats */
export function offerReasonsText(t: TFunction, reasons: readonly string[]): string {
  return [...new Set(reasons.map((r) => offerReasonLabel(t, r)))].join(', ');
}

/**
 * True when the audit read none of the standards checks (the measurement failed, REV-100), so "no failed check" says
 * nothing about the site. An audit from before REV-118 that read some checks is measured.
 */
export const standardsNotMeasured = (
  standards: { checks?: Partial<Record<StandardsCheck, boolean>> } | undefined,
): boolean =>
  !standards || STANDARDS_CHECKS.every((c) => typeof standards.checks?.[c] !== 'boolean');
