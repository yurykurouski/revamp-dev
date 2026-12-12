import { decayedLotPrice, roundToStep, type LotPriceSettings } from '@revamp/validation';

export type PricingRule =
  { kind: 'audit' } | { kind: 'flat'; priceCents: number } | { kind: 'declining' };

/** Stated assumption: a declining price falls this much after each release slot a lot stays unsold */
export const DECLINE_PERCENT_PER_SLOT = 15;
export const DECLINE_PER_SLOT = DECLINE_PERCENT_PER_SLOT / 100;

/** The mean audit price of the run's lots, rounded to the price step */
export function flatPrice(auditPricesCents: readonly number[], settings: LotPriceSettings): number {
  if (auditPricesCents.length === 0) return settings.floorCents;
  const mean = auditPricesCents.reduce((a, b) => a + b, 0) / auditPricesCents.length;
  return roundToStep(mean, settings.stepCents);
}

/**
 * After each unsold slot: minus 15 %, rounded to the step, never below the floor.
 * Shared with the product (REV-242): `decayedLotPrice` never raises a price above its stored value and stops at a fixed
 * point, so for settings where `roundToStep(0.85 * p) > p` (a step larger than the price range) the result differs from
 * the pre-REV-242 loop; at the defaults they are identical (the seed-42 report test).
 */
export function decliningPrice(
  auditPriceCents: number,
  unsoldSlots: number,
  settings: LotPriceSettings,
): number {
  return decayedLotPrice(auditPriceCents, unsoldSlots, {
    decayPercent: DECLINE_PERCENT_PER_SLOT,
    stepCents: settings.stepCents,
    floorCents: settings.floorCents,
  });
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
