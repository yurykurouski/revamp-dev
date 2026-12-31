// ==============================================================================
// Revamp SaaS Shared Types & Interfaces
// ==============================================================================

// 0. JSON transport
/**
 * A domain type as it arrives over the API's JSON (REV-67): every `Date` becomes its ISO string,
 * recursively. Ids are already strings in the domain types. Clients type responses with it instead
 * of redeclaring the server shapes.
 */
export type Serialized<T> = T extends Date
  ? string
  : T extends ReadonlyArray<infer U>
    ? Serialized<U>[]
    : T extends object
      ? { [K in keyof T]: Serialized<T[K]> }
      : T;

// 1. Common Enums and Statuses
export type NicheType =
  | 'dental'
  | 'auto'
  | 'legal'
  | 'beauty'
  | 'construction'
  | 'medical'
  | 'restaurant'
  | 'fitness'
  | 'real_estate'
  | 'other';

/**
 * Every status a lead can be in (REV-62). Only statuses something in the API or the workers writes
 * are listed; the allowed moves between them are `LEAD_TRANSITIONS` in `@revamp/validation`.
 * After dispatch the lead is `SENT` (spec.md once called it `DISPATCHED`).
 */
export const LEAD_STATUSES = [
  'QUEUED',
  'AUDITING',
  'AUDIT_FAILED',
  'AUDITED',
  'GENERATING',
  'NEEDS_APPROVAL',
  'SCHEDULED',
  'SENT',
  'OPENED',
  'CLICKED',
  'ENGAGED',
  'REJECTED',
  'UNSUBSCRIBED',
] as const;

export type LeadStatus = (typeof LEAD_STATUSES)[number];

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * The plain-text draft as HTML: escaped, with its line breaks and a hidden preheader kept. The test
 * send and the approved outreach both use it, so both emails look the same (REV-60, REV-72)
 */
export function draftToHtml(body: string, preheader?: string): string {
  const hiddenPreheader = preheader
    ? `<div style="display:none;max-height:0;overflow:hidden;">${escapeHtml(preheader)}</div>\n`
    : '';
  const paragraphs = body
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`)
    .join('\n');
  return `${hiddenPreheader}${paragraphs}`;
}

/** Pipeline-wide lead counts from GET /api/v1/leads/stats; ignores list filters (REV-43) */
export interface ILeadStats {
  total: number;
  byStatus: Partial<Record<LeadStatus, number>>;
}

/** GET /api/v1/analytics/overview (REV-196): the studio's own counts. Rates are 0..1 and 0 while their denominator is 0 */
export interface IAnalyticsOverview {
  leads: { total: number; byStatus: Record<LeadStatus, number> };
  /** `sent` counts simulated sends (REV-221): an email recorded in the outbox, never a delivery */
  emails: { sent: number; opened: number; clicked: number; openRate: number; clickRate: number };
  score: { scoredLeads: number; average: number };
}

/** PUT /api/v1/outreach/:id/draft answer (REV-196) */
export interface IOutreachDraftSaved {
  leadId: string;
  savedAt: string | Date;
}

export type AuditStatus = 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'FAILED';

export type EmailCampaignStatus =
  | 'DRAFT'
  | 'NEEDS_APPROVAL'
  | 'APPROVED'
  | 'SCHEDULED'
  | 'SENDING'
  | 'DELIVERED'
  | 'BOUNCED'
  | 'REJECTED'
  | 'UNSUBSCRIBED';

// REV-298: country rules for marketing email. The rule table lives in `@revamp/validation` (email-marketing-rules.ts)
/** `CONSENT_REQUIRED`: prior consent of the owner (Poland); `LEGAL_PERSON_ONLY`: a company may be emailed, a sole trader needs consent (Lithuania); `LEGITIMATE_INTEREST`: GDPR legitimate interest with an opt-out (every other or unknown country) */
export const EMAIL_MARKETING_RULES = [
  'CONSENT_REQUIRED',
  'LEGAL_PERSON_ONLY',
  'LEGITIMATE_INTEREST',
] as const;
export type EmailMarketingRule = (typeof EMAIL_MARKETING_RULES)[number];

/** What a rule decides for one lead: approve, needs the owner's consent first, or needs the operator to confirm the business is a company */
export const EMAIL_MARKETING_OUTCOMES = [
  'ALLOWED',
  'CONSENT_REQUIRED',
  'LEGAL_PERSON_CONFIRMATION_REQUIRED',
] as const;
export type EmailMarketingOutcome = (typeof EMAIL_MARKETING_OUTCOMES)[number];

/** REV-298: why an approved email was allowed, stored on its campaign */
export interface IEmailLegalBasis {
  rule: EmailMarketingRule;
  country?: string;
  /** Set when the operator confirmed it (Lithuania without consent) */
  recipientIsLegalPerson?: boolean;
  /** The consented owner request the studio's right was made under */
  consentRequestId?: string;
}

// 2. Lead Domain Entity
export interface ILeadContacts {
  phone?: string;
  email: string;
  address?: string;
  workingHours?: string;
}

/** The dashboard's interface languages (REV-24); the operator's language for model-written review text (REV-162) */
export const OPERATOR_LOCALES = ['en', 'ru', 'be', 'pl', 'lt'] as const;
export type OperatorLocale = (typeof OPERATOR_LOCALES)[number];

/** Each operator locale's English name, as the page model is told which language to write in */
export const OPERATOR_LOCALE_NAMES: Record<OperatorLocale, string> = {
  en: 'English',
  ru: 'Russian',
  be: 'Belarusian',
  pl: 'Polish',
  lt: 'Lithuanian',
};

/** Codes of `Lead.outreachError`; REV-227 added CONTACT_OPTED_OUT (REV-226) */
export const LEAD_OUTREACH_ERROR_CODES = ['CONTACT_RIGHT_EXPIRED', 'CONTACT_OPTED_OUT'] as const;
export type LeadOutreachErrorCode = (typeof LEAD_OUTREACH_ERROR_CODES)[number];

/** The reason an approved send was returned to review, shown to the operator (REV-226) */
export interface ILeadOutreachError {
  code: LeadOutreachErrorCode;
  message: string;
  at: string | Date;
}

/** The operator's saved outreach draft: template text with `{{variables}}`, not rendered HTML (REV-196) */
export interface IOutreachDraft {
  subject: string;
  preheader?: string;
  body: string;
  savedAt: string | Date;
}

export interface ILead {
  _id: string;
  /** The studio this lead belongs to (REV-208) */
  tenantId?: string;
  /** The shared business this lead pursues (REV-208) */
  businessId?: string;
  businessName: string;
  originalUrl: string;
  domain: string;
  niche: NicheType;
  city?: string;
  /** Absent until the operator enters one or the audit finds one on the site (REV-45) */
  contactEmail?: string;
  contactPhone?: string;
  /** contactPhone in E.164 form, when it is written internationally; used to match discovered businesses (REV-35) */
  phoneE164?: string;
  /** Where the lead came from; absent on leads created before REV-35 */
  source?: LeadSource;
  /** Maps listing the lead was imported from, e.g. `google:<place_id>` or `osm:node/123` (REV-35) */
  externalId?: string;
  /** The dashboard language of the operator who added the lead; the first MVP's design changes are written in it (REV-162) */
  operatorLocale?: OperatorLocale;
  ownerName?: string;
  /** REV-298: the business's country, ISO 3166-1 alpha-2, from deterministic data only; absent when none was found */
  countryCode?: string;
  status: LeadStatus;
  totalScore?: number;
  tags: string[];
  previewUrl?: string;
  comparisonBannerUrl?: string;
  /** When the current MVP was last deployed; used to cache-bust the preview (REV-31) */
  mvpGeneratedAt?: string | Date;
  /** Why the last MVP generation failed; cleared when a new run starts (REV-31) */
  generationError?: string;
  /** The code and reason of a generation the model could not make (REV-132, REV-138) */
  generationFailure?: IMvpRenderFailure;
  /** Why the last audit failed for good, as one readable line; cleared when a new audit is queued (REV-44) */
  auditError?: string;
  /** Why outreach was returned to review at send time; cleared by the next approval (REV-226) */
  outreachError?: ILeadOutreachError;
  /** The draft the operator saved while the lead awaits approval; approval still takes the editor's text (REV-196) */
  outreachDraft?: IOutreachDraft;
  /** REV-257: the owner's consent, set on the one studio with the right (never on another studio's lead) */
  ownerRequestId?: string;
  ownerConsentedAt?: string | Date;
  ownerConsentEmail?: string;
  /** The studio's newest right on this lead's business; set by the list and detail endpoints, `null` when it has none (REV-228) */
  contactRight?: IContactRightView | null;
  /** Complexity class from the latest audit, copied here for list sorting and filtering (REV-38) */
  siteComplexity?: SiteComplexityClass;
  /** Set when the latest audit found a one-page brochure site; these leads sort first (REV-38) */
  onePageBrochure?: boolean;
  /** What the lead is offered: a redesign MVP or, for a complex site, the SEO and web-standards offer (REV-124) */
  offer?: ILeadOffer;
  createdAt: string | Date;
  updatedAt: string | Date;
}

// 3. Audit Domain Entity
/**
 * Pillar scores, 0 - 100. A pillar whose measurement failed is absent, never filled with a stand-in
 * value, and `total` is weighted over the pillars that were measured (REV-100)
 */
export interface IAuditScores {
  total: number;
  /** Absent when the design critique is the templated fallback, not the Vision model's (REV-101) */
  design?: number;
  accessibility?: number;
  performance?: number;
  standards?: number;
}

/**
 * Audit measurements that can fail on their own without failing the audit (REV-100). `design` is the
 * Vision model's critique: when it fails, the critique is a template and its ratings are not scored (REV-101).
 * Audits from before REV-141 may also list `sections`, the removed section grouping; nothing reads it.
 */
export const AUDIT_MEASUREMENTS = ['performance', 'accessibility', 'standards', 'design'] as const;
export type AuditMeasurement = (typeof AUDIT_MEASUREMENTS)[number];

/** A measurement the audit could not take, and why; its values are left out of the audit */
export interface IMeasurementError {
  measurement: AuditMeasurement;
  message: string;
}

/**
 * Web vitals read in the page by a buffered PerformanceObserver; no Lighthouse runs (REV-102, stored as
 * `lighthouseMetrics` before). Values the audit did not measure are absent (REV-100); Speed Index and
 * INP are not stored because a headless page load cannot measure them (REV-105)
 */
export interface IWebVitals {
  lcp?: number; // ms
  cls?: number;
}

/** The web standards and SEO checks behind `scores.standards` (spec 3.1.3.2, REV-102, REV-118) */
export interface IStandardsChecks {
  https: boolean;
  viewport: boolean;
  title: boolean;
  /** A non-empty `<meta name="description">` (REV-118); absent on audits made before it */
  metaDescription?: boolean;
  /** Exactly one `<h1>` with text (REV-118); absent on audits made before it */
  singleH1?: boolean;
  /** An icon link in the page, or a working `/favicon.ico` */
  favicon: boolean;
  /** Schema.org markup (JSON-LD or microdata) */
  structuredData: boolean;
  /** At least one OpenGraph `og:` meta tag */
  openGraph: boolean;
}

/** Every standards check, in the order the dashboard lists them */
export const STANDARDS_CHECKS = [
  'https',
  'viewport',
  'title',
  'metaDescription',
  'singleH1',
  'favicon',
  'structuredData',
  'openGraph',
] as const satisfies readonly (keyof IStandardsChecks)[];
export type StandardsCheck = (typeof STANDARDS_CHECKS)[number];

/** Points per standards check (spec 3.1.3.2, REV-118); they add up to 100 */
export const STANDARDS_POINTS: Record<StandardsCheck, number> = {
  https: 20,
  viewport: 20,
  title: 10,
  metaDescription: 10,
  singleH1: 10,
  favicon: 10,
  structuredData: 10,
  openGraph: 10,
};

/**
 * The published MVP's standards checks (REV-118), read by code from the page the deploy uploaded with the same
 * checks as the audit. Serving over HTTPS depends on where the MVP is deployed, so its `https` is HTTPS-readiness:
 * the page loads nothing over plain http
 */
export interface IMvpStandards {
  checks: Required<IStandardsChecks>;
  score: number;
}

/**
 * The published MVP's web vitals (REV-119): the uploaded page loaded in the audit's mobile profile and read with the
 * audit's in-page reader. It is served from the demo host, not the business's own hosting. A value the page did not
 * report is absent and `error` says why; no other timing stands in for it.
 */
export interface IMvpPerformance {
  /** Absent when the page reported no value (see `error`) */
  webVitals?: IWebVitals;
  /** The performance score from LCP and CLS, as the audit scores the original; absent without an LCP */
  score?: number;
  /** The host the page was loaded from */
  host: string;
  measuredAt: string | Date;
  error?: string;
}

/**
 * The MVP's search and sharing tags (REV-118), built by code from the audit's verified data only: a tag whose
 * source is missing is left out
 */
export interface IMvpSeo {
  /** The original's meta description, else its first paragraph of at least 50 characters, at most 160 characters */
  description?: string;
  /** `og:image`: the original's own og:image, else the page's first photo of at least 200 px a side, else the logo */
  image?: string;
  /** `og:locale` ("pl_PL"), only when the language tag names or implies one region */
  locale?: string;
  /** Schema.org `LocalBusiness` from the verified contacts */
  localBusiness?: {
    name: string;
    url?: string;
    telephone?: string;
    email?: string;
    address?: string;
    image?: string;
    sameAs: string[];
  };
}

/**
 * One axe-core violation as the scan reported it (REV-102). Node HTML and failure summaries are
 * truncated and nodes capped per rule, so a large page cannot overflow the audit document
 */
export interface IAxeViolation {
  id: string;
  impact?: 'minor' | 'moderate' | 'serious' | 'critical';
  description: string;
  help: string;
  helpUrl: string;
  tags: string[];
  /** Every node the rule failed on, including the ones left out of `nodes` */
  nodeCount: number;
  nodes: Array<{ target: string; html: string; failureSummary?: string }>;
}

export interface IA11yViolation {
  id: string;
  description: string;
  impact?: 'minor' | 'moderate' | 'serious' | 'critical';
  selector: string;
}

export interface IA11ySummary {
  violationsCount: number;
  contrastIssuesCount: number;
  missingAltCount: number;
  criticalViolations: IA11yViolation[];
}

export interface ICriticalFlaw {
  title: string;
  impact: string;
  recommendation: string;
}

export interface IDesignCritique {
  visualHierarchyRating: number;
  mobileFriendlinessRating: number;
  primaryCtaFound: boolean;
  datedDesignFactors: string[];
  criticalFlaws: ICriticalFlaw[];
  quickWins: string[];
}

export interface IExtractedBrandTokens {
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  fontFamilies: string[];
  logoUrl?: string;
  faviconUrl?: string;
}

// Contacts and content extracted deterministically from the original site (REV-23)
export interface ISocialLink {
  platform: string;
  url: string;
}

export interface IExtractedContacts {
  phone?: string;
  email?: string;
  address?: string;
  workingHours?: string;
  socialLinks: ISocialLink[];
}

/**
 * Where the original site's language was read from (REV-116), most specific first: `<html lang>`,
 * `<meta http-equiv="content-language">`, or a deterministic guess from the page text (en/ru/be/pl/lt).
 */
export const SITE_LANGUAGE_SOURCES = ['html', 'meta', 'text'] as const;
export type SiteLanguageSource = (typeof SITE_LANGUAGE_SOURCES)[number];

export interface ISiteContent {
  /** The original site's language tag ("pl-PL"); unset when it could not be determined (REV-25, REV-116) */
  language?: string;
  languageSource?: SiteLanguageSource;
  title?: string;
  metaDescription?: string;
  ogImage?: string;
  h1?: string;
  headings: string[];
  paragraphs: string[];
  serviceItems: Array<{ title: string; description?: string }>;
  navItems: string[];
  testimonials: Array<{ text: string; author?: string }>;
  images: string[];
  rating?: { value: number; count?: number };
  foundingYear?: number;
}

// Site complexity estimated deterministically during the audit (REV-38)
export const SITE_COMPLEXITY_CLASSES = [
  'ONE_PAGE_BROCHURE',
  'SMALL_MULTI_PAGE',
  'COMPLEX',
  'UNKNOWN',
] as const;

export type SiteComplexityClass = (typeof SITE_COMPLEXITY_CLASSES)[number];

/** The DOM facts the complexity class was derived from */
export interface ISiteComplexitySignals {
  /** Distinct same-origin pages linked from the home page (anchors, legal pages, language switches and assets excluded) */
  internalPageCount: number;
  /** A sample of those internal paths, for the operator */
  internalPages: string[];
  hasEcommerce: boolean;
  hasBooking: boolean;
  hasLogin: boolean;
  hasSearch: boolean;
  /** Client-side routed web app (hash routes or an app framework shell) */
  hasAppShell: boolean;
  sectionCount: number;
  pageHeight: number;
}

export interface ISiteComplexity {
  class: SiteComplexityClass;
  signals?: ISiteComplexitySignals;
  /** Why the class was chosen, as short machine-readable codes (e.g. `internal_pages:4`, `ecommerce`) */
  reasons: string[];
}

/** What a lead is offered (REV-124): a redesign MVP, or the code-built SEO and web-standards offer for a complex site */
export const OFFER_KINDS = ['redesign', 'standards'] as const;
export type OfferKind = (typeof OFFER_KINDS)[number];

export interface IStandardsFix {
  check: StandardsCheck;
  /** `<head>` markup built by code from verified data; absent = advice only */
  snippet?: string;
}

export interface IStandardsOffer {
  /** The audit's checks, as read */
  checks: Partial<IStandardsChecks>;
  /** Checks the audit read as false, in `STANDARDS_CHECKS` order */
  failed: StandardsCheck[];
  /** One per failed check */
  fixes: IStandardsFix[];
  /** `comparableStandardsScore` of the checks; absent when the audit has none */
  scoreBefore?: number;
  /** `scoreBefore` plus the points of the fixes with a snippet; absent with `scoreBefore` */
  scoreAfter?: number;
}

export interface ILeadOffer {
  kind: OfferKind;
  /** `complexity:<reason>` for standards; `forced` for an operator's redesign of a COMPLEX site; empty otherwise */
  reasons: string[];
  decidedAt: Date | string;
  /** Present iff `kind` is `standards` */
  standards?: IStandardsOffer;
}

export interface IScreenshotUrls {
  desktopOriginal: string;
  mobileOriginal: string;
  /** Full-page captures of the original site (whole scrollable page) */
  desktopFull?: string;
  mobileFull?: string;
  comparisonBanner?: string;
}

export interface IAudit {
  _id: string;
  /** Absent on a platform audit, one no studio's lead ran (REV-232) */
  leadId?: string;
  /** The shared business this audit measured (REV-208) */
  businessId?: string;
  status: AuditStatus;
  scores: IAuditScores;
  webVitals: IWebVitals;
  /** Absent when the page's standards could not be read (see `measurementErrors`) */
  standardsChecks?: IStandardsChecks;
  /** Absent when the accessibility scan failed (see `measurementErrors`) */
  a11ySummary?: IA11ySummary;
  /** How dated the original home page looks (REV-114); absent when it could not be read (see `siteEraError`) */
  siteEra?: ISiteEra;
  siteEraError?: string;
  /** The scan's violations (REV-102); absent when the scan failed or on audits before REV-102 */
  axeViolations?: IAxeViolation[];
  /** Measurements this audit could not take; their values are absent and the total is partial (REV-100) */
  measurementErrors?: IMeasurementError[];
  designCritique: IDesignCritique;
  extractedBrandTokens: IExtractedBrandTokens;
  screenshotUrls: IScreenshotUrls;
  aiFallbackUsed?: boolean;
  errorMessage?: string;
  extractedServices?: string[];
  extractedContacts?: IExtractedContacts;
  extractedContent?: ISiteContent;
  /** How the audit crawler handled the site's cookie banner per capture context (REV-33) */
  cookieBannerHandled?: { desktop?: string; mobile?: string };
  /** How hard the site is to replace with a one-page MVP; absent on audits before REV-38 */
  siteComplexity?: ISiteComplexity;
  createdAt: string | Date;
  completedAt?: string | Date;
}

// MVP completeness check: the generated page compared with the original site's data (REV-36)
export type CompletenessTier = 'critical' | 'important' | 'informational';

/**
 * `present` / `missing` / `altered` (found but different) apply to data the original site has;
 * `not_in_source` means the original site has no such data; `unsourced` flags contact data the
 * MVP shows that the original site doesn't (possibly made up).
 */
export type CompletenessStatus = 'present' | 'missing' | 'altered' | 'not_in_source' | 'unsourced';

export type CompletenessField =
  | 'businessName'
  | 'phone'
  | 'email'
  | 'address'
  | 'workingHours'
  | 'services'
  | 'socialLinks'
  | 'logo'
  | 'images'
  | 'testimonials'
  | 'rating'
  | 'foundingYear';

export interface ICompletenessCheck {
  field: CompletenessField;
  tier: CompletenessTier;
  status: CompletenessStatus;
  /** The value on the original site */
  originalValue?: string;
  /** What the MVP shows for it */
  mvpValue?: string;
  /** Extra detail, e.g. which services are missing */
  note?: string;
  /** Who decided the status: the LLM (its quote verified in code) or code alone (REV-37) */
  judgedBy?: 'llm' | 'code';
}

export interface IMvpCompletenessReport {
  /** `unverified` when the comparison itself failed; the checks are then empty */
  status: 'verified' | 'unverified';
  /** 0-100, weighted by tier; absent when unverified */
  score?: number;
  /** A critical field is missing, altered or unsourced */
  hasCriticalIssues: boolean;
  checks: ICompletenessCheck[];
  checkedAt: string | Date;
  error?: string;
  /** `llm` when an LLM judged the fields, `deterministic` for the code-only comparison (REV-37) */
  method?: 'llm' | 'deterministic';
  /** The model that judged the fields, when method is `llm` */
  model?: string;
  /** Why the LLM comparison fell back to code, when it did */
  llmError?: string;
}

/** The part of the report the leads list carries for the Kanban card */
export interface IMvpCompletenessSummary {
  status: IMvpCompletenessReport['status'];
  score?: number;
  hasCriticalIssues: boolean;
  /** Critical fields that are missing, altered or unsourced */
  criticalIssues: CompletenessField[];
}

export interface IMvpProject {
  /** The studio of the lead (REV-209) */
  tenantId?: string;
  _id: string;
  auditId: string;
  leadId: string;
  previewSlug: string;
  fullPreviewUrl: string;
  storageHtmlPath: string;
  comparisonBannerUrl?: string;
  isPublished: boolean;
  /** When this version was generated and deployed (REV-31) */
  generatedAt?: string | Date;
  /** Number of generation runs for the lead, the first one included (REV-31) */
  generationCount?: number;
  /** How much of the original site's key data the MVP kept; recomputed on every deploy (REV-36) */
  completenessReport?: IMvpCompletenessReport;
  /** Provider that wrote the page (REV-32, REV-137); 'deterministic' only on MVPs of the previous generator */
  provider?: MvpCopyProvider;
  /** Model that wrote the page (REV-32, REV-137); 'deterministic-fallback' only on MVPs of the previous generator */
  modelUsed?: string;
  /** Provider and model the operator picked for this run, when they picked one (REV-32) */
  requestedProvider?: LlmProviderId;
  requestedModel?: string;
  /** When an operator's free-text change was last applied and re-published (REV-85) */
  editedAt?: string | Date;
  /** The published page's standards checks (REV-118), re-checked on every publish; absent on MVPs published before it */
  standards?: IMvpStandards;
  /** The published page's web vitals (REV-119), measured on every publish; absent on MVPs published before it */
  performance?: IMvpPerformance;
  /** The model's page as it wrote it, placeholders unfilled (REV-138); absent on an MVP of the previous generator */
  page?: string;
  /** The theme the page declared in `:root` (REV-138) */
  theme?: IMvpTheme;
  /** The operator's palette and fonts over the theme (REV-139); cleared by a regeneration */
  controls?: Partial<IMvpTheme>;
  /** Facts on the page the original site does not support, for the operator to check (REV-138) */
  grounding?: IMvpGroundingFlag[];
  /** The published versions of the page, oldest first, at most `MVP_MAX_VERSIONS` (REV-138) */
  versions?: IMvpPageVersion[];
  createdAt: string | Date;
  updatedAt: string | Date;
}

// LLM providers for MVP copy generation (REV-32)
export type LlmProviderId = 'anthropic' | 'openai' | 'gemini' | 'claude-cli';

/** Who produced a run's copy: an LLM provider or the deterministic fallback */
export type MvpCopyProvider = LlmProviderId | 'deterministic';

export interface ILlmModelOption {
  /** Sent to the provider as-is (`claude --model <id>` for the local CLI) */
  id: string;
  label: string;
}

export interface ILlmProviderOption {
  id: LlmProviderId;
  label: string;
  /** Runs on the worker host (Claude Code CLI) instead of a paid HTTP API */
  local: boolean;
  /** Offered only outside production */
  devOnly: boolean;
  models: ILlmModelOption[];
  defaultModel: string;
}

/** Every provider and model the operator can pick; the first model is the provider's default */
export const LLM_PROVIDER_CATALOG: readonly ILlmProviderOption[] = [
  {
    id: 'anthropic',
    label: 'Anthropic API',
    local: false,
    devOnly: false,
    models: [
      { id: 'claude-opus-5', label: 'Claude Opus 5' },
      { id: 'claude-sonnet-5', label: 'Claude Sonnet 5' },
      { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' },
    ],
    defaultModel: 'claude-opus-5',
  },
  {
    id: 'openai',
    label: 'OpenAI API',
    local: false,
    devOnly: false,
    models: [
      { id: 'gpt-4o', label: 'GPT-4o' },
      { id: 'gpt-4o-mini', label: 'GPT-4o mini' },
    ],
    defaultModel: 'gpt-4o',
  },
  {
    id: 'gemini',
    label: 'Google Gemini API',
    local: false,
    devOnly: false,
    models: [
      { id: 'gemini-1.5-pro', label: 'Gemini 1.5 Pro' },
      { id: 'gemini-1.5-flash', label: 'Gemini 1.5 Flash' },
    ],
    defaultModel: 'gemini-1.5-pro',
  },
  {
    id: 'claude-cli',
    label: 'Local LLM: Claude Code CLI',
    local: true,
    devOnly: false,
    models: [
      { id: 'sonnet', label: 'Sonnet' },
      { id: 'opus', label: 'Opus' },
      { id: 'haiku', label: 'Haiku' },
    ],
    defaultModel: 'sonnet',
  },
];

export const LLM_PROVIDER_IDS = [
  'anthropic',
  'openai',
  'gemini',
  'claude-cli',
] as const satisfies readonly LlmProviderId[];

export function findLlmProvider(id: string | undefined): ILlmProviderOption | undefined {
  return LLM_PROVIDER_CATALOG.find((p) => p.id === id);
}

/** Why a provider can't be picked right now */
export type LlmUnavailableReason =
  'missing_api_key' | 'cli_not_found' | 'dev_only' | 'workers_offline';

export interface ILlmProviderStatus extends ILlmProviderOption {
  available: boolean;
  reason?: LlmUnavailableReason;
}

/** What the AI worker reports about its host, read by `GET /mvp/providers` */
export interface ILlmCapabilities {
  checkedAt: string;
  /** The env-based default the worker uses when a job names no provider; absent when none is configured */
  defaultProvider?: LlmProviderId;
  defaultModel?: string;
  providers: Array<{ id: LlmProviderId; available: boolean; reason?: LlmUnavailableReason }>;
}

export interface ILlmProvidersResponse {
  defaultProvider?: LlmProviderId;
  defaultModel?: string;
  /** False when no worker has reported in recently; every option is then unavailable */
  workersOnline: boolean;
  providers: ILlmProviderStatus[];
}

/** Redis key the AI worker publishes its LLM capabilities under */
export const LLM_CAPABILITIES_REDIS_KEY = 'revamp:llm-capabilities';

// 5. Email Campaign Domain Entity
export interface IEmailMetrics {
  openedAt?: string | Date;
  openCount: number;
  clickedAt?: string | Date;
  clickCount: number;
  demoVisitCount: number;
  totalDwellTimeSeconds: number;
}

export interface IEmailCampaign {
  /** The studio of the lead (REV-209) */
  tenantId?: string;
  _id: string;
  leadId: string;
  auditId: string;
  mvpProjectId: string;
  status: EmailCampaignStatus;
  /** The studio's sender address at send time (REV-221) */
  senderEmail: string;
  senderName?: string;
  /** Always SIMULATED: nothing is delivered outside the platform (REV-221) */
  deliveryMode?: EmailDeliveryMode;
  /** The message as it would have been sent, written when the worker processes the approved email */
  outbox?: IOutboxMessage;
  recipientEmail: string;
  subject: string;
  previewText?: string;
  bodyHtml: string;
  bodyPlainText?: string;
  trackingToken: string;
  requiresManualReview: boolean;
  approvedBy?: string;
  approvedAt?: string | Date;
  /** REV-298: why the approval was allowed; set on approval */
  legalBasis?: IEmailLegalBasis;
  scheduledAt?: string | Date;
  sentAt?: string | Date;
  unsubscribedAt?: string | Date;
  metrics: IEmailMetrics;
  createdAt: string | Date;
  updatedAt: string | Date;
}

// 6. Analytics Event
export type AnalyticsEventType =
  | 'open'
  | 'click'
  | 'pageview'
  | 'dwell_time'
  | 'cta_click'
  | 'booking_intent'
  | 'scroll_depth'
  | 'token_usage'
  | 'unsubscribe';

export interface IAnalyticsEvent {
  /** The studio of the lead (REV-209) */
  tenantId?: string;
  _id: string;
  leadId?: string;
  campaignId?: string;
  mvpProjectId?: string;
  trackingToken?: string;
  eventType: AnalyticsEventType;
  dwellTimeSeconds?: number;
  scrollDepthPercent?: number;
  ipHash?: string;
  userAgent?: string;
  metadata?: Record<string, unknown>;
  timestamp: string | Date;
}

// 7. BullMQ Queue Names and Data Payloads
/** Redis queue names; the API produces and the workers consume, so both read them from here (REV-48) */
export const QUEUE_NAMES = {
  AUDIT: 'audit-queue',
  AI_GENERATION: 'ai-gen-queue',
  DEPLOY: 'deploy-queue',
  EMAIL_DISPATCH: 'email-queue',
  /** Test sends of a draft to the operator's own address (REV-60) */
  EMAIL_TEST: 'email-test-queue',
  DISCOVERY: 'discovery-queue',
  /** Changes to a model-designed MVP (REV-139): the operator's free-text change, palette and fonts, and restores */
  MVP_PAGE: 'mvp-page-queue',
  /** Delayed jobs that expire an unpaid lot reservation (REV-234) */
  LOT_RESERVATION: 'lot-reservation-queue',
  /** The platform's prototype for a confirmed business owner, plus the hourly expiry sweep (REV-256) */
  OWNER_PREVIEW: 'owner-preview-queue',
  /** The daily retention sweep that erases what the Privacy Notice's periods have outlived (REV-294) */
  RETENTION: 'retention-queue',
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

/** A queue's default job options (REV-70), structurally what BullMQ's `defaultJobOptions` accepts; shared-types has no bullmq dependency */
export interface QueueJobOptions {
  attempts: number;
  backoff?: { type: 'exponential'; delay: number };
  removeOnComplete: { count: number; age?: number };
  removeOnFail: { count: number };
}

/**
 * Every queue's default job options, defined once (REV-70): BullMQ applies the options of the `Queue` instance that adds a
 * job, so the API and the workers must declare each queue with these, never with their own. Values: blueprint.md §6.
 */
export const QUEUE_JOB_OPTIONS = {
  [QUEUE_NAMES.AUDIT]: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 3000 },
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 500 },
  },
  [QUEUE_NAMES.AI_GENERATION]: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 5000 },
    removeOnComplete: { count: 200 },
    removeOnFail: { count: 500 },
  },
  [QUEUE_NAMES.DEPLOY]: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 5000 },
    removeOnComplete: { count: 200 },
    removeOnFail: { count: 500 },
  },
  [QUEUE_NAMES.EMAIL_DISPATCH]: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 5000 },
    removeOnComplete: { count: 200 },
    removeOnFail: { count: 500 },
  },
  [QUEUE_NAMES.EMAIL_TEST]: {
    // The operator is waiting for the answer, so a failure is reported instead of retried
    attempts: 1,
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 100 },
  },
  [QUEUE_NAMES.DISCOVERY]: {
    attempts: 2,
    backoff: { type: 'exponential', delay: 10000 },
    // Keep finished jobs so the operator can poll their result
    removeOnComplete: { age: 7 * 24 * 3600, count: 200 },
    removeOnFail: { count: 200 },
  },
  [QUEUE_NAMES.MVP_PAGE]: {
    // The operator is waiting for the answer, so a failure is reported instead of retried
    attempts: 1,
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 100 },
  },
  [QUEUE_NAMES.LOT_RESERVATION]: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 3000 },
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 500 },
  },
  [QUEUE_NAMES.OWNER_PREVIEW]: {
    // REV-256: no BullMQ retries; a failure is stored on the request and the owner decides to retry (keeps the daily cap's count honest)
    attempts: 1,
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 500 },
  },
  [QUEUE_NAMES.RETENTION]: {
    // REV-294: the sweep is idempotent and the next daily run catches up, so a failed run is not retried
    attempts: 1,
    removeOnComplete: { count: 30 },
    removeOnFail: { count: 100 },
  },
} as const satisfies Record<QueueName, QueueJobOptions>;

/** Job-level retry policies used by more than one producer (REV-70): the API queues them, and the workers' sweeps queue them again */
export const JOB_RETRY_OPTIONS = {
  VERIFY_PURCHASE: { attempts: 4, backoff: { type: 'exponential', delay: 60_000 } },
  PARTIAL_REFUND: { attempts: 5, backoff: { type: 'exponential', delay: 30_000 } },
} as const satisfies Record<string, Pick<QueueJobOptions, 'attempts' | 'backoff'>>;

export interface IAuditJobData {
  /** The studio the job runs for (REV-210): a worker refuses a job whose tenant is missing or is not its lead's */
  tenantId: string;
  leadId: string;
  url: string;
  niche: NicheType;
}

/** Job names on the audit queue (REV-232): the lead audit keeps its name, the platform audit is new */
export const AUDIT_JOB_NAMES = { LEAD: 'audit-website', PLATFORM: 'platform-audit' } as const;

/**
 * The audit of a business no studio owns yet (REV-232). It carries no `tenantId`: the job writes only the
 * shared `Audit` and studio-less token events.
 */
export interface IPlatformAuditJobData {
  auditId: string;
  businessId: string;
  url: string;
  niche: NicheType;
  /** Set when a platform scan queued the audit (REV-237): a completed audit then becomes a lot at the next release slot */
  scanId?: string;
}

/** The one repeating job of the retention queue (REV-294); it carries no data and no studio */
export const RETENTION_JOB_NAMES = { SWEEP: 'retention-sweep' } as const;

/** Job names on the owner preview queue (REV-256): one prototype for one request, and the repeating expiry sweep */
export const OWNER_PREVIEW_JOB_NAMES = {
  GENERATE: 'owner-preview',
  SWEEP: 'owner-preview-sweep',
} as const;

/**
 * The prototype for a confirmed owner (REV-256). Like `IPlatformAuditJobData` it carries no `tenantId` (the REV-210
 * exception): no studio owns the request, and the job writes only `OwnerRequest` and the files of that request.
 */
export interface IOwnerPreviewJobData {
  ownerRequestId: string;
}

// Local business discovery from maps providers (REV-26)
export type DiscoveryProvider = 'osm' | 'google';

/** How a lead entered the system: added by hand or imported from a maps provider */
export type LeadSource = 'manual' | DiscoveryProvider;

export interface IDiscoveryJobData {
  provider: DiscoveryProvider;
  niche: NicheType;
  location: string;
  keyword?: string;
  /** Maximum number of new leads to create */
  limit: number;
  /**
   * Domains of businesses earlier searches already offered and checked (REV-107); the search leaves
   * them out and looks further for `limit` new ones
   */
  excludeDomains?: string[];
  /** The studio that started the search (REV-209); its status and import answer only to that studio */
  tenantId?: string;
}

/** Most checked domains a search can carry forward (REV-107); the oldest drop out first */
export const DISCOVERY_MAX_EXCLUDED_DOMAINS = 1000;

export interface IDiscoveredBusiness {
  provider: DiscoveryProvider;
  externalId: string;
  name: string;
  website?: string;
  phone?: string;
  email?: string;
  address?: string;
  city?: string;
  /** REV-298: ISO 3166-1 alpha-2 country the provider gave (OSM `addr:country`, Google's country component) */
  countryCode?: string;
  lat?: number;
  lng?: number;
}

/**
 * What discovery decided about a listing. Only `new` ones can be imported; the rest are shown
 * to the operator with the reason they were skipped.
 */
export type DiscoveryCandidateStatus =
  'new' | 'existing_lead' | 'duplicate' | 'no_website' | 'invalid';

// Pre-assessment of a discovered site before import (REV-98): one plain HTTP fetch of the home
// page, parsed without running scripts. Every signal is computed by code; no LLM is involved.

/** How worth pursuing a site looks: a simple site with redesign signs is a good candidate */
export const SITE_ASSESSMENT_VERDICTS = ['good', 'maybe', 'poor'] as const;
export type SiteAssessmentVerdict = (typeof SITE_ASSESSMENT_VERDICTS)[number];

/** Deterministic "bad" signs that suggest the site needs a redesign */
export const SITE_BAD_SIGNS = [
  'no_https',
  'invalid_certificate',
  'no_viewport',
  'table_layout',
  'frames',
  'flash',
  'old_jquery',
  'legacy_tags',
  'no_title',
  'no_meta_description',
  'stale_copyright',
  'slow_response',
  'heavy_html',
] as const;
export type SiteBadSign = (typeof SITE_BAD_SIGNS)[number];

/**
 * Why a site got its verdict, from its structure and the score of its redesign signs (strong
 * signs count 2, the rest 1). A simple site needs a score of 2 to be a good candidate; a complex
 * one needs 3 to be a maybe and is never a good candidate.
 */
export const SITE_VERDICT_REASONS = [
  'simple_with_signs',
  'simple_few_signs',
  'simple_no_signs',
  'complex_with_signs',
  'complex_few_signs',
] as const;
export type SiteVerdictReason = (typeof SITE_VERDICT_REASONS)[number];

/** What makes a site too big or too involved for a one-page MVP */
export const SITE_COMPLEXITY_SIGNS = ['many_pages', 'ecommerce', 'login', 'app_framework'] as const;
export type SiteComplexitySign = (typeof SITE_COMPLEXITY_SIGNS)[number];

/** What makes a site look dated (REV-114); read from its home page by code */
export const SITE_DATED_SIGNS = [
  // weight 2
  'table_layout',
  'no_viewport',
  'frames',
  'flash',
  'narrow_fixed',
  // weight 1
  'legacy_tags',
  'default_font',
  'old_jquery',
  'stale_copyright',
] as const;
export type SiteDatedSign = (typeof SITE_DATED_SIGNS)[number];

/** What each sign adds to the dated score (REV-114) */
export const SITE_DATED_SIGN_WEIGHTS: Record<SiteDatedSign, number> = {
  table_layout: 2,
  no_viewport: 2,
  frames: 2,
  flash: 2,
  narrow_fixed: 2,
  legacy_tags: 1,
  default_font: 1,
  old_jquery: 1,
  stale_copyright: 1,
};

/** Signs only a browser can measure (REV-235): the HTML alone never shows them, so a re-check from the HTML cannot compare them */
export const BROWSER_ONLY_DATED_SIGNS = ['narrow_fixed', 'default_font'] as const;

/** How dated the original home page looks (REV-114): a score from the signs, and the content width measured */
export interface ISiteEra {
  dated: boolean;
  score: number;
  signs: SiteDatedSign[];
  /** Width in px of the page's content column, when it was measured */
  contentWidth?: number;
}

/** Why a site could not be assessed */
export const SITE_ASSESSMENT_FAILURES = [
  'timeout',
  'unreachable',
  'invalid_certificate',
  'http_error',
  'not_html',
  'blocked_host',
] as const;
export type SiteAssessmentFailure = (typeof SITE_ASSESSMENT_FAILURES)[number];

export interface ISiteAssessmentAssessed {
  outcome: 'assessed';
  verdict: SiteAssessmentVerdict;
  /** Why the site got this verdict, shown to the operator as the argument for it */
  verdictReason: SiteVerdictReason;
  /** Score of the redesign signs: 2 per strong sign, 1 per other sign */
  signScore: number;
  /** Score the verdict rule needed for the next better verdict; absent for a good candidate */
  signScoreNeeded?: number;
  /** Small and simple enough for a one-page MVP: no complexity signs */
  simple: boolean;
  badSigns: SiteBadSign[];
  complexitySigns: SiteComplexitySign[];
  /** Distinct internal pages linked from the home page */
  internalPages: number;
  /** URL of the home page after redirects */
  finalUrl: string;
  httpStatus: number;
  responseMs: number;
  htmlBytes: number;
  /** Latest year found in the copyright notice, when there is one */
  copyrightYear?: number;
  assessedAt: string;
}

export interface ISiteAssessmentFailed {
  /** The check did not produce a verdict; the operator sees "could not assess", never a guess */
  outcome: 'failed';
  failure: SiteAssessmentFailure;
  /** Status code of the failing response (http_error only) */
  httpStatus?: number;
  assessedAt: string;
}

export type ISiteAssessment = ISiteAssessmentAssessed | ISiteAssessmentFailed;

export interface IDiscoveryCandidate {
  provider: DiscoveryProvider;
  externalId: string;
  name: string;
  status: DiscoveryCandidateStatus;
  /** Normalised website; absent for no_website */
  website?: string;
  domain?: string;
  phone?: string;
  email?: string;
  address?: string;
  city?: string;
  /** REV-298: the country the provider gave; the lead made from this candidate starts with it */
  countryCode?: string;
  /** The lead that already covers this business (existing_lead only) */
  leadId?: string;
  /**
   * A `new` candidate the studio cannot claim now (REV-225): another studio holds the business, it is in cooldown or
   * opted out. `until` is when the right ends (held) or the business is free again (cooldown); never who holds it.
   * Set when the status is read and re-checked at import; the dashboard shows it (REV-228).
   */
  unavailable?: { reason: ContactRightRefusal; until?: string };
  /** Pre-assessment of the site, for `new` candidates found since REV-98 */
  assessment?: ISiteAssessment;
}

export interface IDiscoveryJobResult {
  /** Distinct listings returned by the provider */
  found: number;
  candidates: IDiscoveryCandidate[];
  /** Candidates per status at search time, including skipped listings (REV-35); absent on older jobs */
  counts?: Record<DiscoveryCandidateStatus, number>;
  /** Provider requests the search made while trying to fill the limit (REV-35) */
  requests?: number;
  /** The provider had no more listings for this search, so fewer than `limit` new businesses may be offered (REV-35) */
  exhausted?: boolean;
  /** Listings left out because an earlier search already checked their domain (REV-107) */
  skippedChecked?: number;
}

export type DiscoveryImportOutcome =
  | 'imported'
  | 'existing_lead'
  | 'not_importable'
  | 'not_found'
  | 'failed'
  // REV-225: the contact right is not available; `until` is the date from `unavailable`
  | 'right_held'
  | 'cooldown'
  | 'opted_out';

export interface IDiscoveryImportResult {
  imported: number;
  results: Array<{
    externalId: string;
    outcome: DiscoveryImportOutcome;
    leadId?: string;
    until?: string;
  }>;
}

/** A browser position resolved to a searchable place name (REV-28) */
export interface IReverseGeocodeResult {
  /** "City, Country" ready for the discovery location field */
  location: string;
  city?: string;
  country?: string;
}

/** BullMQ job states as reported by GET /api/v1/discovery/:jobId */
export type DiscoveryJobState =
  | 'waiting'
  | 'waiting-children'
  | 'delayed'
  | 'prioritized'
  | 'active'
  | 'completed'
  | 'failed'
  | 'unknown';

export interface IDiscoveryJobStatus {
  jobId: string;
  state: DiscoveryJobState;
  params: IDiscoveryJobData;
  result: IDiscoveryJobResult | null;
  error: string | null;
  attemptsMade: number;
  createdAt: string;
  finishedAt: string | null;
}

export interface IAiGenerationJobData {
  /** The studio the job runs for (REV-210): a worker refuses a job whose tenant is missing or is not its lead's */
  tenantId: string;
  leadId: string;
  auditId: string;
  forceRegenerate?: boolean;
  /** The operator asked for a redesign of a complex site instead of the standards offer (REV-124) */
  forceRedesign?: boolean;
  /** Lead status before the run started; restored if generation fails for good (REV-31) */
  previousStatus?: LeadStatus;
  /** Operator's provider/model for this run only; the worker's env default applies otherwise (REV-32) */
  provider?: LlmProviderId;
  model?: string;
  /** The dashboard language of a Regenerate; the lead's own applies otherwise (REV-162) */
  operatorLocale?: OperatorLocale;
}

/** Which provider and model produced a run's copy, carried to the MvpProject (REV-32) */
export interface IMvpGenerationSource {
  provider: MvpCopyProvider;
  modelUsed: string;
  requestedProvider?: LlmProviderId;
  requestedModel?: string;
}

export interface IDeployJobData {
  /** The studio the job runs for (REV-210): a worker refuses a job whose tenant is missing or is not its lead's */
  tenantId: string;
  leadId: string;
  auditId: string;
  mvpProjectId?: string;
  forceRegenerate?: boolean;
  previousStatus?: LeadStatus;
  generationSource?: IMvpGenerationSource;
  /** The model's page to publish (REV-138); the only kind of deploy since REV-141 */
  page: IMvpPageJob;
  /** The decision the AI worker made; written with `NEEDS_APPROVAL` (REV-124) */
  offer?: ILeadOffer;
}

/** What the operator does to a model-designed page (REV-139): a change in their words, palette and fonts, or a restore */
export const MVP_PAGE_ACTIONS = ['change', 'controls', 'restore'] as const;
export type MvpPageAction = (typeof MVP_PAGE_ACTIONS)[number];

/** The operator's palette and fonts: a group given replaces the saved one, `null` clears it, a missing one is kept */
export interface IMvpControlsUpdate {
  colors?: { primary: string; accent: string; bg: string; surface: string; text: string } | null;
  fonts?: { heading: string; body: string } | null;
}

/** A job of the mvp-page queue (REV-139); the API waits for its result */
export interface IMvpPageJobData {
  /** The studio the job runs for (REV-210): a worker refuses a job whose tenant is missing or is not its lead's */
  tenantId: string;
  mvpProjectId: string;
  action: MvpPageAction;
  /** The operator's words (`change`) */
  instruction?: string;
  /** `controls` */
  controls?: IMvpControlsUpdate;
  /** The version to restore (`restore`) */
  version?: number;
  /** The dashboard language of a change; the lead's own applies otherwise (REV-162) */
  operatorLocale?: OperatorLocale;
  /**
   * Epoch ms after which the job is no longer applied: the API has stopped waiting and told the operator it
   * timed out, so a late answer must not change the page behind their back.
   */
  deadline: number;
}

/** Why an action published nothing: the model failed, or the version no longer fits the audit (REV-139) */
export type MvpPageRefusal = MvpPageFailure | 'unusable_version';

export type IMvpPageJobResult =
  | {
      applied: true;
      /** The version it published; absent for palette and fonts */ version?: number;
    }
  | { applied: false; reason: 'unchanged' }
  | { applied: false; reason: MvpPageRefusal; message: string; problems?: IMvpPageProblem[] };

export interface IEmailDispatchJobData {
  /** The studio the job runs for (REV-210): a worker refuses a job whose tenant is missing or is not its lead's */
  tenantId: string;
  campaignId: string;
  leadId: string;
}

/**
 * A test send of the current draft to the operator (REV-60). It goes to the operator, not to the
 * lead, so it skips the HITL gate, carries no open tracking and never changes the lead or campaign.
 */
export interface IEmailTestJobData {
  /** The studio the job runs for (REV-210): a worker refuses a job whose tenant is missing or is not its lead's */
  tenantId: string;
  leadId: string;
  to: string;
  subject: string;
  preheader?: string;
  /** Plain-text draft with its template variables already substituted */
  body: string;
}

/** A test send is simulated like every send (REV-221): the message that would have gone to the operator */
export interface IEmailTestJobResult {
  to: string;
  from: string;
  subject: string;
  simulated: true;
}

/** The sender a studio sends outreach under (REV-221) */
export interface IStudioSender {
  name: string;
  address: string;
}

/** What `GET /outreach/sender` answers: the caller's studio sender, if it has set one */
export interface ISenderView {
  configured: boolean;
  name?: string;
  address?: string;
}

/** How a campaign was delivered. Delivery is always simulated (REV-221): nothing leaves the platform */
export const EMAIL_DELIVERY_MODES = ['SIMULATED'] as const;
export type EmailDeliveryMode = (typeof EMAIL_DELIVERY_MODES)[number];

/** An outreach email as it would have been sent, stored on the campaign's outbox (REV-221) */
export interface IOutboxMessage {
  from: string;
  to: string;
  subject: string;
  headers: Record<string, string>;
  html: string;
  text: string;
}

/** What `GET /outreach/:id/outbox` answers */
export interface IOutboxView extends IOutboxMessage {
  deliveryMode: EmailDeliveryMode;
  sentAt: string;
}

export * from './outreach-message.js';

/** The code a generation the model could not make is stored with (REV-132, REV-138) */
export const MVP_RENDER_FAILURE_CODES = ['MVP_PAGE_UNAVAILABLE'] as const;
export type MvpRenderFailureCode = (typeof MVP_RENDER_FAILURE_CODES)[number];

/**
 * Why the model gave no page (REV-132, REV-138), stored on the lead. Leads failed by the previous generator
 * (REV-141) may still hold its codes in the database; the dashboard explains those in general words.
 */
export interface IMvpRenderFailure {
  code: MvpRenderFailureCode;
  reason: MvpPageFailure;
  message?: string;
  at: string | Date;
}

// 9. API Errors (REV-63)
/**
 * Every `error.code` the API can return. Each error response has the same shape,
 * `{ success: false, error: { code, message, details? } }`; clients branch on the code and show the message.
 */
export const API_ERROR_CODES = [
  // Written by the error handler for errors no route raised on purpose
  'VALIDATION_ERROR',
  'INVALID_ID',
  'INVALID_JSON',
  'PAYLOAD_TOO_LARGE',
  'DUPLICATE',
  'NOT_FOUND',
  'INTERNAL',
  // Leads and audits
  'INVALID_URL',
  'LEAD_NOT_FOUND',
  'LEAD_NOT_AUDITABLE',
  'AUDIT_NOT_FOUND',
  // REV-202: the lead was saved but its audit job could not be queued; the lead is AUDIT_FAILED
  'AUDIT_QUEUE_UNAVAILABLE',
  // The send of an approved email could not be queued; the lead is back in review (REV-203)
  'EMAIL_QUEUE_UNAVAILABLE',
  // The queue (Redis) is down or did not answer, so a request that needs it was given up (REV-317)
  'QUEUE_UNAVAILABLE',
  // MVP generation and previews
  'LLM_PROVIDER_NOT_ALLOWED',
  'NO_COMPLETED_AUDIT',
  'MVP_GENERATION_NOT_ALLOWED',
  'MVP_ALREADY_GENERATED',
  'MVP_NOT_FOUND',
  'MVP_EDIT_NOT_ALLOWED',
  'MVP_EDIT_FAILED',
  'MVP_EDIT_TIMEOUT',
  // REV-139: a page from before the model designed it takes only a regeneration; a version to restore
  'MVP_PREVIOUS_GENERATOR',
  'MVP_VERSION_NOT_FOUND',
  'MVP_VERSION_UNUSABLE',
  'PREVIEW_NOT_FOUND',
  // Outreach
  'LEAD_NOT_AWAITING_APPROVAL',
  'LEAD_NOT_REJECTABLE',
  'NO_CONTACT_EMAIL',
  // REV-221: the studio has no sender yet; the campaign has no simulated outbox message
  'SENDER_NOT_CONFIGURED',
  'OUTBOX_NOT_FOUND',
  'EMAIL_TEST_TIMEOUT',
  'EMAIL_SEND_FAILED',
  // Discovery
  'DISCOVERY_JOB_NOT_FOUND',
  'DISCOVERY_JOB_NOT_COMPLETED',
  'GEOCODING_UNAVAILABLE',
  'PLACE_NOT_FOUND',
  // Accounts and sign-in (REV-206)
  'UNAUTHENTICATED',
  'INVALID_CREDENTIALS',
  'EMAIL_TAKEN',
  // REV-211: sign-up is by invitation only (`REGISTRATION_MODE=invite`); the rate limit store behind the sign-up limit is down and the request is refused
  'REGISTRATION_CLOSED',
  'AUTH_UNAVAILABLE',
  // Roles, members and invitations (REV-207)
  'FORBIDDEN',
  'ALREADY_MEMBER',
  'LAST_OWNER',
  'MEMBER_NOT_FOUND',
  'INVITATION_NOT_FOUND',
  'INVITATION_EXPIRED',
  'INVITATION_EMAIL_MISMATCH',
  // Business and lead split (REV-208): this studio already has a lead for the site, `details.leadId`
  'LEAD_ALREADY_EXISTS',
  // Contact registry (REV-225): another studio holds the business (`details.expiresAt`), it is in cooldown
  // (`details.availableAt`) or it asked not to be contacted; never names the holder
  'CONTACT_RIGHT_HELD',
  'BUSINESS_IN_COOLDOWN',
  'BUSINESS_OPTED_OUT',
  // Outreach (REV-226): the studio's right to contact the business is not active, so approval is refused
  // (`details.expiredAt` when the studio had one)
  'CONTACT_RIGHT_REQUIRED',
  // Marketing email rules by country (REV-298): Poland needs the owner's consent (`details.country`); Lithuania needs
  // the operator to confirm the recipient is a company when there is no consent
  'MARKETING_CONSENT_REQUIRED',
  'LEGAL_PERSON_CONFIRMATION_REQUIRED',
  // Lots and platform audits (REV-232): admin only. `LOT_NOT_ELIGIBLE`: the business is opted out, held or in
  // cooldown, or has no city; `LOT_NOT_PRICEABLE`: the audit measured no price signal
  'LOT_NOT_FOUND',
  'LOT_NOT_ELIGIBLE',
  'LOT_ALREADY_LIVE',
  'LOT_NOT_PRICEABLE',
  'LOT_TRANSITION_NOT_ALLOWED',
  'PLATFORM_AUDIT_NOT_FOUND',
  'NO_COMPLETED_PLATFORM_AUDIT',
  // Platform scans and release times (REV-237): one active scan per niche and city, a scan of the area ran too
  // recently (`details.availableAt`), an admin's release time that is not a published slot or is in the past
  'SCAN_ALREADY_ACTIVE',
  'SCAN_TOO_RECENT',
  'RELEASE_TIME_NOT_ALLOWED',
  // Masked listings (REV-233): the studio's request budget is used up (`details.retryAfterSeconds`), or the limiter's
  // store is down and the request is refused rather than served unlimited
  'RATE_LIMITED',
  'LISTINGS_UNAVAILABLE',
  // REV-195: the store behind the API-wide and /track limits is down and a limiter that fails closed refuses the request (those in use fail open, so this is the code a closed one would use)
  'RATE_LIMIT_UNAVAILABLE',
  // Studio interests (REV-236): a duplicate carries the studio's own `details.interestId`
  'INTEREST_NOT_FOUND',
  'INTEREST_ALREADY_EXISTS',
  'INTEREST_LIMIT_REACHED',
  // Buying a lot (REV-234): no Stripe key (no stand-in payment), Stripe failed, the lot cannot be reserved (missing, not
  // released, reserved, sold, withdrawn: one answer for all), the studio's limit of purchased rights, a reservation that
  // is not the studio's or not pending, and a webhook whose signature does not verify
  'PAYMENTS_NOT_CONFIGURED',
  'PAYMENT_PROVIDER_ERROR',
  'LOT_NOT_AVAILABLE',
  'RIGHTS_LIMIT_REACHED',
  'RESERVATION_NOT_FOUND',
  'RESERVATION_NOT_PENDING',
  'INVALID_WEBHOOK_SIGNATURE',
  // Public owner check (REV-254): no Turnstile secret (no stand-in captcha), a captcha that did not verify, Turnstile or
  // the rate limit store unreachable, and a view token that is unknown or expired (one answer for both)
  'CAPTCHA_NOT_CONFIGURED',
  'CAPTCHA_FAILED',
  'CAPTCHA_UNAVAILABLE',
  'CHECKS_UNAVAILABLE',
  'OWNER_REQUEST_NOT_FOUND',
  // Owner address confirmation (REV-255): an address that does not belong to the business, a request in a state that
  // takes no confirmation, and one answer for an unknown, expired, used or wrong-state confirmation token
  'OWNER_ADDRESS_NOT_ALLOWED',
  'OWNER_REQUEST_WRONG_STATE',
  'OWNER_CONFIRMATION_INVALID',
  // Owner preview (REV-256): a retry when the preview is not failed or cannot be retried, when the request already used
  // its generations, and when the preview queue is unreachable
  'OWNER_PREVIEW_NOT_RETRYABLE',
  'OWNER_PREVIEW_RETRY_LIMIT',
  'OWNER_PREVIEW_QUEUE_UNAVAILABLE',
  // Owner consent (REV-257): the request is not in a state that can consent, the text version is old, no price band
  'OWNER_CONSENT_NOT_ALLOWED',
  'OWNER_CONSENT_TEXT_OUTDATED',
  'OWNER_CONSENT_UNAVAILABLE',
  // Owner withdrawal (REV-258): an unknown or replaced link; a request that has not consented
  'OWNER_WITHDRAWAL_INVALID',
  'OWNER_WITHDRAWAL_NOT_ALLOWED',
  // Data-subject requests (REV-295): an account cannot be erased while others depend on it (details.blockers)
  'PRIVACY_ERASE_BLOCKED',
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export interface IApiError {
  code: ApiErrorCode;
  /** Readable text for the operator */
  message: string;
  /** Extra machine-readable context, e.g. the lead's status or the failed validation issues */
  details?: unknown;
}

export interface IApiErrorResponse {
  success: false;
  error: IApiError;
}

// Model-designed MVP page (REV-136): the model writes the page's HTML and CSS from a brief built by code; code checks
// it, flags facts the original does not support and fills every contact itself.

/** Contacts and the booking anchor, written by the model as `{{name}}` and filled by code */
export const MVP_PLACEHOLDERS = ['phone', 'email', 'address', 'hours', 'booking'] as const;
export type MvpPlaceholder = (typeof MVP_PLACEHOLDERS)[number];

/** The CSS custom properties every page declares in `:root`; the operator's palette and font controls override them */
export const MVP_THEME_VARS = {
  primary: '--rv-color-primary',
  accent: '--rv-color-accent',
  bg: '--rv-color-bg',
  surface: '--rv-color-surface',
  text: '--rv-color-text',
  fontHeading: '--rv-font-heading',
  fontBody: '--rv-font-body',
} as const;
export type MvpThemeKey = keyof typeof MVP_THEME_VARS;
export type IMvpTheme = Record<MvpThemeKey, string>;

/** Why a model-written page was rejected (`checkMvpPage`) */
export const MVP_PAGE_CHECKS = [
  'page:parse',
  'page:script',
  'page:external',
  'page:image',
  'page:css',
  'page:theme',
  'page:placeholder',
  'page:contact',
  'page:h1',
  'page:lang',
] as const;
export type MvpPageCheck = (typeof MVP_PAGE_CHECKS)[number];

export interface IMvpPageProblem {
  code: MvpPageCheck;
  message: string;
}

/** The largest page the model may return, in UTF-8 bytes */
export const MVP_PAGE_MAX_BYTES = 300_000;

/** Caps on what the brief carries, so the prompt stays within budget */
export const MVP_BRIEF_LIMITS = {
  services: 30,
  headings: 40,
  paragraphs: 60,
  /** Summed length of headings, paragraphs, service items and testimonials; whole texts only */
  copyChars: 12_000,
  serviceItems: 30,
  testimonials: 10,
  images: 24,
} as const;

/** Everything the model may read about the business; built by code from verified audit data, no contact values */
export interface IMvpSourceBrief {
  business: { name: string; niche: string; city?: string; originalUrl: string };
  language?: string;
  services: string[];
  copy: {
    title?: string;
    metaDescription?: string;
    h1?: string;
    headings: string[];
    paragraphs: string[];
    serviceItems: Array<{ title: string; description?: string }>;
    testimonials: Array<{ text: string; author?: string }>;
    rating?: { value: number; count?: number };
    foundingYear?: number;
  };
  brand: { primary: string; secondary: string; accent: string; fonts: string[]; logoUrl?: string };
  /** The original's image URLs, the only images the page may show besides the logo */
  images: string[];
  /** The placeholders the page may use: one per verified contact, `booking` always */
  placeholders: MvpPlaceholder[];
}

export const MVP_GROUNDING_KINDS = ['number', 'name'] as const;
export type MvpGroundingKind = (typeof MVP_GROUNDING_KINDS)[number];

/** A fact on the page that the original site's copy does not contain; shown to the operator, never a rejection */
export interface IMvpGroundingFlag {
  kind: MvpGroundingKind;
  text: string;
  /** The text around it on the page, at most 80 characters */
  context: string;
}

/** Why the model gave no page (REV-137): no provider, every call failed, or every answer was rejected by the checks */
export const MVP_PAGE_FAILURES = ['not_configured', 'call_failed', 'invalid_page'] as const;
export type MvpPageFailure = (typeof MVP_PAGE_FAILURES)[number];

/** The lowest WCAG contrast the operator's text color may have on the background and the surface (AA, REV-139) */
export const MVP_MIN_CONTRAST = 4.5;

/** The fonts the operator may pick (REV-139): fixed Google Fonts pairings, names safe in CSS */
export const MVP_FONT_CHOICES = [
  {
    id: 'classic',
    heading: 'Playfair Display',
    body: 'Source Sans 3',
    headingGeneric: 'serif',
    bodyGeneric: 'sans-serif',
  },
  {
    id: 'modern',
    heading: 'Poppins',
    body: 'Inter',
    headingGeneric: 'sans-serif',
    bodyGeneric: 'sans-serif',
  },
  {
    id: 'friendly',
    heading: 'Nunito',
    body: 'Open Sans',
    headingGeneric: 'sans-serif',
    bodyGeneric: 'sans-serif',
  },
  {
    id: 'editorial',
    heading: 'Lora',
    body: 'Lato',
    headingGeneric: 'serif',
    bodyGeneric: 'sans-serif',
  },
  {
    id: 'bold',
    heading: 'Montserrat',
    body: 'Roboto',
    headingGeneric: 'sans-serif',
    bodyGeneric: 'sans-serif',
  },
  {
    id: 'elegant',
    heading: 'DM Serif Display',
    body: 'DM Sans',
    headingGeneric: 'serif',
    bodyGeneric: 'sans-serif',
  },
] as const satisfies readonly {
  id: string;
  heading: string;
  body: string;
  headingGeneric: 'serif' | 'sans-serif';
  bodyGeneric: 'serif' | 'sans-serif';
}[];
export type MvpFontChoice = (typeof MVP_FONT_CHOICES)[number];

/** At most this many published versions are kept per MVP; the oldest is removed from storage (REV-138) */
export const MVP_MAX_VERSIONS = 20;

/**
 * What made a version: a generation, the operator's free-text change, or a restore (REV-139). Palette and font
 * controls are not part of the raw page, so they make no version
 */
export const MVP_PAGE_VERSION_KINDS = ['generate', 'change', 'restore'] as const;
export type MvpPageVersionKind = (typeof MVP_PAGE_VERSION_KINDS)[number];

export interface IMvpPageVersion {
  /** 1, 2, …; never reused for an MVP */
  n: number;
  kind: MvpPageVersionKind;
  /** The operator's words for a change */
  instruction?: string;
  /** The version a restore re-published (REV-139) */
  from?: number;
  /** The page job (`IMvpPageJob.id`) that published it, so a retried job reuses its version */
  jobId?: string;
  provider?: string;
  model?: string;
  /** The raw page in the demos bucket: `v/<slug>/versions/<n>.html` */
  storagePath: string;
  /** The page model's account of this page's design changes against the original site (REV-162); absent when it gave none */
  changes?: IMvpDesignChange[];
  createdAt: string | Date;
}

/** A page carried from the generation job to the deploy job (REV-138) */
export interface IMvpPageJob {
  /** A key unique to this page, so a retried deploy job finds the version it stored (BullMQ ids restart with Redis) */
  id: string;
  html: string;
  theme: IMvpTheme;
  grounding: IMvpGroundingFlag[];
  kind: MvpPageVersionKind;
  instruction?: string;
  changes?: IMvpDesignChange[];
}

/** One design change the page model made against the original site, and why, in the operator's language (REV-162) */
export interface IMvpDesignChange {
  change: string;
  reason: string;
}

// 10. Organizations and sign-in (REV-206)
/** What a member may do in an organization (REV-207): owners also manage members, operators write, viewers read */
export const ORGANIZATION_ROLES = ['owner', 'operator', 'viewer'] as const;
export type OrganizationRole = (typeof ORGANIZATION_ROLES)[number];

/** May change data: add leads, run audits and discovery, generate and edit MVPs, approve, reject and send test email */
export const canWrite = (role: OrganizationRole | null | undefined): boolean =>
  role === 'owner' || role === 'operator';

/** May invite, remove and change the role of members */
export const canManageMembers = (role: OrganizationRole | null | undefined): boolean =>
  role === 'owner';

export interface IAuthUser {
  id: string;
  email: string;
  name?: string;
}

export interface IAuthOrganization {
  id: string;
  name: string;
}

/** The caller of a request: who they are, in which organization, with which role */
export interface IAuthContext {
  user: IAuthUser;
  organization: IAuthOrganization;
  role: OrganizationRole;
  /** `GET /auth/me` only (REV-232): whether the user is a platform admin; the dashboard shows the Admin page for it (REV-238) */
  platformAdmin?: boolean;
}

/** Response of `POST /auth/register` and `POST /auth/login`; `GET /auth/me` returns the context without the token */
export interface IAuthSession extends IAuthContext {
  token: string;
}

/** A member of the organization, as the Team screen lists them (REV-207) */
export interface IOrganizationMember {
  userId: string;
  email: string;
  name?: string;
  role: OrganizationRole;
  joinedAt: string;
}

/** An invitation that has not been used, revoked or expired yet; the token itself is shown only once, at creation */
export interface IInvitation {
  id: string;
  email: string;
  role: OrganizationRole;
  expiresAt: string;
  createdAt: string;
}

/** `GET /organization/members` */
export interface IOrganizationMembers {
  members: IOrganizationMember[];
  invitations: IInvitation[];
}

/** `POST /organization/invitations`: the invitation and the one-time token to build the link from */
export interface ICreatedInvitation {
  invitation: IInvitation;
  token: string;
}

/** `GET /invitations/:token` (public): what the join page shows before the invitee signs in or registers */
export interface IInvitationPreview {
  organizationName: string;
  email: string;
  role: OrganizationRole;
  expiresAt: string;
}

// 11. Shared business and tenant-owned lead (REV-208)
/** Tag marking a lead whose contactEmail is an info@<domain> guess, replaced after the audit */
export const EMAIL_GUESSED_TAG = 'email-guessed';

/** The company and its site, shared by every studio that pursues it; audits are computed once per business */
export interface IBusiness {
  _id: string;
  /** Canonical domain (`normalizeDomain`), unique */
  domain: string;
  originalUrl: string;
  businessName: string;
  niche: NicheType;
  city?: string;
}

// 12. Contact registry (REV-224)
/** How long a studio holds the exclusive right to contact a business (days); the API env `CONTACT_RIGHT_DAYS` overrides it */
export const DEFAULT_CONTACT_RIGHT_DAYS = 14;
/** After a right ends, no studio (the former holder included) may claim the business for this many days */
export const DEFAULT_CONTACT_COOLDOWN_DAYS = 30;

export const CONTACT_RIGHT_SOURCES = ['ADD_LEAD', 'PURCHASE', 'MIGRATION', 'INBOUND'] as const;
export type ContactRightSource = (typeof CONTACT_RIGHT_SOURCES)[number];
/** Rights a studio paid for; they count toward MAX_PURCHASED_RIGHTS_PER_STUDIO (REV-257) */
export const PURCHASED_RIGHT_SOURCES = [
  'PURCHASE',
  'INBOUND',
] as const satisfies readonly ContactRightSource[];

/** Why a grant was refused, in the order the registry checks them */
export const CONTACT_RIGHT_REFUSALS = ['opted_out', 'held', 'cooldown'] as const;
export type ContactRightRefusal = (typeof CONTACT_RIGHT_REFUSALS)[number];

/** What a studio may see of its own right; never who else holds or held the business */
export interface IContactRightView {
  expiresAt: string;
  /** Granted, not expired and not ended at the time of the request */
  active: boolean;
  /** Set when the right ended before `expiresAt` (REV-228) */
  endedAt?: string;
  endReason?: 'opted_out';
}

// 14. Public owner check (REV-254)
/** The states of an owner's request, from the audit to consent and withdrawal; the table lives in `@revamp/validation` */
export const OWNER_REQUEST_STATUSES = [
  'AUDITING',
  'AUDITED',
  'CONFIRMATION_SENT',
  'CONFIRMED',
  'CONSENTED',
  'WITHDRAWN',
  'FAILED',
  'EXPIRED',
] as const;
export type OwnerRequestStatus = (typeof OWNER_REQUEST_STATUSES)[number];

/** What the owner sees of the audit: only deterministic measurements, never a studio, a right or a lot */
export interface IOwnerAuditSummary {
  status: AuditStatus;
  scores?: IAuditScores;
  webVitals?: IWebVitals;
  measurementErrors: IMeasurementError[];
  completedAt?: string;
  errorMessage?: string;
}

/** The states of the owner's prototype; the table lives in `@revamp/validation` (REV-256) */
export const OWNER_PREVIEW_STATUSES = [
  'QUEUED',
  'WAITING',
  'GENERATING',
  'READY',
  'FAILED',
  'DELETED',
] as const;
export type OwnerPreviewStatus = (typeof OWNER_PREVIEW_STATUSES)[number];

/** Why a prototype failed (`offer_invalid`, REV-302: the standards offer of a complex site could not be built or did not fit its schema; never retried); the first three are `MVP_PAGE_FAILURES`. Stored for the operator, never shown to the owner */
export const OWNER_PREVIEW_FAILURE_CODES = [
  'not_configured',
  'call_failed',
  'invalid_page',
  'publish_failed',
  'audit_missing',
  'queue_unavailable',
  'stalled',
  'demo_data',
  'offer_invalid',
] as const;
export type OwnerPreviewFailureCode = (typeof OWNER_PREVIEW_FAILURE_CODES)[number];

/** Generations one request may use; without a limit one owner could use up the platform's daily cap by retrying */
export const OWNER_PREVIEW_MAX_ATTEMPTS = 3;

export const OWNER_PREVIEW_WAITING_MESSAGE =
  "Today's prototypes are all in use. Yours is queued and will be made after the time shown.";
export const OWNER_PREVIEW_FAILED_MESSAGE = 'The prototype could not be made';

/** What the owner sees of the prototype: never the stored error text, a studio, a lot or the storage key */
export interface IOwnerPreviewView {
  status: OwnerPreviewStatus;
  /** Only while READY */
  url?: string;
  /** Only while WAITING: when the daily limit resets */
  waitingUntil?: string;
  attempts: number;
  canRetry: boolean;
  message?: string;
  /** Only while READY on a complex site (REV-302): the SEO and web-standards offer instead of a prototype */
  offer?: { reasons: string[]; standards: IStandardsOffer };
}

export interface IOwnerCheckView {
  status: OwnerRequestStatus;
  domain: string;
  niche: NicheType;
  city: string;
  expiresAt: string;
  audit: IOwnerAuditSummary;
  /** The addresses the owner may pick (REV-255), present from AUDITED on: the one found on the site, and the business domain */
  contactOptions?: { siteEmail?: string; domain: string };
  /** The address a confirmation was recorded for (REV-255); never the token */
  confirmation?: { email: string; expiresAt: string; confirmedAt?: string };
  /** The prototype (REV-256), only from CONFIRMED on */
  preview?: IOwnerPreviewView;
  /** REV-257: only while CONFIRMED; the text is rendered with the confirmed address, exactly what is stored on consent */
  consentOffer?: { textVersion: OwnerConsentTextVersion; language: OperatorLocale; text: string };
  canConsent?: boolean;
  /** REV-257: CONSENTED and WITHDRAWN. Never a placement, lot, right or studio */
  consent?: {
    at: string;
    textVersion: string;
    /** REV-176: the language of the stored text; missing on consents of v1 and v2 (English) */
    language?: OperatorLocale;
    email: string;
    /** REV-259: the exact stored text */ text: string;
    withdrawnAt?: string;
  };
  /** REV-258: true only while CONSENTED; the request page points the owner to the emailed withdrawal link (the view token cannot withdraw: its holder may not be the owner) */
  canWithdraw?: boolean;
}

/** The answer of `GET /public/captcha` (REV-259): the Turnstile site key the browser renders its widget with */
export interface IOwnerCaptchaConfig {
  siteKey: string;
}

/** The answer of `POST /public/checks/:viewToken/confirmations`: the message was recorded in the simulated outbox, not delivered */
export interface IOwnerConfirmationRecorded {
  status: 'CONFIRMATION_SENT';
  confirmation: { email: string; expiresAt: string };
}

/** Mail the platform itself sends (REV-255); delivery is simulated, so it is recorded in the platform outbox */
export const PLATFORM_EMAIL_KINDS = ['OWNER_CONFIRMATION'] as const;
export type PlatformEmailKind = (typeof PLATFORM_EMAIL_KINDS)[number];

/** A message of the platform outbox, for the admin page */
export interface IPlatformEmailView {
  id: string;
  kind: PlatformEmailKind;
  deliveryMode: EmailDeliveryMode;
  from: string;
  to: string;
  subject: string;
  text: string;
  createdAt: string;
}

/** The answer of the POST: the raw view token is returned once and only its hash is stored */
export interface IOwnerCheckCreated extends IOwnerCheckView {
  viewToken: string;
}

// 12b. Owner consent (REV-257)
export const LOT_ORIGINS = ['PLATFORM', 'INBOUND'] as const;
export type LotOrigin = (typeof LOT_ORIGINS)[number];

export const OWNER_CONSENT_TEXT_VERSIONS = ['v1', 'v2', 'v3'] as const;
export type OwnerConsentTextVersion = (typeof OWNER_CONSENT_TEXT_VERSIONS)[number];
export const OWNER_CONSENT_TEXT_VERSION: OwnerConsentTextVersion = 'v3';
/** HISTORICAL draft (REV-257), stored on early consents; never offered again */
export const OWNER_CONSENT_TEXT_V1 =
  'I speak for this business and I ask Revamp to pass my request to one web design studio. ' +
  'Exactly one studio will be able to contact me, only at {email}, about a new website. ' +
  'The studio will give its name in its first email. ' +
  'I can withdraw this consent at any time with the withdrawal link on my request page; after that no studio will contact me through Revamp.';
/** HISTORICAL draft (REV-259): the withdrawal link is the one in the confirmation email; stored on consents, never offered again */
export const OWNER_CONSENT_TEXT_V2 =
  'I speak for this business and I ask Revamp to pass my request to one web design studio. ' +
  'Exactly one studio will be able to contact me, only at {email}, about a new website. ' +
  'The studio will give its name in its first email. ' +
  "I can withdraw this consent at any time with the withdrawal link in Revamp's confirmation email to that address; after that no studio will contact me through Revamp.";
/**
 * REV-176: the final text, one per operator language. English is the master; pl, lt, be and ru are translations.
 * Native speakers and a lawyer reviewed all five on 2026-12-19 (REV-300) and approved them as they are. Stored consents
 * quote this text exactly, so any later wording change is a new version (v4), never an edit of v3
 * (`owner-consent.spec.ts` pins a hash of each language).
 */
export const OWNER_CONSENT_TEXTS_V3: Readonly<Record<OperatorLocale, string>> = {
  en:
    'I speak for this business and I ask Revamp to pass my request to one web design studio. ' +
    'Exactly one studio may contact me, only at {email}, about a new website, and it will give its name in its first email. ' +
    'Revamp processes my data as described in its privacy notice. ' +
    "I can withdraw this consent at any time with the withdrawal link in Revamp's confirmation email to that address; after that no studio will contact me through Revamp.",
  pl:
    'Występuję w imieniu tej firmy i proszę Revamp o przekazanie mojego zapytania jednemu studiu projektowania stron internetowych. ' +
    'Tylko jedno studio może się ze mną skontaktować, wyłącznie na adres {email}, w sprawie nowej strony internetowej, i poda swoją nazwę w pierwszej wiadomości. ' +
    'Revamp przetwarza moje dane zgodnie ze swoją informacją o prywatności. ' +
    'Mogę w każdej chwili wycofać tę zgodę za pomocą linku do wycofania zgody w wiadomości potwierdzającej Revamp wysłanej na ten adres; po tym żadne studio nie skontaktuje się ze mną za pośrednictwem Revamp.',
  lt:
    'Kalbu šios įmonės vardu ir prašau „Revamp“ perduoti mano prašymą vienai interneto svetainių kūrimo studijai. ' +
    'Su manimi gali susisiekti tik viena studija, tik adresu {email}, dėl naujos svetainės, ir savo pirmajame laiške ji nurodys savo pavadinimą. ' +
    '„Revamp“ tvarko mano duomenis, kaip aprašyta jos privatumo pranešime. ' +
    'Šį sutikimą galiu bet kada atšaukti naudodamas atšaukimo nuorodą, esančią „Revamp“ patvirtinimo laiške šiuo adresu; po to jokia studija su manimi per „Revamp“ nesusisieks.',
  be:
    'Я выступаю ад імя гэтай кампаніі і прашу Revamp перадаць мой запыт адной студыі вэб-дызайну. ' +
    'Са мной можа звязацца толькі адна студыя, толькі па адрасе {email}, наконт новага сайта, і ў першым лісце яна назаве сваю назву. ' +
    'Revamp апрацоўвае мае даныя так, як апісана ў яго паведамленні аб прыватнасці. ' +
    'Я магу ў любы час адклікаць гэтую згоду праз спасылку для адкліку ў пацвярджальным лісце Revamp на гэты адрас; пасля гэтага ніводная студыя не звяжацца са мной праз Revamp.',
  ru:
    'Я представляю эту компанию и прошу Revamp передать мой запрос одной студии веб-дизайна. ' +
    'Связаться со мной сможет только одна студия, только по адресу {email}, по вопросу нового сайта, и в первом письме она назовёт своё название. ' +
    'Revamp обрабатывает мои данные так, как описано в его уведомлении о конфиденциальности. ' +
    'Я могу в любой момент отозвать это согласие по ссылке отзыва в подтверждающем письме Revamp на этот адрес; после этого ни одна студия не свяжется со мной через Revamp.',
};
export const OWNER_CONSENT_TEXTS: Readonly<
  Record<
    OwnerConsentTextVersion,
    {
      /** The English text (the master of v3) */
      text: string;
      /** One text per operator language; only v3 has them, v1 and v2 are English only */
      texts?: Readonly<Record<OperatorLocale, string>>;
      draft: boolean;
      pendingTicket?: string;
    }
  >
> = {
  v1: { text: OWNER_CONSENT_TEXT_V1, draft: true },
  v2: { text: OWNER_CONSENT_TEXT_V2, draft: true },
  v3: { text: OWNER_CONSENT_TEXTS_V3.en, texts: OWNER_CONSENT_TEXTS_V3, draft: false },
};
export const renderOwnerConsentText = (
  version: OwnerConsentTextVersion,
  email: string,
  language: OperatorLocale = 'en',
): string => {
  const entry = OWNER_CONSENT_TEXTS[version];
  return (entry.texts?.[language] ?? entry.text).replace('{email}', () => email);
};
export const OWNER_CONSENT_SOURCES = ['public_check'] as const;
/** What a consent did; stored on the request, never shown to the owner */
export const OWNER_CONSENT_PLACEMENTS = [
  'LOT_CREATED',
  'LINKED_TO_RIGHT',
  'PENDING_RESERVATION',
  'JOINED_INBOUND_LOT',
  'BLOCKED_OPTED_OUT',
] as const;
export type OwnerConsentPlacement = (typeof OWNER_CONSENT_PLACEMENTS)[number];

// 13. Lots (REV-232)
export const LOT_STATUSES = ['DRAFT', 'OPEN', 'RESERVED', 'SOLD', 'WITHDRAWN'] as const;
export type LotStatus = (typeof LOT_STATUSES)[number];

/** Why a lot was withdrawn: by a platform admin, because a studio added the business itself, or because the business opted out */
export const LOT_WITHDRAW_REASONS = [
  'admin',
  'claimed_by_studio',
  'opted_out',
  'invalid_business',
  'superseded_by_inbound',
] as const;
export type LotWithdrawReason = (typeof LOT_WITHDRAW_REASONS)[number];

/** Audit bands of a lot: A is the strongest case for a redesign, D the weakest (REV-231) */
export const LOT_BANDS = ['A', 'B', 'C', 'D'] as const;
export type LotBandCode = (typeof LOT_BANDS)[number];

export interface ILotPriceSignal {
  signal: string;
  value: number;
  need: number;
  weight: number;
}

/** The most interests one studio may keep (REV-236); a soft cap, see apps/api/AGENTS.md */
export const MAX_INTERESTS_PER_STUDIO = 50;

/** A studio's private interest in a niche and a city, as the API shows it (REV-236) */
export interface IInterest {
  id: string;
  niche: NicheType;
  city: string;
  createdAt: string;
}

/** Studios interested in a niche and a city, counted once each; names none (REV-236) */
export interface IInterestDemand {
  niche: NicheType;
  city: string;
  studios: number;
}

/** A priced offer of one business and its audit; the platform owns it until a studio buys it */
export interface ILot {
  _id: string;
  businessId: string;
  auditId: string;
  niche: NicheType;
  city: string;
  /** The audit price; never changes */
  priceCents: number;
  /** REV-242: the price now (admin list only): OPEN and released lots */
  currentPriceCents?: number;
  currency: string;
  band: LotBandCode;
  need: number;
  priceSignals: ILotPriceSignal[];
  status: LotStatus;
  releaseAt?: string | Date;
  withdrawnAt?: string | Date;
  withdrawReason?: LotWithdrawReason;
  /** REV-257: `INBOUND` for a lot made from an owner's consent; absent on lots made before it (read as PLATFORM) */
  origin?: LotOrigin;
  ownerRequestId?: string;
  createdAt: string | Date;
  updatedAt: string | Date;
}

// 13b. Platform scans and release schedule (REV-237)
export const SCAN_STATUSES = ['QUEUED', 'RUNNING', 'DONE', 'FAILED'] as const;
export type ScanStatus = (typeof SCAN_STATUSES)[number];

export const SCAN_TRIGGERS = ['demand', 'admin'] as const;
export type ScanTrigger = (typeof SCAN_TRIGGERS)[number];

/** Job name of a platform scan on the discovery queue (a studio's discovery job has none) */
export const PLATFORM_SCAN_JOB_NAME = 'platform-scan';

/** Payload of the `platform-scan` job: no `tenantId`, the scan writes only platform-owned records */
export interface IPlatformScanJobData {
  scanId: string;
}

export interface IPlatformScanCounts {
  found: number;
  eligible: number;
  /** Platform audits queued */
  audited: number;
  skipped: number;
  lots: number;
}

export interface IPlatformScan {
  _id: string;
  niche: NicheType;
  city: string;
  trigger: ScanTrigger;
  demandStudios?: number;
  status: ScanStatus;
  counts: IPlatformScanCounts;
  error?: string;
  startedAt?: string | Date;
  finishedAt?: string | Date;
  createdAt: string | Date;
  updatedAt: string | Date;
}

/** `GET /lots/releases`: the fixed UTC hours lots open at and the next slots, published to every studio */
export interface IReleaseSchedule {
  hoursUtc: number[];
  next: string[];
}

// 14. Masked lot listings (REV-233)
/** How strongly one measured signal argues for a redesign; the exact measurement is never shown before purchase */
export const NEED_LEVELS = ['low', 'medium', 'high'] as const;
export type NeedLevel = (typeof NEED_LEVELS)[number];

export interface IMaskedLotSignal {
  signal: 'siteEra' | 'accessibility' | 'standards' | 'lcp';
  level: NeedLevel;
}

/** A lot as a studio sees it before buying: nothing that identifies the business (allow-list, `MaskedLotSchema`) */
export interface IMaskedLot {
  id: string;
  niche: NicheType;
  city: string;
  band: LotBandCode;
  priceCents: number;
  currency: string;
  releaseAt: string;
  signals: IMaskedLotSignal[];
  /** REV-257: the owner asked to be contacted; says nothing that identifies the business */
  verifiedOwnerRequest: boolean;
  /** REV-124: what the buyer gets, from the lot's audit by the same rule as the lead; never the class or its reasons */
  offer: OfferKind;
}

// 15. Buying a lot (REV-234)
export const RESERVATION_STATUSES = [
  'PENDING',
  'PAID',
  'SUCCEEDED',
  'EXPIRED',
  'CANCELED',
  'REFUNDING',
  'REFUNDED',
] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

/** Why a payment was refunded instead of granting a right */
export const REFUND_REASONS = [
  'expired',
  'canceled',
  'lot_unavailable',
  'right_refused',
  'opted_out',
  /** REV-235: the re-check before the grant found the business invalid */
  'invalid_business',
  /** REV-235: the re-check could not finish; the money is never kept without a right */
  'verification_failed',
] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];

/** Why the re-check judged a business invalid (REV-235) */
export const INVALID_BUSINESS_REASONS = ['unreachable', 'closed', 'redesigned', 'blocked'] as const;
export type InvalidBusinessReason = (typeof INVALID_BUSINESS_REASONS)[number];

/** Every payment event is one append-only ledger entry */
export const LEDGER_ENTRY_TYPES = [
  'PAYMENT_CREATED',
  'PAYMENT_SUCCEEDED',
  'PAYMENT_FAILED',
  'PAYMENT_CANCELED',
  'REFUND_CREATED',
  'REFUND_SUCCEEDED',
  /** Stripe reported the refund failed or canceled; the reservation stays REFUNDING */
  'REFUND_FAILED',
  /** REV-241: a retry of a failed full refund; `attempt` is 1 to 3 and each is written once per reservation */
  'REFUND_RETRY_CREATED',
  /** REV-235: the re-check found the business invalid; one per reservation */
  'BUSINESS_INVALID',
  /** REV-258: the unused part of a purchased right that ended early; one of each per reservation */
  'PARTIAL_REFUND_CREATED',
  'PARTIAL_REFUND_SUCCEEDED',
  'PARTIAL_REFUND_FAILED',
] as const;
export type LedgerEntryType = (typeof LEDGER_ENTRY_TYPES)[number];

/** Payload of the delayed job that expires an unpaid reservation */
export interface ILotReservationJobData {
  /** The studio the reservation belongs to (REV-210): the worker refuses a job whose tenant differs */
  tenantId: string;
  reservationId: string;
}

// 12c. Owner withdrawal and partial refunds (REV-258)
export const RIGHT_REFUND_STATUSES = ['PENDING', 'CREATED', 'SUCCEEDED', 'FAILED'] as const;
export type RightRefundStatus = (typeof RIGHT_REFUND_STATUSES)[number];
/** Why the purchased right ended: an unsubscribe click (REV-227) or the owner's withdrawal (REV-258) */
export const RIGHT_REFUND_CAUSES = ['opt_out', 'owner_withdrawal'] as const;
export type RightRefundCause = (typeof RIGHT_REFUND_CAUSES)[number];

/** Payload of the job that makes a partial refund in Stripe */
export interface IPartialRefundJobData {
  /** The buyer's studio: the worker refuses a job whose tenant is not its row's */
  tenantId: string;
  rightRefundId: string;
}

/** `POST /public/withdrawals/lookup` and `POST /public/withdrawals`: never a right, studio, lot or refund */
export interface IOwnerWithdrawalView {
  state: 'CONSENTED' | 'WITHDRAWN' | 'NOT_CONSENTED';
  domain: string;
  consentedAt?: string;
  withdrawnAt?: string;
}

/** `POST /lots/:id/reserve`: the client secret is returned once and never stored or logged */
export interface IReserveLotResponse {
  reservationId: string;
  clientSecret: string;
  publishableKey?: string;
  expiresAt: string;
  amountCents: number;
  currency: string;
}

/** `GET /reservations/:id`; `clientSecret` only while PENDING */
export interface IReservationView {
  id: string;
  lotId: string;
  status: ReservationStatus;
  expiresAt: string;
  amountCents: number;
  currency: string;
  leadId?: string;
  refundReason?: RefundReason;
  /** Why the re-check judged the business invalid (REV-235) */
  invalidReason?: InvalidBusinessReason;
  /** SUCCEEDED only: whether the MVP generation was queued for the bought lead */
  mvpQueued?: boolean;
  clientSecret?: string;
}
export * from './simulation.js';

// 16. Data-subject requests (REV-295)

/** What a data-subject request is about: one email address or one business domain */
export const PRIVACY_SUBJECT_KINDS = ['email', 'domain'] as const;
export type PrivacySubjectKind = (typeof PRIVACY_SUBJECT_KINDS)[number];

/** The kinds of request the `privacyrequests` record keeps */
export const PRIVACY_REQUEST_KINDS = ['lookup', 'export', 'erase'] as const;
export type PrivacyRequestKind = (typeof PRIVACY_REQUEST_KINDS)[number];

/** The collections a lookup lists and an erasure changes, in the order the admin page shows them */
export const PRIVACY_COLLECTIONS = [
  'users',
  'memberships',
  'invitations',
  'organizations',
  'businesses',
  'leads',
  'audits',
  'mvpprojects',
  'emailcampaigns',
  'analyticsevents',
  'ownerrequests',
  'platformemails',
  'suppressedaddresses',
] as const;
export type PrivacyCollection = (typeof PRIVACY_COLLECTIONS)[number];

/** Records an erasure never deletes (accounting and proof of an active right); a lookup lists them, an export names them */
export const PRIVACY_RETAINED_COLLECTIONS = [
  'contactrights',
  'lots',
  'lotreservations',
  'ledgerentries',
  'rightrefunds',
] as const;
export type PrivacyRetainedCollection = (typeof PRIVACY_RETAINED_COLLECTIONS)[number];

/** The one thing a request is about; `value` is normalised (an email in lower case, a domain without `www.`) */
export interface IPrivacySubject {
  kind: PrivacySubjectKind;
  value: string;
}

/** The records of one collection that match the subject; `ids` holds at most 50 */
export interface IPrivacyMatch {
  collection: PrivacyCollection | PrivacyRetainedCollection;
  count: number;
  ids: string[];
}

/** `POST /admin/privacy/lookup` */
export interface IPrivacyLookup {
  requestId: string;
  subject: IPrivacySubject;
  /** Records an erasure would delete or anonymise, only the collections with a match */
  matches: IPrivacyMatch[];
  /** Records an erasure keeps (accounting and proof of an active right) */
  retained: IPrivacyMatch[];
}

/** `POST /admin/privacy/export`: the personal fields of every match, without credentials or secrets */
export interface IPrivacyExport {
  requestId: string;
  subject: IPrivacySubject;
  generatedAt: string;
  collections: Record<string, Record<string, unknown>[]>;
  retained: Record<string, Record<string, unknown>[]>;
  notes: string[];
}

/** What one collection lost in an erasure: deleted, anonymised in place, or kept on purpose */
export interface IPrivacyEraseCount {
  collection: PrivacyCollection | PrivacyRetainedCollection;
  matched: number;
  deleted: number;
  anonymised: number;
  retained: number;
}

/** A stored object, or a folder of objects, that an erasure removes; `assets` is `S3_BUCKET_ASSETS`, `demos` is `S3_BUCKET_DEMOS` */
export interface IPrivacyStorageTarget {
  bucket: 'assets' | 'demos';
  key?: string;
  prefix?: string;
}

/** `POST /admin/privacy/erase` */
export interface IPrivacyEraseResult {
  requestId: string;
  subject: IPrivacySubject;
  counts: IPrivacyEraseCount[];
  /** Stored objects the answer could not delete; the next erase of the same subject tries them again */
  storageFailed: IPrivacyStorageTarget[];
  completedAt: string;
}
