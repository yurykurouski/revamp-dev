import { z } from 'zod';
import { integer } from './common.js';

export const SimulationRuleMetricsWireSchema = z
  .object({
    revenueCents: integer(),
    soldCount: integer(),
    unsoldShare: z
      .number()
      .min(0)
      .max(1)
      .describe('Unsold lots over the lots whose whole listing window ends inside the horizon'),
    buyerHHI: z
      .number()
      .min(0)
      .max(1)
      .describe('Herfindahl index of purchase counts across studios'),
    topBuyerShare: z.number().min(0).max(1),
    overpaidShare: z.number().min(0).max(1).describe('Purchases priced above their realized value'),
    overpaymentCents: z
      .number()
      .describe(
        'The mean overpayment of the purchases priced above their value, in minor units: a fraction of a cent is possible',
      ),
    meanSurplusCents: z.number(),
    capBoundShare: z
      .number()
      .min(0)
      .max(1)
      .describe('Buying turns cut short by the rights limit rather than the price'),
    thin: z
      .boolean()
      .describe(
        'Fewer than 30 sales or a single buyer; too thin to compare and left out of the summary',
      ),
  })
  .describe(
    "`ISimulationRuleMetrics` in `@revamp/shared-types`. Money in cents of the report's `currency`.",
  );

export const SimulationScenarioWireSchema = z
  .object({
    name: z.string(),
    valueSigma: z.number(),
    maskSigma: z.number(),
    rightsLimit: integer()
      .nullable()
      .describe('Most contact rights a studio holds at once; null means no limit'),
    meanBudgetCents: integer().describe('Mean studio budget per release slot'),
    listingCutOff: integer().describe(
      'Lots released so late that the horizon ends before their listing window; not counted as unsold',
    ),
    results: z.object({
      audit: SimulationRuleMetricsWireSchema,
      flat: SimulationRuleMetricsWireSchema,
      declining: SimulationRuleMetricsWireSchema,
    }),
  })
  .describe(
    '`ISimulationScenario`. One combination of the sensitivity axes; all three rules run on the same lots, studios and estimates.',
  );

export const SimulationReportWireSchema = z
  .object({
    params: z.object({
      seed: integer().min(0).max(2147483647),
      lots: integer().min(50).max(2000),
      studios: integer().min(2).max(100),
      releases: integer().min(5).max(200),
    }),
    currency: z
      .string()
      .describe('ISO 4217 code of the price settings used; every amount is in cents of it')
      .meta({ example: 'EUR' }),
    assumptions: z.array(z.string()).describe('Every assumption of the run, in English'),
    scenarios: z.array(SimulationScenarioWireSchema),
    summary: z
      .array(z.string())
      .describe(
        'One sentence per scenario naming the highest revenue and the lowest unsold and overpaid shares, in English',
      ),
  })
  .describe('`ISimulationReport` in `@revamp/shared-types`. Synthetic, not market data.');
