import { z } from 'zod';
import { dateTime, uri, integer, lines } from './common.js';
import { AuditScoresWireSchema, WebVitalsWireSchema, MeasurementErrorWireSchema } from './audit.js';
import { NicheWireSchema, StandardsOfferWireSchema } from './leads.js';

export const OwnerRequestStatusWireSchema = z
  .enum([
    'AUDITING',
    'AUDITED',
    'CONFIRMATION_SENT',
    'CONFIRMED',
    'CONSENTED',
    'WITHDRAWN',
    'FAILED',
    'EXPIRED',
  ])
  .describe(
    "The states of an owner's request; allowed moves are `OWNER_REQUEST_TRANSITIONS` in `@revamp/validation`. Mirrors `OwnerRequestStatus`.",
  );

export const OwnerAuditSummaryWireSchema = z
  .object({
    status: z.enum(['QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED']),
    scores: AuditScoresWireSchema.optional(),
    webVitals: WebVitalsWireSchema.optional(),
    measurementErrors: z.array(MeasurementErrorWireSchema),
    completedAt: dateTime().optional(),
    errorMessage: z.string().optional(),
  })
  .describe(
    lines(
      'What the owner sees of the audit: only deterministic measurements, never a studio, a right or a lot.',
      'Mirrors `IOwnerAuditSummary`.',
    ),
  );

export const OwnerPreviewViewWireSchema = z
  .object({
    status: z.enum(['QUEUED', 'WAITING', 'GENERATING', 'READY', 'FAILED', 'DELETED']),
    url: uri().describe('Only while `READY`').optional(),
    waitingUntil: dateTime()
      .describe('Only while `WAITING`: when the daily limit resets')
      .optional(),
    attempts: integer().describe('Generations used so far (at most 3)'),
    canRetry: z.boolean(),
    message: z.string().optional(),
    offer: z
      .object({
        reasons: z.array(z.string()),
        standards: StandardsOfferWireSchema,
      })
      .describe(
        'Only while `READY` on a complex site (REV-302): the SEO and web-standards offer instead of a prototype; `url` is then absent',
      )
      .optional(),
  })
  .describe(
    lines(
      'What the owner sees of the prototype: never the stored error text, a studio, a lot or the storage key.',
      'Mirrors `IOwnerPreviewView`.',
    ),
  );

export const OwnerCheckViewWireSchema = z
  .object({
    status: OwnerRequestStatusWireSchema,
    domain: z.string(),
    niche: NicheWireSchema,
    city: z.string(),
    expiresAt: dateTime(),
    audit: OwnerAuditSummaryWireSchema,
    contactOptions: z
      .object({
        siteEmail: z.string().describe('The address found on the site, if any').optional(),
        domain: z.string().describe('The business domain'),
      })
      .describe('The addresses the owner may pick (REV-255); present from `AUDITED` on')
      .optional(),
    confirmation: z
      .object({
        email: z.string(),
        expiresAt: dateTime(),
        confirmedAt: dateTime().optional(),
      })
      .describe('The address a confirmation was recorded for (REV-255); never the token')
      .optional(),
    preview: OwnerPreviewViewWireSchema.describe(
      'The prototype (REV-256); present while the request is `CONFIRMED` or `CONSENTED`, not after a withdrawal',
    ).optional(),
    consentOffer: z
      .object({
        textVersion: z.enum(['v1', 'v2', 'v3']),
        language: z
          .enum(['en', 'ru', 'be', 'pl', 'lt'])
          .describe('The language `text` is in (REV-176)'),
        text: z.string(),
      })
      .describe(
        'REV-257: only while `CONFIRMED`; the text is rendered with the confirmed address, exactly what is stored on consent. REV-176: in the language of the `lang` query (`en` by default)',
      )
      .optional(),
    canConsent: z.boolean().describe('REV-257: present with `consentOffer`').optional(),
    consent: z
      .object({
        at: dateTime(),
        textVersion: z.string(),
        language: z
          .enum(['en', 'ru', 'be', 'pl', 'lt'])
          .describe('REV-176: the language of the stored text; missing on `v1` and `v2` (English)')
          .optional(),
        email: z.string(),
        text: z.string().describe('The exact stored text (REV-259)'),
        withdrawnAt: dateTime().optional(),
      })
      .describe(
        'REV-257: `CONSENTED` and `WITHDRAWN` only. Never a placement, lot, right or studio',
      )
      .optional(),
    canWithdraw: z
      .boolean()
      .describe(
        'REV-258: true only while `CONSENTED`; the page points the owner to the emailed withdrawal link (the view token cannot withdraw)',
      )
      .optional(),
  })
  .describe("The owner's request as the public page shows it. Mirrors `IOwnerCheckView`.");

export const OwnerCheckCreatedWireSchema = OwnerCheckViewWireSchema.extend({
  viewToken: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .describe('The credential of every `/public/checks/{viewToken}` call; only its hash is stored'),
}).describe('The request plus the view token, shown once. Mirrors `IOwnerCheckCreated`.');

export const OwnerCaptchaConfigWireSchema = z
  .object({
    siteKey: z.string().describe('The Turnstile site key the browser renders its widget with'),
  })
  .describe('Mirrors `IOwnerCaptchaConfig`.');

export const OwnerConfirmationRecordedWireSchema = z
  .object({
    status: z.enum(['CONFIRMATION_SENT']),
    confirmation: z.object({
      email: z.string(),
      expiresAt: dateTime(),
    }),
  })
  .describe(
    'The message was recorded in the simulated outbox, not delivered. Mirrors `IOwnerConfirmationRecorded`.',
  );

export const OwnerWithdrawalViewWireSchema = z
  .object({
    state: z.enum(['CONSENTED', 'WITHDRAWN', 'NOT_CONSENTED']),
    domain: z.string(),
    consentedAt: dateTime().optional(),
    withdrawnAt: dateTime().optional(),
  })
  .describe('Never a right, studio, lot or refund. Mirrors `IOwnerWithdrawalView`.');
