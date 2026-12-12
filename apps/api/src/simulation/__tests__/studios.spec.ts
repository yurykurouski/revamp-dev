import { describe, expect, it } from 'vitest';
import { mulberry32 } from '../random.js';
import { BUDGET_PER_RELEASE_CENTS, generateStudios } from '../studios.js';

describe('generateStudios', () => {
  it('has a mean budget per release slot of EUR 25 (2500 cents) with a spread', () => {
    expect(BUDGET_PER_RELEASE_CENTS).toBe(2500);
    const studios = generateStudios(mulberry32(9), 5000, 0.4);
    const mean = studios.reduce((a, s) => a + s.budgetPerReleaseCents, 0) / studios.length;
    expect(Math.abs(mean / 2500 - 1)).toBeLessThan(0.05);
    expect(new Set(studios.map((s) => s.budgetPerReleaseCents)).size).toBeGreaterThan(100);
  });

  it('takes the mean budget as a parameter and keeps the draws the same', () => {
    const a = generateStudios(mulberry32(3), 10, 0.4, 2500);
    const b = generateStudios(mulberry32(3), 10, 0.4, 7500);
    expect(b.map((s) => s.valuationMultiplier)).toEqual(a.map((s) => s.valuationMultiplier));
    b.forEach((s, i) =>
      expect(s.budgetPerReleaseCents / a[i]!.budgetPerReleaseCents).toBeCloseTo(3, 2),
    );
  });

  it('is deterministic', () => {
    expect(generateStudios(mulberry32(1), 5, 0.4)).toEqual(generateStudios(mulberry32(1), 5, 0.4));
  });
});
