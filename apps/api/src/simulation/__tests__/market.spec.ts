import { describe, expect, it } from 'vitest';
import { DEFAULT_LOT_PRICE_SETTINGS } from '@revamp/validation';
import { decliningPrice, flatPrice } from '../pricing.js';
import { runMarket, type MarketInputs } from '../market.js';
import { computeMetrics } from '../metrics.js';
import type { MarketResult } from '../market.js';

// the metrics of a market result, the way the report builds them
const metricsOf = (r: MarketResult, lotCount: number, studioCount: number) =>
  computeMetrics({ lotCount, studioCount, ...r });

const S = DEFAULT_LOT_PRICE_SETTINGS;

// A hand-built micro-market: 2 studios, 3 lots, one release slot each, no randomness.
// lot prices 2000, 4000, 6000; estimates and realized values are fixed by hand.
const micro = (): MarketInputs => ({
  auditPricesCents: [2000, 4000, 6000],
  estimates: [
    [5000, 3000, 7000], // studio 0
    [1000, 5000, 2000], // studio 1
  ],
  realized: [
    [1500, 9999, 9000], // studio 0
    [9999, 4500, 9999], // studio 1
  ],
  budgetsCents: [10000, 10000],
  rightsLimit: 10,
  rightHoldReleases: 28,
  orders: [[0, 1]],
  releases: 1,
  maxListedReleases: 1,
});

describe('micro market, audit rule', () => {
  const result = runMarket(micro(), { kind: 'audit' }, S);

  it('assigns lots by surplus: studio 0 buys lots 2 then 0, studio 1 buys lot 1', () => {
    // studio 0 surpluses: lot0 3000, lot1 -1000, lot2 1000 -> lot0 first, then lot2; studio 1: lot1 1000
    expect(result.purchases.map((p) => [p.studio, p.lot, p.priceCents])).toEqual([
      [0, 0, 2000],
      [0, 2, 6000],
      [1, 1, 4000],
    ]);
    expect(result.unsoldLots).toBe(0);
  });

  it('computes revenue, unsold share, HHI, overpaid share and overpayment exactly', () => {
    const m = metricsOf(result, 3, 2);
    expect(m.revenueCents).toBe(12000);
    expect(m.soldCount).toBe(3);
    expect(m.unsoldShare).toBe(0);
    // counts 2 and 1 -> (2/3)^2 + (1/3)^2 = 5/9
    expect(m.buyerHHI).toBeCloseTo(5 / 9, 4);
    expect(m.topBuyerShare).toBeCloseTo(2 / 3, 4);
    // lot0: price 2000 > realized 1500 (over by 500); lot2: 6000 < 9000; lot1: 4000 < 4500
    expect(m.overpaidShare).toBeCloseTo(1 / 3, 4);
    expect(m.overpaymentCents).toBe(500);
    // surplus: -500 + 3000 + 500 = 3000 over 3 purchases
    expect(m.meanSurplusCents).toBe(1000);
  });
});

describe('micro market, flat rule and unsold lots', () => {
  it('a flat price of 3000 leaves the lot nobody values above it unsold', () => {
    const inputs = micro();
    inputs.estimates = [
      [5000, 2500, 2500],
      [1000, 2900, 2000],
    ];
    const r = runMarket(inputs, { kind: 'flat', priceCents: 3000 }, S);
    expect(r.purchases.map((p) => p.lot)).toEqual([0]);
    expect(r.unsoldLots).toBe(2);
    const m = metricsOf(r, 3, 2);
    expect(m.unsoldShare).toBeCloseTo(2 / 3, 4);
    expect(m.revenueCents).toBe(3000);
  });

  it('a studio over its rights limit or budget cannot buy', () => {
    const inputs = micro();
    inputs.rightsLimit = 1;
    inputs.budgetsCents = [10000, 3000];
    const r = runMarket(inputs, { kind: 'audit' }, S);
    expect(r.purchases.filter((p) => p.studio === 0)).toHaveLength(1);
    expect(r.purchases.filter((p) => p.studio === 1)).toHaveLength(0);
  });
});

describe('declining rule', () => {
  it('never goes below the floor and stays on the price step', () => {
    for (let k = 0; k < 30; k++) {
      for (const base of [1500, 3000, 9500]) {
        const p = decliningPrice(base, k, S);
        expect(p).toBeGreaterThanOrEqual(S.floorCents);
        expect(p % S.stepCents).toBe(0);
      }
    }
    expect(decliningPrice(9500, 0, S)).toBe(9500);
    expect(decliningPrice(9500, 1, S)).toBeLessThan(9500);
  });

  it('sells a lot after the price falls to what a studio will pay', () => {
    const inputs: MarketInputs = {
      auditPricesCents: [5000],
      estimates: [[4000]],
      realized: [[4000]],
      budgetsCents: [10000],
      rightsLimit: 10,
      rightHoldReleases: 28,
      orders: [[0], [0], [0], [0]],
      releases: 4,
      maxListedReleases: 4,
    };
    const r = runMarket(inputs, { kind: 'declining' }, S);
    expect(r.purchases).toHaveLength(1);
    expect(r.purchases[0]!.slot).toBe(3); // 5000 -> 4500 -> 4000 (surplus 0, no buy) -> 3500: bought at slot 3
    expect(r.purchases[0]!.priceCents).toBe(3500);
    const audit = runMarket(inputs, { kind: 'audit' }, S);
    expect(audit.purchases).toHaveLength(0);
    expect(audit.unsoldLots).toBe(1);
  });

  it('counts a lot unsold after its listing window once', () => {
    const inputs: MarketInputs = {
      auditPricesCents: [5000],
      estimates: [[100]],
      realized: [[100]],
      budgetsCents: [10000],
      rightsLimit: 10,
      rightHoldReleases: 28,
      orders: [[0], [0], [0], [0], [0], [0]],
      releases: 6,
      maxListedReleases: 2,
    };
    const r = runMarket(inputs, { kind: 'audit' }, S);
    expect(r.unsoldLots).toBe(1);
  });
});

describe('flatPrice', () => {
  it('is the mean audit price rounded to the step', () => {
    expect(flatPrice([2000, 4000, 6000], S)).toBe(4000);
    expect(flatPrice([1500, 1500, 2000], S)).toBe(1500);
  });
});

describe('contact rights expire and the cap is counted (REV-239)', () => {
  const one = (over: Partial<MarketInputs>): MarketInputs => ({
    auditPricesCents: [2000, 2000, 2000, 2000],
    estimates: [[9000, 9000, 9000, 9000]],
    realized: [[9000, 9000, 9000, 9000]],
    budgetsCents: [100000],
    rightsLimit: 1,
    rightHoldReleases: 3,
    orders: [[0], [0], [0], [0], [0], [0], [0], [0]],
    releases: 8,
    maxListedReleases: 8,
    ...over,
  });

  it('a right frees after exactly rightHoldReleases slots', () => {
    // 4 lots released in slots 0,2,4,6; limit 1, hold 3: a buy at slot 0 holds the right in slots 0-2, free at 3;
    // the buy at slot 3 holds 3-5, free at 6; the lot released at 6 then finds the right taken by the slot-6 buy
    const r = runMarket(one({}), { kind: 'audit' }, S);
    expect(r.purchases.map((p) => p.slot)).toEqual([0, 3, 6]);
  });

  it('with hold 3 the second right is not free at slot 2 but is at slot 3', () => {
    const r = runMarket(
      one({
        releases: 4,
        orders: [[0], [0], [0], [0]],
        auditPricesCents: [2000, 2000, 2000, 2000],
        maxListedReleases: 4,
      }),
      { kind: 'audit' },
      S,
    );
    expect(r.purchases.map((p) => p.slot)).toEqual([0, 3]);
  });

  it('unlimited (null) never blocks', () => {
    const r = runMarket(one({ rightsLimit: null }), { kind: 'audit' }, S);
    expect(r.purchases).toHaveLength(4);
    expect(r.capCutTurns).toBe(0);
    expect(r.wantTurns).toBeGreaterThan(0);
  });

  it('capBoundShare is turns cut short by the limit over turns that wanted to buy, exactly, on the micro market', () => {
    const inputs = micro();
    inputs.rightsLimit = 1;
    const r = runMarket(inputs, { kind: 'audit' }, S);
    // studio 0 wants lot 0, buys it, then still wants lot 2 but is at the limit: its turn is cut short.
    // studio 1 wants lot 1, buys it, and has nothing left it wants: its turn is not cut short.
    expect(r.purchases).toHaveLength(2);
    expect(r.wantTurns).toBe(2);
    expect(r.capCutTurns).toBe(1);
    expect(metricsOf(r, 3, 2).capBoundShare).toBe(0.5);
    expect(
      metricsOf(
        {
          purchases: [],
          unsoldLots: 3,
          observedLots: 3,
          listingCutOff: 0,
          wantTurns: 0,
          capCutTurns: 0,
        },
        3,
        2,
      ).capBoundShare,
    ).toBe(0);
  });
});

describe('the horizon cuts off late listings (REV-239)', () => {
  it('counts unsold only for lots whose whole listing window ends inside the horizon', () => {
    const inputs: MarketInputs = {
      auditPricesCents: [5000, 5000, 5000, 5000],
      estimates: [[100, 100, 100, 100]],
      realized: [[100, 100, 100, 100]],
      budgetsCents: [10000],
      rightsLimit: null,
      rightHoldReleases: 28,
      orders: [[0], [0], [0], [0]],
      releases: 4,
      maxListedReleases: 3,
    };
    // lots are released in slots 0,1,2,3; windows end in slots 2,3,4,5: the last two reach past slot 3
    const r = runMarket(inputs, { kind: 'audit' }, S);
    expect(r.unsoldLots).toBe(2);
    expect(r.observedLots).toBe(2);
    expect(r.listingCutOff).toBe(2);
    expect(metricsOf(r, 4, 1).unsoldShare).toBe(1);
  });

  it('a sold lot with a late release counts as sold but is not in the unsold share', () => {
    const inputs: MarketInputs = {
      auditPricesCents: [2000, 2000],
      estimates: [[5000, 5000]],
      realized: [[5000, 5000]],
      budgetsCents: [10000],
      rightsLimit: null,
      rightHoldReleases: 28,
      orders: [[0], [0]],
      releases: 2,
      maxListedReleases: 2,
    };
    // lot 0 released at slot 0 (window 0-1, observed), lot 1 at slot 1 (window 1-2, cut off); both sell
    const r = runMarket(inputs, { kind: 'audit' }, S);
    expect(r.purchases).toHaveLength(2);
    expect(r.listingCutOff).toBe(1);
    expect(r.observedLots).toBe(1);
    expect(r.unsoldLots).toBe(0);
    expect(metricsOf(r, 2, 1).unsoldShare).toBe(0);
  });
});
