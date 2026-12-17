import { z } from 'zod';
import { ObjectIdWireSchema, idAlias, dateTime, uri, anyObject, lines } from './common.js';

export const AuditScoresWireSchema = z
  .object({
    total: z.number(),
    performance: z.number().optional(),
    accessibility: z.number().optional(),
    standards: z.number().optional(),
    design: z
      .number()
      .describe('Absent when the design critique is the templated fallback')
      .optional(),
  })
  .describe(
    'Pillar scores 0–100; `total` is weighted over the pillars that were measured. Mirrors `IAuditScores`.',
  );

export const WebVitalsWireSchema = z
  .object({
    lcp: z.number().describe('Largest Contentful Paint, ms').optional(),
    cls: z.number().describe('Cumulative Layout Shift').optional(),
  })
  .describe(
    'Read in the page by a buffered PerformanceObserver; no Lighthouse runs. Mirrors `IWebVitals`.',
  );

export const MeasurementErrorWireSchema = z
  .object({
    measurement: z.enum(['performance', 'accessibility', 'standards', 'design']),
    message: z.string(),
  })
  .describe(
    'A measurement that failed; its value is absent from the audit. Mirrors `IMeasurementError`.',
  );

export const AuditWireSchema = z
  .object({
    _id: ObjectIdWireSchema,
    id: idAlias(),
    leadId: ObjectIdWireSchema.describe('Absent on a platform audit (REV-232)').optional(),
    businessId: ObjectIdWireSchema.optional(),
    status: z.enum(['QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED']),
    scores: AuditScoresWireSchema.optional(),
    webVitals: WebVitalsWireSchema.optional(),
    standardsChecks: anyObject()
      .describe('HTTPS, viewport, meta description, single H1, …')
      .optional(),
    a11ySummary: anyObject().optional(),
    axeViolations: z.array(anyObject()).optional(),
    measurementErrors: z.array(MeasurementErrorWireSchema).optional(),
    designCritique: anyObject()
      .describe("Vision model's critique (validated by `DesignCritiqueOutputSchema`)")
      .optional(),
    extractedBrandTokens: anyObject().optional(),
    extractedContacts: anyObject()
      .describe('Phones, emails, address found in the DOM by code')
      .optional(),
    extractedContent: anyObject().optional(),
    extractedServices: z.array(z.string()).optional(),
    siteComplexity: anyObject().optional(),
    siteEra: anyObject().optional(),
    screenshotUrls: z
      .object({
        // The model's default is an empty string: a QUEUED or PROCESSING audit has no screenshot yet
        desktopOriginal: z.union([uri(), z.literal('')]).optional(),
        mobileOriginal: z.union([uri(), z.literal('')]).optional(),
        desktopFull: uri().optional(),
        mobileFull: uri().optional(),
        comparisonBanner: uri().optional(),
      })
      .optional(),
    siteEraError: z
      .string()
      .describe('Why the site era could not be read; `siteEra` is then absent')
      .optional(),
    aiFallbackUsed: z
      .boolean()
      .describe('True when the design critique is the templated fallback')
      .optional(),
    cookieBannerHandled: z
      .object({ desktop: z.string().optional(), mobile: z.string().optional() })
      .describe('How the crawler handled the cookie banner in each capture context')
      .optional(),
    errorMessage: z.string().optional(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
    completedAt: dateTime().optional(),
  })
  .describe(
    lines(
      '`IAudit` in `@revamp/shared-types`. Every number is measured by code (Playwright, axe-core, in-page web vitals);',
      'a measurement that failed is **absent** and listed in `measurementErrors`, never replaced by a stand-in value.',
      'Nested objects are summarised here; their full shape is in `database-expertise.md` §4.2.',
    ),
  );
