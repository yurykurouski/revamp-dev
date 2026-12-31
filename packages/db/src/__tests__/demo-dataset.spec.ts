import { describe, expect, it } from 'vitest';
import { formatFromHeader, renderOwnerConsentText } from '@revamp/shared-types';
import {
  DesignCritiqueOutputSchema,
  evaluateEmailMarketing,
  LeadOfferSchema,
  MvpPageVersionSchema,
  MvpStandardsSchema,
  MvpThemeSchema,
} from '@revamp/validation';
import {
  DEMO_OPERATOR_EMAIL,
  DEMO_OWNER_EMAIL,
  DEMO_OWNER_PASSWORD,
  DEMO_VIEWER_EMAIL,
  buildDemoDataset,
  demoDocumentIds,
} from '../seed/demo-dataset.js';
import { verifyPassword } from '../password.js';
import { Business } from '../models/Business.model.js';
import { Membership } from '../models/Membership.model.js';
import { Organization } from '../models/Organization.model.js';
import { User } from '../models/User.model.js';
import { AnalyticsEvent } from '../models/AnalyticsEvent.model.js';
import { Audit } from '../models/Audit.model.js';
import { EmailCampaign } from '../models/EmailCampaign.model.js';
import { Lead } from '../models/Lead.model.js';
import { MvpProject } from '../models/MvpProject.model.js';
import { ContactRight } from '../models/ContactRight.model.js';
import { OwnerRequest } from '../models/OwnerRequest.model.js';
import { SuppressedAddress } from '../models/SuppressedAddress.model.js';
import { hashAddress } from '../address-hash.js';

const NOW = new Date('2026-11-21T12:00:00.000Z');
const ds = buildDemoDataset(NOW);
const ids = (docs: { _id: unknown }[]) => new Set(docs.map((d) => String(d._id)));
const hasDesignError = (audit: (typeof ds.audits)[number]) =>
  (audit.measurementErrors ?? []).some((e) => e.measurement === 'design');

describe('buildDemoDataset (REV-199)', () => {
  it('covers every required lead status', () => {
    const statuses = new Set(ds.leads.map((l) => l.status));
    for (const s of [
      'QUEUED',
      'AUDITED',
      'AUDIT_FAILED',
      'NEEDS_APPROVAL',
      'SENT',
      'CLICKED',
      'UNSUBSCRIBED',
    ]) {
      expect(statuses.has(s as never), s).toBe(true);
    }
  });

  it('has documents in every collection', () => {
    for (const docs of [
      ds.leads,
      ds.audits,
      ds.mvpProjects,
      ds.emailCampaigns,
      ds.analyticsEvents,
      ds.pages,
      ds.organizations,
      ds.users,
      ds.memberships,
      ds.businesses,
      ds.contactRights,
      ds.suppressedAddresses,
      ds.ownerRequests,
    ]) {
      expect(docs.length).toBeGreaterThan(0);
    }
  });

  it('every document passes its Mongoose schema', () => {
    const pairs: [
      (
        | typeof Lead
        | typeof Audit
        | typeof MvpProject
        | typeof EmailCampaign
        | typeof AnalyticsEvent
        | typeof Organization
        | typeof User
        | typeof Membership
        | typeof Business
        | typeof ContactRight
        | typeof SuppressedAddress
        | typeof OwnerRequest
      ),
      object[],
    ][] = [
      [Lead, ds.leads],
      [Audit, ds.audits],
      [MvpProject, ds.mvpProjects],
      [EmailCampaign, ds.emailCampaigns],
      [AnalyticsEvent, ds.analyticsEvents],
      [Organization, ds.organizations],
      [User, ds.users],
      [Membership, ds.memberships],
      [Business, ds.businesses],
      [ContactRight, ds.contactRights],
      [SuppressedAddress, ds.suppressedAddresses],
      [OwnerRequest, ds.ownerRequests],
    ];
    for (const [Model, docs] of pairs) {
      for (const doc of docs) {
        const error = new (Model as typeof Lead)(doc).validateSync();
        expect(
          error,
          `${Model.modelName} ${String((doc as { _id: unknown })._id)}: ${error?.message}`,
        ).toBeUndefined();
      }
    }
  });

  it('references point at seeded documents, and an MVP audit belongs to its lead', () => {
    const leads = ids(ds.leads);
    const audits = ids(ds.audits);
    const mvps = ids(ds.mvpProjects);
    const campaigns = ids(ds.emailCampaigns);
    for (const a of ds.audits) expect(leads.has(String(a.leadId))).toBe(true);
    for (const m of ds.mvpProjects) {
      expect(leads.has(String(m.leadId))).toBe(true);
      expect(audits.has(String(m.auditId))).toBe(true);
      const audit = ds.audits.find((a) => String(a._id) === String(m.auditId));
      expect(String(audit?.leadId)).toBe(String(m.leadId));
    }
    for (const c of ds.emailCampaigns) {
      expect(leads.has(String(c.leadId))).toBe(true);
      if (c.auditId) expect(audits.has(String(c.auditId))).toBe(true);
      if (c.mvpProjectId) expect(mvps.has(String(c.mvpProjectId))).toBe(true);
    }
    for (const e of ds.analyticsEvents) {
      if (e.leadId) expect(leads.has(String(e.leadId))).toBe(true);
      if (e.campaignId) expect(campaigns.has(String(e.campaignId))).toBe(true);
      if (e.mvpProjectId) expect(mvps.has(String(e.mvpProjectId))).toBe(true);
    }
  });

  it('every MVP page is in the dataset and its paths match the slug', () => {
    for (const m of ds.mvpProjects) {
      const page = ds.pages.find((p) => p.slug === m.previewSlug);
      expect(page).toBeDefined();
      expect(m.storageHtmlPath).toBe(`v/${m.previewSlug}/index.html`);
      expect(m.versions?.[0]?.storagePath).toBe(`v/${m.previewSlug}/versions/1.html`);
      expect(page?.indexHtml).toContain('<h1');
      expect(page?.versionHtml).toContain('{{phone}}');
    }
  });

  it('shows the phone and email of a seeded prototype as links, in the version and the published page (REV-315)', () => {
    const fitness = ds.pages.find((p) => p.slug === 'demo-fitness')!;
    expect(fitness.versionHtml).toContain('<a href="{{phone}}">{{phone}}</a>');
    expect(fitness.versionHtml).toContain('<a href="{{email}}">{{email}}</a>');
    expect(fitness.indexHtml).toContain('<a href="tel:+48710000005">+48 71 000 0005</a>');
    expect(fitness.indexHtml).toContain(
      '<a href="mailto:team@fitness-club.test">team@fitness-club.test</a>',
    );
  });

  it('Mixed fields pass their Zod schemas', () => {
    for (const m of ds.mvpProjects) {
      expect(MvpThemeSchema.safeParse(m.theme).success).toBe(true);
      expect(MvpStandardsSchema.safeParse(m.standards).success).toBe(true);
      for (const v of m.versions ?? [])
        expect(MvpPageVersionSchema.safeParse(v).error).toBeUndefined();
    }
    for (const a of ds.audits.filter((a) => a.status === 'COMPLETED' && !hasDesignError(a))) {
      expect(DesignCritiqueOutputSchema.safeParse(a.designCritique).error).toBeUndefined();
    }
  });

  it('includes the edge cases', () => {
    expect(ds.leads.some((l) => !l.contactEmail)).toBe(true);
    expect(
      ds.audits.some((a) =>
        (a.measurementErrors ?? []).some((e) => e.measurement === 'performance'),
      ),
    ).toBe(true);
    expect(ds.audits.some((a) => hasDesignError(a) && a.aiFallbackUsed)).toBe(true);
  });

  it('uses only .test domains and emails', () => {
    for (const l of ds.leads) {
      expect(l.domain).toMatch(/\.test$/);
      expect(new URL(l.originalUrl).hostname).toMatch(/\.test$/);
      if (l.contactEmail) expect(l.contactEmail).toMatch(/@[a-z0-9.-]+\.test$/);
    }
    for (const c of ds.emailCampaigns) {
      expect(c.recipientEmail).toMatch(/@[a-z0-9.-]+\.test$/);
      expect(c.senderEmail).toMatch(/@[a-z0-9.-]+\.test$/);
    }
  });

  it('has a demo studio whose owner can sign in with the documented demo password (REV-206)', async () => {
    expect(ds.organizations).toHaveLength(1);
    expect(ds.users).toHaveLength(3);
    expect(ds.memberships).toHaveLength(3);
    const [user] = ds.users;
    const [membership] = ds.memberships;
    expect(user!.email).toBe(DEMO_OWNER_EMAIL);
    expect(DEMO_OWNER_EMAIL).toMatch(/@[a-z0-9.-]+\.test$/);
    expect(await verifyPassword(DEMO_OWNER_PASSWORD, user!.passwordHash)).toBe(true);
    expect(await verifyPassword(`${DEMO_OWNER_PASSWORD}x`, user!.passwordHash)).toBe(false);
    expect(membership).toMatchObject({ role: 'owner' });
    expect(String(membership!.userId)).toBe(String(user!._id));
    expect(String(membership!.organizationId)).toBe(String(ds.organizations[0]!._id));
  });

  it('has an operator and a viewer in the demo studio, who sign in with the same demo password (REV-207)', async () => {
    const byEmail = new Map(ds.users.map((u) => [u.email, u]));
    for (const [email, role] of [
      [DEMO_OWNER_EMAIL, 'owner'],
      [DEMO_OPERATOR_EMAIL, 'operator'],
      [DEMO_VIEWER_EMAIL, 'viewer'],
    ] as const) {
      const user = byEmail.get(email);
      expect(user, email).toBeDefined();
      expect(email).toMatch(/@[a-z0-9.-]+\.test$/);
      expect(await verifyPassword(DEMO_OWNER_PASSWORD, user!.passwordHash)).toBe(true);
      const membership = ds.memberships.find((m) => String(m.userId) === String(user!._id));
      expect(membership?.role, email).toBe(role);
      expect(String(membership!.organizationId)).toBe(String(ds.organizations[0]!._id));
    }
    // One studio with exactly one owner, so the last-owner rule can be shown
    expect(ds.memberships.filter((m) => m.role === 'owner')).toHaveLength(1);
  });

  it('has a shared business per demo lead, and every demo lead and audit points at it (REV-208)', () => {
    expect(ds.businesses).toHaveLength(ds.leads.length);
    const byId = new Map(ds.businesses.map((b) => [String(b._id), b]));
    expect(new Set(ds.businesses.map((b) => b.domain)).size).toBe(ds.businesses.length);
    const studio = String(ds.organizations[0]!._id);
    for (const lead of ds.leads) {
      const business = byId.get(String(lead['businessId']));
      expect(business, lead.businessName).toBeDefined();
      expect(business!.domain).toBe(lead.domain);
      expect(business!.businessName).toBe(lead.businessName);
      // The demo leads belong to the demo studio
      expect(String(lead['tenantId'])).toBe(studio);
    }
    // Their MVPs, campaigns and events carry the demo studio too, or the API's studio filter would hide them (REV-209)
    expect(ds.mvpProjects.length).toBeGreaterThan(0);
    for (const child of [...ds.mvpProjects, ...ds.emailCampaigns, ...ds.analyticsEvents]) {
      expect(String(child['tenantId'])).toBe(studio);
    }
    const leadBusiness = new Map(ds.leads.map((l) => [String(l._id), String(l['businessId'])]));
    for (const audit of ds.audits)
      expect(String(audit['businessId'])).toBe(leadBusiness.get(String(audit.leadId)));
  });

  it("gives every non-opted-out demo business a contact hold whose right is the demo studio lead's and active now (REV-224)", () => {
    const studio = String(ds.organizations[0]!._id);
    const rights = new Map(ds.contactRights.map((r) => [String(r._id), r]));
    const leadOf = new Map(ds.leads.map((l) => [String(l['businessId']), l]));
    const held = ds.businesses.filter((b) => !b.optedOutAt);
    expect(held.length).toBe(ds.contactRights.length);
    for (const business of held) {
      const hold = business.contactHold;
      expect(hold, business.businessName).toBeDefined();
      const right = rights.get(String(hold!.rightId))!;
      expect(right, business.businessName).toBeDefined();
      expect(String(right.businessId)).toBe(String(business._id));
      expect(String(right.leadId)).toBe(String(leadOf.get(String(business._id))!._id));
      expect(String(right.tenantId)).toBe(studio);
      expect(String(hold!.tenantId)).toBe(studio);
      expect(hold!.expiresAt).toEqual(right.expiresAt);
      expect(hold!.cooldownUntil).toEqual(right.cooldownUntil);
      expect(right.grantedAt.getTime()).toBeLessThanOrEqual(NOW.getTime());
      expect(right.expiresAt.getTime()).toBeGreaterThan(NOW.getTime());
    }
  });

  it('opts the unsubscribed florist out with a suppressed hash and no right (REV-224)', () => {
    const florist = ds.businesses.find((b) => b.businessName === 'Demo Florist')!;
    expect(florist.optedOutAt).toBeInstanceOf(Date);
    expect(florist.contactHold).toBeUndefined();
    expect(ds.contactRights.some((r) => String(r.businessId) === String(florist._id))).toBe(false);
    expect(ds.suppressedAddresses.map((a) => a.hash)).toEqual([
      hashAddress('flowers@florist.test'),
    ]);
    expect(JSON.stringify(ds.suppressedAddresses)).not.toContain('florist');
  });

  it('is deterministic for a given time and has unique ids', () => {
    expect(buildDemoDataset(NOW)).toEqual(ds);
    const all = Object.values(demoDocumentIds(ds)).flat().map(String);
    expect(new Set(all).size).toBe(all.length);
  });

  it('never claims a model provider wrote the demo pages', () => {
    for (const m of ds.mvpProjects) {
      expect(m['provider']).toBeUndefined();
      for (const v of m.versions) expect(v.provider).toBeUndefined();
    }
  });

  it('gives every demo lead the country of its city, for the marketing-email rules (REV-298)', () => {
    const byCity = new Map(ds.leads.map((l) => [l.city, l.countryCode]));
    expect(Object.fromEntries(byCity)).toEqual({
      Warsaw: 'PL',
      Vilnius: 'LT',
      Krakow: 'PL',
      Gdansk: 'PL',
      Wroclaw: 'PL',
      Poznan: 'PL',
      Lodz: 'PL',
      Kaunas: 'LT',
      Riga: 'LV',
      Minsk: 'BY',
      Gdynia: 'PL',
    });
  });

  it('gives the Polish review lead an owner consent recorded as the inbound flow records it (REV-298)', () => {
    const review = ds.leads.find((l) => l.status === 'NEEDS_APPROVAL')!;
    expect(review.countryCode).toBe('PL');
    const [request] = ds.ownerRequests;
    expect(ds.ownerRequests).toHaveLength(1);
    expect(request).toMatchObject({ status: 'CONSENTED' });
    expect(String(request!.businessId)).toBe(String(review.businessId));
    expect(request!.consent).toMatchObject({
      textVersion: 'v3',
      language: 'en',
      source: 'public_check',
      placement: 'LINKED_TO_RIGHT',
      email: review.contactEmail,
    });
    expect(request!.consent.email.endsWith('.test')).toBe(true);
    expect(request!.consent.text).toBe(renderOwnerConsentText('v3', request!.consent.email, 'en'));
    // The studio's right and the lead carry the consent; no other right or lead does
    const right = ds.contactRights.find((r) => String(r.businessId) === String(review.businessId))!;
    expect(String(right.ownerRequestId)).toBe(String(request!._id));
    expect(String(request!.rightId)).toBe(String(right._id));
    expect(String(review.ownerRequestId)).toBe(String(request!._id));
    expect(review.ownerConsentedAt).toEqual(request!.consent.at);
    expect(review.ownerConsentEmail).toBe(request!.consent.email);
    expect(ds.contactRights.filter((r) => r.ownerRequestId)).toHaveLength(1);
    expect(ds.leads.filter((l) => l.ownerRequestId)).toHaveLength(1);
    // The right is active now, and the consent is recent: no retention sweep touches either
    expect(right.expiresAt.getTime()).toBeGreaterThan(NOW.getTime());
    expect(NOW.getTime() - request!.consent.at.getTime()).toBeLessThan(86_400_000);
    // So the country rule is met for the demo studio
    expect(
      evaluateEmailMarketing({ countryCode: review.countryCode, ownerConsent: true }).outcome,
    ).toBe('ALLOWED');
  });

  it('marks every lead as demo data', () => {
    for (const l of ds.leads) {
      expect(l.tags).toContain('demo-seed');
      expect(l.businessName.startsWith('Demo ')).toBe(true);
    }
  });
});

describe('demo studio sender and simulated outbox (REV-221)', () => {
  it('gives the demo studio a sender', () => {
    expect(ds.organizations[0]?.sender).toEqual({
      name: 'Demo Studio',
      address: 'hello@demo-studio.test',
    });
  });

  it('links the prototype through click tracking in every sent demo email (REV-314)', () => {
    for (const c of ds.emailCampaigns.filter((c) => c.outbox)) {
      const click = `/track/click/${c.trackingToken}`;
      expect(c.outbox?.html).toContain(click);
      expect(c.outbox?.text).toContain(click);
      expect(c.outbox?.html).not.toContain('/index.html');
      expect(c.outbox?.text).not.toContain('/index.html');
      expect(c.bodyHtml).toContain('/index.html');
    }
  });

  it('marks every sent demo campaign SIMULATED with an outbox from the studio sender', () => {
    const delivered = ds.emailCampaigns.filter((c) => c.status === 'DELIVERED');
    expect(delivered.length).toBeGreaterThan(0);
    for (const c of delivered) {
      expect(c.deliveryMode).toBe('SIMULATED');
      expect(c.senderEmail).toBe('hello@demo-studio.test');
      expect(c.outbox?.from).toBe(
        formatFromHeader({ name: 'Demo Studio', address: 'hello@demo-studio.test' }),
      );
      expect(c.outbox?.to).toBe(c.recipientEmail);
    }
  });

  it('mentions no revampdemo.com address anywhere', () => {
    expect(JSON.stringify(ds)).not.toContain('revampdemo.com');
  });

  it('has one complex site with a standards offer and no MVP or campaign (REV-124)', () => {
    const complex = ds.leads.filter((l) => l.siteComplexity === 'COMPLEX');
    expect(complex).toHaveLength(1);
    const lead = complex[0]!;
    expect(lead.status).toBe('NEEDS_APPROVAL');
    expect(lead.onePageBrochure).toBe(false);
    const offer = LeadOfferSchema.parse(lead.offer);
    expect(offer.kind).toBe('standards');
    expect(offer.reasons.every((r) => r.startsWith('complexity:'))).toBe(true);
    expect(offer.standards?.failed.length).toBeGreaterThan(0);
    expect(offer.standards?.fixes.length).toBe(offer.standards?.failed.length);
    const audit = ds.audits.find((a) => String(a.leadId) === String(lead._id))!;
    expect(audit.siteComplexity).toMatchObject({ class: 'COMPLEX' });
    expect(ds.mvpProjects.some((m) => String(m.leadId) === String(lead._id))).toBe(false);
    expect(ds.emailCampaigns.some((c) => String(c.leadId) === String(lead._id))).toBe(false);
    // Only this lead carries an offer
    expect(ds.leads.filter((l) => l.offer)).toHaveLength(1);
    expect(lead.tags).toContain('demo-seed');
  });
});
