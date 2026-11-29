import type { Purchase } from './market.js';

export interface RuleMetrics {
  revenueCents: number;
  soldCount: number;
  unsoldShare: number;
  /** Herfindahl index of purchase counts across studios, 0 to 1 */
  buyerHHI: number;
  topBuyerShare: number;
  /** Purchases whose price was above the realized value, as a share of purchases */
  overpaidShare: number;
  /** Sum of (price - realized value) over the overpaid purchases */
  overpaymentCents: number;
  /** Mean of (realized value - price) over purchases */
  meanSurplusCents: number;
}

const r4 = (n: number): number => Number(n.toFixed(4));

export function computeMetrics(lotCount: number, studioCount: number, purchases: readonly Purchase[]): RuleMetrics {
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
    unsoldShare: lotCount === 0 ? 0 : r4((lotCount - sold) / lotCount),
    buyerHHI: r4(hhi),
    topBuyerShare: sold === 0 ? 0 : r4(Math.max(...counts) / sold),
    overpaidShare: sold === 0 ? 0 : r4(overpaid / sold),
    overpaymentCents: overpayment,
    meanSurplusCents: sold === 0 ? 0 : Math.round(surplus / sold),
  };
}
