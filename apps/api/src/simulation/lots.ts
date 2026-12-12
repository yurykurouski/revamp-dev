import {
  LOT_PRICE_SIGNALS,
  lotBandFromNeed,
  priceFromAudit,
  type LotBand,
  type LotPriceSettings,
  type LotPriceSignal,
  type PriceableAudit,
} from '@revamp/validation';
import { logNormal, normal, type Rng } from './random.js';

/** Stated assumption: what an average lead is worth to a studio at need 0.5, in cents (EUR 60) */
export const BASE_VALUE_CENTS = 6000;
const ERA_WEIGHTS = [0.25, 0.15, 0.15, 0.15, 0.1, 0.08, 0.06, 0.04, 0.02];
const MISSING_CHANCE = 0.1;

export type SimBand = LotBand | 'none';

export interface SimLot {
  index: number;
  /** Signals left out as not measured (REV-100) */
  missingSignals: LotPriceSignal[];
  need: number | null;
  band: SimBand;
  /** What the production formula charges */
  auditPriceCents: number;
  /** Hidden: what the lead is worth to an average studio */
  trueValueCents: number;
}

function drawEra(rng: Rng): number {
  const u = rng();
  let acc = 0;
  for (let i = 0; i < ERA_WEIGHTS.length; i++) {
    acc += ERA_WEIGHTS[i]!;
    if (u < acc) return i;
  }
  return ERA_WEIGHTS.length - 1;
}

/** Every lot consumes the same number of draws whatever is measured, so a scenario's lots do not depend on sigma */
export function generateLots(
  rng: Rng,
  count: number,
  valueSigma: number,
  settings: LotPriceSettings,
): SimLot[] {
  const lots: SimLot[] = [];
  for (let index = 0; index < count; index++) {
    const era = drawEra(rng);
    const violations = Math.min(60, Math.floor(Math.exp(0.9 * normal(rng) - 0.405) * 8));
    let failures = 0;
    for (let k = 0; k < 10; k++) if (rng() < 0.35) failures++;
    const standards = 100 - 10 * failures;
    const lcp = Math.round(1500 + Math.exp(0.6 * normal(rng) - 0.18) * 2500);
    const missing = LOT_PRICE_SIGNALS.map(() => rng() < MISSING_CHANCE);
    const missingSignals = LOT_PRICE_SIGNALS.filter((_, i) => missing[i]);
    const audit = {} as Record<string, unknown>;
    if (!missing[0]) audit['siteEra'] = { score: era };
    if (!missing[1]) audit['a11ySummary'] = { violationsCount: violations };
    if (!missing[2]) audit['scores'] = { standards };
    if (!missing[3]) audit['webVitals'] = { lcp };
    const price = priceFromAudit(audit as unknown as PriceableAudit, settings);
    const value = logNormal(rng, valueSigma);
    const trueValueCents = Math.max(
      1,
      Math.round(BASE_VALUE_CENTS * (0.4 + 1.2 * (price.need ?? 0.5)) * value),
    );
    lots.push({
      index,
      missingSignals,
      need: price.need,
      band: lotBandFromNeed(price.need) ?? 'none',
      auditPriceCents: price.amountCents,
      trueValueCents,
    });
  }
  return lots;
}
