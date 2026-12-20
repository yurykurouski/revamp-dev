import { z } from 'zod';
import {
  OFFER_KINDS,
  STANDARDS_CHECKS,
  type ISiteComplexity,
  type OfferKind,
  type SiteComplexityClass,
} from '@revamp/shared-types';

// REV-124: a complex site gets the code-built SEO and web-standards offer instead of an automatic redesign MVP

export const OfferKindSchema = z.enum(OFFER_KINDS);
const StandardsCheckSchema = z.enum(STANDARDS_CHECKS);

export const StandardsFixSchema = z
  .object({
    check: StandardsCheckSchema,
    /** `<head>` markup built by code from verified data; absent = advice only */
    snippet: z.string().max(4000).optional(),
  })
  .strict();

export const StandardsOfferSchema = z
  .object({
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
      .strict(),
    failed: z.array(StandardsCheckSchema).max(STANDARDS_CHECKS.length),
    fixes: z.array(StandardsFixSchema).max(STANDARDS_CHECKS.length),
    scoreBefore: z.number().min(0).max(100).optional(),
    scoreAfter: z.number().min(0).max(100).optional(),
  })
  .strict();

/** The `complexity:<reason>` codes of an offer decision (REV-124); also the stored reasons of an owner's request (REV-302) */
export const OfferReasonsSchema = z.array(z.string().max(100)).max(20);

export const LeadOfferSchema = z
  .object({
    kind: OfferKindSchema,
    reasons: OfferReasonsSchema,
    // A Date, or the ISO string it becomes in a queue job; never null, a number or a boolean
    decidedAt: z.union([z.date(), z.string().datetime()]).pipe(z.coerce.date()),
    standards: StandardsOfferSchema.optional(),
  })
  .strict();

/** The offer kind a complexity class leads to: only a COMPLEX site gets the standards offer */
export function offerKindFor(cls?: SiteComplexityClass): OfferKind {
  return cls === 'COMPLEX' ? 'standards' : 'redesign';
}

export interface OfferDecisionInput {
  complexity?: Pick<ISiteComplexity, 'class' | 'reasons'>;
  /** The operator asked for a redesign of a complex site */
  forceRedesign?: boolean;
  /** `lead.offer?.kind`, else `redesign` when the job regenerates an existing MVP */
  currentKind?: OfferKind;
}

/** The one place that decides redesign or standards offer; called by the AI worker and, for an owner request (REV-302), the owner-preview worker */
export function decideOffer(input: OfferDecisionInput): { kind: OfferKind; reasons: string[] } {
  const cls = input.complexity?.class;
  if (input.forceRedesign) {
    return { kind: 'redesign', reasons: cls === 'COMPLEX' ? ['forced'] : [] };
  }
  if (input.currentKind === 'redesign') return { kind: 'redesign', reasons: [] };
  if (offerKindFor(cls) === 'standards') {
    return {
      kind: 'standards',
      reasons: (input.complexity?.reasons ?? []).map((r) => `complexity:${r}`),
    };
  }
  return { kind: 'redesign', reasons: [] };
}
