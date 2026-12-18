import { AnalyticsOverviewWireSchema, wire } from '@revamp/validation';
import { lines } from '../define.js';
import type { OperationDef } from '../types.js';

export const analyticsOperations: OperationDef[] = [
  {
    method: 'get',
    path: '/analytics/overview',
    tag: 'Analytics',
    operationId: 'getAnalyticsOverview',
    summary: "The studio's lead funnel, email opens and clicks, and mean audit score",
    description: lines(
      "Read only, for every role, and only the caller's own studio's records. `leads.byStatus` has every status, 0 when",
      'no lead has it. `emails.sent` counts simulated sends (REV-221: recorded in the outbox, nothing is delivered);',
      '`openRate` and `clickRate` are `opened / sent` and `clicked / sent` as 0..1 and are 0 while `sent` is 0, so the',
      'client shows "no data" instead of 0 %. `score.average` is the mean of the numeric `totalScore` of the studio\'s',
      'leads, to one decimal, 0 while `scoredLeads` is 0. All numbers are computed in code from stored records, never',
      'by a model.',
    ),
    responses: {
      '200': {
        description: 'The overview',
        content: { 'application/json': { schema: wire.envelope(AnalyticsOverviewWireSchema) } },
      },
      '401': 'Unauthenticated',
    },
  },
];
