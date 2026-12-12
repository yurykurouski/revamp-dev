import { describe, it, expect, vi, afterEach } from 'vitest';
import { IAudit, ILead } from '@revamp/shared-types';
import { CompletenessJudgeOutput, MvpCompletenessReportSchema } from '@revamp/validation';
import type { CompletenessJudge } from '../mvp-completeness-judge.js';
import {
  CompletenessSource,
  MvpCompletenessService,
  bigramSimilarity,
  findPhoneInText,
  normalizeEmail,
  normalizePhone,
  normalizeText,
  normalizeUrl,
  phonesMatch,
  tokenCoverage,
  wordsMatch,
} from '../mvp-completeness.service.js';
import { finishMvpPage } from '../mvp-page-finish.js';
import { pageContext } from '../mvp-page-publish.js';

// Code only: the LLM path is tested with a fake judge below
const service = new MvpCompletenessService({ judge: null });

const emptySource = (overrides: Partial<CompletenessSource> = {}): CompletenessSource => ({
  phones: [],
  emails: [],
  services: [],
  socialLinks: [],
  images: [],
  testimonials: [],
  sourceText: '',
  ...overrides,
});

const page = (body: string, title = 'Demo') =>
  `<!DOCTYPE html><html><head><title>${title}</title></head><body>${body}</body></html>`;

const checkOf = (
  report: ReturnType<MvpCompletenessService['compare']>,
  field: string,
  status?: string,
) =>
  report.checks.find(
    (c) => c.field === field && (status ? c.status === status : c.status !== 'unsourced'),
  );

describe('MvpCompletenessService (REV-36)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('normalizers', () => {
    it('normalizes phones to E.164 when a country code is present', () => {
      expect(normalizePhone('+48 22 555-12-34')).toBe('+48225551234');
      expect(normalizePhone('tel:+375(29)123-45-67')).toBe('+375291234567');
      expect(normalizePhone('0048 22 555 12 34')).toBe('+48225551234');
      expect(normalizePhone('8 (029) 123-45-67')).toBe('80291234567');
      expect(normalizePhone('12-34')).toBeUndefined();
      expect(normalizePhone('')).toBeUndefined();
      expect(normalizePhone('+1234567890123456')).toBeUndefined();
    });

    it('matches phones written in different formats', () => {
      expect(phonesMatch('+48 22 555 12 34', '(22) 555-12-34')).toBe(true);
      expect(phonesMatch('+375 29 123 45 67', '8 029 123 45 67')).toBe(true);
      expect(phonesMatch('0048225551234', '+48-22-555-1234')).toBe(true);
      expect(phonesMatch('+48 22 555 12 34', '+48 22 555 12 99')).toBe(false);
      expect(phonesMatch('1234567', '1234567')).toBe(true);
      expect(phonesMatch('1234567', '7654321')).toBe(false);
      expect(phonesMatch(undefined, '+48225551234')).toBe(false);
    });

    it('finds a known phone in text whatever the separators', () => {
      expect(findPhoneInText('8200-175', 'Call 8200-175 today')).toBe('8200-175');
      expect(findPhoneInText('8200175', 'Call 8 200 175')).toBe('8 200 175');
      expect(findPhoneInText('+48 22 555 12 34', 'Tel. (22) 555-12-34')).toBe('22) 555-12-34');
      expect(findPhoneInText('+48225551234', 'Tel. +48225551234')).toBe('225551234');
      expect(findPhoneInText('+48 22 555 12 34', 'Tel. 22 555 12 345')).toBeUndefined();
      expect(findPhoneInText('+48 22 555 12 34', 'Nothing here')).toBeUndefined();
      expect(findPhoneInText('abc', 'abc')).toBeUndefined();
    });

    it('allows up to three separators between digits, but no letters (REV-42)', () => {
      expect(findPhoneInText('8200175', 'Call 8 - 200 175')).toBe('8 - 200 175');
      expect(findPhoneInText('8200175', 'Call 8 -- 200 175')).toBeUndefined();
      expect(findPhoneInText('8200175', 'Call 8a200175')).toBeUndefined();
      expect(findPhoneInText('8200175', 'Call 8\u{1F4DE}200175')).toBe('8\u{1F4DE}200175');
      expect(findPhoneInText('8200175', 'Call 88200175')).toBe('8200175');
      expect(findPhoneInText('8200175', 'Call 8200175٣')).toBeUndefined();
    });

    it('stays fast for many distinct numbers (REV-42)', () => {
      // A per-number Unicode regex took ~0.6 s to compile for each number, failing tests on a busy machine
      const start = performance.now();
      for (let i = 0; i < 20; i++)
        findPhoneInText(
          `+48 22 555 12 ${10 + i}`,
          'Warszawa ul. Modlińska 330 B kom. 602 34 24 00',
        );
      expect(performance.now() - start).toBeLessThan(1000);
    });

    it('compares emails case-insensitively and strips mailto: and query strings', () => {
      expect(normalizeEmail('MAILTO:Info@Smile.PL?subject=Hi')).toBe('info@smile.pl');
      expect(normalizeEmail('  Kontakt@Firma.com ')).toBe('kontakt@firma.com');
      expect(normalizeEmail('not-an-email')).toBeUndefined();
    });

    it('normalizes URLs to host and path', () => {
      expect(normalizeUrl('https://www.facebook.com/Smile/')).toBe('facebook.com/smile');
      expect(normalizeUrl('http://facebook.com/smile?ref=1#top')).toBe('facebook.com/smile');
      expect(normalizeUrl('https://m.facebook.com/smile')).toBe('facebook.com/smile');
      expect(normalizeUrl('not a url')).toBeUndefined();
    });

    it('keeps identifying query parameters and drops tracking ones', () => {
      expect(normalizeUrl('https://www.facebook.com/profile.php?id=123&fbclid=abc')).toBe(
        'facebook.com/profile.php?id=123',
      );
      expect(normalizeUrl('https://facebook.com/profile.php?id=123')).not.toBe(
        normalizeUrl('https://facebook.com/profile.php?id=456'),
      );
      expect(normalizeUrl('https://instagram.com/smile/?utm_source=site&igshid=x')).toBe(
        'instagram.com/smile',
      );
      expect(normalizeUrl('https://x.com/p?b=2&a=1')).toBe(normalizeUrl('https://x.com/p?a=1&b=2'));
    });

    it('normalizes text across case, accents and punctuation', () => {
      expect(normalizeText('  Zdrowy   UŚMIECH!! ')).toBe('zdrowy usmiech');
      expect(normalizeText('Café, Crème')).toBe('cafe creme');
    });

    it('matches words with different endings but not different words', () => {
      expect(wordsMatch('implants', 'implant')).toBe(true);
      expect(wordsMatch('marszalkowska', 'marszalkowskiej')).toBe(true);
      expect(wordsMatch('dent', 'dentist')).toBe(false);
      expect(wordsMatch('cat', 'cats')).toBe(false);
      expect(wordsMatch('2005', '2006')).toBe(false);
      expect(wordsMatch('whitening', 'whitelist')).toBe(false);
    });

    it('measures token coverage and bigram similarity', () => {
      expect(tokenCoverage('Teeth whitening', 'Professional teeth whitening today')).toBe(1);
      expect(tokenCoverage('Teeth whitening', 'Whitening')).toBe(0.5);
      expect(tokenCoverage('', 'anything')).toBe(0);
      expect(bigramSimilarity('Root canal treatment', 'Root-canal treatment')).toBe(1);
      expect(bigramSimilarity('Dental implants', 'Dental implant')).toBeGreaterThan(0.9);
      expect(bigramSimilarity('Dental implants', 'Car repair')).toBeLessThan(0.3);
      expect(bigramSimilarity('', 'x')).toBe(0);
    });
  });

  describe('parseHtml', () => {
    it('should parse a page with relative preload links (REV-144)', () => {
      const html =
        '<html><head><link rel="preload" as="fetch" href="/_payload.json?x"></head><body><a href="tel:+48123456789">Call</a></body></html>';
      expect(() => service.parseHtml(html)).not.toThrow();
    });
  });

  describe('critical fields', () => {
    it('finds the phone as text and as a tel: link after normalization', () => {
      const html = page('<footer><a href="tel:+48225551234">+48 (22) 555-12-34</a></footer>');
      const report = service.compare(html, emptySource({ phones: ['22 555 12 34'] }));
      expect(checkOf(report, 'phone')).toMatchObject({ status: 'present', tier: 'critical' });
      expect(checkOf(report, 'phone', 'unsourced')).toBeUndefined();
    });

    it('flags a phone shown as text without a tel: link as altered', () => {
      const report = service.compare(
        page('<p>Call +48 22 555 12 34</p>'),
        emptySource({ phones: ['+48225551234'] }),
      );
      expect(checkOf(report, 'phone')).toMatchObject({
        status: 'altered',
        note: expect.stringContaining('tel:'),
      });
    });

    it('flags a different phone number as altered and unsourced', () => {
      const html = page('<a href="tel:+48229999999">+48 22 999 99 99</a>');
      const report = service.compare(html, emptySource({ phones: ['+48 22 555 12 34'] }));
      expect(checkOf(report, 'phone')).toMatchObject({
        status: 'altered',
        mvpValue: expect.stringContaining('999'),
      });
      expect(checkOf(report, 'phone', 'unsourced')).toBeDefined();
      expect(report.hasCriticalIssues).toBe(true);
    });

    it('reports a missing phone', () => {
      const report = service.compare(
        page('<p>Hello</p>'),
        emptySource({ phones: ['+48225551234'] }),
      );
      expect(checkOf(report, 'phone')?.status).toBe('missing');
      expect(report.hasCriticalIssues).toBe(true);
    });

    it('matches email case-insensitively and requires a mailto: link', () => {
      const html = page('<a href="mailto:INFO@Smile.pl">INFO@Smile.pl</a>');
      expect(
        checkOf(service.compare(html, emptySource({ emails: ['info@smile.pl'] })), 'email')?.status,
      ).toBe('present');

      const textOnly = service.compare(
        page('<p>info@smile.pl</p>'),
        emptySource({ emails: ['info@smile.pl'] }),
      );
      expect(checkOf(textOnly, 'email')).toMatchObject({
        status: 'altered',
        note: expect.stringContaining('mailto:'),
      });

      const different = service.compare(
        page('<a href="mailto:office@smile.pl">office@smile.pl</a>'),
        emptySource({ emails: ['info@smile.pl'] }),
      );
      expect(checkOf(different, 'email')).toMatchObject({
        status: 'altered',
        mvpValue: 'office@smile.pl',
      });
      expect(checkOf(different, 'email', 'unsourced')?.mvpValue).toBe('office@smile.pl');
    });

    it('does not glue text from neighbouring elements into a bogus email', () => {
      const html = page('<h1>Smile Dental</h1><a href="mailto:info@smile.pl">info@smile.pl</a>');
      const report = service.compare(html, emptySource({ emails: ['info@smile.pl'] }));
      expect(checkOf(report, 'email', 'unsourced')).toBeUndefined();
    });

    it('matches address variations (abbreviations, punctuation, order of street words)', () => {
      const source = emptySource({ address: 'ul. Marszałkowska 10, 00-001 Warszawa' });
      for (const shown of [
        'Marszalkowska 10, 00-001 Warszawa',
        'ulica Marszałkowska 10 00-001 Warszawa',
        'MARSZAŁKOWSKA 10 · WARSZAWA 00-001',
      ]) {
        const html = page(`<a href="https://www.google.com/maps/search/?q=x">${shown}</a>`);
        expect(checkOf(service.compare(html, source), 'address')?.status, shown).toBe('present');
      }
    });

    it('finds an address in plain text, and flags a different address as altered', () => {
      const source = emptySource({ address: 'Lenina 5, Minsk' });
      expect(
        checkOf(service.compare(page('<p>Visit us: Lenina 5, Minsk</p>'), source), 'address')
          ?.status,
      ).toBe('present');

      const report = service.compare(page('<address>Pushkina 12, Minsk</address>'), source);
      expect(checkOf(report, 'address')?.status).toBe('altered');
      expect(checkOf(report, 'address', 'unsourced')?.mvpValue).toBe('Pushkina 12, Minsk');
    });

    it('checks the business name', () => {
      const source = emptySource({ businessName: 'Zdrowy Uśmiech' });
      expect(
        checkOf(service.compare(page('<h1>ZDROWY USMIECH</h1>'), source), 'businessName')?.status,
      ).toBe('present');
      expect(checkOf(service.compare(page('<h1>Other</h1>'), source), 'businessName')?.status).toBe(
        'missing',
      );
    });
  });

  describe('important fields', () => {
    it('matches working hours by text or by their times', () => {
      const source = emptySource({ workingHours: 'Mon-Fri 9:00-18:00' });
      expect(
        checkOf(service.compare(page('<p>Mon-Fri 9:00-18:00</p>'), source), 'workingHours')?.status,
      ).toBe('present');
      expect(
        checkOf(service.compare(page('<p>Weekdays 09.00 – 18:00</p>'), source), 'workingHours')
          ?.status,
      ).toBe('present');

      const partial = service.compare(page('<p>Weekdays 09:00 – 17:00</p>'), source);
      expect(checkOf(partial, 'workingHours')).toMatchObject({
        status: 'altered',
        note: expect.stringContaining('18:00'),
      });
      expect(checkOf(service.compare(page('<p>Hi</p>'), source), 'workingHours')?.status).toBe(
        'missing',
      );
    });

    it('matches working hours without times by words', () => {
      const source = emptySource({ workingHours: 'Open every day' });
      expect(
        checkOf(
          service.compare(page('<p>We are open every single day</p>'), source),
          'workingHours',
        )?.status,
      ).toBe('present');
    });

    it('finds service titles by normalized or fuzzy match and lists the missing ones', () => {
      const html = page(
        '<h3>Teeth Whitening</h3><h3>Root-canal treatment</h3><p>Dental implant placement</p>',
      );
      const source = emptySource({
        services: ['teeth whitening', 'Root canal treatment', 'Dental implants', 'Orthodontics'],
      });
      const check = checkOf(service.compare(html, source), 'services');
      expect(check).toMatchObject({
        status: 'missing',
        mvpValue: '3/4',
        note: 'Missing: Orthodontics',
      });

      const all = service.compare(html, emptySource({ services: ['Teeth whitening'] }));
      expect(checkOf(all, 'services')?.status).toBe('present');
    });

    it('gives services partial credit in the score', () => {
      const html = page('<h3>Teeth whitening</h3>');
      const half = service.compare(
        html,
        emptySource({ services: ['Teeth whitening', 'Orthodontics'] }),
      );
      const none = service.compare(html, emptySource({ services: ['Veneers', 'Orthodontics'] }));
      expect(half.score).toBe(50);
      expect(none.score).toBe(0);
    });

    it('does not treat a different profile.php?id= profile as the same link', () => {
      const html = page('<a href="https://www.facebook.com/profile.php?id=999">fb</a>');
      const source = emptySource({
        socialLinks: [{ platform: 'facebook', url: 'https://www.facebook.com/profile.php?id=123' }],
      });
      expect(checkOf(service.compare(html, source), 'socialLinks')?.status).toBe('missing');
    });

    it('checks social links by profile URL', () => {
      const html = page('<a href="https://facebook.com/smile">fb</a>');
      const source = emptySource({
        socialLinks: [
          { platform: 'facebook', url: 'https://www.facebook.com/smile/' },
          { platform: 'instagram', url: 'https://instagram.com/smile' },
        ],
      });
      expect(checkOf(service.compare(html, source), 'socialLinks')).toMatchObject({
        status: 'missing',
        mvpValue: '1/2',
        note: 'Missing: instagram',
      });
    });
  });

  describe('informational fields', () => {
    it('checks logo, images, testimonials, rating and founding year', () => {
      const html = page(
        '<img src="https://smile.pl/logo.png"><img src="https://smile.pl/a.jpg">' +
          '<blockquote>Great service, highly recommend them to everyone!</blockquote>' +
          '<p>Rated 4,8 by our patients. Since 2005.</p>',
      );
      const report = service.compare(
        html,
        emptySource({
          logoUrl: 'https://smile.pl/logo.png',
          images: ['https://smile.pl/a.jpg', 'https://smile.pl/b.jpg'],
          testimonials: ['Great service, highly recommend them to everyone! Truly the best.'],
          rating: { value: 4.8, count: 120 },
          foundingYear: 2005,
        }),
      );
      expect(checkOf(report, 'logo')?.status).toBe('present');
      expect(checkOf(report, 'images')).toMatchObject({ status: 'present', mvpValue: '1/2' });
      expect(checkOf(report, 'testimonials')?.status).toBe('present');
      expect(checkOf(report, 'rating')?.status).toBe('present');
      expect(checkOf(report, 'foundingYear')?.status).toBe('present');
      expect(
        report.checks
          .filter((c) => c.tier === 'informational')
          .every((c) => c.status === 'present'),
      ).toBe(true);
    });

    it('reports informational gaps without raising a critical issue', () => {
      const report = service.compare(
        page('<p>Rated 14.85</p>'),
        emptySource({
          logoUrl: 'https://smile.pl/logo.png',
          rating: { value: 4.8 },
          foundingYear: 2005,
        }),
      );
      expect(checkOf(report, 'logo')?.status).toBe('missing');
      expect(checkOf(report, 'rating')?.status).toBe('missing');
      expect(checkOf(report, 'foundingYear')?.status).toBe('missing');
      expect(report.hasCriticalIssues).toBe(false);
    });
  });

  describe('unsourced contact data', () => {
    it('flags phones, emails and addresses that are not on the original site', () => {
      const html = page(
        '<a href="tel:+48111222333">+48 111 222 333</a><p>Write to hello@madeup.io</p><address>Fake Street 99</address>',
      );
      const report = service.compare(html, emptySource());
      const unsourced = report.checks.filter((c) => c.status === 'unsourced');
      expect(unsourced.map((c) => c.field).sort()).toEqual(['address', 'email', 'phone']);
      expect(unsourced.every((c) => c.tier === 'critical')).toBe(true);
      expect(report.hasCriticalIssues).toBe(true);
    });

    it('treats contact data found anywhere in the original site text as sourced', () => {
      const html = page(
        '<a href="https://maps.google.com/?q=x">Modlińska 330 B, kom. 602 34 24 00</a><p>Or write to biuro@car.pl</p>',
      );
      const report = service.compare(
        html,
        emptySource({
          sourceText: 'Warszawa ul. Modlińska 330 B kom. 602 34 24 00 \n Kontakt: biuro@car.pl',
        }),
      );
      expect(report.checks.filter((c) => c.status === 'unsourced')).toEqual([]);
    });

    it('finds a short local number shown as text', () => {
      const html = page('<a href="tel:8200175">8200-175</a>');
      expect(
        checkOf(service.compare(html, emptySource({ phones: ['8200-175'] })), 'phone')?.status,
      ).toBe('present');
    });

    it('reports each made-up phone once, however often it appears', () => {
      const html = page('<a href="tel:+48111222333">+48 111 222 333</a><p>+48 111-222-333</p>');
      expect(
        service.compare(html, emptySource()).checks.filter((c) => c.status === 'unsourced'),
      ).toHaveLength(1);
    });

    it('ignores years, date ranges and short numbers', () => {
      const html = page(
        '<p>© 2026 Smile. Since 1998. Open 2019 - 2024. Room 12-34. Price 1500</p>',
      );
      expect(
        service.compare(html, emptySource()).checks.some((c) => c.status === 'unsourced'),
      ).toBe(false);
    });
  });

  describe('scoring', () => {
    it('scores 100 and no issues when the source has no data at all', () => {
      const report = service.compare(page('<p>Hello</p>'), emptySource());
      expect(report.score).toBe(100);
      expect(report.hasCriticalIssues).toBe(false);
      expect(report.checks.every((c) => c.status === 'not_in_source')).toBe(true);
    });

    it('weights critical fields more than informational ones', () => {
      const html = page('<h1>Smile</h1>');
      const missingPhone = service.compare(
        html,
        emptySource({ businessName: 'Smile', phones: ['+48225551234'] }),
      );
      const missingYear = service.compare(
        html,
        emptySource({ businessName: 'Smile', foundingYear: 2005 }),
      );
      // phone (3) missing of 6 → 50; year (1) missing of 4 → 75
      expect(missingPhone.score).toBe(50);
      expect(missingYear.score).toBe(75);
    });

    it('gives altered fields half credit', () => {
      const report = service.compare(
        page('<p>+48 22 555 12 34</p>'),
        emptySource({ phones: ['+48225551234'] }),
      );
      expect(report.score).toBe(50);
    });

    it('leaves unset values out of the checks instead of saving them as undefined', () => {
      const report = service.compare(page('<p>hi</p>'), emptySource({ phones: ['+48225551234'] }));
      const phone = checkOf(report, 'phone')!;
      expect(Object.keys(phone).sort()).toEqual([
        'field',
        'judgedBy',
        'originalValue',
        'status',
        'tier',
      ]);
      expect(Object.keys(checkOf(report, 'rating')!).sort()).toEqual([
        'field',
        'judgedBy',
        'status',
        'tier',
      ]);
    });

    it('returns a report that passes the shared Zod schema, with long values clipped', () => {
      const longAddress = `Street ${'x'.repeat(600)} 1`;
      const report = service.compare(
        page('<p>hi</p>'),
        emptySource({ address: longAddress }),
        new Date('2026-09-26T10:00:00Z'),
      );
      expect(() => MvpCompletenessReportSchema.parse(report)).not.toThrow();
      expect(checkOf(report, 'address')?.originalValue?.length).toBeLessThanOrEqual(500);
      expect(report.checkedAt).toEqual(new Date('2026-09-26T10:00:00Z'));
    });
  });

  describe('buildSource', () => {
    it('collects contacts from the audit and the lead, deduplicated', () => {
      const source = service.buildSource(
        { businessName: ' Smile ', contactPhone: '022 555 12 34', contactEmail: 'INFO@smile.pl' },
        {
          extractedContacts: {
            phone: '+48 22 555 12 34',
            email: 'info@smile.pl',
            address: ' ul. Prosta 1 ',
            socialLinks: [
              { platform: 'facebook', url: 'https://facebook.com/s' },
              { platform: 'x', url: 'javascript:void(0)' },
            ],
          },
          extractedServices: ['Whitening', 'Implants'],
          extractedContent: {
            headings: [],
            paragraphs: [],
            navItems: [],
            serviceItems: [{ title: 'whitening' }, { title: 'Veneers' }],
            testimonials: [{ text: 'ok' }, { text: 'Lovely people' }],
            images: ['https://smile.pl/a.jpg', 'data:image/png;base64,xx'],
          },
          extractedBrandTokens: { logoUrl: '<svg></svg>' } as IAudit['extractedBrandTokens'],
        },
      );
      expect(source.businessName).toBe('Smile');
      expect(source.phones).toEqual(['+48 22 555 12 34', '022 555 12 34']);
      expect(source.emails).toEqual(['info@smile.pl']);
      expect(source.address).toBe('ul. Prosta 1');
      expect(source.services).toEqual(['whitening', 'Veneers', 'Implants']);
      expect(source.socialLinks).toHaveLength(1);
      expect(source.images).toEqual(['https://smile.pl/a.jpg']);
      expect(source.testimonials).toEqual(['Lovely people']);
      // A generated monogram SVG is not the business's own logo
      expect(source.logoUrl).toBeUndefined();
      expect(source.sourceText).toContain('ul. Prosta 1');
      expect(source.sourceText).toContain('Lovely people');
    });

    it('handles a lead without an audit', () => {
      const source = service.buildSource({ businessName: 'Solo' }, null);
      expect(source).toMatchObject({ businessName: 'Solo', phones: [], emails: [], services: [] });
    });
  });

  describe('check (the deploy step)', () => {
    const lead: Partial<ILead> = {
      _id: 'lead-1',
      businessName: 'Zdrowy Uśmiech',
      domain: 'usmiech.pl',
      niche: 'dental',
      city: 'Warszawa',
      contactEmail: 'kontakt@usmiech.pl',
      originalUrl: 'https://usmiech.pl',
    };
    const audit = {
      extractedBrandTokens: {
        primaryColor: '#123456',
        secondaryColor: '#eeeeee',
        accentColor: '#123456',
        fontFamilies: [],
        logoUrl: 'https://usmiech.pl/logo.png',
      },
      extractedContacts: {
        phone: '+48 22 555 12 34',
        email: 'kontakt@usmiech.pl',
        address: 'ul. Marszałkowska 10, 00-001 Warszawa',
        workingHours: 'Pn-Pt 9:00-18:00, Sob 10:00-14:00',
        socialLinks: [{ platform: 'facebook', url: 'https://www.facebook.com/usmiech/' }],
      },
      extractedContent: {
        language: 'pl',
        headings: [],
        paragraphs: [],
        navItems: [],
        serviceItems: [{ title: 'Wybielanie zębów' }, { title: 'Leczenie kanałowe' }],
        testimonials: [{ text: 'Wspaniała obsługa, polecam każdemu!', author: 'Anna' }],
        images: ['https://usmiech.pl/img/1.jpg'],
      },
    } as unknown as Partial<IAudit>;
    // A page as the model writes it (REV-136): contacts only as placeholders, filled by code
    const PAGE = `<!DOCTYPE html><html lang="pl"><head><meta charset="utf-8"><title>Zdrowy Uśmiech</title>
<style>:root{--rv-color-primary:#123456;--rv-color-accent:#123456;--rv-color-bg:#ffffff;--rv-color-surface:#f5f5f5;--rv-color-text:#111111;--rv-font-heading:Lora, serif;--rv-font-body:Lato, sans-serif}</style></head>
<body><header><img src="https://usmiech.pl/logo.png" alt="Zdrowy Uśmiech"></header>
<main><h1>Zdrowy Uśmiech</h1><section><h2>Usługi</h2><ul><li>Wybielanie zębów</li><li>Leczenie kanałowe</li></ul></section>
<section><blockquote>Wspaniała obsługa, polecam każdemu! — Anna</blockquote><img src="https://usmiech.pl/img/1.jpg" alt=""></section>
<section>{{booking}}</section></main>
<footer><p><a href="{{phone}}">{{phone}}</a> <a href="{{email}}">{{email}}</a></p><p>{{address}}</p><p>{{hours}}</p>
<p><a href="https://www.facebook.com/usmiech/">Facebook</a></p></footer></body></html>`;
    const THEME = {
      primary: '#123456',
      accent: '#123456',
      bg: '#ffffff',
      surface: '#f5f5f5',
      text: '#111111',
      fontHeading: 'Lora, serif',
      fontBody: 'Lato, sans-serif',
    };
    const finished = (l: Partial<ILead>, a: Partial<IAudit>) => {
      const { finish } = pageContext(l as ILead, a as IAudit);
      return finishMvpPage(PAGE, { ...finish, theme: THEME });
    };

    it('finds all key data in a finished model-designed page, with nothing flagged as made up (REV-141)', () => {
      const report = service.check(finished(lead, audit), lead, audit);

      expect(report.status).toBe('verified');
      expect(report.hasCriticalIssues).toBe(false);
      expect(report.checks.some((c) => c.status === 'unsourced')).toBe(false);
      for (const field of [
        'businessName',
        'phone',
        'email',
        'address',
        'workingHours',
        'services',
        'socialLinks',
      ]) {
        expect(checkOf(report, field)?.status, field).toBe('present');
      }
    });

    it('flags a page without the business contacts', () => {
      // Without verified contacts the brief offers no placeholders for them, so the page has none (REV-136)
      const bare = PAGE.replace(/<footer>[\s\S]*<\/footer>/, '<footer></footer>');
      const { finish } = pageContext(lead as ILead, audit as IAudit);
      const report = service.check(finishMvpPage(bare, { ...finish, theme: THEME }), lead, audit);
      expect(report.hasCriticalIssues).toBe(true);
      expect(checkOf(report, 'phone')?.status).toBe('missing');
      expect(checkOf(report, 'address')?.status).toBe('missing');
    });

    it('returns an unverified report instead of throwing when the comparison fails', () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      vi.spyOn(service, 'compare').mockImplementation(() => {
        throw new Error('boom');
      });
      const report = service.check('<html></html>', lead, audit);
      expect(report).toMatchObject({
        status: 'unverified',
        hasCriticalIssues: false,
        checks: [],
        error: 'boom',
      });
      expect(report.score).toBeUndefined();
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining('boom'));
    });
  });

  describe('LLM verdicts verified in code (REV-37)', () => {
    type Verdict = CompletenessJudgeOutput['fields'][number];
    const fakeJudge = (answer: Partial<CompletenessJudgeOutput> | Error, available = true) =>
      ({
        isAvailable: () => available,
        modelName: 'fake-model',
        judge: vi.fn(async () => {
          if (answer instanceof Error) throw answer;
          return { fields: [], unsourced: [], ...answer };
        }),
      }) as unknown as CompletenessJudge;

    const merge = (
      html: string,
      src: CompletenessSource,
      fields: Verdict[],
      unsourced: CompletenessJudgeOutput['unsourced'] = [],
    ) => {
      const mvp = service.parseHtml(html);
      const merged = service.mergeJudgement(
        service.evaluate(mvp, src),
        { fields, unsourced },
        mvp,
        src,
      );
      return service.buildReport(merged, new Date(), { method: 'llm', model: 'fake-model' });
    };

    it('accepts a service match that text matching misses when the quote is in the MVP', () => {
      const html = page('<h3>Endodoncja pod mikroskopem</h3><h3>Wybielanie</h3>');
      const src = emptySource({ services: ['Leczenie kanałowe pod mikroskopem', 'Wybielanie'] });
      expect(checkOf(service.compare(html, src), 'services')?.mvpValue).toBe('1/2');

      const report = merge(html, src, [
        {
          field: 'services',
          status: 'present',
          items: [
            {
              value: 'Leczenie kanałowe pod mikroskopem',
              found: true,
              mvpQuote: 'Endodoncja pod mikroskopem',
            },
            { value: 'wybielanie', found: true, mvpQuote: 'Wybielanie' },
          ],
        },
      ]);
      expect(checkOf(report, 'services')).toMatchObject({
        status: 'present',
        mvpValue: '2/2',
        judgedBy: 'llm',
      });
      expect(report.score).toBe(100);
    });

    it('does not count a service whose quote is not in the MVP', () => {
      const html = page('<h3>Wybielanie</h3>');
      const src = emptySource({ services: ['Implanty', 'Wybielanie'] });
      const report = merge(html, src, [
        {
          field: 'services',
          status: 'present',
          items: [{ value: 'Implanty', found: true, mvpQuote: 'Implantologia premium' }],
        },
      ]);
      expect(checkOf(report, 'services')).toMatchObject({
        status: 'missing',
        mvpValue: '1/2',
        note: 'Missing: Implanty',
      });
      expect(report.score).toBe(50);
    });

    it('accepts reworded working hours with a verified quote', () => {
      const html = page('<p>Open Monday to Friday, nine to six</p>');
      const src = emptySource({ workingHours: 'Mon-Fri 9:00-18:00' });
      expect(checkOf(service.compare(html, src), 'workingHours')?.status).toBe('missing');

      const report = merge(html, src, [
        {
          field: 'workingHours',
          status: 'present',
          mvpQuote: 'Monday to Friday, nine to six',
          reason: 'Same hours in words',
        },
      ]);
      expect(checkOf(report, 'workingHours')).toMatchObject({
        status: 'present',
        judgedBy: 'llm',
        mvpValue: 'Monday to Friday, nine to six',
        note: 'Same hours in words',
      });
    });

    it('falls back to code when the quote is invented', () => {
      const html = page('<p>Hello</p>');
      const report = merge(html, emptySource({ address: 'Lenina 5, Minsk' }), [
        { field: 'address', status: 'present', mvpQuote: 'Lenina 5, Minsk' },
      ]);
      expect(checkOf(report, 'address')).toMatchObject({
        status: 'missing',
        judgedBy: 'code',
        note: expect.stringContaining('quote is not in the MVP'),
      });
      expect(report.hasCriticalIssues).toBe(true);
    });

    it('rejects a phone judged present when the MVP shows a different number', () => {
      const html = page('<a href="tel:+48229999999">+48 22 999 99 99</a>');
      const report = merge(html, emptySource({ phones: ['+48 22 555 12 34'] }), [
        { field: 'phone', status: 'present', mvpQuote: '+48 22 999 99 99' },
      ]);
      expect(checkOf(report, 'phone')).toMatchObject({ status: 'altered', judgedBy: 'code' });
      expect(checkOf(report, 'phone', 'unsourced')).toBeDefined();
    });

    it('downgrades a matching phone without a tel: link to altered', () => {
      const html = page('<p>Call (22) 555-12-34</p>');
      const report = merge(html, emptySource({ phones: ['+48225551234'] }), [
        { field: 'phone', status: 'present', mvpQuote: '(22) 555-12-34' },
      ]);
      expect(checkOf(report, 'phone')).toMatchObject({
        status: 'altered',
        judgedBy: 'llm',
        note: expect.stringContaining('tel:'),
      });
    });

    it('accepts a matching, linked email and rejects a different one', () => {
      const src = emptySource({ emails: ['info@smile.pl'] });
      const linked = merge(page('<a href="mailto:info@smile.pl">Write: INFO@smile.pl</a>'), src, [
        { field: 'email', status: 'present', mvpQuote: 'Write: INFO@smile.pl' },
      ]);
      expect(checkOf(linked, 'email')).toMatchObject({ status: 'present', judgedBy: 'llm' });

      const other = merge(page('<a href="mailto:office@smile.pl">office@smile.pl</a>'), src, [
        { field: 'email', status: 'present', mvpQuote: 'office@smile.pl' },
      ]);
      expect(checkOf(other, 'email')).toMatchObject({ status: 'altered', judgedBy: 'code' });

      const unlinked = merge(page('<p>info@smile.pl</p>'), src, [
        { field: 'email', status: 'present', mvpQuote: 'info@smile.pl' },
      ]);
      expect(checkOf(unlinked, 'email')).toMatchObject({
        status: 'altered',
        note: expect.stringContaining('mailto:'),
      });
    });

    it('never lets "missing" override a match code has evidence for', () => {
      const html = page('<a href="tel:+48225551234">+48 22 555 12 34</a>');
      const report = merge(html, emptySource({ phones: ['+48225551234'] }), [
        { field: 'phone', status: 'missing' },
      ]);
      expect(checkOf(report, 'phone')).toMatchObject({
        status: 'present',
        judgedBy: 'code',
        note: expect.stringContaining('code found it'),
      });
    });

    it('records the LLM as the judge when it agrees a field is missing', () => {
      const report = merge(page('<p>Hi</p>'), emptySource({ foundingYear: 2005 }), [
        { field: 'foundingYear', status: 'missing', reason: 'No year shown' },
      ]);
      expect(checkOf(report, 'foundingYear')).toMatchObject({
        status: 'missing',
        judgedBy: 'llm',
        note: 'No year shown',
      });
    });

    it('keeps code verdicts for fields the LLM skipped, and not_in_source always from code', () => {
      const report = merge(page('<h1>Smile</h1>'), emptySource({ businessName: 'Smile' }), [
        { field: 'rating', status: 'present', mvpQuote: 'Smile' },
      ]);
      expect(checkOf(report, 'businessName')).toMatchObject({
        status: 'present',
        judgedBy: 'code',
        note: expect.stringContaining('No LLM verdict'),
      });
      expect(checkOf(report, 'rating')).toMatchObject({
        status: 'not_in_source',
        judgedBy: 'code',
      });
    });

    it('requires a social link to be quoted as one of the MVP links', () => {
      const src = emptySource({
        socialLinks: [{ platform: 'facebook', url: 'https://facebook.com/smile.dental' }],
      });
      const asText = merge(page('<p>Find us on facebook</p>'), src, [
        {
          field: 'socialLinks',
          status: 'present',
          items: [
            { value: 'https://facebook.com/smile.dental', found: true, mvpQuote: 'facebook' },
          ],
        },
      ]);
      expect(checkOf(asText, 'socialLinks')?.status).toBe('missing');

      const asLink = merge(page('<a href="https://fb.com/smile.dental">fb</a>'), src, [
        {
          field: 'socialLinks',
          status: 'present',
          items: [
            {
              value: 'https://facebook.com/smile.dental',
              found: true,
              mvpQuote: 'https://fb.com/smile.dental',
            },
          ],
        },
      ]);
      expect(checkOf(asLink, 'socialLinks')).toMatchObject({ status: 'present', judgedBy: 'llm' });
    });

    it('adds made-up contact data the LLM finds, only when quoted and not in the source', () => {
      const html = page(
        '<p>Hotline 800 123 456 789 or visit Fake Street 12. Old number 22 555 12 34.</p>',
      );
      const src = emptySource({
        phones: ['+48 22 555 12 34'],
        sourceText: 'Office: Real Street 1',
      });
      const report = merge(
        html,
        src,
        [],
        [
          { field: 'address', mvpQuote: 'Fake Street 12' },
          { field: 'phone', mvpQuote: '22 555 12 34' },
          { field: 'email', mvpQuote: 'ghost@nowhere.io' },
        ],
      );
      const unsourced = report.checks.filter((c) => c.status === 'unsourced');
      expect(unsourced).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            field: 'address',
            mvpValue: 'Fake Street 12',
            judgedBy: 'llm',
          }),
          expect.objectContaining({
            field: 'phone',
            mvpValue: '800 123 456 789',
            judgedBy: 'code',
          }),
        ]),
      );
      // The source's own number and a quote that isn't in the MVP are dropped
      expect(unsourced.some((c) => c.mvpValue === '22 555 12 34')).toBe(false);
      expect(unsourced.some((c) => c.mvpValue === 'ghost@nowhere.io')).toBe(false);
    });

    it('does not duplicate made-up data that code already found', () => {
      const html = page('<a href="tel:+48111222333">+48 111 222 333</a>');
      const report = merge(
        html,
        emptySource(),
        [],
        [{ field: 'phone', mvpQuote: '+48 111 222 333' }],
      );
      expect(report.checks.filter((c) => c.status === 'unsourced')).toHaveLength(1);
    });

    it('counts images and testimonials as present when any is reused, even if the LLM says altered', () => {
      const html = page('<img src="https://smile.pl/a.jpg">');
      const report = merge(
        html,
        emptySource({ images: ['https://smile.pl/a.jpg', 'https://smile.pl/b.jpg'] }),
        [
          {
            field: 'images',
            status: 'altered',
            mvpQuote: 'https://smile.pl/a.jpg',
            reason: 'One of two reused',
          },
        ],
      );
      expect(checkOf(report, 'images')).toMatchObject({ status: 'present', judgedBy: 'llm' });
    });

    it('computes the score in code from the verified statuses', () => {
      const html = page('<h1>Smile</h1><p>Open Mon-Fri</p>');
      const src = emptySource({ businessName: 'Smile', workingHours: 'Monday to Friday' });
      const report = merge(html, src, [
        { field: 'businessName', status: 'present', mvpQuote: 'Smile' },
        { field: 'workingHours', status: 'altered', mvpQuote: 'Open Mon-Fri' },
      ]);
      // name 3/3 + hours 2 * 0.5 = 4 of 5
      expect(report.score).toBe(80);
      expect(MvpCompletenessReportSchema.parse(report)).toBeDefined();
    });

    describe('assess', () => {
      const lead = { _id: 'lead-1', businessName: 'Smile', contactPhone: '+48 22 555 12 34' };
      const html = page('<h1>Smile</h1><a href="tel:+48225551234">+48 22 555 12 34</a>');

      it('uses the LLM verdicts and records the method and model', async () => {
        const judge = fakeJudge({
          fields: [
            { field: 'businessName', status: 'present', mvpQuote: 'Smile' },
            { field: 'phone', status: 'present', mvpQuote: '+48 22 555 12 34' },
          ],
        });
        const report = await new MvpCompletenessService({ judge }).assess(html, lead, null);
        expect(report).toMatchObject({
          status: 'verified',
          method: 'llm',
          model: 'fake-model',
          score: 100,
        });
        expect(
          report.checks
            .filter((c) => c.judgedBy === 'llm')
            .map((c) => c.field)
            .sort(),
        ).toEqual(['businessName', 'phone']);
        // Only the fields the source has are sent to the LLM
        expect(vi.mocked(judge.judge).mock.calls[0]![0].map((f) => f.field)).toEqual([
          'businessName',
          'phone',
        ]);
      });

      it('falls back to code when the LLM fails', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const report = await new MvpCompletenessService({
          judge: fakeJudge(new Error('LLM timed out after 90000 ms')),
        }).assess(html, lead, null);
        expect(report).toMatchObject({
          status: 'verified',
          method: 'deterministic',
          llmError: 'LLM timed out after 90000 ms',
          score: 100,
        });
        expect(report.model).toBeUndefined();
        expect(report.checks.every((c) => c.judgedBy === 'code')).toBe(true);
      });

      it('uses code only when no provider is configured or the LLM check is turned off', async () => {
        const unavailable = fakeJudge({}, false);
        const report = await new MvpCompletenessService({ judge: unavailable }).assess(
          html,
          lead,
          null,
        );
        expect(report).toMatchObject({ method: 'deterministic' });
        expect(report.llmError).toBeUndefined();
        expect(unavailable.judge).not.toHaveBeenCalled();

        expect(
          (await new MvpCompletenessService({ judge: null }).assess(html, lead, null)).method,
        ).toBe('deterministic');
      });

      it('is unverified, never thrown, when even the code comparison fails', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const svc = new MvpCompletenessService({ judge: fakeJudge({}) });
        vi.spyOn(svc, 'evaluate').mockImplementation(() => {
          throw new Error('boom');
        });
        await expect(svc.assess(html, lead, null)).resolves.toMatchObject({
          status: 'unverified',
          error: 'boom',
        });
      });
    });
  });
});
