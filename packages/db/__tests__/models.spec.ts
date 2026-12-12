import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { Lead } from '../src/models/Lead.model.js';
import { Audit } from '../src/models/Audit.model.js';
import { EmailCampaign } from '../src/models/EmailCampaign.model.js';
import { AnalyticsEvent } from '../src/models/AnalyticsEvent.model.js';
import { MvpProject } from '../src/models/MvpProject.model.js';
import { Organization } from '../src/models/Organization.model.js';
import { Business } from '../src/models/Business.model.js';
import { ContactRight } from '../src/models/ContactRight.model.js';
import { SuppressedAddress } from '../src/models/SuppressedAddress.model.js';

describe('Mongoose Models (Lead, Audit, EmailCampaign & AnalyticsEvent)', () => {
  describe('Lead Model', () => {
    it('accepts a valid outreachError and rejects an unknown code (REV-226)', () => {
      const base = { businessName: 'A', originalUrl: 'https://a.pl', domain: 'a.pl' };
      const error = { code: 'CONTACT_RIGHT_EXPIRED', message: 'Ended', at: new Date() };
      expect(new Lead({ ...base, outreachError: error }).validateSync()).toBeUndefined();
      expect(
        new Lead({
          ...base,
          outreachError: { ...error, code: 'CONTACT_OPTED_OUT' },
        }).validateSync(),
      ).toBeUndefined();
      expect(
        new Lead({ ...base, outreachError: { ...error, code: 'NOPE' } }).validateSync(),
      ).toBeDefined();
    });

    it('should create valid lead document instance with defaults', () => {
      const lead = new Lead({
        businessName: 'Dr. Smile Dental',
        originalUrl: 'https://drsmile.example.com',
        domain: 'drsmile.example.com',
        contactEmail: 'contact@drsmile.example.com',
      });

      const err = lead.validateSync();
      expect(err).toBeUndefined();
      expect(lead.status).toBe('QUEUED');
      expect(lead.niche).toBe('other');
      expect(lead.tags).toEqual([]);
    });

    it('should accept the real_estate niche and reject unknown niches (REV-106)', () => {
      const base = {
        businessName: 'Home Realty',
        originalUrl: 'https://home.example.com',
        domain: 'home.example.com',
      };
      expect(new Lead({ ...base, niche: 'real_estate' }).validateSync()).toBeUndefined();
      expect(
        new Lead({ ...base, niche: 'space_exploration' }).validateSync()?.errors['niche'],
      ).toBeDefined();
    });

    it('should fail validation when required fields are missing', () => {
      const lead = new Lead({});
      const err = lead.validateSync();

      expect(err).toBeDefined();
      expect(err?.errors['businessName']).toBeDefined();
      expect(err?.errors['originalUrl']).toBeDefined();
      expect(err?.errors['domain']).toBeDefined();
      // The audit fills the email from the site when the operator gives none (REV-45)
      expect(err?.errors['contactEmail']).toBeUndefined();
    });

    it('keeps why the generation could not make the rebuild (REV-132)', () => {
      const generationFailure = {
        code: 'MVP_REBUILD_UNAVAILABLE',
        reason: 'grouping:not_configured',
        at: new Date('2026-10-04T12:00:00Z'),
      };
      const lead = new Lead({
        businessName: 'A',
        originalUrl: 'https://a.pl',
        domain: 'a.pl',
        generationError: 'x',
        generationFailure,
      });
      expect(lead.toObject().generationFailure).toEqual(generationFailure);
    });

    it('keeps the operator locale and refuses one the dashboard has not (REV-162)', () => {
      const base = {
        businessName: 'Falco',
        originalUrl: 'https://falco-dent.pl',
        domain: 'falco-dent.pl',
      };
      const lead = new Lead({ ...base, operatorLocale: 'pl' });
      expect(lead.validateSync()).toBeUndefined();
      expect(lead.toObject().operatorLocale).toBe('pl');
      expect(
        new Lead({ ...base, operatorLocale: 'de' }).validateSync()?.errors['operatorLocale'],
      ).toBeDefined();
    });

    it('should transform _id to id and remove __v in toJSON', () => {
      const lead = new Lead({
        businessName: 'Apex Auto',
        originalUrl: 'https://apexauto.com',
        domain: 'apexauto.com',
        contactEmail: 'info@apexauto.com',
      });

      const json = lead.toJSON();
      expect(json.id).toBeDefined();
      expect(json.__v).toBeUndefined();
    });
  });

  describe('Audit Model', () => {
    it('should create valid audit document with default scores and status', () => {
      const leadId = new mongoose.Types.ObjectId();
      const audit = new Audit({
        leadId,
      });

      const err = audit.validateSync();
      expect(err).toBeUndefined();
      expect(audit.status).toBe('QUEUED');
      expect(audit.scores.total).toBe(0);
      // An unscored pillar stays absent, the design one included (REV-100, REV-101)
      expect(audit.scores.design).toBeUndefined();
      expect(audit.scores.performance).toBeUndefined();
      expect(audit.extractedBrandTokens.primaryColor).toBe('#000000');
      // Unread standards and an unrun scan stay absent (REV-102)
      expect(audit.standardsChecks).toBeUndefined();
      expect(audit.axeViolations).toBeUndefined();
    });

    it('stores web vitals under webVitals, not lighthouseMetrics (REV-102)', () => {
      const audit = new Audit({
        leadId: new mongoose.Types.ObjectId(),
        webVitals: { lcp: 1800, cls: 0.02 },
        lighthouseMetrics: { lcp: 9999 },
      } as Record<string, unknown>);

      expect(audit.webVitals).toEqual({ lcp: 1800, cls: 0.02 });
      expect(audit.toObject()).not.toHaveProperty('lighthouseMetrics');
    });

    it('requires every standards check once the checks are stored (REV-102)', () => {
      const checks = {
        https: true,
        viewport: true,
        title: true,
        favicon: false,
        structuredData: false,
        openGraph: true,
      };
      const audit = new Audit({ leadId: new mongoose.Types.ObjectId(), standardsChecks: checks });
      const partial = new Audit({
        leadId: new mongoose.Types.ObjectId(),
        standardsChecks: { https: true },
      });

      expect(audit.validateSync()).toBeUndefined();
      expect(audit.toObject().standardsChecks).toEqual(checks);
      expect(partial.validateSync()?.errors['standardsChecks.favicon']).toBeDefined();
    });

    it('keeps the axe violations as given (REV-102)', () => {
      const axeViolations = [
        {
          id: 'image-alt',
          impact: 'critical',
          description: 'Images must have alternate text',
          help: 'Images must have alternate text',
          helpUrl: 'https://dequeuniversity.com/rules/axe/4.10/image-alt',
          tags: ['wcag2a'],
          nodeCount: 1,
          nodes: [{ target: 'img.hero', html: '<img class="hero">' }],
        },
      ];
      const audit = new Audit({ leadId: new mongoose.Types.ObjectId(), axeViolations });

      expect(audit.validateSync()).toBeUndefined();
      expect(audit.axeViolations).toEqual(axeViolations);
    });

    it("accepts a 'design' measurement error for a templated critique (REV-101)", () => {
      const audit = new Audit({
        leadId: new mongoose.Types.ObjectId(),
        measurementErrors: [
          { measurement: 'design', message: 'The Vision model gave no valid critique' },
        ],
      });
      const unknown = new Audit({
        leadId: new mongoose.Types.ObjectId(),
        measurementErrors: [{ measurement: 'layout', message: 'x' }],
      });

      expect(audit.validateSync()).toBeUndefined();
      expect(unknown.validateSync()).toBeDefined();
    });

    it('accepts an audit without leadId: a platform audit of a business (REV-232)', () => {
      const audit = new Audit({ businessId: new mongoose.Types.ObjectId() });

      expect(audit.validateSync()).toBeUndefined();
      expect(audit.leadId).toBeUndefined();
      expect(audit.status).toBe('QUEUED');
    });

    it('should support populated a11y violations and critical flaws', () => {
      const leadId = new mongoose.Types.ObjectId();
      const audit = new Audit({
        leadId,
        a11ySummary: {
          violationsCount: 2,
          contrastIssuesCount: 1,
          missingAltCount: 1,
          criticalViolations: [
            { id: 'color-contrast', description: 'Low contrast', selector: '.hero p' },
          ],
        },
        designCritique: {
          criticalFlaws: [{ title: 'No CTA', impact: 'Low conversion', recommendation: 'Add CTA' }],
        },
      });

      const err = audit.validateSync();
      expect(err).toBeUndefined();
      expect(audit.a11ySummary.criticalViolations).toHaveLength(1);
      expect(audit.designCritique.criticalFlaws).toHaveLength(1);
    });
  });

  describe('EmailCampaign Model', () => {
    it('should create valid email campaign document with defaults', () => {
      const leadId = new mongoose.Types.ObjectId();
      const campaign = new EmailCampaign({
        leadId,
        senderEmail: 'outreach@revampdemo.com',
        recipientEmail: 'director@listonosz.site',
        subject: 'Redesign concept',
        bodyHtml: '<p>Hello</p>',
        trackingToken: 'tok-123456',
      });

      const err = campaign.validateSync();
      expect(err).toBeUndefined();
      expect(campaign.status).toBe('DRAFT');
      expect(campaign.requiresManualReview).toBe(true);
      expect(campaign.metrics.openCount).toBe(0);
      expect(campaign.metrics.clickCount).toBe(0);
    });

    it('should fail validation when required fields are missing', () => {
      const campaign = new EmailCampaign({});
      const err = campaign.validateSync();

      expect(err).toBeDefined();
      expect(err?.errors['leadId']).toBeDefined();
      expect(err?.errors['senderEmail']).toBeDefined();
      expect(err?.errors['recipientEmail']).toBeDefined();
      expect(err?.errors['subject']).toBeDefined();
      expect(err?.errors['bodyHtml']).toBeDefined();
      expect(err?.errors['trackingToken']).toBeDefined();
    });
  });

  describe('AnalyticsEvent Model (REV-18)', () => {
    it('should create valid analytics event with defaults', () => {
      const event = new AnalyticsEvent({
        eventType: 'dwell_time',
        trackingToken: 'tok-xyz',
        dwellTimeSeconds: 45,
        scrollDepthPercent: 80,
        ipHash: 'abc123hash',
        userAgent: 'Mozilla/5.0 Chrome',
      });

      const err = event.validateSync();
      expect(err).toBeUndefined();
      expect(event.eventType).toBe('dwell_time');
      expect(event.dwellTimeSeconds).toBe(45);
      expect(event.scrollDepthPercent).toBe(80);
      expect(event.timestamp).toBeInstanceOf(Date);
    });

    it('should fail validation when eventType is missing or invalid', () => {
      const missing = new AnalyticsEvent({});
      const err1 = missing.validateSync();
      expect(err1).toBeDefined();
      expect(err1?.errors['eventType']).toBeDefined();

      const invalid = new AnalyticsEvent({ eventType: 'invalid_type' });
      const err2 = invalid.validateSync();
      expect(err2).toBeDefined();
      expect(err2?.errors['eventType']).toBeDefined();
    });
  });

  describe('MvpProject Model', () => {
    it('keeps the design changes on a version (REV-162)', () => {
      const changes = [
        { change: 'Moved the services up', reason: 'Visitors see the offer first.' },
      ];
      const doc = new MvpProject({
        auditId: new mongoose.Types.ObjectId(),
        leadId: new mongoose.Types.ObjectId(),
        previewSlug: 's',
        versions: [
          {
            n: 1,
            kind: 'generate',
            storagePath: 'v/s/versions/1.html',
            createdAt: new Date(),
            changes,
          },
        ],
      });
      expect(doc.toObject().versions?.[0]?.changes).toEqual(changes);
    });

    it('validates a model-designed page without the old copy and palette, and keeps its page fields (REV-138)', () => {
      const theme = {
        primary: '#0a5c8a',
        accent: '#f2a900',
        bg: '#ffffff',
        surface: '#f5f7fa',
        text: '#111111',
        fontHeading: 'serif',
        fontBody: 'sans-serif',
      };
      const versions = [
        {
          n: 1,
          kind: 'generate',
          jobId: '42',
          provider: 'claude-cli',
          model: 'sonnet',
          storagePath: 'v/s/versions/1.html',
          createdAt: new Date('2026-10-10T10:00:00Z'),
        },
      ];
      const grounding = [{ kind: 'number', text: '15', context: 'Ponad 15 lat' }];
      const doc = new MvpProject({
        auditId: new mongoose.Types.ObjectId(),
        leadId: new mongoose.Types.ObjectId(),
        previewSlug: 's',
        fullPreviewUrl: 'u',
        storageHtmlPath: 'p',
        page: '<!DOCTYPE html><html></html>',
        theme,
        controls: { primary: '#000000' },
        grounding,
        versions,
      });
      expect(doc.validateSync()).toBeUndefined();
      const saved = doc.toObject();
      expect(saved.page).toBe('<!DOCTYPE html><html></html>');
      expect(saved.theme).toEqual(theme);
      expect(saved.controls).toEqual({ primary: '#000000' });
      expect(saved.grounding).toEqual(grounding);
      expect(saved.versions).toEqual(versions);
    });
  });
  describe('Studio sender and simulated outbox (REV-221)', () => {
    it('Organization accepts a sender and lowercases the address', () => {
      const org = new Organization({
        name: 'Studio',
        sender: { name: 'Studio A', address: 'Hello@Studio-A.test' },
      });
      expect(org.validateSync()).toBeUndefined();
      expect(org.sender?.address).toBe('hello@studio-a.test');
    });

    it('Organization has no sender by default', () => {
      expect(new Organization({ name: 'Studio' }).sender).toBeUndefined();
    });

    const campaignBase = {
      leadId: new mongoose.Types.ObjectId(),
      senderEmail: 'a@studio-a.test',
      recipientEmail: 'director@listonosz.site',
      subject: 'Redesign concept',
      bodyHtml: '<p>Hello</p>',
      trackingToken: 'tok-221',
    };

    it('EmailCampaign accepts deliveryMode SIMULATED and rejects REAL', () => {
      expect(
        new EmailCampaign({ ...campaignBase, deliveryMode: 'SIMULATED' }).validateSync(),
      ).toBeUndefined();
      expect(
        new EmailCampaign({ ...campaignBase, deliveryMode: 'REAL' }).validateSync()?.errors[
          'deliveryMode'
        ],
      ).toBeDefined();
    });

    it('EmailCampaign outbox.headers round-trips as a Map', () => {
      const campaign = new EmailCampaign({
        ...campaignBase,
        senderName: 'Studio A',
        deliveryMode: 'SIMULATED',
        outbox: {
          from: '"Studio A" <a@studio-a.test>',
          to: 'director@listonosz.site',
          subject: 'Redesign concept',
          html: '<p>Hello</p>',
          text: 'Hello',
          headers: { 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
        },
      });
      expect(campaign.validateSync()).toBeUndefined();
      expect(campaign.outbox?.headers).toBeInstanceOf(Map);
      expect(campaign.outbox?.headers.get('List-Unsubscribe-Post')).toBe(
        'List-Unsubscribe=One-Click',
      );
      expect(Object.fromEntries(campaign.outbox!.headers)).toEqual({
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      });
    });
  });
  describe('Contact registry models (REV-224)', () => {
    const ids = () => ({
      tenantId: new mongoose.Types.ObjectId(),
      businessId: new mongoose.Types.ObjectId(),
      leadId: new mongoose.Types.ObjectId(),
    });
    const dates = {
      grantedAt: new Date('2026-11-01T00:00:00Z'),
      expiresAt: new Date('2026-11-15T00:00:00Z'),
      cooldownUntil: new Date('2026-12-15T00:00:00Z'),
    };

    it('ContactRight is valid with every required field', () => {
      expect(
        new ContactRight({ ...ids(), ...dates, source: 'ADD_LEAD' }).validateSync(),
      ).toBeUndefined();
    });

    it('ContactRight requires studio, business, lead and the three dates', () => {
      const errors = new ContactRight({ source: 'ADD_LEAD' }).validateSync()?.errors ?? {};
      for (const field of [
        'tenantId',
        'businessId',
        'leadId',
        'grantedAt',
        'expiresAt',
        'cooldownUntil',
      ])
        expect(errors[field]).toBeDefined();
    });

    it('ContactRight rejects an unknown source', () => {
      expect(
        new ContactRight({ ...ids(), ...dates, source: 'GIFT' }).validateSync()?.errors['source'],
      ).toBeDefined();
    });

    it('SuppressedAddress accepts a sha-256 hex and rejects anything else', () => {
      expect(new SuppressedAddress({ hash: 'a'.repeat(64) }).validateSync()).toBeUndefined();
      expect(
        new SuppressedAddress({ hash: 'owner@example.com' }).validateSync()?.errors['hash'],
      ).toBeDefined();
      expect(
        new SuppressedAddress({ hash: 'A'.repeat(64) }).validateSync()?.errors['hash'],
      ).toBeDefined();
    });

    it('Business accepts contactHold and optedOutAt', () => {
      const hold = {
        rightId: new mongoose.Types.ObjectId(),
        tenantId: new mongoose.Types.ObjectId(),
        expiresAt: dates.expiresAt,
        cooldownUntil: dates.cooldownUntil,
      };
      const business = new Business({
        domain: 'a.example',
        originalUrl: 'https://a.example',
        businessName: 'A',
        contactHold: hold,
        optedOutAt: dates.grantedAt,
      });
      expect(business.validateSync()).toBeUndefined();
      expect(business.toObject().contactHold).toEqual(hold);
      expect(business.optedOutAt).toEqual(dates.grantedAt);
    });
  });
});
