import { z } from 'zod';
import { dateTime, email } from './common.js';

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
