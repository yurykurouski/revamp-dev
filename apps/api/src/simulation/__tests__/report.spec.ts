import { describe, expect, it } from 'vitest';
import { DEFAULT_LOT_PRICE_SETTINGS } from '@revamp/validation';
import type { ISimulationScenario } from '@revamp/shared-types';
import { computeMetrics, type RuleMetrics } from '../metrics.js';
import {
  buildScenario,
  runRules,
  runSimulation,
  renderMarkdown,
  summaryLine,
  RULES,
} from '../report.js';

const small = { seed: 42, lots: 100, studios: 6, releases: 10 };

describe('runSimulation', () => {
  it('gives a byte-identical report and Markdown for the same seed', () => {
    const a = runSimulation(small);
    const b = runSimulation(small);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(renderMarkdown(a)).toBe(renderMarkdown(b));
  });

  it('gives another result for another seed', () => {
    expect(JSON.stringify(runSimulation({ ...small, seed: 43 }))).not.toBe(
      JSON.stringify(runSimulation(small)),
    );
  });

  it('runs sixteen sensitivity scenarios with all three rules and states the assumptions', () => {
    const r = runSimulation(small);
    expect(r.scenarios).toHaveLength(16);
    expect(
      r.scenarios.map((s) => [s.rightsLimit, s.meanBudgetCents, s.valueSigma, s.maskSigma]),
    ).toEqual(
      [10, null].flatMap((limit) =>
        [2500, 7500].flatMap((budget) =>
          [0.3, 0.6].flatMap((value) => [0.2, 0.5].map((mask) => [limit, budget, value, mask])),
        ),
      ),
    );
    for (const s of r.scenarios) expect(Object.keys(s.results)).toEqual([...RULES]);
    // 100 lots over 10 slots, a 4-slot window: the lots of the last 3 slots are cut off by the horizon
    for (const s of r.scenarios) expect(s.listingCutOff).toBe(30);
    expect(r.assumptions.join('\n')).toMatch(/cut off by the horizon/);
    expect(r.assumptions.join('\n')).toMatch(/no measured signal at all/);
    const budgetLines = r.assumptions.filter((a) => a.startsWith('Budget level'));
    expect(budgetLines).toHaveLength(2);
    expect(budgetLines[0]).toMatch(
      /Budget level 25\.00 per slot: \d+(\.\d)? % of lots have an audit price above the largest studio budget per slot \(\d+\.\d\d\), \d+(\.\d)? % are priced at or below the mean studio budget \(\d+\.\d\d\)/,
    );
    expect(budgetLines[1]).toMatch(/Budget level 75\.00/);
    expect(r.assumptions.length).toBeGreaterThan(8);
    expect(r.assumptions.join('\n')).toMatch(/Synthetic simulation/);
    expect(r.summary.length).toBe(16);
    expect(r.summary[0]).toMatch(/rights limit cut short/);
    expect(r.assumptions.join('\n')).toMatch(/28 release slots/);
  });

  it('every metric is present and in range', () => {
    const r = runSimulation(small);
    for (const s of r.scenarios) {
      for (const rule of RULES) {
        const m = s.results[rule];
        expect(m.revenueCents).toBeGreaterThanOrEqual(0);
        expect(m.soldCount).toBeLessThanOrEqual(small.lots);
        expect(m.unsoldShare).toBeGreaterThanOrEqual(0);
        expect(m.unsoldShare).toBeLessThanOrEqual(1);
        expect(m.buyerHHI).toBeGreaterThanOrEqual(0);
        expect(m.buyerHHI).toBeLessThanOrEqual(1);
        expect(m.topBuyerShare).toBeGreaterThanOrEqual(0);
        expect(m.overpaidShare).toBeGreaterThanOrEqual(0);
        expect(m.overpaidShare).toBeLessThanOrEqual(1);
        expect(m.overpaymentCents).toBeGreaterThanOrEqual(0);
        expect(m.capBoundShare).toBeGreaterThanOrEqual(0);
        expect(m.capBoundShare).toBeLessThanOrEqual(1);
        if (s.rightsLimit === null) expect(m.capBoundShare).toBe(0);
      }
    }
  });

  it('runs the default sizes in under a second', () => {
    const t = performance.now();
    runSimulation({ seed: 42, lots: 600, studios: 20, releases: 60 });
    expect(performance.now() - t).toBeLessThan(1000);
  });
});

describe('fair comparison', () => {
  const deepFreeze = <T>(o: T): T => {
    if (o && typeof o === 'object') {
      Object.freeze(o);
      for (const v of Object.values(o)) deepFreeze(v);
    }
    return o;
  };

  it('all rules run on one frozen set of lots, studios, estimates and studio order', () => {
    const built = buildScenario(small, 0.6, 0.5, 10, 2500, DEFAULT_LOT_PRICE_SETTINGS);
    deepFreeze(built);
    // a rule that changed the shared inputs would throw on the frozen objects
    const first = runRules(built, DEFAULT_LOT_PRICE_SETTINGS);
    const second = runRules(built, DEFAULT_LOT_PRICE_SETTINGS);
    expect(first).toEqual(second);
    expect(built.lots).toHaveLength(100);
    expect(built.studios).toHaveLength(6);
  });

  it('the lots and studios of a scenario come from the seed alone', () => {
    const a = buildScenario(small, 0.6, 0.5, 10, 2500, DEFAULT_LOT_PRICE_SETTINGS);
    const b = buildScenario(small, 0.6, 0.5, 10, 2500, DEFAULT_LOT_PRICE_SETTINGS);
    expect(a.lots).toEqual(b.lots);
    expect(a.studios).toEqual(b.studios);
    expect(a.market.orders).toEqual(b.market.orders);
  });
});

describe('renderMarkdown', () => {
  it('starts with the synthetic notice and has a table per scenario', () => {
    const md = renderMarkdown(runSimulation(small));
    expect(md.split('\n')[0]).toBe('Synthetic simulation — not market data');
    expect(md.match(/^\| audit /gm)).toHaveLength(16);
    expect(md).toContain('## Assumptions');
    expect(md).toContain('## Summary');
  });
});

describe('thin results are flagged and never win (REV-239)', () => {
  const m = (extra: Partial<RuleMetrics>): RuleMetrics => ({
    revenueCents: 100000,
    soldCount: 100,
    unsoldShare: 0.5,
    buyerHHI: 0.1,
    topBuyerShare: 0.2,
    overpaidShare: 0.4,
    overpaymentCents: 1000,
    meanSurplusCents: 100,
    capBoundShare: 0,
    thin: false,
    ...extra,
  });
  const scenario = (results: ISimulationScenario['results']): ISimulationScenario => ({
    name: 'x',
    valueSigma: 0.3,
    maskSigma: 0.2,
    rightsLimit: null,
    meanBudgetCents: 2500,
    listingCutOff: 0,
    results,
  });

  it('computeMetrics flags fewer than 30 sales and a single buyer', () => {
    const purchase = (studio: number) => ({
      studio,
      lot: 0,
      slot: 0,
      priceCents: 100,
      realizedCents: 100,
    });
    const base = { lotCount: 100, studioCount: 3, unsoldLots: 0, observedLots: 100 };
    const twenty9 = Array.from({ length: 29 }, (_, i) => purchase(i % 3));
    expect(computeMetrics({ ...base, purchases: twenty9 }).thin).toBe(true);
    const thirty = Array.from({ length: 30 }, (_, i) => purchase(i % 3));
    expect(computeMetrics({ ...base, purchases: thirty }).thin).toBe(false);
    const oneBuyer = Array.from({ length: 40 }, () => purchase(1));
    expect(computeMetrics({ ...base, purchases: oneBuyer }).thin).toBe(true);
  });

  it('a thin row is left out of the winner sentences and named', () => {
    const line = summaryLine(
      scenario({
        audit: m({ revenueCents: 5000 }),
        flat: m({ revenueCents: 90000, thin: true }),
        declining: m({ revenueCents: 7000 }),
      }),
      'EUR',
    );
    expect(line).toContain('highest revenue declining');
    expect(line).toMatch(/Thin: few sales\/one buyer, not compared: flat/);
  });

  it('says no comparable result when every row is thin', () => {
    const t = m({ thin: true });
    const line = summaryLine(scenario({ audit: t, flat: t, declining: t }), 'EUR');
    expect(line).toContain('no comparable result');
    expect(line).not.toContain('highest revenue audit');
  });

  it('the markdown marks a thin row', () => {
    const r = runSimulation({ seed: 42, lots: 600, studios: 20, releases: 60 });
    const md = renderMarkdown(r);
    expect(md).toMatch(/\| flat \(thin: few sales\/one buyer\) \|/);
  });
});
