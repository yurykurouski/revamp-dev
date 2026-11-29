import { roundToStep, type LotPriceSettings } from '@revamp/validation';

export type PricingRule = { kind: 'audit' } | { kind: 'flat'; priceCents: number } | { kind: 'declining' };

/** Stated assumption: a declining price falls this much after each release slot a lot stays unsold */
export const DECLINE_PER_SLOT = 0.15;

/** The mean audit price of the run's lots, rounded to the price step */
export function flatPrice(auditPricesCents: readonly number[], settings: LotPriceSettings): number {
  if (auditPricesCents.length === 0) return settings.floorCents;
  const mean = auditPricesCents.reduce((a, b) => a + b, 0) / auditPricesCents.length;
  return roundToStep(mean, settings.stepCents);
}

/** After each unsold slot: minus 15 %, rounded to the step, never below the floor */
export function decliningPrice(auditPriceCents: number, unsoldSlots: number, settings: LotPriceSettings): number {
  let price = auditPriceCents;
  for (let k = 0; k < unsoldSlots; k++) {
    price = Math.max(settings.floorCents, roundToStep(price * (1 - DECLINE_PER_SLOT), settings.stepCents));
  }
  return price;
}

export function priceFor(
  rule: PricingRule,
  auditPriceCents: number,
  unsoldSlots: number,
  settings: LotPriceSettings,
): number {
  if (rule.kind === 'flat') return rule.priceCents;
  if (rule.kind === 'declining') return decliningPrice(auditPriceCents, unsoldSlots, settings);
  return auditPriceCents;
}
