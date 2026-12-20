import type { IMvpSeo } from '@revamp/shared-types';
import { escapeHtml } from '../html.js';

/** `<` written as its JSON escape, so text in the JSON-LD can never close the script element */
const LT_ESCAPE = '\\' + 'u003c';

/** The Schema.org `LocalBusiness` JSON-LD (REV-118), from the verified contacts only */
export function localBusinessJsonLd(business: NonNullable<IMvpSeo['localBusiness']>): string {
  const { sameAs, ...fields } = business;
  const json = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'LocalBusiness',
    ...fields,
    ...(sameAs.length ? { sameAs } : {}),
  });
  return json.replace(/</g, LT_ESCAPE);
}

const metaTag = (attr: 'name' | 'property', key: string, value?: string) =>
  value ? `\n  <meta ${attr}="${key}" content="${escapeHtml(value)}">` : '';

/** The `<meta name="description">` tag (REV-124: also a standards fix on its own); empty without a description */
export function metaDescriptionTag(description?: string): string {
  return metaTag('name', 'description', description);
}

/** The OpenGraph tags; `title` is the page's own `<title>`, a tag without a value is left out */
export function openGraphTags(seo: IMvpSeo, title: string, description = seo.description): string {
  return [
    metaTag('property', 'og:type', 'website'),
    metaTag('property', 'og:title', title),
    metaTag('property', 'og:description', description),
    metaTag('property', 'og:image', seo.image),
    metaTag('property', 'og:locale', seo.locale),
    metaTag('property', 'og:site_name', seo.localBusiness?.name),
  ].join('');
}

/** The `LocalBusiness` JSON-LD script tag; empty without a business */
export function localBusinessJsonLdTag(business?: IMvpSeo['localBusiness']): string {
  return business
    ? `\n  <script type="application/ld+json">${localBusinessJsonLd(business)}</script>`
    : '';
}

/**
 * The page's search and sharing tags (REV-118): the meta description, OpenGraph and the `LocalBusiness` JSON-LD.
 * `title` is the page's own `<title>`; a tag without a value is left out.
 */
export function seoHeadTags(seo: IMvpSeo, title: string, description = seo.description): string {
  return [
    metaDescriptionTag(description),
    openGraphTags(seo, title, description),
    localBusinessJsonLdTag(seo.localBusiness),
  ].join('');
}
