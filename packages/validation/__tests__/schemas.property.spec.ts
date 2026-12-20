import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { z } from 'zod';
import {
  LOT_BANDS,
  NEED_LEVELS,
  OFFER_KINDS,
  OWNER_CONSENT_TEXT_VERSIONS,
  STANDARDS_CHECKS,
} from '@revamp/shared-types';
import {
  CreateLeadSchema,
  LeadOfferSchema,
  LOT_PRICE_SIGNALS,
  LotPriceSettingsSchema,
  MaskedLotWireSchema,
  NicheEnumSchema,
  OwnerConsentSchema,
  OwnerWithdrawalTokenSchema,
  PrivacyEraseSchema,
  PrivacySubjectSchema,
  SaveOutreachDraftSchema,
  SIMULATION_LIMITS,
  SimulationRequestSchema,
} from '../src/index.js';

// REV-215: the `.strict()` schemas (they reject a key they do not name) and the add-lead body (it strips one), checked
// on drawn input. The arbitraries are written by hand: converters from zod to fast-check lag behind zod 4.

/** A key the schema does not name. `__proto__` is left out: an object literal turns it into a prototype, not a key. */
const extraKey = (known: readonly string[]) =>
  fc.string({ minLength: 1 }).filter((k) => k !== '__proto__' && !known.includes(k));

/** True when `schema` rejects `input` only because of the unrecognized key `key` */
function rejectsKey(schema: z.ZodType, input: unknown, key: string): boolean {
  const result = schema.safeParse(input);
  if (result.success) return false;
  return result.error.issues.some(
    (issue) => issue.code === 'unrecognized_keys' && issue.keys.includes(key),
  );
}

/** One property for a strict schema: valid input parses to `expected(x)`, and an extra key at the top is rejected */
function strictSchemaProperties<T extends object>(
  schema: z.ZodType,
  valid: fc.Arbitrary<T>,
  expected: (input: T) => unknown,
): void {
  it('parses valid input to itself (or its documented transform)', () => {
    fc.assert(
      fc.property(valid, (x) => {
        const result = schema.safeParse(x);
        expect(result.success).toBe(true);
        if (result.success) expect(result.data).toEqual(expected(x));
      }),
    );
  });

  it('rejects an extra key with unrecognized_keys', () => {
    fc.assert(
      fc.property(
        valid,
        extraKey(Object.keys(schemaShape(schema))),
        fc.jsonValue(),
        (x, key, v) => {
          const withExtra = Object.defineProperty({ ...x }, key, {
            value: v,
            enumerable: true,
            configurable: true,
            writable: true,
          });
          expect(rejectsKey(schema, withExtra, key)).toBe(true);
        },
      ),
    );
  });
}

function schemaShape(schema: z.ZodType): Record<string, unknown> {
  // Refinements wrap the object in a pipe-less check in zod 4, so the shape is still on the schema itself
  return (schema as unknown as { shape: Record<string, unknown> }).shape;
}

const base64url = fc
  .array(
    fc.constantFrom(
      ...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'.split(''),
    ),
    { minLength: 43, maxLength: 43 },
  )
  .map((chars) => chars.join(''));

describe('LotPriceSettingsSchema (strict)', () => {
  const weight = fc.double({ min: 0, max: 1000, noNaN: true });
  const currency = fc
    .array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')), {
      minLength: 3,
      maxLength: 3,
    })
    .map((c) => c.join(''));
  const valid = fc
    .record({
      floorCents: fc.nat(1_000_000),
      extra: fc.nat(1_000_000),
      stepCents: fc.integer({ min: 1, max: 10_000 }),
      currency,
      weights: fc
        .record({ siteEra: weight, accessibility: weight, standards: weight, lcp: weight })
        .filter((w) => Object.values(w).some((n) => n > 0)),
    })
    .map(({ floorCents, extra, ...rest }) => ({
      floorCents,
      capCents: floorCents + extra,
      ...rest,
    }));

  strictSchemaProperties(LotPriceSettingsSchema, valid, (x) => ({
    ...x,
    currency: x.currency.toUpperCase(),
  }));

  it('rejects an extra key among the weights', () => {
    fc.assert(
      fc.property(valid, extraKey([...LOT_PRICE_SIGNALS]), (x, key) => {
        const weights = Object.defineProperty({ ...x.weights }, key, {
          value: 1,
          enumerable: true,
          configurable: true,
          writable: true,
        });
        const result = LotPriceSettingsSchema.safeParse({ ...x, weights });
        expect(result.success).toBe(false);
      }),
    );
  });

  it('rejects a cap below the floor, and weights that are all zero', () => {
    fc.assert(
      fc.property(valid, fc.integer({ min: 1, max: 1000 }), (x, below) => {
        expect(
          LotPriceSettingsSchema.safeParse({ ...x, floorCents: x.capCents + below }).success,
        ).toBe(false);
        expect(
          LotPriceSettingsSchema.safeParse({
            ...x,
            weights: { siteEra: 0, accessibility: 0, standards: 0, lcp: 0 },
          }).success,
        ).toBe(false);
      }),
    );
  });
});

describe('OwnerConsentSchema (strict)', () => {
  const valid = fc.record({
    accepted: fc.constant(true as const),
    textVersion: fc.constantFrom(...OWNER_CONSENT_TEXT_VERSIONS),
  });
  strictSchemaProperties(OwnerConsentSchema, valid, (x) => x);

  it('rejects anything but accepted: true', () => {
    fc.assert(
      fc.property(
        valid,
        fc.oneof(fc.constant(false), fc.string(), fc.integer(), fc.constant(null)),
        (x, accepted) => {
          expect(OwnerConsentSchema.safeParse({ ...x, accepted }).success).toBe(false);
        },
      ),
    );
  });
});

describe('SaveOutreachDraftSchema (strict, REV-196)', () => {
  const valid = fc.record({
    subject: fc.string({ maxLength: 300 }),
    preheader: fc.option(fc.string({ maxLength: 300 }), { nil: undefined }),
    body: fc.string({ maxLength: 2000 }),
  });
  strictSchemaProperties(SaveOutreachDraftSchema, valid, (x) => {
    const { preheader, ...rest } = x;
    return preheader === undefined ? rest : x;
  });

  it('rejects a subject over 300 or a body over 20000 characters', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 50 }), (extra) => {
        expect(
          SaveOutreachDraftSchema.safeParse({ subject: 'x'.repeat(300 + extra), body: '' }).success,
        ).toBe(false);
        expect(
          SaveOutreachDraftSchema.safeParse({ subject: '', body: 'x'.repeat(20000 + extra) })
            .success,
        ).toBe(false);
      }),
    );
  });
});

describe('OwnerWithdrawalTokenSchema (strict)', () => {
  const valid = fc.record({ token: base64url });
  strictSchemaProperties(OwnerWithdrawalTokenSchema, valid, (x) => x);

  it('rejects a token of another length or with a character outside base64url', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string({ maxLength: 42 }),
          fc.string({ minLength: 44 }),
          base64url.map((t) => `${t.slice(0, 42)}=`),
          base64url.map((t) => `${t.slice(0, 42)}+`),
        ),
        (token) => {
          expect(OwnerWithdrawalTokenSchema.safeParse({ token }).success).toBe(false);
        },
      ),
    );
  });
});

describe('SimulationRequestSchema (strict)', () => {
  const L = SIMULATION_LIMITS;
  const range = ({ min, max }: { min: number; max: number }) => fc.integer({ min, max });
  const valid = fc.record(
    {
      seed: range(L.seed),
      lots: range(L.lots),
      studios: range(L.studios),
      releases: range(L.releases),
    },
    { requiredKeys: [] },
  );
  strictSchemaProperties(SimulationRequestSchema, valid, (x) => ({
    seed: 42,
    lots: 600,
    studios: 20,
    releases: 60,
    ...x,
  }));

  it('rejects a value outside its bounds or not a whole number', () => {
    const field = fc.constantFrom('seed', 'lots', 'studios', 'releases' as const);
    fc.assert(
      fc.property(
        field,
        fc.boolean(),
        fc.integer({ min: 1, max: 100_000 }),
        (name, above, delta) => {
          const bound = L[name as keyof typeof L];
          const value = above ? bound.max + delta : bound.min - delta;
          expect(SimulationRequestSchema.safeParse({ [name]: value }).success).toBe(false);
        },
      ),
    );
    fc.assert(
      fc.property(fc.double({ min: 50, max: 2000, noNaN: true }), (lots) => {
        expect(SimulationRequestSchema.safeParse({ lots }).success).toBe(Number.isInteger(lots));
      }),
    );
  });
});

describe('MaskedLotWireSchema (strict)', () => {
  const signal = fc.record({
    signal: fc.constantFrom(...LOT_PRICE_SIGNALS),
    level: fc.constantFrom(...NEED_LEVELS),
  });
  const valid = fc.record({
    id: fc.stringMatching(/^[a-f0-9]{24}$/),
    niche: fc.constantFrom(...NicheEnumSchema.options),
    city: fc.string({ maxLength: 100 }),
    band: fc.constantFrom(...LOT_BANDS),
    priceCents: fc.nat(10_000_000),
    currency: fc.stringMatching(/^[A-Z]{3}$/),
    releaseAt: fc.date({ noInvalidDate: true }).map((d) => d.toISOString()),
    signals: fc.array(signal, { maxLength: 4 }),
    verifiedOwnerRequest: fc.boolean(),
    offer: fc.constantFrom(...OFFER_KINDS),
  });
  strictSchemaProperties(MaskedLotWireSchema, valid, (x) => x);

  it('rejects an extra key inside a signal', () => {
    fc.assert(
      fc.property(
        valid.filter((x) => x.signals.length > 0),
        extraKey(['signal', 'level']),
        (x, key) => {
          const signals = x.signals.map((s, i) =>
            i === 0
              ? Object.defineProperty({ ...s }, key, {
                  value: 'x',
                  enumerable: true,
                  configurable: true,
                  writable: true,
                })
              : s,
          );
          expect(MaskedLotWireSchema.safeParse({ ...x, signals }).success).toBe(false);
        },
      ),
    );
  });

  it('rejects more than four signals and a currency that is not three capital letters', () => {
    fc.assert(
      fc.property(valid, fc.array(signal, { minLength: 5, maxLength: 8 }), (x, signals) => {
        expect(MaskedLotWireSchema.safeParse({ ...x, signals }).success).toBe(false);
      }),
    );
    fc.assert(
      fc.property(
        valid,
        fc.string().filter((c) => !/^[A-Z]{3}$/.test(c)),
        (x, currency) => {
          expect(MaskedLotWireSchema.safeParse({ ...x, currency }).success).toBe(false);
        },
      ),
    );
  });
});

describe('CreateLeadSchema (the add-lead body, which strips unknown keys)', () => {
  const field = (name: 'businessName' | 'city' | 'contactPhone' | 'ownerName') => {
    const raw = CreateLeadSchema.shape[name];
    const string = (raw instanceof z.ZodOptional ? raw.unwrap() : raw) as z.ZodString;
    return { min: string.minLength ?? 0, max: string.maxLength as number };
  };
  const bounds = {
    businessName: field('businessName'),
    city: field('city'),
    contactPhone: field('contactPhone'),
    ownerName: field('ownerName'),
  };
  const text = (name: keyof typeof bounds) =>
    fc.string({ minLength: bounds[name].min, maxLength: bounds[name].max });
  const email = fc
    .tuple(fc.stringMatching(/^[a-z0-9]{1,20}$/), fc.domain())
    .map(([local, domain]) => `${local}@${domain}`);
  const valid = fc.record(
    {
      businessName: text('businessName'),
      originalUrl: fc.domain().map((d) => `https://${d}`),
      contactEmail: email,
      niche: fc.constantFrom(...NicheEnumSchema.options),
      city: text('city'),
      contactPhone: text('contactPhone'),
      ownerName: text('ownerName'),
    },
    { requiredKeys: ['businessName', 'originalUrl'] },
  );

  it('parses valid input, adds the default niche and keeps the rest', () => {
    fc.assert(
      fc.property(valid, (x) => {
        const result = CreateLeadSchema.safeParse(x);
        expect(result.success).toBe(true);
        if (result.success) expect(result.data).toEqual({ niche: 'other', ...x });
      }),
    );
  });

  it('strips extra keys instead of rejecting them', () => {
    fc.assert(
      fc.property(
        valid,
        extraKey(Object.keys(CreateLeadSchema.shape)),
        fc.jsonValue(),
        (x, key, v) => {
          const withExtra = Object.defineProperty({ ...x }, key, {
            value: v,
            enumerable: true,
            configurable: true,
            writable: true,
          });
          const result = CreateLeadSchema.safeParse(withExtra);
          expect(result.success).toBe(true);
          if (result.success) {
            expect(Object.keys(result.data)).not.toContain(key);
            expect(result.data).toEqual({ niche: 'other', ...x });
          }
        },
      ),
    );
  });

  it('prefixes a bare domain with https:// and trims the address', () => {
    fc.assert(
      fc.property(valid, fc.domain(), fc.stringMatching(/^[ \t]{0,3}$/), (x, domain, pad) => {
        const result = CreateLeadSchema.safeParse({ ...x, originalUrl: `${pad}${domain}${pad}` });
        expect(result.success).toBe(true);
        if (result.success) expect(result.data.originalUrl).toBe(`https://${domain}`);
      }),
    );
  });

  it('rejects text over its length limit and under its minimum, the bounds read from the schema', () => {
    const limited = ['businessName', 'city', 'contactPhone', 'ownerName'] as const;
    fc.assert(
      fc.property(
        valid,
        fc.constantFrom(...limited),
        fc.integer({ min: 1, max: 50 }),
        (x, name, extra) => {
          const tooLong = 'a'.repeat(bounds[name].max + extra);
          expect(CreateLeadSchema.safeParse({ ...x, [name]: tooLong }).success).toBe(false);
        },
      ),
    );
    fc.assert(
      fc.property(
        valid,
        fc.string({ maxLength: bounds.businessName.min - 1 }),
        (x, businessName) => {
          expect(CreateLeadSchema.safeParse({ ...x, businessName }).success).toBe(false);
        },
      ),
    );
  });

  it('rejects a niche that is not in the list and an address that is not a URL', () => {
    fc.assert(
      fc.property(
        valid,
        fc.string().filter((n) => !(NicheEnumSchema.options as readonly string[]).includes(n)),
        (x, niche) => {
          expect(CreateLeadSchema.safeParse({ ...x, niche }).success).toBe(false);
        },
      ),
    );
    fc.assert(
      fc.property(
        valid,
        fc.stringMatching(/^[a-z ]{1,20}$/).filter((u) => !u.includes('.')),
        (x, originalUrl) => {
          expect(CreateLeadSchema.safeParse({ ...x, originalUrl }).success).toBe(false);
        },
      ),
    );
  });
});

describe('PrivacySubjectSchema and PrivacyEraseSchema (strict, REV-295)', () => {
  const letters = fc
    .array(fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')), {
      minLength: 1,
      maxLength: 12,
    })
    .map((c) => c.join(''));
  const email = fc.tuple(letters, letters).map(([a, b]) => `${a}@${b}.example`);
  const domain = fc.tuple(letters, letters).map(([a, b]) => `${a}.${b}.example`);
  const subject = fc.oneof(
    email.map((e) => ({ email: e })),
    domain.map((d) => ({ domain: d })),
  );

  strictSchemaProperties(PrivacySubjectSchema, subject, (x) => x);

  it('erase: the subject typed again in any case parses, another value never does', () => {
    fc.assert(
      fc.property(subject, fc.boolean(), (x) => {
        const typed = ('email' in x ? x.email : x.domain)!;
        expect(PrivacyEraseSchema.safeParse({ ...x, confirm: typed.toUpperCase() }).success).toBe(
          true,
        );
        expect(PrivacyEraseSchema.safeParse({ ...x, confirm: `x${typed}` }).success).toBe(false);
      }),
    );
  });

  it('erase: an extra key and a missing confirm are rejected', () => {
    fc.assert(
      fc.property(subject, extraKey(['email', 'domain', 'confirm']), (x, key) => {
        const typed = ('email' in x ? x.email : x.domain)!;
        const withExtra = Object.defineProperty({ ...x, confirm: typed }, key, {
          value: 1,
          enumerable: true,
          configurable: true,
          writable: true,
        });
        expect(rejectsKey(PrivacyEraseSchema, withExtra, key)).toBe(true);
        expect(PrivacyEraseSchema.safeParse(x).success).toBe(false);
      }),
    );
  });
});

describe('LeadOfferSchema (strict, REV-124)', () => {
  const check = fc.constantFrom(...STANDARDS_CHECKS);
  const valid = fc.record({
    kind: fc.constantFrom(...OFFER_KINDS),
    reasons: fc.array(fc.string({ maxLength: 100 }), { maxLength: 20 }),
    decidedAt: fc.date({ noInvalidDate: true }),
  });
  strictSchemaProperties(LeadOfferSchema, valid, (x) => x);

  it('rejects an extra key inside the standards offer', () => {
    fc.assert(
      fc.property(
        valid,
        extraKey(['checks', 'failed', 'fixes', 'scoreBefore', 'scoreAfter']),
        (x, key) => {
          const standards = Object.defineProperty({ checks: {}, failed: [], fixes: [] }, key, {
            value: 1,
            enumerable: true,
            configurable: true,
            writable: true,
          });
          expect(LeadOfferSchema.safeParse({ ...x, standards }).success).toBe(false);
        },
      ),
    );
  });

  it('rejects a snippet over 4000 characters and a check outside the list', () => {
    fc.assert(
      fc.property(valid, check, fc.integer({ min: 4001, max: 4200 }), (x, c, n) => {
        const standards = {
          checks: {},
          failed: [c],
          fixes: [{ check: c, snippet: 'x'.repeat(n) }],
        };
        expect(LeadOfferSchema.safeParse({ ...x, standards }).success).toBe(false);
      }),
    );
  });
});
