import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AdminScansQuerySchema,
  CreateLeadSchema,
  CreateScanSchema,
  GenerateMvpSchema,
  GetLeadsQuerySchema,
  LotListingQuerySchema,
  MvpTrackEventSchema,
  QuickAddLeadSchema,
  SiteEraSchema,
  TriggerAuditSchema,
  UpdateMvpTokensSchema,
  optionalQueryParam,
} from '../src/index';

// REV-262: pins what the public schemas accept, reject and parse to, so the zod 3 -> 4 upgrade changes nothing a caller sees.
const ok = (schema: z.ZodTypeAny, input: unknown): unknown => {
  const r = schema.safeParse(input);
  expect(r.success, JSON.stringify(input)).toBe(true);
  return r.success ? r.data : undefined;
};
const bad = (schema: z.ZodTypeAny, input: unknown): z.ZodIssue[] => {
  const r = schema.safeParse(input);
  expect(r.success, JSON.stringify(input)).toBe(false);
  return r.success ? [] : r.error.issues;
};

describe('zod upgrade parity (REV-262)', () => {
  describe('optionalQueryParam', () => {
    const schema = z.object({ n: optionalQueryParam(z.coerce.number().int().min(1)) });
    it('treats a missing key, an empty string and a value', () => {
      expect(ok(schema, {})).toEqual({});
      expect(ok(schema, { n: '' })).toEqual({});
      expect(ok(schema, { n: '3' })).toEqual({ n: 3 });
      bad(schema, { n: '0' });
      bad(schema, { n: 'abc' });
    });
    it('GetLeadsQuerySchema keeps missing, empty and valid values', () => {
      expect(ok(GetLeadsQuerySchema, {})).toEqual({});
      expect(ok(GetLeadsQuerySchema, { page: '', status: '' })).toEqual({});
      expect(
        ok(GetLeadsQuerySchema, { page: '2', limit: '50', status: 'QUEUED', search: 'x' }),
      ).toMatchObject({
        page: 2,
        limit: 50,
        status: 'QUEUED',
        search: 'x',
      });
      bad(GetLeadsQuerySchema, { limit: '101' });
    });
    it('LotListingQuerySchema defaults page and limit through transform', () => {
      expect(ok(LotListingQuerySchema, {})).toEqual({ page: 1, limit: 20 });
      expect(ok(LotListingQuerySchema, { page: '', limit: '' })).toEqual({ page: 1, limit: 20 });
      expect(ok(LotListingQuerySchema, { page: '4', limit: '50', niche: 'dental' })).toMatchObject({
        page: 4,
        limit: 50,
      });
      bad(LotListingQuerySchema, { limit: '51' });
      bad(LotListingQuerySchema, { niche: 'not-a-niche' });
    });
  });

  describe('CreateLeadSchema', () => {
    const base = { businessName: 'Acme Co', originalUrl: 'https://acme.test' };
    it('prefixes a scheme, trims and defaults', () => {
      expect(ok(CreateLeadSchema, base)).toEqual({ ...base, niche: 'other' });
      expect(ok(CreateLeadSchema, { ...base, originalUrl: ' acme.test/a ' })).toMatchObject({
        originalUrl: 'https://acme.test/a',
      });
      expect(ok(CreateLeadSchema, { ...base, originalUrl: 'http://sub.acme.test' })).toMatchObject({
        originalUrl: 'http://sub.acme.test',
      });
    });
    it('rejects missing, empty or schemeless non-domain urls', () => {
      bad(CreateLeadSchema, { businessName: 'Acme Co' });
      bad(CreateLeadSchema, { ...base, originalUrl: '' });
      bad(CreateLeadSchema, { ...base, originalUrl: 'nodots' });
      bad(CreateLeadSchema, { ...base, originalUrl: 5 });
    });
    it('contactEmail: missing and blank are left out, valid kept, invalid rejected', () => {
      expect(
        (ok(CreateLeadSchema, base) as { contactEmail?: string }).contactEmail,
      ).toBeUndefined();
      expect(
        (ok(CreateLeadSchema, { ...base, contactEmail: '' }) as { contactEmail?: string })
          .contactEmail,
      ).toBeUndefined();
      expect(
        (ok(CreateLeadSchema, { ...base, contactEmail: '   ' }) as { contactEmail?: string })
          .contactEmail,
      ).toBeUndefined();
      expect(ok(CreateLeadSchema, { ...base, contactEmail: 'a+b@sub.example.com' })).toMatchObject({
        contactEmail: 'a+b@sub.example.com',
      });
      bad(CreateLeadSchema, { ...base, contactEmail: 'nope' });
      bad(CreateLeadSchema, { ...base, contactEmail: 'a@b' });
      bad(CreateLeadSchema, { ...base, contactEmail: 'a b@example.com' });
    });
    it('enforces bounds', () => {
      bad(CreateLeadSchema, { ...base, businessName: 'A' });
      expect(ok(CreateLeadSchema, { ...base, businessName: 'AB' })).toBeTruthy();
      expect(ok(CreateLeadSchema, { ...base, businessName: 'a'.repeat(100) })).toBeTruthy();
      bad(CreateLeadSchema, { ...base, businessName: 'a'.repeat(101) });
      bad(CreateLeadSchema, { ...base, niche: 'unknown' });
    });
  });

  describe('QuickAddLeadSchema', () => {
    it('keeps custom messages and the empty-email literal', () => {
      expect(ok(QuickAddLeadSchema, { url: 'acme.test' })).toEqual({
        url: 'https://acme.test',
        niche: 'other',
      });
      expect(ok(QuickAddLeadSchema, { url: 'https://acme.test', contactEmail: '' })).toMatchObject({
        contactEmail: '',
      });
      expect(
        ok(QuickAddLeadSchema, { url: 'https://acme.test', contactEmail: 'a@b.co' }),
      ).toMatchObject({ contactEmail: 'a@b.co' });
      expect(bad(QuickAddLeadSchema, { url: 'nodots' })[0]?.message).toBe(
        'Enter a valid website URL (e.g. https://example.com)',
      );
      expect(
        bad(QuickAddLeadSchema, { url: 'https://acme.test', contactEmail: 'x' }).map(
          (i) => i.message,
        ),
      ).toContain('Invalid email address');
    });
  });

  describe('defaults and coercion', () => {
    it('TriggerAuditSchema defaults force', () => {
      expect(ok(TriggerAuditSchema, { leadId: 'l1' })).toEqual({ leadId: 'l1', force: false });
      expect(ok(TriggerAuditSchema, { leadId: 'l1', force: true })).toEqual({
        leadId: 'l1',
        force: true,
      });
      bad(TriggerAuditSchema, { leadId: '' });
      bad(TriggerAuditSchema, { leadId: 'l1', force: 'yes' });
    });
    it('AdminScansQuerySchema coerces and defaults', () => {
      expect(ok(AdminScansQuerySchema, {})).toEqual({ page: 1, limit: 20 });
      expect(ok(AdminScansQuerySchema, { page: '2', limit: '100' })).toEqual({
        page: 2,
        limit: 100,
      });
      bad(AdminScansQuerySchema, { limit: '101' });
      bad(AdminScansQuerySchema, { page: '0' });
    });
  });

  describe('.strict() schemas', () => {
    it('CreateScanSchema rejects an extra key and trims', () => {
      expect(ok(CreateScanSchema, { niche: 'dental', city: '  Minsk ' })).toEqual({
        niche: 'dental',
        city: 'Minsk',
      });
      bad(CreateScanSchema, { niche: 'dental', city: 'Minsk', extra: 1 });
      bad(CreateScanSchema, { niche: 'dental', city: '   ' });
      bad(CreateScanSchema, { niche: 'dental', city: '​' });
    });
    it('SiteEraSchema rejects an extra key', () => {
      const era = { dated: true, score: 3, signs: [] };
      expect(ok(SiteEraSchema, era)).toEqual(era);
      bad(SiteEraSchema, { ...era, extra: 1 });
      bad(SiteEraSchema, { ...era, score: -1 });
    });
  });

  describe('z.record metadata (MvpTrackEventSchema)', () => {
    const base = { leadId: 'l1', eventType: 'open' };
    it('accepts missing and object, rejects array and primitive', () => {
      expect(ok(MvpTrackEventSchema, base)).toEqual(base);
      expect(ok(MvpTrackEventSchema, { ...base, metadata: { a: 1, b: { c: [1] } } })).toMatchObject(
        { metadata: { a: 1, b: { c: [1] } } },
      );
      bad(MvpTrackEventSchema, { ...base, metadata: [1] });
      bad(MvpTrackEventSchema, { ...base, metadata: 'x' });
    });
    it('keeps the refine message and bounds', () => {
      expect(bad(MvpTrackEventSchema, { eventType: 'open' }).map((i) => i.message)).toContain(
        'One of token, trackingToken, mvpProjectId, or leadId must be provided',
      );
      bad(MvpTrackEventSchema, { ...base, scrollDepthPercent: 101 });
      bad(MvpTrackEventSchema, { ...base, dwellTimeSeconds: -1 });
      bad(MvpTrackEventSchema, { ...base, eventType: 'nope' });
    });
  });

  describe('superRefine schemas', () => {
    it('GenerateMvpSchema checks the model against the provider', () => {
      expect(ok(GenerateMvpSchema, { auditId: 'a1' })).toEqual({
        auditId: 'a1',
        forceRegenerate: false,
      });
      const issues = bad(GenerateMvpSchema, { auditId: 'a1', model: 'x' });
      expect(issues[0]).toMatchObject({
        code: 'custom',
        path: ['model'],
        message: 'A model needs a provider',
      });
      bad(GenerateMvpSchema, { auditId: 'a1', provider: 'nope' });
    });
    it('UpdateMvpTokensSchema keeps its custom messages', () => {
      const colors = {
        primary: '#112233',
        accent: '#445566',
        bg: '#ffffff',
        surface: '#ffffff',
        text: '#ffffff',
      };
      const issues = bad(UpdateMvpTokensSchema, { colors });
      expect(issues[0]).toMatchObject({ code: 'custom', path: ['colors', 'text'] });
      expect(issues[0]?.message).toMatch(/^The text color must have a contrast of at least/);
      expect(bad(UpdateMvpTokensSchema, {})[0]?.message).toBe('Give colors, fonts or both');
      expect(ok(UpdateMvpTokensSchema, { colors: null })).toEqual({ colors: null });
      bad(UpdateMvpTokensSchema, { colors: { ...colors, text: '#000000', extra: 1 } });
    });
  });

  describe('string formats', () => {
    const email = z.string().email();
    const url = z.string().url();
    const dt = z.string().datetime();
    it('email', () => {
      for (const v of ['a@b.co', 'a+tag@sub.example.com', 'a.b@example.org'])
        expect(email.safeParse(v).success, v).toBe(true);
      for (const v of ['', 'a@b', 'a b@c.co', '@c.co', 'a@@c.co', 'plain'])
        expect(email.safeParse(v).success, v).toBe(false);
    });
    it('url', () => {
      for (const v of ['https://a.co', 'http://sub.a.co/path?q=1', 'https://xn--e1afmkfd.xn--p1ai'])
        expect(url.safeParse(v).success, v).toBe(true);
      for (const v of ['', 'a.co', 'nodots', '//a.co'])
        expect(url.safeParse(v).success, v).toBe(false);
    });
    it('datetime', () => {
      expect(dt.safeParse('2026-01-02T03:04:05Z').success).toBe(true);
      expect(dt.safeParse('2026-01-02T03:04:05.123Z').success).toBe(true);
      expect(dt.safeParse('2026-01-02T03:04:05+02:00').success).toBe(false);
      expect(dt.safeParse('2026-01-02').success).toBe(false);
      expect(dt.safeParse('not a date').success).toBe(false);
    });
    it('datetime with offset', () => {
      expect(
        z.string().datetime({ offset: true }).safeParse('2026-01-02T03:04:05+02:00').success,
      ).toBe(true);
    });
  });
});
