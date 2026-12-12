import { describe, expect, it } from 'vitest';
import {
  CreateInterestSchema,
  InterestDemandQuerySchema,
  InterestIdParamsSchema,
  normalizeCityKey,
} from '../src/index';

describe('normalizeCityKey', () => {
  it('trims, collapses spaces and lowercases', () => {
    expect(normalizeCityKey(' Vilnius ')).toBe('vilnius');
    expect(normalizeCityKey('VILNIUS')).toBe('vilnius');
    expect(normalizeCityKey('NEW  YORK')).toBe('new york');
  });
  it('keeps diacritics', () => {
    const u = 'u' + String.fromCharCode(0x304);
    expect(normalizeCityKey('Ka' + u + 'nas')).toBe('ka' + String.fromCharCode(0x16b) + 'nas');
    expect(normalizeCityKey('Kaunas')).not.toBe(
      normalizeCityKey('Ka' + String.fromCharCode(0x16b) + 'nas'),
    );
  });
  it('gives composed and decomposed spellings the same key', () => {
    const composed = 'Ka' + String.fromCharCode(0x16b) + 'nas';
    const decomposed = 'Ka' + 'u' + String.fromCharCode(0x304) + 'nas';
    expect(composed).not.toBe(decomposed);
    expect(normalizeCityKey(decomposed)).toBe(normalizeCityKey(composed));
  });
});

describe('normalizeCityKey invisible characters', () => {
  it.each([[0x200b], [0xad], [0xfeff], [0x200d]])('drops U+%s inside a name', (code) => {
    expect(normalizeCityKey('Vil' + String.fromCharCode(code) + 'nius')).toBe('vilnius');
  });
  it('drops them at the edges before trimming', () => {
    expect(
      normalizeCityKey(String.fromCharCode(0xfeff) + ' Vilnius ' + String.fromCharCode(0x200b)),
    ).toBe('vilnius');
  });
  it('gives an invisible-only value an empty key', () => {
    expect(normalizeCityKey(String.fromCharCode(0x200b))).toBe('');
  });
});

describe('CreateInterestSchema', () => {
  it('refuses a city that is only invisible characters', () => {
    const r = CreateInterestSchema.safeParse({
      niche: 'dental',
      city: String.fromCharCode(0x200b, 0xfeff),
    });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r)).toContain('city must contain visible characters');
  });

  it('accepts a valid body and trims the city', () => {
    expect(CreateInterestSchema.parse({ niche: 'dental', city: ' Vilnius ' })).toEqual({
      niche: 'dental',
      city: 'Vilnius',
    });
  });
  it.each([
    [{ city: '' }],
    [{ city: '   ' }],
    [{ city: 'x'.repeat(101) }],
    [{ niche: 'plumber' }],
    [{ extra: 1 }],
  ])('rejects %j', (patch) => {
    expect(
      CreateInterestSchema.safeParse({ niche: 'dental', city: 'Vilnius', ...patch }).success,
    ).toBe(false);
  });
  it('accepts a 100-character city', () => {
    expect(CreateInterestSchema.safeParse({ niche: 'dental', city: 'x'.repeat(100) }).success).toBe(
      true,
    );
  });
});

describe('InterestIdParamsSchema', () => {
  it('accepts an ObjectId string only', () => {
    expect(InterestIdParamsSchema.safeParse({ id: 'a'.repeat(24) }).success).toBe(true);
    expect(InterestIdParamsSchema.safeParse({ id: 'nope' }).success).toBe(false);
  });
});

describe('InterestDemandQuerySchema', () => {
  it('leaves absent values absent and treats empty as absent', () => {
    expect(InterestDemandQuerySchema.parse({})).toEqual({});
    expect(InterestDemandQuerySchema.parse({ niche: '', minStudios: '' })).toEqual({});
  });
  it('coerces minStudios and accepts a niche', () => {
    expect(InterestDemandQuerySchema.parse({ niche: 'dental', minStudios: '2' })).toEqual({
      niche: 'dental',
      minStudios: 2,
    });
  });
  it.each([[{ minStudios: '0' }], [{ minStudios: '1001' }], [{ niche: 'plumber' }]])(
    'rejects %j',
    (q) => {
      expect(InterestDemandQuerySchema.safeParse(q).success).toBe(false);
    },
  );
});
