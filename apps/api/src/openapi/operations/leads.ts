import { LeadStatsWireSchema, wire } from '@revamp/validation';
import type { OperationDef } from '../types.js';

export const leadOperations: OperationDef[] = [
  {
    method: 'get',
    path: '/leads/stats',
    tag: 'Leads',
    operationId: 'getLeadStats',
    summary: 'Counts by status across the whole pipeline',
    description: "Ignores the list filters; the source of the dashboard's KPI cards.",
    responses: {
      '200': {
        description: 'Total and per-status counts',
        content: {
          'application/json': {
            schema: wire.envelope(LeadStatsWireSchema),
            example: {
              success: true,
              data: {
                total: 37,
                byStatus: {
                  QUEUED: 2,
                  AUDITED: 5,
                  NEEDS_APPROVAL: 9,
                  SENT: 12,
                  OPENED: 6,
                  REJECTED: 3,
                },
              },
            },
          },
        },
      },
      '401': 'Unauthenticated',
    },
  },
];
