import { describe, expect, it } from 'vitest';
import { DEFAULT_LOT_PRICE_SETTINGS } from '@revamp/validation';
import { generateLots } from '../lots.js';
import { mulberry32 } from '../random.js';

const gen = (seed: number, count = 400, valueSigma = 0.6) =>
  generateLots(mulberry32(seed), count, valueSigma, DEFAULT_LOT_PRICE_SETTINGS);

describe('generateLots', () => {
  it('is deterministic for a seed', () => {
    expect(JSON.stringify(gen(42))).toBe(JSON.stringify(gen(42)));
    expect(JSON.stringify(gen(42))).not.toBe(JSON.stringify(gen(43)));
  });

  it('leaves some signals out (unmeasured, as REV-100) and still prices the lot', () => {
    const lots = gen(42, 400);
    const withMissing = lots.filter((l) => l.missingSignals.length > 0);
    expect(withMissing.length).toBeGreaterThan(50);
    for (const lot of lots) {
      expect(lot.auditPriceCents).toBeGreaterThanOrEqual(DEFAULT_LOT_PRICE_SETTINGS.floorCents);
      expect(lot.auditPriceCents).toBeLessThanOrEqual(DEFAULT_LOT_PRICE_SETTINGS.capCents);
      expect(lot.trueValueCents).toBeGreaterThan(0);
    }
  });

  it('gives a lot with every signal missing the floor price and no band', () => {
    // find any such lot across many seeds' draws; the generator exposes the same rule through priceFromAudit
    const lots = generateLots(mulberry32(1), 20000, 0.6, DEFAULT_LOT_PRICE_SETTINGS);
    const none = lots.find((l) => l.missingSignals.length === 4);
    expect(none).toBeDefined();
    expect(none!.band).toBe('none');
    expect(none!.auditPriceCents).toBe(DEFAULT_LOT_PRICE_SETTINGS.floorCents);
  });

  it('values a lot with no measured signal at need 0.5, with the floor price and band none', () => {
    // valueSigma 0 makes the value noise exactly 1, so the value is base x (0.4 + 1.2 x 0.5) = 6000
    const lots = generateLots(mulberry32(1), 20000, 0, DEFAULT_LOT_PRICE_SETTINGS);
    const none = lots.find((l) => l.missingSignals.length === 4)!;
    expect(none.need).toBeNull();
    expect(none.trueValueCents).toBe(6000);
    expect(none.auditPriceCents).toBe(DEFAULT_LOT_PRICE_SETTINGS.floorCents);
    expect(none.band).toBe('none');
  });

  it('uses all four bands', () => {
    const bands = new Set(gen(42, 500).map((l) => l.band));
    for (const b of ['A', 'B', 'C', 'D']) expect(bands.has(b as never)).toBe(true);
  });

  it('draws the same signals whatever the value spread', () => {
    const a = gen(42, 50, 0.3);
    const b = gen(42, 50, 0.6);
    expect(a.map((l) => l.auditPriceCents)).toEqual(b.map((l) => l.auditPriceCents));
    expect(a.map((l) => l.trueValueCents)).not.toEqual(b.map((l) => l.trueValueCents));
  });
});
