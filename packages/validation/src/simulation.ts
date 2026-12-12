import { z } from 'zod';

/** Bounds of a market simulation run (REV-239); the same for the admin route and the CLI so a request cannot run long */
export const SIMULATION_LIMITS = {
  seed: { min: 0, max: 2 ** 31 - 1 },
  lots: { min: 50, max: 2000 },
  studios: { min: 2, max: 100 },
  releases: { min: 5, max: 200 },
} as const;

/** Body of `POST /admin/simulations`; every field optional, defaults are the report's defaults */
export const SimulationRequestSchema = z
  .object({
    seed: z
      .number()
      .int()
      .min(SIMULATION_LIMITS.seed.min)
      .max(SIMULATION_LIMITS.seed.max)
      .default(42),
    lots: z
      .number()
      .int()
      .min(SIMULATION_LIMITS.lots.min)
      .max(SIMULATION_LIMITS.lots.max)
      .default(600),
    studios: z
      .number()
      .int()
      .min(SIMULATION_LIMITS.studios.min)
      .max(SIMULATION_LIMITS.studios.max)
      .default(20),
    releases: z
      .number()
      .int()
      .min(SIMULATION_LIMITS.releases.min)
      .max(SIMULATION_LIMITS.releases.max)
      .default(60),
  })
  .strict();
export type SimulationRequest = z.infer<typeof SimulationRequestSchema>;
