import { describe, expect, it } from 'vitest';
import { STANDARDS_CHECKS, STANDARDS_POINTS, type IStandardsChecks } from '@revamp/shared-types';
import { StandardsOfferSchema } from '@revamp/validation';
import { buildStandardsOffer } from '../standards-offer.js';
import type { PageLead, SeoAudit } from '../mvp-page-publish.js';
import { readStandardsInDocument } from '../standards.page.js';
import { withHtmlDocument } from '../html-document.js';

// REV-124: the SEO and web-standards offer of a complex site, built by code from the audit

const ALL_FAIL: IStandardsChecks = {
  https: false,
  viewport: false,
  title: false,
  metaDescription: false,
  singleH1: false,
  favicon: false,
  structuredData: false,
  openGraph: false,
};

const lead = (over: Partial<PageLead> = {}): PageLead => ({
  businessName: 'Falco-Dent',
  niche: 'dental',
  city: 'Kraków',
  originalUrl: 'https://falcodent.pl/',
  ...over,
});

const audit = (over: Partial<SeoAudit> = {}): SeoAudit => ({
  standardsChecks: ALL_FAIL,
  extractedContacts: {
    phone: '+48 600 100 200',
    email: 'kontakt@falcodent.pl',
    address: 'ul. Długa 5, 31-147 Kraków',
    socialLinks: [{ platform: 'facebook', url: 'https://facebook.com/falcodent' }],
  },
  extractedBrandTokens: {
    primaryColor: '#0a5c8a',
    secondaryColor: '#ffffff',
    accentColor: '#f2a900',
    fontFamilies: ['Lato'],
    logoUrl: 'https://falcodent.pl/logo.png',
  },
  extractedContent: {
    language: 'pl',
    title: 'Falco-Dent',
    metaDescription: 'Gabinet stomatologiczny w Krakowie',
    headings: [],
    paragraphs: [],
    serviceItems: [],
    navItems: [],
    testimonials: [],
    images: [],
  },
  ...over,
});

const fixOf = (offer: ReturnType<typeof buildStandardsOffer>, check: string) =>
  offer.fixes.find((f) => f.check === check);

/** The audit's own reader on a snippet alone in a head */
const read = (snippet: string) =>
  withHtmlDocument(
    `<!doctype html><html><head>${snippet}</head><body></body></html>`,
    readStandardsInDocument,
  );

describe('buildStandardsOffer (REV-124)', () => {
  it('builds a verified fix for each failed check', () => {
    const offer = buildStandardsOffer(lead(), audit());
    expect(offer.failed).toEqual([...STANDARDS_CHECKS]);
    expect(offer.fixes.map((f) => f.check)).toEqual([...STANDARDS_CHECKS]);
    expect(offer.fixes.filter((f) => f.snippet)).toHaveLength(6);
    expect(fixOf(offer, 'https')?.snippet).toBeUndefined();
    expect(fixOf(offer, 'singleH1')?.snippet).toBeUndefined();
    expect(offer.scoreBefore).toBe(0);
    expect(offer.scoreAfter).toBe(70);
    expect(() => StandardsOfferSchema.parse(offer)).not.toThrow();
    expect(read(fixOf(offer, 'viewport')!.snippet!).viewport).toBe(true);
    expect(read(fixOf(offer, 'title')!.snippet!).title).toBe(true);
    expect(read(fixOf(offer, 'metaDescription')!.snippet!).metaDescription).toBe(true);
    expect(read(fixOf(offer, 'favicon')!.snippet!).faviconLink).toBe(true);
    expect(read(fixOf(offer, 'structuredData')!.snippet!).structuredData).toBe(true);
    expect(read(fixOf(offer, 'openGraph')!.snippet!).openGraph).toBe(true);
  });

  it('JSON-LD carries only audited contacts', () => {
    const offer = buildStandardsOffer(lead(), audit());
    const snippet = fixOf(offer, 'structuredData')!.snippet!;
    const json = JSON.parse(/<script[^>]*>(.*)<\/script>/s.exec(snippet)![1]!) as Record<
      string,
      unknown
    >;
    expect(json).toMatchObject({
      '@type': 'LocalBusiness',
      name: 'Falco-Dent',
      telephone: '+48 600 100 200',
      email: 'kontakt@falcodent.pl',
      address: 'ul. Długa 5, 31-147 Kraków',
    });
    expect(Object.keys(json).sort()).toEqual(
      [
        '@context',
        '@type',
        'address',
        'email',
        'image',
        'name',
        'sameAs',
        'telephone',
        'url',
      ].sort(),
    );
  });

  it('leaves out a fix without a source', () => {
    const offer = buildStandardsOffer(
      lead(),
      audit({
        extractedBrandTokens: {
          primaryColor: '#0a5c8a',
          secondaryColor: '#ffffff',
          accentColor: '#f2a900',
          fontFamilies: [],
        },
        extractedContent: {
          headings: [],
          paragraphs: ['short'],
          serviceItems: [],
          navItems: [],
          testimonials: [],
          images: [],
        },
      }),
    );
    expect(fixOf(offer, 'metaDescription')).toBeDefined();
    expect(fixOf(offer, 'metaDescription')?.snippet).toBeUndefined();
    expect(fixOf(offer, 'favicon')?.snippet).toBeUndefined();
    expect(offer.scoreAfter).toBe(
      STANDARDS_POINTS.viewport +
        STANDARDS_POINTS.title +
        STANDARDS_POINTS.structuredData +
        STANDARDS_POINTS.openGraph,
    );
  });

  it('old audit: a check the audit lacks is neither failed nor fixed, and no score is given', () => {
    const old: Partial<IStandardsChecks> = { ...ALL_FAIL };
    delete old.metaDescription;
    delete old.singleH1;
    const offer = buildStandardsOffer(lead(), audit({ standardsChecks: old }));
    expect(offer.failed).not.toContain('metaDescription');
    expect(offer.failed).not.toContain('singleH1');
    expect(offer.fixes.map((f) => f.check)).not.toContain('metaDescription');
    expect(offer.scoreBefore).toBeUndefined();
    expect(offer.scoreAfter).toBeUndefined();
    expect(() => StandardsOfferSchema.parse(offer)).not.toThrow();
  });

  it('no standards checks: an empty offer', () => {
    const offer = buildStandardsOffer(lead(), audit({ standardsChecks: undefined }));
    expect(offer.failed).toEqual([]);
    expect(offer.fixes).toEqual([]);
    expect(offer.scoreBefore).toBeUndefined();
  });

  it('all pass: nothing to fix and both scores are 100', () => {
    const pass = Object.fromEntries(
      STANDARDS_CHECKS.map((c) => [c, true]),
    ) as unknown as IStandardsChecks;
    const offer = buildStandardsOffer(lead(), audit({ standardsChecks: pass }));
    expect(offer.failed).toEqual([]);
    expect(offer.fixes).toEqual([]);
    expect(offer.scoreBefore).toBe(100);
    expect(offer.scoreAfter).toBe(100);
  });

  it('escapes hostile text and the snippets still verify', () => {
    const hostile = 'A</title><script>x</script>"&';
    const offer = buildStandardsOffer(
      lead({ businessName: hostile }),
      audit({
        extractedContent: {
          headings: [],
          paragraphs: [`${hostile} ${'long text '.repeat(10)}`],
          serviceItems: [],
          navItems: [],
          testimonials: [],
          images: [],
        },
      }),
    );
    for (const fix of offer.fixes) {
      if (!fix.snippet) continue;
      expect(fix.snippet).not.toContain('<script>x');
      expect(fix.snippet).not.toContain('</title><script');
    }
    expect(read(fixOf(offer, 'title')!.snippet!).title).toBe(true);
    expect(read(fixOf(offer, 'structuredData')!.snippet!).structuredData).toBe(true);
    expect(read(fixOf(offer, 'openGraph')!.snippet!).openGraph).toBe(true);
  });

  it("never uses the lead's own (possibly guessed) email or phone in the JSON-LD", () => {
    const offer = buildStandardsOffer(
      lead({ contactEmail: 'info@falcodent.pl', contactPhone: '+48 111 111 111' }),
      audit({ extractedContacts: { socialLinks: [] } }),
    );
    const snippet = fixOf(offer, 'structuredData')!.snippet!;
    expect(snippet).not.toContain('info@falcodent.pl');
    expect(snippet).not.toContain('111 111 111');
    const json = JSON.parse(/<script[^>]*>(.*)<\/script>/s.exec(snippet)![1]!) as Record<
      string,
      unknown
    >;
    expect(json).not.toHaveProperty('email');
    expect(json).not.toHaveProperty('telephone');
  });

  it('drops a snippet over the schema limit to advice instead of failing', () => {
    const long = (n: number) => `https://facebook.com/${'a'.repeat(1900)}${n}`;
    const offer = buildStandardsOffer(
      lead(),
      audit({
        extractedContacts: {
          socialLinks: [1, 2, 3].map((n) => ({ platform: 'facebook', url: long(n) })),
        },
      }),
    );
    expect(fixOf(offer, 'structuredData')).toBeDefined();
    expect(fixOf(offer, 'structuredData')?.snippet).toBeUndefined();
    expect(() => StandardsOfferSchema.parse(offer)).not.toThrow();
  });
});
