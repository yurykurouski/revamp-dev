import { describe, expect, it } from 'vitest';
import { SimulationRequestSchema } from '../src/index.js';

describe('SimulationRequestSchema', () => {
  it('fills the defaults', () => {
    expect(SimulationRequestSchema.parse({})).toEqual({
      seed: 42,
      lots: 600,
      studios: 20,
      releases: 60,
    });
  });

  it('accepts the bounds', () => {
    expect(
      SimulationRequestSchema.safeParse({ seed: 0, lots: 50, studios: 2, releases: 5 }).success,
    ).toBe(true);
    expect(
      SimulationRequestSchema.safeParse({
        seed: 2 ** 31 - 1,
        lots: 2000,
        studios: 100,
        releases: 200,
      }).success,
    ).toBe(true);
  });

  it.each([
    { seed: -1 },
    { seed: 2 ** 31 },
    { seed: 1.5 },
    { lots: 49 },
    { lots: 2001 },
    { studios: 1 },
    { studios: 101 },
    { releases: 4 },
    { releases: 201 },
    { lots: '500' },
    { extra: 1 },
  ])('rejects %j', (body) => {
    expect(SimulationRequestSchema.safeParse(body).success).toBe(false);
  });
});
