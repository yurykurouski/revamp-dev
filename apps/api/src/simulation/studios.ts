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

export function generateStudios(rng: Rng, count: number, studioSigma: number): SimStudio[] {
  const studios: SimStudio[] = [];
  for (let index = 0; index < count; index++) {
    const valuationMultiplier = logNormal(rng, studioSigma);
    const budgetPerReleaseCents = Math.round(BUDGET_PER_RELEASE_CENTS * logNormal(rng, 0.5));
    studios.push({ index, valuationMultiplier, budgetPerReleaseCents });
  }
  return studios;
}
