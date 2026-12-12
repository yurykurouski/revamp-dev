import { logNormal, type Rng } from './random.js';

/** Stated assumption: studios hold at most this many contact rights at once */
export const RIGHTS_LIMIT = 10;

/** Stated assumption: mean budget per release slot, about EUR 25 (a month of 60 slots is about EUR 1500); unspent budget is not carried over */
export const BUDGET_PER_RELEASE_CENTS = 2500;

export interface SimStudio {
  index: number;
  /** How much more (or less) than the average studio this one values a lead */
  valuationMultiplier: number;
  /** Cents it can spend in one release slot */
  budgetPerReleaseCents: number;
}

/** Sensitivity axis: the mean budget per release slot, EUR 25 and EUR 75 */
export const BUDGET_LEVELS_CENTS: readonly number[] = [
  BUDGET_PER_RELEASE_CENTS,
  3 * BUDGET_PER_RELEASE_CENTS,
];

export function generateStudios(
  rng: Rng,
  count: number,
  studioSigma: number,
  meanBudgetCents: number = BUDGET_PER_RELEASE_CENTS,
): SimStudio[] {
  const studios: SimStudio[] = [];
  for (let index = 0; index < count; index++) {
    const valuationMultiplier = logNormal(rng, studioSigma);
    const budgetPerReleaseCents = Math.round(meanBudgetCents * logNormal(rng, 0.5));
    studios.push({ index, valuationMultiplier, budgetPerReleaseCents });
  }
  return studios;
}
