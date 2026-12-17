import { z } from 'zod';
import { ObjectIdWireSchema, dateTime, integer, anyObject, versionKey } from './common.js';
import { NicheWireSchema } from './leads.js';

export const PlatformAuditRequestWireSchema = z.object({
  auditId: ObjectIdWireSchema,
  businessId: ObjectIdWireSchema,
  status: z.enum(['QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED']),
  queued: z.boolean().describe('True when this request queued a new job'),
});

export const PlatformAuditWireSchema = z
  .object({
    auditId: ObjectIdWireSchema,
    businessId: ObjectIdWireSchema.optional(),
    status: z.enum(['QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED']),
    scores: anyObject()
      .describe('Same pillar scores as `Audit.scores`; a failed measurement is absent')
      .optional(),
    measurementErrors: z.array(
      z.object({
        measurement: z.enum(['performance', 'accessibility', 'standards', 'design']),
        message: z.string(),
      }),
    ),
    completedAt: dateTime().optional(),
    errorMessage: z.string().optional(),
  })
  .describe('The result of a platform audit (an `Audit` with no `leadId`)');

export const FailedRefundWireSchema = z
  .object({
    reservationId: z.string(),
    tenantId: z.string().describe('The studio that paid'),
    lotId: z.string(),
    amountCents: integer().min(0),
    currency: z.string().meta({ example: 'EUR' }),
    attempts: integer().describe('Retries made after the first refund (3)'),
    reason: z
      .string()
      .describe(
        "The latest failure's reason, Stripe's error code or the event's failure reason, if any",
      )
      .optional(),
    lastFailedAt: dateTime(),
    paymentIntentId: z.string().describe('The PaymentIntent to look up in Stripe'),
  })
  .describe('A full refund whose three retries failed (REV-241). No card data.');

export const PlatformScanWireSchema = z
  .object({
    _id: ObjectIdWireSchema,
    niche: NicheWireSchema,
    city: z.string().max(100),
    cityKey: z
      .string()
      .describe(
        'The city as the scans compare it (lower case, no accents); one live scan per niche and key',
      ),
    trigger: z.enum(['demand', 'admin']),
    demandStudios: integer()
      .min(0)
      .describe('With `trigger: demand`: how many distinct studios wanted the area')
      .optional(),
    status: z
      .enum(['QUEUED', 'RUNNING', 'DONE', 'FAILED'])
      .describe('`QUEUED` to `RUNNING` or `FAILED`; `RUNNING` to `DONE` or `FAILED`'),
    counts: z.object({
      found: integer().min(0),
      eligible: integer().min(0),
      audited: integer().min(0).describe('Platform audits queued'),
      skipped: integer().min(0),
      lots: integer().min(0),
    }),
    requestedBy: ObjectIdWireSchema.describe('The admin who asked for an `admin` scan').optional(),
    error: z.string().max(500).optional(),
    startedAt: dateTime().optional(),
    finishedAt: dateTime().optional(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
    __v: versionKey(),
  })
  .describe(
    '`IPlatformScan` in `@revamp/shared-types`. One scan of a niche and a city; platform-owned, never shown to a studio.',
  );

export const PlatformEmailWireSchema = z
  .object({
    id: ObjectIdWireSchema,
    kind: z.enum(['OWNER_CONFIRMATION']),
    deliveryMode: z.enum(['SIMULATED']),
    from: z.string(),
    to: z.string(),
    subject: z.string(),
    text: z.string(),
    createdAt: dateTime(),
  })
  .describe(
    "A message of the platform's simulated outbox, text only. Mirrors `IPlatformEmailView`.",
  );
