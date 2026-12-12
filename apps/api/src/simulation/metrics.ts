import type { ISimulationRuleMetrics } from '@revamp/shared-types';
import type { Purchase } from './market.js';

export type RuleMetrics = ISimulationRuleMetrics;

/** A rule row with fewer sales than this, or a single buyer, is too thin to compare */
export const THIN_MIN_SALES = 30;
export const THIN_MIN_HHI = 0.99;

const r4 = (n: number): number => Number(n.toFixed(4));

export interface MetricsInput {
  lotCount: number;
  studioCount: number;
  purchases: readonly Purchase[];
  /** Unsold among the lots with a complete listing window */
  unsoldLots: number;
  /** Lots with a complete listing window: the denominator of the unsold share */
  observedLots: number;
  wantTurns?: number;
  capCutTurns?: number;
}

export function computeMetrics(input: MetricsInput): RuleMetrics {
  const {
    studioCount,
    purchases,
    unsoldLots,
    observedLots,
    wantTurns = 0,
    capCutTurns = 0,
  } = input;
  const sold = purchases.length;
  const counts = new Array<number>(studioCount).fill(0);
  let revenue = 0;
  let overpaid = 0;
  let overpayment = 0;
  let surplus = 0;
  for (const p of purchases) {
    counts[p.studio] = (counts[p.studio] ?? 0) + 1;
    revenue += p.priceCents;
    surplus += p.realizedCents - p.priceCents;
    if (p.priceCents > p.realizedCents) {
      overpaid++;
      overpayment += p.priceCents - p.realizedCents;
    }
  }
  const hhi = sold === 0 ? 0 : counts.reduce((a, c) => a + (c / sold) ** 2, 0);
  return {
    revenueCents: revenue,
    soldCount: sold,
    unsoldShare: observedLots === 0 ? 0 : r4(unsoldLots / observedLots),
    buyerHHI: r4(hhi),
    topBuyerShare: sold === 0 ? 0 : r4(Math.max(...counts) / sold),
    overpaidShare: sold === 0 ? 0 : r4(overpaid / sold),
    overpaymentCents: overpayment,
    meanSurplusCents: sold === 0 ? 0 : Math.round(surplus / sold),
    thin: sold < THIN_MIN_SALES || hhi >= THIN_MIN_HHI,
    capBoundShare: wantTurns === 0 ? 0 : r4(capCutTurns / wantTurns),
  };
}
