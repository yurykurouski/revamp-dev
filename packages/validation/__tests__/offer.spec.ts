import { describe, expect, it } from 'vitest';
import { OFFER_KINDS, SITE_COMPLEXITY_CLASSES, STANDARDS_CHECKS } from '@revamp/shared-types';
import {
  GenerateMvpSchema,
  LeadOfferSchema,
  MaskedLotSchema,
  StandardsOfferSchema,
  decideOffer,
  offerKindFor,
} from '../src/index.js';

// REV-124: the one rule that decides between a redesign MVP and the SEO and web-standards offer

const standardsOffer = {
  checks: { https: true, viewport: false, title: true },
  failed: ['viewport'],
  fixes: [{ check: 'viewport', snippet: '<meta name="viewport" content="width=device-width">' }],
  scoreBefore: 80,
  scoreAfter: 100,
};

const fullOffer = {
  kind: 'standards',
  reasons: ['complexity:internal_pages:32'],
  decidedAt: new Date('2026-12-20T10:00:00Z'),
  standards: standardsOffer,
};

describe('offerKindFor', () => {
  it('is standards only for COMPLEX', () => {
    expect(offerKindFor('COMPLEX')).toBe('standards');
    expect(offerKindFor('ONE_PAGE_BROCHURE')).toBe('redesign');
    expect(offerKindFor('SMALL_MULTI_PAGE')).toBe('redesign');
    expect(offerKindFor('UNKNOWN')).toBe('redesign');
    expect(offerKindFor(undefined)).toBe('redesign');
  });

  it('answers for every complexity class', () => {
    for (const cls of SITE_COMPLEXITY_CLASSES) {
      expect(OFFER_KINDS).toContain(offerKindFor(cls));
    }
  });
});

describe('decideOffer', () => {
  const complex = { class: 'COMPLEX' as const, reasons: ['internal_pages:32'] };

  it('sends a COMPLEX site to the standards offer with prefixed reasons', () => {
    expect(decideOffer({ complexity: complex })).toEqual({
      kind: 'standards',
      reasons: ['complexity:internal_pages:32'],
    });
  });

  it('honours forceRedesign on a COMPLEX site', () => {
    expect(decideOffer({ complexity: complex, forceRedesign: true })).toEqual({
      kind: 'redesign',
      reasons: ['forced'],
    });
  });

  it('keeps a redesign that already exists', () => {
    expect(decideOffer({ complexity: complex, currentKind: 'redesign' })).toEqual({
      kind: 'redesign',
      reasons: [],
    });
  });

  it('keeps the redesign for UNKNOWN, a missing complexity and the smaller classes', () => {
    expect(decideOffer({ complexity: { class: 'UNKNOWN', reasons: [] } }).kind).toBe('redesign');
    expect(decideOffer({}).kind).toBe('redesign');
    expect(decideOffer({ complexity: { class: 'SMALL_MULTI_PAGE', reasons: ['x'] } })).toEqual({
      kind: 'redesign',
      reasons: [],
    });
  });

  it('does not call a forced redesign of a one-page site forced', () => {
    expect(
      decideOffer({
        complexity: { class: 'ONE_PAGE_BROCHURE', reasons: [] },
        forceRedesign: true,
      }),
    ).toEqual({ kind: 'redesign', reasons: [] });
  });
});

describe('LeadOfferSchema and StandardsOfferSchema', () => {
  it('accepts a full standards offer', () => {
    expect(LeadOfferSchema.safeParse(fullOffer).success).toBe(true);
  });

  it('accepts a redesign offer without standards', () => {
    expect(
      LeadOfferSchema.safeParse({ kind: 'redesign', reasons: [], decidedAt: new Date() }).success,
    ).toBe(true);
  });

  it('rejects an unknown key, kind and check', () => {
    expect(LeadOfferSchema.safeParse({ ...fullOffer, extra: 1 }).success).toBe(false);
    expect(LeadOfferSchema.safeParse({ ...fullOffer, kind: 'other' }).success).toBe(false);
    expect(
      StandardsOfferSchema.safeParse({
        ...standardsOffer,
        fixes: [{ check: 'robots' }],
      }).success,
    ).toBe(false);
    expect(StandardsOfferSchema.safeParse({ ...standardsOffer, extra: 1 }).success).toBe(false);
  });

  it('bounds the snippet, reasons and fixes', () => {
    const fix = (snippet: string) => ({ ...standardsOffer, fixes: [{ check: 'title', snippet }] });
    expect(StandardsOfferSchema.safeParse(fix('x'.repeat(4000))).success).toBe(true);
    expect(StandardsOfferSchema.safeParse(fix('x'.repeat(4001))).success).toBe(false);
    expect(LeadOfferSchema.safeParse({ ...fullOffer, reasons: Array(21).fill('a') }).success).toBe(
      false,
    );
    expect(LeadOfferSchema.safeParse({ ...fullOffer, reasons: ['a'.repeat(101)] }).success).toBe(
      false,
    );
    const tooMany = Array(STANDARDS_CHECKS.length + 1).fill({ check: 'title' });
    expect(StandardsOfferSchema.safeParse({ ...standardsOffer, fixes: tooMany }).success).toBe(
      false,
    );
  });
});

describe('request and listing schemas', () => {
  it('GenerateMvpSchema carries forceRedesign', () => {
    expect(GenerateMvpSchema.parse({ auditId: 'a', forceRedesign: true }).forceRedesign).toBe(true);
    expect(GenerateMvpSchema.parse({ auditId: 'a' }).forceRedesign).toBeUndefined();
  });

  it('MaskedLotSchema requires offer', () => {
    const lot = {
      id: 'a'.repeat(24),
      niche: 'dental',
      city: 'Warsaw',
      band: 'A',
      priceCents: 1000,
      currency: 'EUR',
      releaseAt: '2026-12-20T10:00:00.000Z',
      signals: [],
      verifiedOwnerRequest: false,
    };
    expect(MaskedLotSchema.safeParse(lot).success).toBe(false);
    expect(MaskedLotSchema.safeParse({ ...lot, offer: 'standards' }).success).toBe(true);
    expect(MaskedLotSchema.safeParse({ ...lot, offer: 'x' }).success).toBe(false);
  });

  it('decidedAt takes a Date or an ISO string and rejects null, numbers and booleans', () => {
    const parse = (decidedAt: unknown) => LeadOfferSchema.safeParse({ ...fullOffer, decidedAt });
    expect(parse(new Date()).success).toBe(true);
    const fromString = parse('2026-12-20T10:00:00.000Z');
    expect(fromString.success && fromString.data.decidedAt).toBeInstanceOf(Date);
    for (const bad of [null, 0, 1766224800000, true, false, 'yesterday']) {
      expect(parse(bad).success, String(bad)).toBe(false);
    }
  });
});
