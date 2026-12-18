import { z } from 'zod';
import { LeadStatusWireSchema } from './leads.js';
import { dateTime, email, integer, ObjectIdWireSchema } from './common.js';

/** `ISenderView`: what `GET /outreach/sender` and `PUT /organization/sender` answer (`data`) */
export const SenderViewWireSchema = z.object({
  configured: z.boolean(),
  name: z.string().max(100).optional(),
  address: email().optional(),
});

/** `IOutboxView`: the simulated message `GET /outreach/{id}/outbox` answers (`data`) */
export const OutboxViewWireSchema = z.object({
  from: z.string().meta({ example: '"Smile Studio" <hello@smile-studio.example>' }),
  to: email(),
  subject: z.string(),
  headers: z.record(z.string(), z.string()),
  html: z.string(),
  text: z.string(),
  deliveryMode: z.enum(['SIMULATED']),
  sentAt: dateTime(),
});

/** `IEmailTestJobResult`: what `POST /outreach/{id}/test` answers (`data`) */
export const TestEmailResultWireSchema = z.object({
  to: email(),
  from: z.string().meta({ example: '"Smile Studio" <hello@smile-studio.example>' }),
  subject: z.string(),
  simulated: z.literal(true),
});

/** `IOutreachDraftSaved`: what `PUT /outreach/{id}/draft` answers (`data`) */
export const OutreachDraftSavedWireSchema = z.object({
  leadId: ObjectIdWireSchema,
  savedAt: dateTime(),
});

/** `IAnalyticsOverview`: what `GET /analytics/overview` answers (`data`) */
export const AnalyticsOverviewWireSchema = z.object({
  leads: z.object({
    total: integer(),
    byStatus: z
      .record(LeadStatusWireSchema, integer())
      .describe('Count per status; every status is present, 0 when no lead has it'),
  }),
  emails: z.object({
    sent: integer().describe('Simulated sends recorded in the outbox (REV-221), not deliveries'),
    opened: integer(),
    clicked: integer(),
    openRate: z.number().min(0).max(1).describe('opened / sent; 0 while sent is 0'),
    clickRate: z.number().min(0).max(1).describe('clicked / sent; 0 while sent is 0'),
  }),
  score: z.object({
    scoredLeads: integer(),
    average: z
      .number()
      .min(0)
      .describe('Mean audit score of the scored leads, 1 decimal; 0 while none'),
  }),
});
