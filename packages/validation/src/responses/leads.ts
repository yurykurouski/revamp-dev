import { z } from 'zod';
import { ObjectIdWireSchema, idAlias, dateTime, uri, email, integer } from './common.js';
import { NicheEnumSchema } from '../niche.js';
import { LEAD_STATUSES, OFFER_KINDS, STANDARDS_CHECKS } from '@revamp/shared-types';
import { MvpCompletenessSummaryWireSchema } from './mvp.js';

export const LeadStatusWireSchema = z
  .enum(LEAD_STATUSES)
  .describe(
    'Lead lifecycle; allowed moves are `LEAD_TRANSITIONS` in `@revamp/validation` (see `guides/concepts.md`)',
  );

export const NicheWireSchema = NicheEnumSchema;

export const StandardsOfferWireSchema = z.object({
  checks: z
    .object({
      https: z.boolean().optional(),
      viewport: z.boolean().optional(),
      title: z.boolean().optional(),
      metaDescription: z.boolean().optional(),
      singleH1: z.boolean().optional(),
      favicon: z.boolean().optional(),
      structuredData: z.boolean().optional(),
      openGraph: z.boolean().optional(),
    })
    .describe("The audit's standards checks, as read; a check an old audit lacks is absent"),
  failed: z.array(z.enum(STANDARDS_CHECKS)),
  fixes: z.array(
    z.object({
      check: z.enum(STANDARDS_CHECKS),
      snippet: z
        .string()
        .describe('`<head>` markup built by code from verified data; absent means advice only')
        .optional(),
    }),
  ),
  scoreBefore: z.number().optional(),
  scoreAfter: z.number().optional(),
});

export const LeadOfferWireSchema = z
  .object({
    kind: z.enum(OFFER_KINDS),
    reasons: z
      .array(z.string())
      .describe('`complexity:<reason>` for the standards offer, `forced` for a forced redesign'),
    decidedAt: dateTime(),
    standards: StandardsOfferWireSchema.optional(),
  })
  .describe(
    '`ILeadOffer` in `@revamp/shared-types` (REV-124): a complex site gets the code-built SEO and web-standards offer instead of an automatic redesign MVP',
  );

export const LeadWireSchema = z
  .object({
    _id: ObjectIdWireSchema,
    id: idAlias(),
    tenantId: ObjectIdWireSchema.optional(),
    businessId: ObjectIdWireSchema.optional(),
    businessName: z.string(),
    originalUrl: uri(),
    domain: z.string(),
    niche: NicheWireSchema,
    city: z.string().optional(),
    contactEmail: email()
      .describe('Absent until entered or found on the site; never invented')
      .optional(),
    contactPhone: z.string().optional(),
    phoneE164: z.string().optional(),
    source: z.enum(['manual', 'osm', 'google']).optional(),
    externalId: z.string().meta({ example: 'osm:node/2918273645' }).optional(),
    operatorLocale: z.enum(['en', 'ru', 'be', 'pl', 'lt']).optional(),
    ownerName: z.string().optional(),
    countryCode: z
      .string()
      .describe(
        'REV-298: ISO 3166-1 alpha-2 country, from the discovery result, the extracted address or the domain TLD; absent when none gave one',
      )
      .optional(),
    status: LeadStatusWireSchema,
    totalScore: z.number().min(0).max(100).optional(),
    tags: z.array(z.string()),
    previewUrl: uri().optional(),
    comparisonBannerUrl: uri().optional(),
    mvpGeneratedAt: dateTime().optional(),
    generationError: z.string().optional(),
    generationFailure: z
      .object({
        code: z.enum(['MVP_PAGE_UNAVAILABLE']),
        reason: z.enum(['not_configured', 'call_failed', 'invalid_page']),
        message: z.string().optional(),
        at: dateTime(),
      })
      .describe('Why the model gave no page')
      .optional(),
    auditError: z.string().optional(),
    ownerRequestId: ObjectIdWireSchema.describe(
      "REV-257: the owner's request whose consent made this lead",
    ).optional(),
    ownerConsentedAt: dateTime().describe('REV-257: when the owner consented').optional(),
    ownerConsentEmail: z
      .string()
      .describe('REV-257: the address the owner consented for')
      .optional(),
    contactRight: z
      .object({
        expiresAt: dateTime(),
        active: z
          .boolean()
          .describe('Granted, not expired and not ended at the time of the request'),
        endedAt: dateTime().optional(),
        endReason: z.enum(['opted_out']).optional(),
      })
      .nullable()
      .describe(
        "The studio's newest contact right on the lead's business (REV-228); null when it has none. Never another studio's right.",
      )
      .optional(),
    outreachError: z
      .object({
        code: z.enum(['CONTACT_RIGHT_EXPIRED', 'CONTACT_OPTED_OUT']),
        message: z.string().max(500),
        at: dateTime(),
      })
      .describe(
        'Why the email worker stopped a send and returned the lead to review (REV-226); cleared by the next approval',
      )
      .optional(),
    outreachDraft: z
      .object({
        subject: z.string().max(300),
        preheader: z.string().max(300).optional(),
        body: z.string().max(20000),
        savedAt: dateTime(),
      })
      .describe(
        "The operator's saved outreach draft: template text with `{{variables}}`, not rendered (REV-196)",
      )
      .optional(),
    siteComplexity: z
      .enum(['ONE_PAGE_BROCHURE', 'SMALL_MULTI_PAGE', 'COMPLEX', 'UNKNOWN'])
      .optional(),
    onePageBrochure: z.boolean().optional(),
    offer: LeadOfferWireSchema.optional(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  })
  .describe('`ILead` in `@revamp/shared-types`; dates are ISO strings');

export const LeadListItemWireSchema = LeadWireSchema.extend({
  completeness: MvpCompletenessSummaryWireSchema.optional(),
});

export const LeadStatsWireSchema = z.object({
  total: integer(),
  byStatus: z
    .record(z.string(), integer())
    .describe('Count per status; statuses with no lead are absent'),
});

export const PaginationWireSchema = z.object({
  total: integer().describe('Leads matching the filters'),
  page: integer(),
  limit: integer(),
  totalPages: integer(),
});
