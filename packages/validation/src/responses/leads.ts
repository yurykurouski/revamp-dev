import { z } from 'zod';
import { LEAD_STATUSES } from '@revamp/shared-types';
import { integer } from './common.js';

export const LeadStatusWireSchema = z
  .enum(LEAD_STATUSES)
  .describe(
    'Lead lifecycle; allowed moves are `LEAD_TRANSITIONS` in `@revamp/validation` (see `guides/concepts.md`)',
  );

/** `ILeadStats` */
export const LeadStatsWireSchema = z.object({
  total: integer(),
  byStatus: z
    .record(z.string(), integer())
    .describe('Count per status; statuses with no lead are absent'),
});
