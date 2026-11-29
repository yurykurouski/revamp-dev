import { describe, expect, it } from 'vitest';
import { DEFAULT_LOT_PRICE_SETTINGS } from '@revamp/validation';
import { buildScenario, runRules, runSimulation, renderMarkdown, RULES } from '../report.js';

const small = { seed: 42, lots: 100, studios: 6, releases: 10 };

describe('runSimulation', () => {
  it('gives a byte-identical report and Markdown for the same seed', () => {
    const a = runSimulation(small);
    const b = runSimulation(small);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(renderMarkdown(a)).toBe(renderMarkdown(b));
  });

  it('gives another result for another seed', () => {
    expect(JSON.stringify(runSimulation({ ...small, seed: 43 }))).not.toBe(JSON.stringify(runSimulation(small)));
  });

  it('runs four sensitivity scenarios with all three rules and states the assumptions', () => {
    const r = runSimulation(small);
    expect(r.scenarios).toHaveLength(8);
    expect(r.scenarios.map((s) => [s.rightsLimit, s.valueSigma, s.maskSigma])).toEqual([
      [10, 0.3, 0.2],
      [10, 0.3, 0.5],
      [10, 0.6, 0.2],
      [10, 0.6, 0.5],
      [null, 0.3, 0.2],
      [null, 0.3, 0.5],
      [null, 0.6, 0.2],
      [null, 0.6, 0.5],
    ]);
    for (const s of r.scenarios) expect(Object.keys(s.results)).toEqual([...RULES]);
    // 100 lots over 10 slots, a 4-slot window: the lots of the last 3 slots are cut off by the horizon
    for (const s of r.scenarios) expect(s.listingCutOff).toBe(30);
    expect(r.assumptions.join('\n')).toMatch(/cut off by the horizon/);
    expect(r.assumptions.join('\n')).toMatch(/no measured signal at all/);
    expect(r.assumptions.length).toBeGreaterThan(8);
    expect(r.assumptions.join('\n')).toMatch(/Synthetic simulation/);
    expect(r.summary.length).toBe(8);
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
    const built = buildScenario(small, 0.6, 0.5, 10, DEFAULT_LOT_PRICE_SETTINGS);
    deepFreeze(built);
    // a rule that changed the shared inputs would throw on the frozen objects
    const first = runRules(built, DEFAULT_LOT_PRICE_SETTINGS);
    const second = runRules(built, DEFAULT_LOT_PRICE_SETTINGS);
    expect(first).toEqual(second);
    expect(built.lots).toHaveLength(100);
    expect(built.studios).toHaveLength(6);
  });

  it('the lots and studios of a scenario come from the seed alone', () => {
    const a = buildScenario(small, 0.6, 0.5, 10, DEFAULT_LOT_PRICE_SETTINGS);
    const b = buildScenario(small, 0.6, 0.5, 10, DEFAULT_LOT_PRICE_SETTINGS);
    expect(a.lots).toEqual(b.lots);
    expect(a.studios).toEqual(b.studios);
    expect(a.market.orders).toEqual(b.market.orders);
  });
});

describe('renderMarkdown', () => {
  it('starts with the synthetic notice and has a table per scenario', () => {
    const md = renderMarkdown(runSimulation(small));
    expect(md.split('\n')[0]).toBe('Synthetic simulation — not market data');
    expect(md.match(/^\| audit /gm)).toHaveLength(8);
    expect(md).toContain('## Assumptions');
    expect(md).toContain('## Summary');
  });
});
