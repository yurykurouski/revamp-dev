import type { LotPriceSettings } from '@revamp/validation';
import { priceFor, type PricingRule } from './pricing.js';

/** Everything a market run needs; fixed before any rule runs, so every rule sees the same market */
export interface MarketInputs {
  auditPricesCents: readonly number[];
  /** estimates[studio][lot]: what the studio thinks the lot is worth from the masked listing */
  estimates: readonly (readonly number[])[];
  /** realized[studio][lot]: what the lot turns out to be worth to the studio if bought */
  realized: readonly (readonly number[])[];
  budgetsCents: readonly number[];
  /** Most rights a studio holds at once; null = no limit */
  rightsLimit: number | null;
  /** A bought lot holds one right for this many release slots, then frees it */
  rightHoldReleases: number;
  /** orders[slot]: the order studios act in at that slot (one entry per release slot) */
  orders: readonly (readonly number[])[];
  releases: number;
  maxListedReleases: number;
}

export interface Purchase {
  studio: number;
  lot: number;
  slot: number;
  priceCents: number;
  realizedCents: number;
}

export interface MarketResult {
  purchases: Purchase[];
  /** Unsold lots among those whose whole listing window ends inside the horizon */
  unsoldLots: number;
  /** Lots whose whole listing window ends inside the horizon */
  observedLots: number;
  /** Lots released so late that the horizon ends before their window does; not counted as unsold */
  listingCutOff: number;
  /** Studio turns (one studio in one release slot) that began with a lot the studio wanted and could afford */
  wantTurns: number;
  /** Of those, the turns that ended because the studio hit its rights limit while it still had such a lot */
  capCutTurns: number;
}

/** Lots are split evenly over the release slots in generation order */
export function releaseSlotOf(lotIndex: number, lotCount: number, releases: number): number {
  return Math.min(releases - 1, Math.floor((lotIndex * releases) / lotCount));
}

export function listingCutOffCount(
  lotCount: number,
  releases: number,
  maxListedReleases: number,
): number {
  let n = 0;
  for (let i = 0; i < lotCount; i++)
    if (releaseSlotOf(i, lotCount, releases) + maxListedReleases > releases) n++;
  return n;
}

export function runMarket(
  inputs: MarketInputs,
  rule: PricingRule,
  settings: LotPriceSettings,
): MarketResult {
  const lotCount = inputs.auditPricesCents.length;
  const studioCount = inputs.budgetsCents.length;
  const slotOf = Array.from({ length: lotCount }, (_, i) =>
    releaseSlotOf(i, lotCount, inputs.releases),
  );
  const boughtAt: number[][] = Array.from({ length: studioCount }, () => []);
  let wantTurns = 0;
  let capCutTurns = 0;
  const sold = new Array<boolean>(lotCount).fill(false);
  const purchases: Purchase[] = [];

  for (let slot = 0; slot < inputs.releases; slot++) {
    // listed: released at or before this slot and still inside the listing window
    const pool: number[] = [];
    for (let lot = 0; lot < lotCount; lot++) {
      if (!sold[lot] && slotOf[lot]! <= slot && slot - slotOf[lot]! < inputs.maxListedReleases)
        pool.push(lot);
    }
    const priceOf = (lot: number): number =>
      priceFor(rule, inputs.auditPricesCents[lot]!, slot - slotOf[lot]!, settings);

    for (const studio of inputs.orders[slot] ?? []) {
      let remaining = inputs.budgetsCents[studio]!;
      // a right bought at slot p is held in slots p .. p + rightHoldReleases - 1
      const heldNow = (): number =>
        boughtAt[studio]!.filter((p) => slot - p < inputs.rightHoldReleases).length;
      let wanted = false;
      for (;;) {
        let best = -1;
        let bestSurplus = 0;
        for (const lot of pool) {
          if (sold[lot]) continue;
          const price = priceOf(lot);
          if (price > remaining) continue;
          const surplus = inputs.estimates[studio]![lot]! - price;
          if (surplus > bestSurplus) {
            best = lot;
            bestSurplus = surplus;
          }
        }
        if (best < 0) break;
        if (!wanted) {
          wanted = true;
          wantTurns++;
        }
        if (inputs.rightsLimit !== null && heldNow() >= inputs.rightsLimit) {
          capCutTurns++;
          break;
        }
        const priceCents = priceOf(best);
        remaining -= priceCents;
        boughtAt[studio]!.push(slot);
        sold[best] = true;
        purchases.push({
          studio,
          lot: best,
          slot,
          priceCents,
          realizedCents: inputs.realized[studio]![best]!,
        });
      }
    }
  }
  const cutOff = listingCutOffCount(lotCount, inputs.releases, inputs.maxListedReleases);
  const unsoldLots = sold.filter(
    (isSold, lot) => !isSold && slotOf[lot]! + inputs.maxListedReleases <= inputs.releases,
  ).length;
  return {
    purchases,
    unsoldLots,
    observedLots: lotCount - cutOff,
    listingCutOff: cutOff,
    wantTurns,
    capCutTurns,
  };
}
