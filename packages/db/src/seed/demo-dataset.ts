import { createHash } from 'node:crypto';
import { Types } from 'mongoose';
import {
  AnalyticsEventType,
  AuditMeasurement,
  AuditStatus,
  EmailCampaignStatus,
  EmailDeliveryMode,
  IOutboxMessage,
  IStudioSender,
  renderOutreachMessage,
  IMvpPageVersion,
  IMvpStandards,
  IMvpTheme,
  IStandardsChecks,
  LeadStatus,
  NicheType,
  OrganizationRole,
  DEFAULT_CONTACT_COOLDOWN_DAYS,
  DEFAULT_CONTACT_RIGHT_DAYS,
  STANDARDS_CHECKS,
  STANDARDS_POINTS,
  OWNER_CONSENT_TEXT_VERSION,
  renderOwnerConsentText,
} from '@revamp/shared-types';
import { hashAddress } from '../address-hash.js';
import { hashPasswordWithSalt } from '../password.js';
import { DEMO_SEED_TAG } from '../demo-tag.js';

// REV-199: the fixed demo dataset `npm run db:seed` loads. Test data that lives in a script, never read at runtime
// (REV-45): every domain and email is a reserved `.test` name, which never resolves, so the email worker's MX
// pre-flight bounces any send. Ids are fixed, so seeding is idempotent and only ever touches these documents.

export { DEMO_SEED_TAG };

type Extra = { [key: string]: unknown };

export interface DemoLead extends Extra {
  _id: Types.ObjectId;
  businessName: string;
  originalUrl: string;
  domain: string;
  niche: NicheType;
  city: string;
  contactEmail?: string;
  contactPhone?: string;
  status: LeadStatus;
  tags: string[];
  createdAt: Date;
  updatedAt: Date;
}

export interface DemoAudit extends Extra {
  _id: Types.ObjectId;
  leadId: Types.ObjectId;
  businessId: Types.ObjectId;
  status: AuditStatus;
  measurementErrors?: { measurement: AuditMeasurement; message: string }[];
  aiFallbackUsed?: boolean;
  designCritique?: unknown;
  createdAt: Date;
  updatedAt: Date;
}

export interface DemoMvpProject extends Extra {
  _id: Types.ObjectId;
  leadId: Types.ObjectId;
  auditId: Types.ObjectId;
  previewSlug: string;
  fullPreviewUrl: string;
  storageHtmlPath: string;
  theme: IMvpTheme;
  standards: IMvpStandards;
  versions: IMvpPageVersion[];
}

export interface DemoEmailCampaign extends Extra {
  _id: Types.ObjectId;
  leadId: Types.ObjectId;
  auditId?: Types.ObjectId;
  mvpProjectId?: Types.ObjectId;
  status: EmailCampaignStatus;
  senderEmail: string;
  senderName?: string;
  deliveryMode?: EmailDeliveryMode;
  outbox?: IOutboxMessage;
  recipientEmail: string;
  trackingToken: string;
}

export interface DemoAnalyticsEvent extends Extra {
  _id: Types.ObjectId;
  leadId?: Types.ObjectId;
  campaignId?: Types.ObjectId;
  mvpProjectId?: Types.ObjectId;
  eventType: AnalyticsEventType;
  timestamp: Date;
}

export interface DemoPage {
  slug: string;
  /** The published page: placeholders filled with the fake contacts, as `v/<slug>/index.html` */
  indexHtml: string;
  /** The raw page as the model would have written it, as `v/<slug>/versions/1.html` */
  versionHtml: string;
}

export interface DemoBusiness extends Extra {
  _id: Types.ObjectId;
  domain: string;
  originalUrl: string;
  businessName: string;
  niche: NicheType;
  city?: string;
  /** REV-224: the demo studio's right to contact it; absent for the opted-out business */
  contactHold?: {
    rightId: Types.ObjectId;
    tenantId: Types.ObjectId;
    expiresAt: Date;
    cooldownUntil: Date;
  };
  optedOutAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface DemoContactRight extends Extra {
  _id: Types.ObjectId;
  tenantId: Types.ObjectId;
  businessId: Types.ObjectId;
  leadId: Types.ObjectId;
  source: 'MIGRATION';
  grantedAt: Date;
  expiresAt: Date;
  cooldownUntil: Date;
  createdAt: Date;
  updatedAt: Date;
}

/** REV-298: the demo review lead's owner consent, recorded as the inbound flow (REV-257) records one for a studio that already had the lead */
export interface DemoOwnerRequest extends Extra {
  _id: Types.ObjectId;
  businessId: Types.ObjectId;
  auditId: Types.ObjectId;
  status: 'CONSENTED';
  rightId: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

export interface DemoSuppressedAddress extends Extra {
  _id: Types.ObjectId;
  hash: string;
  createdAt: Date;
}

export interface DemoOrganization extends Extra {
  _id: Types.ObjectId;
  name: string;
  sender?: IStudioSender;
  createdAt: Date;
  updatedAt: Date;
}

export interface DemoUser extends Extra {
  _id: Types.ObjectId;
  email: string;
  passwordHash: string;
  name: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface DemoMembership extends Extra {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  organizationId: Types.ObjectId;
  role: OrganizationRole;
  createdAt: Date;
  updatedAt: Date;
}

export interface DemoDataset {
  leads: DemoLead[];
  audits: DemoAudit[];
  mvpProjects: DemoMvpProject[];
  emailCampaigns: DemoEmailCampaign[];
  analyticsEvents: DemoAnalyticsEvent[];
  /** The demo studio and its owner, who signs in with `DEMO_OWNER_EMAIL` and `DEMO_OWNER_PASSWORD` (REV-206) */
  organizations: DemoOrganization[];
  businesses: DemoBusiness[];
  users: DemoUser[];
  memberships: DemoMembership[];
  /** REV-224: one right per demo business (the studio's lead), and the opted-out florist's suppressed address */
  contactRights: DemoContactRight[];
  suppressedAddresses: DemoSuppressedAddress[];
  /** REV-298: one consented request, for the lead awaiting approval */
  ownerRequests: DemoOwnerRequest[];
  pages: DemoPage[];
}

export interface DemoStorage {
  s3Endpoint: string;
  demosBucket: string;
}

export type DemoCollection =
  | 'leads'
  | 'audits'
  | 'mvpProjects'
  | 'emailCampaigns'
  | 'analyticsEvents'
  | 'organizations'
  | 'businesses'
  | 'users'
  | 'memberships'
  | 'contactRights'
  | 'suppressedAddresses'
  | 'ownerRequests';

/** Fixed ids: prefix `5eed`, one byte for the collection, then the index */
const KIND = {
  lead: 1,
  audit: 2,
  mvp: 3,
  campaign: 4,
  event: 5,
  organization: 6,
  user: 7,
  membership: 8,
  business: 9,
  contactRight: 10,
  suppressedAddress: 11,
  ownerRequest: 12,
} as const;
const demoId = (kind: keyof typeof KIND, n: number) =>
  new Types.ObjectId(
    `5eed${KIND[kind].toString(16).padStart(2, '0')}${n.toString(16).padStart(18, '0')}`,
  );

const SENDER = { name: 'Demo Studio', address: 'hello@demo-studio.test' };

/**
 * The demo owner (REV-206): a local test account, so its password is documented and public. The seed refuses any
 * database that is not on this machine (`assertLocalSeedTarget`), so the account never exists in production.
 */
export const DEMO_OWNER_EMAIL = 'demo-owner@revamp-demo.test';
export const DEMO_OWNER_PASSWORD = 'demo-owner-password';
/** An operator and a viewer in the same studio (REV-207), with the same password, to show what each role sees */
export const DEMO_OPERATOR_EMAIL = 'demo-operator@revamp-demo.test';
export const DEMO_VIEWER_EMAIL = 'demo-viewer@revamp-demo.test';
/** A fixed salt keeps the hash, and so the seed, the same on every run */
const DEMO_OWNER_SALT = Buffer.from('revamp-demo-salt');
const DAY = 86_400_000;
const HOUR = 3_600_000;

interface LeadSpec {
  key: string;
  name: string;
  niche: NicheType;
  city: string;
  /** REV-298: the country of the city (ISO 3166-1 alpha-2); decides the e-marketing rule at approval */
  country: string;
  status: LeadStatus;
  email?: string;
  phone: string;
  /** Days before `now` the lead was added */
  age: number;
  /** REV-124: a complex site, which got the standards offer instead of an MVP and a campaign */
  complex?: boolean;
}

const LEADS: LeadSpec[] = [
  {
    key: 'dental',
    name: 'Demo Dental Studio',
    niche: 'dental',
    city: 'Warsaw',
    country: 'PL',
    status: 'QUEUED',
    email: 'hello@dental-studio.test',
    phone: '+48 22 000 0001',
    age: 0,
  },
  {
    key: 'auto',
    name: 'Demo Auto Repair',
    niche: 'auto',
    city: 'Vilnius',
    country: 'LT',
    status: 'AUDIT_FAILED',
    email: 'service@auto-repair.test',
    phone: '+370 5 000 0002',
    age: 1,
  },
  {
    key: 'law',
    name: 'Demo Law Office',
    niche: 'legal',
    city: 'Krakow',
    country: 'PL',
    status: 'AUDITED',
    email: 'office@law-office.test',
    phone: '+48 12 000 0003',
    age: 2,
  },
  {
    key: 'beauty',
    name: 'Demo Beauty Salon',
    niche: 'beauty',
    city: 'Gdansk',
    country: 'PL',
    status: 'AUDITED',
    phone: '+48 58 000 0004',
    age: 3,
  },
  {
    key: 'fitness',
    name: 'Demo Fitness Club',
    niche: 'fitness',
    city: 'Wroclaw',
    country: 'PL',
    status: 'NEEDS_APPROVAL',
    email: 'team@fitness-club.test',
    phone: '+48 71 000 0005',
    age: 4,
  },
  {
    key: 'bistro',
    name: 'Demo Bistro',
    niche: 'restaurant',
    city: 'Poznan',
    country: 'PL',
    status: 'SENT',
    email: 'chef@bistro.test',
    phone: '+48 61 000 0006',
    age: 6,
  },
  {
    key: 'builders',
    name: 'Demo Builders',
    niche: 'construction',
    city: 'Lodz',
    country: 'PL',
    status: 'OPENED',
    email: 'info@builders.test',
    phone: '+48 42 000 0007',
    age: 8,
  },
  {
    key: 'clinic',
    name: 'Demo Clinic',
    niche: 'medical',
    city: 'Kaunas',
    country: 'LT',
    status: 'CLICKED',
    email: 'reception@clinic.test',
    phone: '+370 37 000 0008',
    age: 10,
  },
  {
    key: 'realty',
    name: 'Demo Realty',
    niche: 'real_estate',
    city: 'Riga',
    country: 'LV',
    status: 'ENGAGED',
    email: 'agents@realty.test',
    phone: '+371 6 000 0009',
    age: 12,
  },
  {
    key: 'florist',
    name: 'Demo Florist',
    niche: 'other',
    city: 'Minsk',
    country: 'BY',
    status: 'UNSUBSCRIBED',
    email: 'flowers@florist.test',
    phone: '+375 17 000 0010',
    age: 14,
  },
  {
    key: 'multi',
    name: 'Demo Multi-service Clinic',
    niche: 'medical',
    city: 'Gdynia',
    country: 'PL',
    status: 'NEEDS_APPROVAL',
    email: 'info@multi-clinic.test',
    phone: '+48 58 000 0011',
    age: 5,
    complex: true,
  },
];

/** Statuses whose lead has a generated MVP and an email campaign */
const OUTREACH: LeadStatus[] = [
  'NEEDS_APPROVAL',
  'SENT',
  'OPENED',
  'CLICKED',
  'ENGAGED',
  'UNSUBSCRIBED',
];
const CAMPAIGN_STATUS: Partial<Record<LeadStatus, EmailCampaignStatus>> = {
  NEEDS_APPROVAL: 'NEEDS_APPROVAL',
  SENT: 'DELIVERED',
  OPENED: 'DELIVERED',
  CLICKED: 'DELIVERED',
  ENGAGED: 'DELIVERED',
  UNSUBSCRIBED: 'UNSUBSCRIBED',
};
/** Tracking events each outreach status has had, in order */
const EVENTS: Partial<Record<LeadStatus, AnalyticsEventType[]>> = {
  OPENED: ['open'],
  CLICKED: ['open', 'click', 'pageview', 'scroll_depth', 'dwell_time'],
  ENGAGED: [
    'open',
    'click',
    'pageview',
    'scroll_depth',
    'dwell_time',
    'cta_click',
    'booking_intent',
  ],
  UNSUBSCRIBED: ['open', 'unsubscribe'],
};

type Palette = [string, string, string, string, string];
const DEFAULT_PALETTE: Palette = ['#1f4e79', '#f2a900', '#ffffff', '#f4f6f8', '#1a1a1a'];
const PALETTES: Palette[] = [
  DEFAULT_PALETTE,
  ['#7a1f2b', '#d4a373', '#fffaf5', '#f5ece3', '#2b2b2b'],
  ['#14532d', '#84cc16', '#ffffff', '#f0fdf4', '#111827'],
];

function standardsOf(checks: Required<IStandardsChecks>): IMvpStandards {
  return {
    checks,
    score: STANDARDS_CHECKS.reduce((sum, c) => sum + (checks[c] ? STANDARDS_POINTS[c] : 0), 0),
  };
}

const ORIGINAL_CHECKS: Required<IStandardsChecks> = {
  https: true,
  viewport: false,
  title: true,
  metaDescription: false,
  singleH1: false,
  favicon: true,
  structuredData: false,
  openGraph: false,
};
const MVP_CHECKS: Required<IStandardsChecks> = {
  ...ORIGINAL_CHECKS,
  viewport: true,
  metaDescription: true,
  singleH1: true,
  openGraph: true,
};

/**
 * REV-124: the standards offer of the complex demo lead, written by hand to the shape `buildStandardsOffer` makes from
 * `ORIGINAL_CHECKS` (the db package cannot import the worker): the failed checks, a snippet for each that has a source
 */
const COMPLEX_OFFER = (decidedAt: Date) => ({
  kind: 'standards',
  reasons: ['complexity:internal_pages:32'],
  decidedAt,
  standards: {
    checks: ORIGINAL_CHECKS,
    failed: ['viewport', 'metaDescription', 'singleH1', 'structuredData', 'openGraph'],
    fixes: [
      {
        check: 'viewport',
        snippet: '<meta name="viewport" content="width=device-width, initial-scale=1">',
      },
      {
        check: 'metaDescription',
        snippet:
          '<meta name="description" content="Demo Multi-service Clinic serves customers in Gdynia. This text is demo seed data.">',
      },
      { check: 'singleH1' },
      {
        check: 'structuredData',
        snippet:
          '<script type="application/ld+json">{"@context":"https://schema.org","@type":"LocalBusiness","name":"Demo Multi-service Clinic","telephone":"+48 58 000 0011","email":"info@multi-clinic.test"}</script>',
      },
      {
        check: 'openGraph',
        snippet:
          '<meta property="og:type" content="website">\n  <meta property="og:title" content="Demo Multi-service Clinic">',
      },
    ],
    scoreBefore: 40,
    scoreAfter: 90,
  },
});

function critique(name: string) {
  return {
    visualHierarchyRating: 42,
    mobileFriendlinessRating: 35,
    primaryCtaFound: false,
    datedDesignFactors: ['Fixed-width layout', 'Low-contrast body text'],
    criticalFlaws: [
      {
        title: 'No clear call to action',
        impact: `Visitors of ${name} cannot see how to book.`,
        recommendation: 'Add one booking button above the fold.',
      },
      {
        title: 'Hard to read on phones',
        impact: 'Text is tiny and needs zooming on a phone.',
        recommendation: 'Use a responsive layout with 16px body text.',
      },
      {
        title: 'Contacts buried in the footer',
        impact: 'The phone number is hard to find.',
        recommendation: 'Show the phone number in the header.',
      },
    ],
    quickWins: ['Add a viewport meta tag', 'Write a meta description', 'Keep one h1 per page'],
  };
}

const TEMPLATE_CRITIQUE = {
  visualHierarchyRating: 0,
  mobileFriendlinessRating: 0,
  primaryCtaFound: false,
  datedDesignFactors: [],
  criticalFlaws: [
    {
      title: 'Design review unavailable',
      impact: 'The vision model did not answer.',
      recommendation: 'Retry the audit later.',
    },
  ],
  quickWins: [],
};

function page(
  spec: LeadSpec,
  theme: IMvpTheme,
  contacts: { phone: string; phoneHref: string; email: string; emailHref: string },
): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${spec.name} — ${spec.city}</title>
<meta name="description" content="${spec.name} in ${spec.city}. Demo page from the Revamp seed dataset.">
<style>
:root {
  --rv-color-primary: ${theme.primary};
  --rv-color-accent: ${theme.accent};
  --rv-color-bg: ${theme.bg};
  --rv-color-surface: ${theme.surface};
  --rv-color-text: ${theme.text};
  --rv-font-heading: ${theme.fontHeading};
  --rv-font-body: ${theme.fontBody};
}
body { margin: 0; background: var(--rv-color-bg); color: var(--rv-color-text); font-family: var(--rv-font-body); line-height: 1.6; }
header, section, footer { padding: 48px 24px; max-width: 960px; margin: 0 auto; }
h1, h2 { font-family: var(--rv-font-heading); color: var(--rv-color-primary); }
.cta { display: inline-block; padding: 12px 24px; background: var(--rv-color-accent); color: var(--rv-color-text); border-radius: 8px; text-decoration: none; }
.card { background: var(--rv-color-surface); padding: 24px; border-radius: 12px; }
</style>
</head>
<body>
<header><h1>${spec.name}</h1><p>Demo business in ${spec.city}. This page is seed data for the Revamp demo.</p><a class="cta" href="#contact">Get in touch</a></header>
<section class="card"><h2>Services</h2><p>Consultations, appointments and friendly advice.</p></section>
<footer id="contact"><h2>Contact</h2><p>Phone: <a href="${contacts.phoneHref}">${contacts.phone}</a></p><p>Email: <a href="${contacts.emailHref}">${contacts.email}</a></p></footer>
</body>
</html>
`;
}

/** The demo dataset, with dates relative to `now`; the same `now` always gives the same dataset */
export function buildDemoDataset(
  now: Date,
  storage: DemoStorage = { s3Endpoint: 'http://localhost:9000', demosBucket: 'revamp-demos' },
): DemoDataset {
  const ds: DemoDataset = {
    leads: [],
    audits: [],
    mvpProjects: [],
    emailCampaigns: [],
    analyticsEvents: [],
    organizations: [],
    businesses: [],
    users: [],
    memberships: [],
    contactRights: [],
    suppressedAddresses: [],
    ownerRequests: [],
    pages: [],
  };
  const at = (ms: number) => new Date(now.getTime() - ms);
  const accountCreated = at(30 * DAY);
  const organizationId = demoId('organization', 1);
  ds.organizations.push({
    _id: organizationId,
    name: 'Demo Studio',
    sender: SENDER,
    createdAt: accountCreated,
    updatedAt: accountCreated,
  });
  const accounts: { email: string; name: string; role: OrganizationRole }[] = [
    { email: DEMO_OWNER_EMAIL, name: 'Demo Owner', role: 'owner' },
    { email: DEMO_OPERATOR_EMAIL, name: 'Demo Operator', role: 'operator' },
    { email: DEMO_VIEWER_EMAIL, name: 'Demo Viewer', role: 'viewer' },
  ];
  accounts.forEach((account, i) => {
    const accountUserId = demoId('user', i + 1);
    ds.users.push({
      _id: accountUserId,
      email: account.email,
      passwordHash: hashPasswordWithSalt(DEMO_OWNER_PASSWORD, DEMO_OWNER_SALT),
      name: account.name,
      createdAt: accountCreated,
      updatedAt: accountCreated,
    });
    ds.memberships.push({
      _id: demoId('membership', i + 1),
      userId: accountUserId,
      organizationId,
      role: account.role,
      createdAt: accountCreated,
      updatedAt: accountCreated,
    });
  });

  const endpoint = storage.s3Endpoint.replace(/\/+$/, '');
  let eventN = 0;
  let outreachN = 0;

  LEADS.forEach((spec, i) => {
    const n = i + 1;
    const leadId = demoId('lead', n);
    const auditId = demoId('audit', n);
    const domain = `${spec.name
      .toLowerCase()
      .replace(/^demo /, '')
      .replace(/\s+/g, '-')}.test`;
    // REV-298: the lead awaiting approval is Polish; its owner consented through the public check, so the country rule
    // that needs consent is met and the showcase keeps one approvable lead
    const consented = spec.status === 'NEEDS_APPROVAL' && !spec.complex;
    const ownerRequestId = demoId('ownerRequest', 1);
    const consentAt = at(6 * HOUR);
    const added = at(spec.age * DAY + HOUR);
    const audited = new Date(added.getTime() + 10 * 60_000);
    const isOutreach = OUTREACH.includes(spec.status);
    const auditDone = spec.status !== 'QUEUED' && spec.status !== 'AUDIT_FAILED';

    // The law office's audit lost its performance reading and fell back to the template critique (REV-100, REV-101)
    const degraded = spec.key === 'law';
    const scores = degraded
      ? { total: 48, accessibility: 55, standards: 40 }
      : { total: 38 + n, design: 42, accessibility: 60, performance: 35 + n, standards: 40 };

    // The shared business of the site, and the lead of the demo studio that pursues it (REV-208)
    const businessId = demoId('business', n);
    // REV-224: the demo studio holds every business it pursues, from a day ago; the florist that unsubscribed is opted
    // out instead, with its address suppressed
    const optedOut = spec.status === 'UNSUBSCRIBED';
    const rightId = demoId('contactRight', n);
    const grantedAt = at(DAY);
    const rightEnds = new Date(grantedAt.getTime() + DEFAULT_CONTACT_RIGHT_DAYS * DAY);
    const cooldownEnds = new Date(rightEnds.getTime() + DEFAULT_CONTACT_COOLDOWN_DAYS * DAY);
    ds.businesses.push({
      _id: businessId,
      domain,
      originalUrl: `https://www.${domain}/`,
      businessName: spec.name,
      niche: spec.niche,
      city: spec.city,
      ...(optedOut
        ? { optedOutAt: grantedAt }
        : {
            contactHold: {
              rightId,
              tenantId: organizationId,
              expiresAt: rightEnds,
              cooldownUntil: cooldownEnds,
            },
          }),
      createdAt: added,
      updatedAt: added,
    });
    if (optedOut) {
      if (spec.email)
        ds.suppressedAddresses.push({
          _id: demoId('suppressedAddress', n),
          hash: hashAddress(spec.email),
          createdAt: grantedAt,
        });
    } else {
      ds.contactRights.push({
        _id: rightId,
        tenantId: organizationId,
        businessId,
        leadId,
        source: 'MIGRATION',
        // REV-298: the owner's consent was linked to the studio's right (placement LINKED_TO_RIGHT)
        ...(consented ? { ownerRequestId } : {}),
        grantedAt,
        expiresAt: rightEnds,
        cooldownUntil: cooldownEnds,
        createdAt: grantedAt,
        updatedAt: grantedAt,
      });
    }

    const lead: DemoLead = {
      _id: leadId,
      tenantId: organizationId,
      businessId,
      businessName: spec.name,
      originalUrl: `https://www.${domain}/`,
      domain,
      niche: spec.niche,
      city: spec.city,
      countryCode: spec.country,
      ...(consented && spec.email
        ? { ownerRequestId, ownerConsentedAt: consentAt, ownerConsentEmail: spec.email }
        : {}),
      ...(spec.email ? { contactEmail: spec.email } : {}),
      contactPhone: spec.phone,
      source: 'manual',
      operatorLocale: 'en',
      status: spec.status,
      tags: [DEMO_SEED_TAG],
      ...(auditDone
        ? spec.complex
          ? {
              totalScore: scores.total,
              siteComplexity: 'COMPLEX',
              onePageBrochure: false,
              offer: COMPLEX_OFFER(audited),
            }
          : { totalScore: scores.total, siteComplexity: 'ONE_PAGE_BROCHURE', onePageBrochure: true }
        : {}),
      ...(spec.status === 'AUDIT_FAILED'
        ? { auditError: 'The site did not load within 30 seconds (demo data).' }
        : {}),
      createdAt: added,
      updatedAt: audited,
    };

    if (consented && spec.email) {
      const sha = (value: string) => createHash('sha256').update(value).digest('hex');
      ds.ownerRequests.push({
        _id: ownerRequestId,
        businessId,
        auditId,
        domain,
        niche: spec.niche,
        city: spec.city,
        status: 'CONSENTED',
        viewTokenHash: sha('demo-owner-view-token'),
        requesterIpHash: sha('demo-owner-ip'),
        confirmation: {
          email: spec.email,
          tokenHash: sha('demo-owner-confirm-token'),
          withdrawTokenHash: sha('demo-owner-withdraw-token'),
          sentAt: new Date(consentAt.getTime() - 30 * 60_000),
          confirmedAt: new Date(consentAt.getTime() - 20 * 60_000),
          expiresAt: new Date(consentAt.getTime() + 24 * HOUR),
        },
        consent: {
          at: consentAt,
          textVersion: OWNER_CONSENT_TEXT_VERSION,
          language: 'en',
          text: renderOwnerConsentText(OWNER_CONSENT_TEXT_VERSION, spec.email, 'en'),
          email: spec.email,
          source: 'public_check',
          ipHash: sha('demo-owner-ip'),
          lotPrice: { amountCents: 4900, currency: 'EUR', need: 0.5, band: 'B', signals: [] },
          placement: 'LINKED_TO_RIGHT',
          placedAt: consentAt,
        },
        rightId,
        expiresAt: new Date(consentAt.getTime() + 24 * HOUR),
        createdAt: new Date(consentAt.getTime() - 40 * 60_000),
        updatedAt: consentAt,
      });
    }

    const audit: DemoAudit = {
      _id: auditId,
      leadId,
      businessId,
      status:
        spec.status === 'QUEUED'
          ? 'QUEUED'
          : spec.status === 'AUDIT_FAILED'
            ? 'FAILED'
            : 'COMPLETED',
      createdAt: added,
      updatedAt: audited,
    };
    if (spec.status === 'AUDIT_FAILED') {
      audit.errorMessage = 'The site did not load within 30 seconds (demo data).';
    }
    if (auditDone) {
      Object.assign(audit, {
        scores,
        ...(degraded ? {} : { webVitals: { lcp: 3200 + n * 100, cls: 0.18 } }),
        standardsChecks: ORIGINAL_CHECKS,
        ...(spec.complex
          ? { siteComplexity: { class: 'COMPLEX', reasons: ['internal_pages:32'] } }
          : {}),
        a11ySummary: {
          violationsCount: 6,
          contrastIssuesCount: 3,
          missingAltCount: 2,
          criticalViolations: [],
        },
        designCritique: degraded ? TEMPLATE_CRITIQUE : critique(spec.name),
        aiFallbackUsed: degraded,
        ...(degraded
          ? {
              measurementErrors: [
                {
                  measurement: 'performance',
                  message: 'LCP was not reported before the timeout (demo data).',
                },
                {
                  measurement: 'design',
                  message:
                    'The vision model did not answer; the template critique is shown (demo data).',
                },
              ],
            }
          : {}),
        extractedBrandTokens: {
          primaryColor: '#1f4e79',
          secondaryColor: '#ffffff',
          accentColor: '#f2a900',
          fontFamilies: ['Georgia'],
        },
        extractedContacts: {
          phone: spec.phone,
          ...(spec.email ? { email: spec.email } : {}),
          socialLinks: [],
        },
        extractedContent: {
          language: 'en',
          languageSource: 'html',
          title: spec.name,
          h1: spec.name,
          headings: ['Services', 'Contact'],
          paragraphs: [
            `${spec.name} serves customers in ${spec.city}. This text is demo seed data.`,
          ],
          serviceItems: [{ title: 'Consultations' }, { title: 'Appointments' }],
        },
        extractedServices: ['Consultations', 'Appointments'],
        completedAt: audited,
      });
    }
    ds.leads.push(lead);
    ds.audits.push(audit);
    // A complex site's lead waits for review with its standards offer, and has no MVP or campaign (REV-124)
    if (!isOutreach || spec.complex) return;

    // Outreach leads: a model-designed MVP (REV-140) and a campaign
    const mvpId = demoId('mvp', n);
    const campaignId = demoId('campaign', n);
    const slug = `demo-${spec.key}`;
    const [primary, accent, bg, surface, text] =
      PALETTES[outreachN++ % PALETTES.length] ?? DEFAULT_PALETTE;
    const theme: IMvpTheme = {
      primary,
      accent,
      bg,
      surface,
      text,
      fontHeading: "'Poppins', sans-serif",
      fontBody: "'Inter', sans-serif",
    };
    const generated = new Date(audited.getTime() + 20 * 60_000);
    const storageHtmlPath = `v/${slug}/index.html`;
    const fullPreviewUrl = `${endpoint}/${storage.demosBucket}/${storageHtmlPath}`;
    const versionHtml = page(spec, theme, {
      phone: '{{phone}}',
      phoneHref: '{{phone}}',
      email: '{{email}}',
      emailHref: '{{email}}',
    });
    ds.pages.push({
      slug,
      versionHtml,
      indexHtml: page(spec, theme, {
        phone: spec.phone,
        phoneHref: `tel:${spec.phone.replace(/\s+/g, '')}`,
        email: spec.email ?? '',
        emailHref: `mailto:${spec.email ?? ''}`,
      }),
    });

    ds.mvpProjects.push({
      _id: mvpId,
      tenantId: organizationId,
      leadId,
      auditId,
      previewSlug: slug,
      fullPreviewUrl,
      storageHtmlPath,
      isPublished: true,
      generatedAt: generated,
      generationCount: 1,
      modelUsed: 'demo-seed',
      standards: standardsOf(MVP_CHECKS),
      page: versionHtml,
      theme,
      versions: [
        {
          n: 1,
          kind: 'generate',
          model: 'demo-seed',
          storagePath: `v/${slug}/versions/1.html`,
          createdAt: generated,
        },
      ],
      createdAt: generated,
      updatedAt: generated,
    });
    Object.assign(lead, { previewUrl: fullPreviewUrl, mvpGeneratedAt: generated });

    const status = CAMPAIGN_STATUS[spec.status] as EmailCampaignStatus;
    const sent =
      spec.status === 'NEEDS_APPROVAL' ? undefined : new Date(generated.getTime() + DAY / 2);
    const events = EVENTS[spec.status] ?? [];
    const count = (t: AnalyticsEventType) => events.filter((e) => e === t).length;
    const trackingToken = `demo-token-${spec.key}`;
    const recipientEmail = spec.email ?? `owner@${domain}`;
    const campaignSubject = `A refreshed website for ${spec.name}`;
    const campaignHtml = `<p>Hello ${spec.name} team,</p><p>We prepared a refreshed version of your home page.</p><p><a href="${fullPreviewUrl}">See the preview</a></p>`;
    const campaignText = `Hello ${spec.name} team, we prepared a refreshed version of your home page: ${fullPreviewUrl}`;
    // The same render function the email worker uses, so the seed matches runtime (REV-221)
    const outbox = renderOutreachMessage({
      sender: SENDER,
      to: recipientEmail,
      subject: campaignSubject,
      html: campaignHtml,
      text: campaignText,
      trackingToken,
      publicApiUrl: 'http://localhost:4000/api/v1',
      privacyUrl: 'http://localhost:5173/privacy',
      previewUrl: fullPreviewUrl,
    });
    ds.emailCampaigns.push({
      _id: campaignId,
      tenantId: organizationId,
      leadId,
      auditId,
      mvpProjectId: mvpId,
      status,
      senderEmail: SENDER.address,
      ...(sent ? { senderName: SENDER.name, deliveryMode: 'SIMULATED' as const, outbox } : {}),
      recipientEmail,
      subject: campaignSubject,
      previewText: 'We rebuilt your home page — have a look.',
      bodyHtml: campaignHtml,
      bodyPlainText: campaignText,
      trackingToken,
      requiresManualReview: true,
      ...(sent ? { approvedBy: 'demo-operator', approvedAt: sent, sentAt: sent } : {}),
      ...(spec.status === 'UNSUBSCRIBED' && sent
        ? { unsubscribedAt: new Date(sent.getTime() + 2 * HOUR) }
        : {}),
      metrics: {
        openCount: count('open'),
        clickCount: count('click'),
        demoVisitCount: count('pageview'),
        totalDwellTimeSeconds: count('dwell_time') * 95,
        ...(sent && count('open') ? { openedAt: new Date(sent.getTime() + HOUR) } : {}),
        ...(sent && count('click') ? { clickedAt: new Date(sent.getTime() + HOUR + 60_000) } : {}),
      },
      createdAt: generated,
      updatedAt: sent ?? generated,
    });

    events.forEach((eventType, k) => {
      const timestamp = new Date((sent as Date).getTime() + HOUR + k * 60_000);
      ds.analyticsEvents.push({
        _id: demoId('event', ++eventN),
        tenantId: organizationId,
        leadId,
        campaignId,
        ...(eventType === 'open' || eventType === 'unsubscribe' ? {} : { mvpProjectId: mvpId }),
        trackingToken,
        eventType,
        ...(eventType === 'dwell_time' ? { dwellTimeSeconds: 95 } : {}),
        ...(eventType === 'scroll_depth' ? { scrollDepthPercent: 75 } : {}),
        metadata: { source: DEMO_SEED_TAG },
        timestamp,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
    });
  });

  return ds;
}

/** Every seed document's id, per collection: the only documents the seeder writes or deletes */
export function demoDocumentIds(ds: DemoDataset): Record<DemoCollection, Types.ObjectId[]> {
  return {
    leads: ds.leads.map((d) => d._id),
    audits: ds.audits.map((d) => d._id),
    mvpProjects: ds.mvpProjects.map((d) => d._id),
    emailCampaigns: ds.emailCampaigns.map((d) => d._id),
    analyticsEvents: ds.analyticsEvents.map((d) => d._id),
    organizations: ds.organizations.map((d) => d._id),
    businesses: ds.businesses.map((d) => d._id),
    users: ds.users.map((d) => d._id),
    memberships: ds.memberships.map((d) => d._id),
    ownerRequests: ds.ownerRequests.map((d) => d._id),
    contactRights: ds.contactRights.map((d) => d._id),
    suppressedAddresses: ds.suppressedAddresses.map((d) => d._id),
  };
}
