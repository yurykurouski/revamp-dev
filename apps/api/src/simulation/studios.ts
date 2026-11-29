import { logNormal, type Rng } from './random.js';

/** Stated assumption: studios hold at most this many contact rights at once */
export const RIGHTS_LIMIT = 10;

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
    const budgetPerReleaseCents = Math.round(10000 * logNormal(rng, 0.5));
    studios.push({ index, valuationMultiplier, budgetPerReleaseCents });
  }
  return studios;
}
