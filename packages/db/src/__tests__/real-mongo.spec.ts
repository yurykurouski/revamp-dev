import fs from 'node:fs';
import { createHash, createHmac } from 'node:crypto';
import mongoose, { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkLeadChildIndexes, migrateLeadChildren } from '../lead-children-migration.js';
import { retryOnDuplicateKey } from '../retry-duplicate-key.js';
import { keyName, readIndexDrift } from '../index-drift.js';
import { EmailCampaign } from '../models/EmailCampaign.model.js';
import { MvpProject } from '../models/MvpProject.model.js';
import { Lead } from '../models/Lead.model.js';
import { Audit } from '../models/Audit.model.js';
import { AnalyticsEvent } from '../models/AnalyticsEvent.model.js';
import { buildDemoDataset } from '../seed/demo-dataset.js';
import { seedDemoDataset } from '../seed/seed-demo.js';
import { approveOutreachWithCampaign, revertOutreachApproval } from '../approve-outreach.js';
import { createOrganizationWithOwner } from '../create-organization-with-owner.js';
import {
  acceptInvitationAsMember,
  changeMemberRole,
  createInvitation,
  findInvitation,
  hashInvitationToken,
  listOrganizationMembers,
  registerWithInvitation,
  removeMember,
} from '../organization-members.js';
import { Invitation } from '../models/Invitation.model.js';
import { Business } from '../models/Business.model.js';
import { LeadAlreadyExistsError, addLeadToBusiness } from '../add-lead-to-business.js';
import {
  auditBelongsToLead,
  findAuditForLead,
  findGenerationAudit,
  findGenerationAuditForLead,
} from '../audit-for-lead.js';
import {
  MIGRATE_BUSINESSES_COMMAND,
  checkBusinessLinks,
  migrateBusinesses,
} from '../business-migration.js';
import { Organization } from '../models/Organization.model.js';
import { User } from '../models/User.model.js';
import { Membership } from '../models/Membership.model.js';
import {
  MIGRATE_TENANTS_COMMAND,
  TenantMigrationError,
  checkTenantLinks,
  migrateTenants,
} from '../tenant-migration.js';
import { ContactRight } from '../models/ContactRight.model.js';
import { SuppressedAddress } from '../models/SuppressedAddress.model.js';
import { hashAddress } from '../address-hash.js';
import {
  ContactRightRefusedError,
  endContactRight,
  findActiveContactRight,
  grantContactRight,
} from '../contact-rights.js';
import { contactAvailabilityByDomain } from '../contact-availability.js';
import {
  MIGRATE_CONTACT_RIGHTS_COMMAND,
  checkContactRights,
  migrateContactRights,
} from '../contact-rights-migration.js';
import {
  isAddressSuppressed,
  isBusinessOptedOut,
  optOutInSession,
  recordBusinessOptOut,
} from '../opt-out.js';
import {
  createdRightRefundsToCheck,
  markRightRefundCreated,
  markRightRefundFailed,
  markRightRefundSucceeded,
  pendingRightRefundsToRequeue,
  proRataRefundCents,
} from '../right-refunds.js';
import { Lot } from '../models/Lot.model.js';
import { Interest } from '../models/Interest.model.js';
import {
  LotError,
  PLATFORM_AUDIT_STALE_MS,
  createLot,
  createPlatformAudit,
  listMaskedLots,
  transitionLot,
} from '../lots.js';
import { LotReservation } from '../models/LotReservation.model.js';
import { PlatformScan } from '../models/PlatformScan.model.js';
import {
  SCAN_QUEUE_ERROR,
  ScanError,
  failScan,
  finishScan,
  incrementScanCounts,
  requestScan,
  startScan,
} from '../scans.js';
import { LedgerEntry, LedgerAppendOnlyError } from '../models/LedgerEntry.model.js';
import { appendLedgerEntry } from '../ledger.js';
import {
  REFUND_RETRY_LIMIT,
  REFUND_RETRY_SPACING_MS,
  hasRefundCreated,
  listExhaustedRefunds,
  listRefundsToRetry,
  refundRetryState,
} from '../refund-retries.js';
import {
  LotPurchaseError,
  attachPaymentIntent,
  cancelLotReservation,
  completeLotPurchase,
  markReservationInvalid,
  markReservationPaid,
  expireLotReservation,
  markRefunded,
  reserveLot,
} from '../lot-purchase.js';
import { OwnerRequest } from '../models/OwnerRequest.model.js';
import { RightRefund } from '../models/RightRefund.model.js';
import {
  confirmOwnerAddress,
  createOwnerRequest,
  findOwnerRequestByViewToken,
  generateOwnerToken,
  hashOwnerToken,
  listPlatformEmails,
  recordOwnerConfirmation,
  syncOwnerRequestWithAudit,
} from '../owner-requests.js';
import {
  businessHasDemoLead,
  claimOwnerPreview,
  expireOwnerRequests,
  failOwnerPreview,
  finishOwnerPreview,
  finishOwnerStandardsOffer,
  findReusableOwnerPreview,
  markOwnerPreviewDeleted,
  markOwnerPreviewWaiting,
  ownerPreviewRecoveryFilter,
  ownerPreviewsToDelete,
  queueOwnerPreview,
  retryOwnerPreview,
} from '../owner-previews.js';
import { PlatformEmail } from '../models/PlatformEmail.model.js';
import { EMAIL_GUESSED_TAG } from '@revamp/shared-types';
import {
  applyPendingOwnerConsent,
  recordOwnerConsent,
  type InboundPlacementSettings,
} from '../owner-consent.js';
import { findOwnerRequestByWithdrawToken, withdrawOwnerConsent } from '../owner-withdrawal.js';
import { PrivacyRequest } from '../models/PrivacyRequest.model.js';
import {
  LEAD_ERASED_TAG,
  PrivacyEraseBlockedError,
  RETENTION_DEFAULTS,
  RETENTION_MINIMUMS,
  applyRetention,
  findExpiredConsentRequests,
  findInactiveLeads,
  findUnconfirmedExpiredRequests,
  retentionCutoffs,
  anonymiseBusiness,
  anonymiseUser,
  eraseLead,
  eraseOwnerRequest,
  ReapplyFileError,
  applyReapplyFile,
  eraseSubject,
  exportReapplyFile,
  exportSubject,
  parseReapplyFile,
  lookupSubject,
  normaliseSubject,
  privacySubjectHash,
  userBlockReasons,
  type StorageTarget,
} from '../privacy/index.js';
import {
  ANALYTICS_EVENT_TTL_SECONDS,
  PLATFORM_EMAIL_TTL_SECONDS,
  PRIVACY_REQUEST_TTL_SECONDS,
} from '../retention-periods.js';
import { verifyPassword } from '../password.js';
import { startMongoReplSet } from '../testing/mongo-memory.js';
import { MODELS } from '../data-dictionary.js';
import {
  MIGRATIONS,
  UNREAD_INDEXES,
  dropUnreadIndexes,
  runMigrations,
  type Migration,
} from '../migrations.js';
import { SchemaMigration } from '../models/schema-migration.js';
import { skippedDemoLeadFilter, stalledAuditedLeadFilter } from '../stalled-lead-recovery.js';

// Every real-MongoDB test lives in this file and shares one server: a mongod per file, started in
// parallel with the Chromium tests, slowed them enough to break their timing (REV-201)

const at = (iso: string) => new Date(iso);

// The first slot (09:00 or 17:00 UTC) at or after now + 60 minutes and notBefore: what the apps build from `inboundPlacementSettings`
const nextInboundSlot = (now: Date, notBefore?: Date): Date => {
  const earliest = Math.max(now.getTime() + 60 * 60_000, notBefore?.getTime() ?? 0);
  const day = Math.floor(earliest / 86_400_000) * 86_400_000;
  for (let d = 0; ; d++) {
    for (const hour of [9, 17]) {
      const slot = day + d * 86_400_000 + hour * 3_600_000;
      if (slot >= earliest) return new Date(slot);
    }
  }
};
const inboundSettings: InboundPlacementSettings = {
  releaseAt: nextInboundSlot,
  reopenLeadFrom: ['UNSUBSCRIBED'],
  supersedable: ['DRAFT', 'OPEN'],
};

const mvpFields = (n: number) => ({
  auditId: new Types.ObjectId(),
  previewSlug: `slug-${n}-${new Types.ObjectId().toString()}`,
  fullPreviewUrl: `http://localhost/v/slug-${n}/index.html`,
  storageHtmlPath: `v/slug-${n}/index.html`,
});

const campaignFields = (n: number) => ({
  status: 'SCHEDULED',
  senderEmail: 'sender@example.com',
  recipientEmail: 'owner@example.com',
  subject: `Subject ${n}`,
  bodyHtml: '<p>Hi</p>',
  bodyPlainText: 'Hi',
  trackingToken: `token-${n}-${new Types.ObjectId().toString()}`,
});

describe('real MongoDB (mongodb-memory-server)', () => {
  let mongo: Awaited<ReturnType<typeof startMongoReplSet>>;

  beforeAll(async () => {
    mongo = await startMongoReplSet();
  }, 180_000);

  // Stopping the replica set can take longer than the 10 s default while the rest of the suite runs
  afterAll(async () => {
    await mongo?.stop();
  }, 60_000);

  // REV-201 review I1: after the migration rebuilt leadId_1, previewSlug_1 comes first in the index list,
  // so concurrent first deploys (same slug) get E11000 on the slug, which the server does not retry
  it('concurrent first deploys with one slug all succeed on a migrated layout with retryOnDuplicateKey', async () => {
    const conn = await mongoose
      .createConnection(mongo.uri, { dbName: 'revamp-slug-test', autoIndex: false })
      .asPromise();
    try {
      const Mvp = conn.model('MvpProject', MvpProject.schema);
      await Mvp.createCollection();
      await Mvp.collection.createIndex({ previewSlug: 1 }, { unique: true });
      await Mvp.collection.createIndex({ leadId: 1 }, { unique: true });
      for (let round = 0; round < 5; round++) {
        const leadId = new Types.ObjectId();
        const fields = mvpFields(round);
        const results = await Promise.allSettled(
          Array.from({ length: 10 }, () =>
            retryOnDuplicateKey(() =>
              Mvp.findOneAndUpdate(
                { leadId },
                { $set: fields, $inc: { generationCount: 1 } },
                { upsert: true, new: true },
              ).exec(),
            ),
          ),
        );
        expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
        expect(await Mvp.countDocuments({ leadId })).toBe(1);
      }
    } finally {
      await conn.close();
    }
  });

  it('startMongoReplSet gives a MongoDB 7.0 replica set Mongoose can connect to', async () => {
    const conn = await mongoose.createConnection(mongo.uri).asPromise();
    try {
      const hello = await conn.db!.admin().command({ hello: 1 });
      expect(hello['setName']).toBeTruthy();
      const info = await conn.db!.admin().command({ buildInfo: 1 });
      expect(String(info['version'])).toMatch(/^7\.0\./);
      expect(conn.db!.databaseName).toBe('revamp-test');
    } finally {
      await conn.close();
    }
  });

  describe('leadId is unique on MvpProject and EmailCampaign (REV-201)', () => {
    beforeAll(async () => {
      await mongoose.connect(mongo.uri);
      await Promise.all([MvpProject.init(), EmailCampaign.init()]);
    });

    afterAll(async () => {
      await mongoose.disconnect();
    });

    beforeEach(async () => {
      await Promise.all([MvpProject.deleteMany({}), EmailCampaign.deleteMany({})]);
    });

    it('rejects a second MvpProject for the same lead', async () => {
      const leadId = new Types.ObjectId();
      await MvpProject.create({ leadId, ...mvpFields(1) });
      await expect(MvpProject.create({ leadId, ...mvpFields(2) })).rejects.toMatchObject({
        code: 11000,
      });
    });

    it('rejects a second EmailCampaign for the same lead', async () => {
      const leadId = new Types.ObjectId();
      await EmailCampaign.create({ leadId, ...campaignFields(1) });
      await expect(EmailCampaign.create({ leadId, ...campaignFields(2) })).rejects.toMatchObject({
        code: 11000,
      });
    });

    // Same shape as deploy.worker: filter on leadId, leadId not in the update
    it('leaves one MvpProject after 20 concurrent upserts for one lead', async () => {
      const leadId = new Types.ObjectId();
      const results = await Promise.all(
        Array.from({ length: 20 }, (_, n) =>
          MvpProject.findOneAndUpdate(
            { leadId },
            { $set: { ...mvpFields(n), isPublished: true }, $inc: { generationCount: 1 } },
            { upsert: true, new: true, strict: false },
          ).exec(),
        ),
      );
      expect(results.every((doc) => doc?.leadId.equals(leadId))).toBe(true);
      expect(await MvpProject.countDocuments({ leadId })).toBe(1);
      expect((await MvpProject.findOne({ leadId }).lean())?.generationCount).toBe(20);
    });

    // Same shape as outreach approve: an implicit $set without leadId
    it('leaves one EmailCampaign after 20 concurrent upserts for one lead', async () => {
      const leadId = new Types.ObjectId();
      const results = await Promise.all(
        Array.from({ length: 20 }, (_, n) =>
          EmailCampaign.findOneAndUpdate({ leadId }, campaignFields(n), {
            upsert: true,
            new: true,
          }).exec(),
        ),
      );
      expect(results.every((doc) => doc?.leadId.equals(leadId))).toBe(true);
      expect(await EmailCampaign.countDocuments({ leadId })).toBe(1);
    });
  });

  describe('migrateLeadChildren and checkLeadChildIndexes on a real MongoDB (REV-201)', () => {
    let conn: mongoose.Connection;
    const leadA = new Types.ObjectId();
    const leadB = new Types.ObjectId();
    const leadC = new Types.ObjectId();

    beforeAll(async () => {
      // A separate connection and database with no models: the collections look like a database made before REV-201
      conn = await mongoose
        .createConnection(mongo.uri, { dbName: 'revamp-migration-test' })
        .asPromise();
    });

    afterAll(async () => {
      await conn?.close();
    });

    beforeEach(async () => {
      await conn.db!.dropDatabase();
      const mvps = conn.collection('mvpprojects');
      const campaigns = conn.collection('emailcampaigns');
      const leads = conn.collection('leads');
      await mvps.createIndex({ leadId: 1 });
      await campaigns.createIndex({ leadId: 1 });
      await leads.insertOne({
        _id: leadA,
        previewUrl: 'http://localhost:9000/revamp-demos/v/a-old/index.html',
      });
      await mvps.insertMany([
        { leadId: leadA, previewSlug: 'a-old', updatedAt: at('2026-01-01') },
        { leadId: leadA, previewSlug: 'a-new', updatedAt: at('2026-02-01') },
        { leadId: leadB, previewSlug: 'b-only', updatedAt: at('2026-01-01') },
      ]);
      await campaigns.insertMany([
        { leadId: leadC, status: 'UNSUBSCRIBED', trackingToken: 't1', updatedAt: at('2026-01-01') },
        { leadId: leadC, status: 'SCHEDULED', trackingToken: 't2', updatedAt: at('2026-02-01') },
      ]);
    });

    const leadIdIndex = async (name: string) =>
      (await conn.collection(name).indexes()).find((index) => index.name === 'leadId_1');

    it('dry run reports the duplicates and the orphaned MVP files, and changes nothing', async () => {
      const report = await migrateLeadChildren(conn, { apply: false });

      expect(report.mvpprojects.groups).toEqual([
        {
          leadId: leadA.toString(),
          keep: expect.any(String),
          remove: [expect.any(String)],
          orphanedSlugs: ['a-new'],
          // REV-201 review I3: each record's facts, so the dry run can be checked without a query
          docs: [
            expect.objectContaining({
              previewSlug: 'a-old',
              updatedAt: at('2026-01-01'),
              kept: true,
            }),
            expect.objectContaining({
              previewSlug: 'a-new',
              updatedAt: at('2026-02-01'),
              kept: false,
            }),
          ],
          sentRemoved: [],
        },
      ]);
      expect(report.emailcampaigns.groups).toEqual([
        expect.objectContaining({
          docs: [
            expect.objectContaining({ status: 'UNSUBSCRIBED', kept: true }),
            expect.objectContaining({ status: 'SCHEDULED', kept: false }),
          ],
          sentRemoved: [],
        }),
      ]);
      expect(report.mvpprojects.index).toBe('would-rebuild');
      expect(await conn.collection('mvpprojects').countDocuments()).toBe(3);
      expect(await conn.collection('emailcampaigns').countDocuments()).toBe(2);
      expect((await leadIdIndex('mvpprojects'))?.unique).toBeFalsy();
    });

    it('flags a removed campaign whose email went out: its tracking links stop working', async () => {
      const leadD = new Types.ObjectId();
      await conn.collection('emailcampaigns').insertMany([
        { leadId: leadD, status: 'DELIVERED', trackingToken: 'd1', updatedAt: at('2026-01-01') },
        { leadId: leadD, status: 'DELIVERED', trackingToken: 'd2', updatedAt: at('2026-02-01') },
      ]);
      const report = await migrateLeadChildren(conn, { apply: false });
      const group = report.emailcampaigns.groups.find((g) => g.leadId === leadD.toString())!;
      const older = (await conn
        .collection('emailcampaigns')
        .findOne({ trackingToken: 'd1' }))!._id.toString();
      expect(group.remove).toEqual([older]);
      expect(group.sentRemoved).toEqual([older]);
    });

    it('apply keeps the right records, removes the rest and makes leadId_1 unique', async () => {
      const report = await migrateLeadChildren(conn, { apply: true });

      expect(report.mvpprojects.index).toBe('rebuilt');
      expect(report.emailcampaigns.index).toBe('rebuilt');
      expect(
        (await conn.collection('mvpprojects').find({ leadId: leadA }).toArray()).map(
          (d) => d['previewSlug'],
        ),
      ).toEqual(['a-old']);
      expect(
        (await conn.collection('emailcampaigns').find({ leadId: leadC }).toArray()).map(
          (d) => d['status'],
        ),
      ).toEqual(['UNSUBSCRIBED']);
      expect(await conn.collection('mvpprojects').countDocuments({ leadId: leadB })).toBe(1);
      expect((await leadIdIndex('mvpprojects'))?.unique).toBe(true);
      expect((await leadIdIndex('emailcampaigns'))?.unique).toBe(true);
    });

    it('a second apply finds nothing to do', async () => {
      await migrateLeadChildren(conn, { apply: true });
      const again = await migrateLeadChildren(conn, { apply: true });
      expect(again.mvpprojects).toEqual({ groups: [], index: 'unique' });
      expect(again.emailcampaigns).toEqual({ groups: [], index: 'unique' });
    });

    it('builds the unique index on a collection that has none yet', async () => {
      await conn.collection('mvpprojects').dropIndex('leadId_1');
      const report = await migrateLeadChildren(conn, { apply: true });
      expect(report.mvpprojects.index).toBe('rebuilt');
      expect((await leadIdIndex('mvpprojects'))?.unique).toBe(true);
    });

    it('startup check warns for each collection until the migration ran, then is quiet', async () => {
      const before = await checkLeadChildIndexes(conn);
      expect(before).toHaveLength(2);
      for (const warning of before)
        expect(warning).toContain('npm run migrate:unique-lead-children --workspace=@revamp/api');

      await migrateLeadChildren(conn, { apply: true });
      expect(await checkLeadChildIndexes(conn)).toEqual([]);
    });

    it('startup check turns a failure to read the indexes into a warning, never a throw', async () => {
      const closed = await mongoose.createConnection(mongo.uri).asPromise();
      await closed.close();
      const warnings = await checkLeadChildIndexes(closed);
      expect(warnings.length).toBeGreaterThan(0);
    });
  });

  // REV-202: adding a lead is atomic (now `addLeadToBusiness`, REV-208)
  describe('addLeadToBusiness is atomic (REV-202)', () => {
    const leadFields = {
      businessName: 'Demo Dental',
      originalUrl: 'https://demo-dental.example.com',
      domain: 'demo-dental.example.com',
      niche: 'other',
      status: 'QUEUED',
    };
    const add = (lead: Record<string, unknown>) =>
      addLeadToBusiness({ lead, deriveFromAudit: () => ({ set: {}, clearsEmailGuess: false }) });
    const counts = () =>
      Promise.all([Business.countDocuments(), Lead.countDocuments(), Audit.countDocuments()]);

    beforeAll(async () => {
      await mongoose.connect(mongo.uri);
      await Promise.all([Business.init(), Lead.init(), Audit.init()]);
    });

    afterAll(async () => {
      await mongoose.disconnect();
    });

    beforeEach(async () => {
      vi.restoreAllMocks();
      await Promise.all([Business.deleteMany({}), Lead.deleteMany({}), Audit.deleteMany({})]);
    });

    it('creates the lead and its queued audit together', async () => {
      const { lead, audit } = await add(leadFields);
      expect(lead.status).toBe('QUEUED');
      expect(audit!.status).toBe('QUEUED');
      expect(String(audit!.leadId)).toBe(String(lead._id));
      expect(await counts()).toEqual([1, 1, 1]);
    });

    it('leaves no lead and no business when the audit insert fails', async () => {
      vi.spyOn(Audit, 'create').mockRejectedValueOnce(new Error('boom'));
      await expect(add(leadFields)).rejects.toThrow('boom');
      expect(await counts()).toEqual([0, 0, 0]);
    });

    it('leaves nothing when the lead itself is invalid', async () => {
      await expect(add({ ...leadFields, businessName: undefined })).rejects.toThrow(
        /Business name/,
      );
      expect(await counts()).toEqual([0, 0, 0]);
    });
  });

  describe('seedDemoDataset (REV-199)', () => {
    const ds = buildDemoDataset(new Date('2026-11-21T12:00:00.000Z'));
    const models = [
      Lead,
      Audit,
      MvpProject,
      EmailCampaign,
      AnalyticsEvent,
      Organization,
      User,
      Membership,
      Business,
      ContactRight,
      SuppressedAddress,
    ] as const;
    const foreignLead = {
      businessName: 'Real Customer',
      originalUrl: 'https://real.example.org',
      domain: 'real.example.org',
      niche: 'other',
      status: 'AUDITED',
    };

    beforeAll(async () => {
      await mongoose.connect(mongo.uri);
      await Promise.all(models.map((m) => (m as typeof Lead).init()));
    });

    afterAll(async () => {
      await mongoose.disconnect();
    });

    beforeEach(async () => {
      await Promise.all(models.map((m) => (m as typeof Lead).deleteMany({})));
    });

    it('seeds every collection', async () => {
      const report = await seedDemoDataset(ds, { reset: false });
      expect(await Lead.countDocuments()).toBe(ds.leads.length);
      expect(await Audit.countDocuments()).toBe(ds.audits.length);
      expect(await MvpProject.countDocuments()).toBe(ds.mvpProjects.length);
      expect(await EmailCampaign.countDocuments()).toBe(ds.emailCampaigns.length);
      expect(await AnalyticsEvent.countDocuments()).toBe(ds.analyticsEvents.length);
      expect(report.leads).toEqual({ inserted: ds.leads.length, kept: 0 });
      expect(
        await Promise.all([
          Organization.countDocuments(),
          User.countDocuments(),
          Membership.countDocuments(),
        ]),
      ).toEqual([1, 3, 3]);
      expect(report.users).toEqual({ inserted: 3, kept: 0 });
      // REV-298: the review lead's owner consent, through the model's validators, linked to the right
      expect(report.ownerRequests).toEqual({ inserted: 1, kept: 0 });
      const consented = await OwnerRequest.findOne({ status: 'CONSENTED' }).lean();
      expect(consented?.consent?.textVersion).toBe('v3');
      expect(await ContactRight.countDocuments({ ownerRequestId: consented?._id })).toBe(1);
      // REV-208: every demo lead has its business, and the unique {tenant, business} index accepted all of them
      expect(await Business.countDocuments()).toBe(ds.leads.length);
      expect(
        await Lead.countDocuments({ tenantId: { $exists: true }, businessId: { $exists: true } }),
      ).toBe(ds.leads.length);
    });

    it('seeds the contact registry: a right and hold per business, the florist opted out (REV-224)', async () => {
      await seedDemoDataset(ds, { reset: false });
      expect(await ContactRight.countDocuments()).toBe(ds.contactRights.length);
      expect(await SuppressedAddress.countDocuments()).toBe(1);
      expect(await Business.countDocuments({ contactHold: { $exists: true } })).toBe(
        ds.contactRights.length,
      );
      expect(await Business.countDocuments({ optedOutAt: { $exists: true } })).toBe(1);
      const again = await seedDemoDataset(ds, { reset: false });
      expect(again.contactRights).toEqual({ inserted: 0, kept: ds.contactRights.length });
      expect(again.suppressedAddresses).toEqual({ inserted: 0, kept: 1 });
      expect(await ContactRight.countDocuments()).toBe(ds.contactRights.length);
      await seedDemoDataset(ds, { reset: true });
      expect(await ContactRight.countDocuments()).toBe(ds.contactRights.length);
      expect(await SuppressedAddress.countDocuments()).toBe(1);
    });

    it('reset replaces a right and a suppressed hash the migration made for a demo lead (REV-224)', async () => {
      await seedDemoDataset(ds, { reset: false });
      const right = ds.contactRights[0]!;
      await ContactRight.deleteOne({ _id: right._id });
      await ContactRight.create({
        tenantId: right.tenantId,
        businessId: right.businessId,
        leadId: right.leadId,
        source: 'MIGRATION',
        grantedAt: right.grantedAt,
        expiresAt: right.expiresAt,
        cooldownUntil: right.cooldownUntil,
      });
      const hash = ds.suppressedAddresses[0]!.hash;
      await SuppressedAddress.deleteOne({ hash });
      await SuppressedAddress.create({ hash });
      await seedDemoDataset(ds, { reset: true });
      expect(await ContactRight.countDocuments()).toBe(ds.contactRights.length);
      expect(await ContactRight.countDocuments({ _id: right._id })).toBe(1);
      expect(
        await SuppressedAddress.countDocuments({ hash, _id: ds.suppressedAddresses[0]!._id }),
      ).toBe(1);
    });

    it('a plain run adds no second right to a business the migration already claimed (REV-224)', async () => {
      await seedDemoDataset(ds, { reset: false });
      await Promise.all([
        ContactRight.deleteMany({}),
        SuppressedAddress.deleteMany({}),
        Business.updateMany({}, { $unset: { contactHold: 1, optedOutAt: 1 } }),
      ]);
      await migrateContactRights({
        apply: true,
        durations: { rightDays: 14, cooldownDays: 30 },
        now: new Date('2026-11-21T12:00:00.000Z'),
      });
      const claimed = await ContactRight.find().lean();
      expect(claimed.length).toBeGreaterThan(0);
      const report = await seedDemoDataset(ds, { reset: false });
      expect(report.suppressedAddresses.inserted).toBe(0);
      // A business the migration left free (its only lead is closed) may get the seed's right; none gets two
      const perBusiness = await ContactRight.aggregate([
        { $group: { _id: '$businessId', n: { $sum: 1 } } },
        { $match: { n: { $gt: 1 } } },
      ]);
      expect(perBusiness).toEqual([]);
      for (const right of claimed)
        expect(await ContactRight.countDocuments({ _id: right._id })).toBe(1);
    });

    it('leaves a real user and organization alone, also on reset (REV-206)', async () => {
      const real = await createOrganizationWithOwner({
        email: 'real@studio.example',
        passwordHash: 'scrypt$a$b',
        organizationName: 'Real Studio',
      });
      await seedDemoDataset(ds, { reset: false });
      await seedDemoDataset(ds, { reset: true });
      expect(await User.findById(real.user._id).lean()).toMatchObject({
        email: 'real@studio.example',
      });
      expect(await Organization.findById(real.organization._id).lean()).toMatchObject({
        name: 'Real Studio',
      });
      expect(await Membership.countDocuments()).toBe(4);
    });

    it('a second run inserts nothing', async () => {
      await seedDemoDataset(ds, { reset: false });
      const report = await seedDemoDataset(ds, { reset: false });
      for (const entry of Object.values(report)) expect(entry.inserted).toBe(0);
      expect(report.leads.kept).toBe(ds.leads.length);
      expect(await Lead.countDocuments()).toBe(ds.leads.length);
    });

    it('a plain run keeps an operator change and reset restores it', async () => {
      await seedDemoDataset(ds, { reset: false });
      const target = ds.leads.find((l) => l.status === 'NEEDS_APPROVAL')!;
      await Lead.updateOne({ _id: target._id }, { $set: { status: 'SCHEDULED' } });
      await seedDemoDataset(ds, { reset: false });
      expect((await Lead.findById(target._id).lean())?.status).toBe('SCHEDULED');
      const report = await seedDemoDataset(ds, { reset: true });
      expect((await Lead.findById(target._id).lean())?.status).toBe('NEEDS_APPROVAL');
      expect(report.leads).toEqual({ inserted: ds.leads.length, kept: 0 });
    });

    it('reset also removes children a seed lead gained after seeding (review I1)', async () => {
      await seedDemoDataset(ds, { reset: false });
      const failed = ds.leads.find((l) => l.status === 'AUDIT_FAILED')!;
      const audited = ds.leads.find((l) => l.status === 'AUDITED')!;
      const seededCampaign = ds.emailCampaigns[0]!;
      await Audit.create({ leadId: failed._id, status: 'QUEUED' });
      await MvpProject.create({ ...mvpFields(7), leadId: audited._id });
      await EmailCampaign.create({ ...campaignFields(7), leadId: audited._id });
      await AnalyticsEvent.create({ campaignId: seededCampaign._id, eventType: 'open' });
      await seedDemoDataset(ds, { reset: true });
      expect(await Audit.countDocuments()).toBe(ds.audits.length);
      expect(await MvpProject.countDocuments()).toBe(ds.mvpProjects.length);
      expect(await EmailCampaign.countDocuments()).toBe(ds.emailCampaigns.length);
      expect(await AnalyticsEvent.countDocuments()).toBe(ds.analyticsEvents.length);
    });

    it('leaves documents that are not seed documents alone', async () => {
      const foreign = await Lead.create(foreignLead);
      await seedDemoDataset(ds, { reset: false });
      await seedDemoDataset(ds, { reset: true });
      expect(await Lead.findById(foreign._id).lean()).toMatchObject({
        businessName: 'Real Customer',
      });
      expect(await Lead.countDocuments()).toBe(ds.leads.length + 1);
    });

    it('a unique clash rolls the whole seed back', async () => {
      const foreign = await Lead.create(foreignLead);
      await EmailCampaign.create({
        ...campaignFields(1),
        leadId: foreign._id,
        trackingToken: ds.emailCampaigns[0]!.trackingToken,
      });
      await expect(seedDemoDataset(ds, { reset: false })).rejects.toThrow(/E11000|duplicate/);
      expect(await Lead.countDocuments({ _id: { $in: ds.leads.map((l) => l._id) } })).toBe(0);
      expect(await Audit.countDocuments()).toBe(0);
    });
  });

  describe('stalledAuditedLeadFilter (REV-204)', () => {
    const ds = buildDemoDataset(new Date('2026-11-22T12:00:00.000Z'));
    const audited = (name: string, tags: string[]) => ({
      businessName: name,
      originalUrl: `https://${name.toLowerCase().replace(/\s+/g, '-')}.example.org`,
      domain: `${name.toLowerCase().replace(/\s+/g, '-')}.example.org`,
      niche: 'other',
      status: 'AUDITED',
      tags,
    });

    beforeAll(async () => {
      await mongoose.connect(mongo.uri);
      await Promise.all(
        [Lead, Audit, MvpProject, EmailCampaign, AnalyticsEvent].map((m) =>
          (m as typeof Lead).init(),
        ),
      );
    });

    afterAll(async () => {
      await mongoose.disconnect();
    });

    beforeEach(async () => {
      await Promise.all(
        [Lead, Audit, MvpProject, EmailCampaign, AnalyticsEvent].map((m) =>
          (m as typeof Lead).deleteMany({}),
        ),
      );
    });

    it('matches ordinary AUDITED leads and never a seeded demo lead', async () => {
      await seedDemoDataset(ds, { reset: false });
      // the seed really holds AUDITED leads, so the exclusion is what keeps them out
      expect(
        await Lead.countDocuments({ status: 'AUDITED', _id: { $in: ds.leads.map((l) => l._id) } }),
      ).toBeGreaterThan(0);
      const plain = await Lead.create(audited('Plain Customer', []));
      const tagged = await Lead.create(audited('Tagged Customer', ['vip']));
      await Lead.create(audited('Mixed Demo', ['vip', 'demo-seed']));
      await Lead.create({ ...audited('Queued Customer', []), status: 'QUEUED' });
      // a lead written without the field at all (before it had a default, or raw) is still recovered
      const { insertedId: untagged } = await Lead.collection.insertOne({
        ...audited('Untagged Customer', []),
        tags: undefined,
      });
      await Lead.collection.updateOne({ _id: untagged }, { $unset: { tags: '' } });

      const found = await Lead.find(stalledAuditedLeadFilter()).lean();
      expect(found.map((l) => String(l._id)).sort()).toEqual(
        [String(plain._id), String(tagged._id), String(untagged)].sort(),
      );
      const seededAudited = ds.leads.filter((l) => l.status === 'AUDITED').length;
      expect(await Lead.countDocuments(skippedDemoLeadFilter())).toBe(seededAudited + 1);
    });
  });

  describe('approveOutreachWithCampaign and revertOutreachApproval (REV-203)', () => {
    const leadFields = {
      businessName: 'Approve Co',
      originalUrl: 'https://approve.test',
      domain: 'approve.test',
      niche: 'other',
      contactEmail: 'owner@approve.test',
    };
    const approved = (n: number) => ({
      status: 'SCHEDULED',
      senderEmail: 'sender@revamp.test',
      recipientEmail: 'owner@approve.test',
      subject: `Subject ${n}`,
      bodyHtml: '<p>Hi</p>',
      bodyPlainText: 'Hi',
      trackingToken: `approve-token-${n}-${new Types.ObjectId().toString()}`,
      requiresManualReview: false,
      approvedBy: 'operator',
      approvedAt: new Date(),
      scheduledAt: new Date(),
    });

    beforeAll(async () => {
      await mongoose.connect(mongo.uri);
      await Promise.all([Lead.init(), EmailCampaign.init()]);
    });

    afterAll(async () => {
      await mongoose.disconnect();
    });

    beforeEach(async () => {
      vi.restoreAllMocks();
      await Promise.all([Lead.deleteMany({}), EmailCampaign.deleteMany({})]);
    });

    it('moves the lead to SCHEDULED and writes its campaign together', async () => {
      const lead = await Lead.create({ ...leadFields, status: 'NEEDS_APPROVAL' });
      const result = await approveOutreachWithCampaign(String(lead._id), approved(1));
      expect(result?.lead.status).toBe('SCHEDULED');
      expect(String(result?.campaign.leadId)).toBe(String(lead._id));
      expect((await EmailCampaign.findOne({ leadId: lead._id }).lean())?.status).toBe('SCHEDULED');
    });

    it("writes the campaign with the lead's studio, also onto a campaign that already exists without one (REV-209)", async () => {
      const studio = new Types.ObjectId();
      const lead = await Lead.create({ ...leadFields, status: 'NEEDS_APPROVAL', tenantId: studio });
      await EmailCampaign.collection.insertOne({
        leadId: lead._id,
        status: 'NEEDS_APPROVAL',
        trackingToken: 'old-draft',
      });
      const result = await approveOutreachWithCampaign(String(lead._id), approved(9));
      expect(String(result?.campaign.tenantId)).toBe(String(studio));
      expect(String((await EmailCampaign.findOne({ leadId: lead._id }).lean())?.tenantId)).toBe(
        String(studio),
      );
    });

    it('leaves the studio off the campaign of a lead that has none (before the migration)', async () => {
      const lead = await Lead.create({ ...leadFields, status: 'NEEDS_APPROVAL' });
      const result = await approveOutreachWithCampaign(String(lead._id), approved(10));
      expect(result?.campaign.tenantId).toBeUndefined();
    });

    it('leaves the lead in review and no campaign when the campaign write fails', async () => {
      const lead = await Lead.create({ ...leadFields, status: 'NEEDS_APPROVAL' });
      vi.spyOn(EmailCampaign, 'findOneAndUpdate').mockImplementationOnce(() => {
        throw new Error('boom');
      });
      await expect(approveOutreachWithCampaign(String(lead._id), approved(2))).rejects.toThrow(
        'boom',
      );
      expect((await Lead.findById(lead._id).lean())?.status).toBe('NEEDS_APPROVAL');
      expect(await EmailCampaign.countDocuments()).toBe(0);
    });

    it('writes nothing for a lead that is not awaiting approval', async () => {
      const lead = await Lead.create({ ...leadFields, status: 'AUDITED' });
      expect(await approveOutreachWithCampaign(String(lead._id), approved(3))).toBeNull();
      expect((await Lead.findById(lead._id).lean())?.status).toBe('AUDITED');
      expect(await EmailCampaign.countDocuments()).toBe(0);
    });

    it('reverts an approval: the lead back to review, the campaign back to NEEDS_APPROVAL without its approval stamps', async () => {
      const lead = await Lead.create({ ...leadFields, status: 'NEEDS_APPROVAL' });
      await approveOutreachWithCampaign(String(lead._id), approved(4));
      expect(await revertOutreachApproval(String(lead._id))).toBe(true);
      expect((await Lead.findById(lead._id).lean())?.status).toBe('NEEDS_APPROVAL');
      const campaign = await EmailCampaign.findOne({ leadId: lead._id }).lean();
      expect(campaign?.status).toBe('NEEDS_APPROVAL');
      expect(campaign?.approvedAt).toBeUndefined();
      expect(campaign?.approvedBy).toBeUndefined();
      expect(campaign?.scheduledAt).toBeUndefined();
    });

    it('stores the legal basis of the approval on the campaign, and drops it when the approval is reverted (REV-298)', async () => {
      const consentRequestId = new Types.ObjectId();
      const lead = await Lead.create({
        ...leadFields,
        status: 'NEEDS_APPROVAL',
        countryCode: 'lt',
      });
      expect((await Lead.findById(lead._id).lean())?.countryCode).toBe('LT');
      const result = await approveOutreachWithCampaign(String(lead._id), {
        ...approved(11),
        legalBasis: {
          rule: 'LEGAL_PERSON_ONLY',
          country: 'LT',
          recipientIsLegalPerson: true,
          consentRequestId,
        },
      });
      expect(result?.campaign.legalBasis).toMatchObject({
        rule: 'LEGAL_PERSON_ONLY',
        country: 'LT',
        recipientIsLegalPerson: true,
      });
      expect(String(result?.campaign.legalBasis?.consentRequestId)).toBe(String(consentRequestId));

      expect(await revertOutreachApproval(String(lead._id))).toBe(true);
      expect(
        (await EmailCampaign.findOne({ leadId: lead._id }).lean())?.legalBasis,
      ).toBeUndefined();
    });

    it('refuses a lead country that is not a two-letter code (REV-298)', async () => {
      await expect(Lead.create({ ...leadFields, countryCode: 'Poland' })).rejects.toThrow();
    });

    it.each(['SENDING', 'DELIVERED'])(
      'does not revert a lead whose campaign the worker already took (%s, review I1)',
      async (status) => {
        const lead = await Lead.create({ ...leadFields, status: 'SCHEDULED' });
        await EmailCampaign.create({ ...approved(6), status, leadId: lead._id });
        expect(await revertOutreachApproval(String(lead._id))).toBe(false);
        expect((await Lead.findById(lead._id).lean())?.status).toBe('SCHEDULED');
        expect((await EmailCampaign.findOne({ leadId: lead._id }).lean())?.status).toBe(status);
      },
    );

    it('lets exactly one of two concurrent approvals through, with one campaign (review I2)', async () => {
      const lead = await Lead.create({ ...leadFields, status: 'NEEDS_APPROVAL' });
      const results = await Promise.all([
        approveOutreachWithCampaign(String(lead._id), approved(7)),
        approveOutreachWithCampaign(String(lead._id), approved(8)),
      ]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(await EmailCampaign.countDocuments({ leadId: lead._id })).toBe(1);
      expect((await Lead.findById(lead._id).lean())?.status).toBe('SCHEDULED');
    });

    it('approves again after a revert, with the new token (review I2)', async () => {
      const lead = await Lead.create({ ...leadFields, status: 'NEEDS_APPROVAL' });
      await approveOutreachWithCampaign(String(lead._id), approved(9));
      await revertOutreachApproval(String(lead._id));
      const again = approved(10);
      const result = await approveOutreachWithCampaign(String(lead._id), again);
      expect(result?.lead.status).toBe('SCHEDULED');
      const campaign = await EmailCampaign.findOne({ leadId: lead._id }).lean();
      expect(campaign?.status).toBe('SCHEDULED');
      expect(campaign?.trackingToken).toBe(again.trackingToken);
      expect(await EmailCampaign.countDocuments({ leadId: lead._id })).toBe(1);
    });

    it('revertOutreachApproval stores outreachError on the lead, and approving again clears it (REV-226)', async () => {
      const lead = await Lead.create({ ...leadFields, status: 'NEEDS_APPROVAL' });
      await approveOutreachWithCampaign(String(lead._id), approved(11));
      const outreachError = {
        code: 'CONTACT_RIGHT_EXPIRED' as const,
        message: 'Ended before sending',
        at: new Date(),
      };
      expect(await revertOutreachApproval(String(lead._id), { outreachError })).toBe(true);
      const reverted = await Lead.findById(lead._id).lean();
      expect(reverted?.status).toBe('NEEDS_APPROVAL');
      expect(reverted?.outreachError?.code).toBe('CONTACT_RIGHT_EXPIRED');
      expect(reverted?.outreachError?.message).toBe('Ended before sending');
      await approveOutreachWithCampaign(String(lead._id), approved(12));
      expect((await Lead.findById(lead._id).lean())?.outreachError).toBeUndefined();
    });

    it('an invalid outreachError throws before anything is written (REV-226)', async () => {
      const lead = await Lead.create({ ...leadFields, status: 'NEEDS_APPROVAL' });
      await approveOutreachWithCampaign(String(lead._id), approved(13));
      await expect(
        revertOutreachApproval(String(lead._id), {
          outreachError: { code: 'NOPE', message: 'x', at: new Date() } as never,
        }),
      ).rejects.toThrow();
      expect((await Lead.findById(lead._id).lean())?.status).toBe('SCHEDULED');
    });

    it('leaves a lead the worker already sent alone', async () => {
      const lead = await Lead.create({ ...leadFields, status: 'SENT' });
      await EmailCampaign.create({ ...approved(5), status: 'DELIVERED', leadId: lead._id });
      expect(await revertOutreachApproval(String(lead._id))).toBe(false);
      expect((await Lead.findById(lead._id).lean())?.status).toBe('SENT');
      expect((await EmailCampaign.findOne({ leadId: lead._id }).lean())?.status).toBe('DELIVERED');
    });
  });
  // REV-206: registration writes the organization, the user and the owner membership together
  describe('createOrganizationWithOwner (REV-206)', () => {
    const owner = (n: number, email = `owner${n}@studio.test`) => ({
      email,
      passwordHash: 'scrypt$salt$hash',
      organizationName: `Studio ${n}`,
      name: `Owner ${n}`,
    });

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-org-test' });
      await Promise.all([Organization.init(), User.init(), Membership.init()]);
    });

    afterAll(async () => {
      await mongoose.disconnect();
    });

    beforeEach(async () => {
      await Promise.all([
        Organization.deleteMany({}),
        User.deleteMany({}),
        Membership.deleteMany({}),
      ]);
    });

    it('writes the organization, the user and an owner membership that link to each other', async () => {
      const result = await createOrganizationWithOwner(owner(1));
      expect(result.membership.role).toBe('owner');
      expect(String(result.membership.userId)).toBe(String(result.user._id));
      expect(String(result.membership.organizationId)).toBe(String(result.organization._id));
      expect(result.organization.name).toBe('Studio 1');
      expect(
        await Promise.all([
          Organization.countDocuments(),
          User.countDocuments(),
          Membership.countDocuments(),
        ]),
      ).toEqual([1, 1, 1]);
    });

    it('leaves no user and no organization when the membership insert fails', async () => {
      vi.spyOn(Membership, 'create').mockRejectedValueOnce(new Error('membership insert failed'));
      await expect(createOrganizationWithOwner(owner(2))).rejects.toThrow(
        'membership insert failed',
      );
      expect(
        await Promise.all([
          Organization.countDocuments(),
          User.countDocuments(),
          Membership.countDocuments(),
        ]),
      ).toEqual([0, 0, 0]);
      vi.restoreAllMocks();
    });

    it('rejects a second registration of the same email, in any letter case, with E11000 and writes nothing for it', async () => {
      await createOrganizationWithOwner(owner(3, 'same@studio.test'));
      const second = createOrganizationWithOwner(owner(4, 'SAME@Studio.Test'));
      await expect(second).rejects.toMatchObject({ code: 11000 });
      expect(
        await Promise.all([
          Organization.countDocuments(),
          User.countDocuments(),
          Membership.countDocuments(),
        ]),
      ).toEqual([1, 1, 1]);
    });

    it('keeps one user, one organization and one membership when 20 registrations of one email race', async () => {
      const results = await Promise.allSettled(
        Array.from({ length: 20 }, (_, i) =>
          createOrganizationWithOwner(owner(i, 'race@studio.test')),
        ),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(
        await Promise.all([
          Organization.countDocuments(),
          User.countDocuments(),
          Membership.countDocuments(),
        ]),
      ).toEqual([1, 1, 1]);
    });

    it('allows one user a membership in two organizations but not two in the same one', async () => {
      const first = await createOrganizationWithOwner(owner(5));
      const other = await Organization.create({ name: 'Other' });
      await Membership.create({ userId: first.user._id, organizationId: other._id, role: 'owner' });
      await expect(
        Membership.create({ userId: first.user._id, organizationId: other._id, role: 'owner' }),
      ).rejects.toMatchObject({ code: 11000 });
    });
  });
  // REV-207: invitations and members, on a real MongoDB (transactions, unique indexes, write conflicts)
  describe('invitations and members (REV-207)', () => {
    const NOW = new Date('2026-11-22T12:00:00.000Z');
    const owner = (n: number) => ({
      email: `owner${n}@studio.test`,
      passwordHash: 'scrypt$salt$hash',
      organizationName: `Studio ${n}`,
    });
    const newUser = (email: string) => User.create({ email, passwordHash: 'scrypt$salt$hash' });
    const roleOf = async (userId: unknown, organizationId: unknown) =>
      (await Membership.findOne({ userId, organizationId }).lean())?.role;
    const code = (promise: Promise<unknown>) =>
      promise.then(
        () => undefined,
        (e: { code?: unknown }) => e.code,
      );

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-invitation-test' });
      await Promise.all([Organization.init(), User.init(), Membership.init(), Invitation.init()]);
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await Promise.all([
        Organization.deleteMany({}),
        User.deleteMany({}),
        Membership.deleteMany({}),
        Invitation.deleteMany({}),
      ]);
    });

    describe('createInvitation', () => {
      it('returns a one-time token and stores only its hash', async () => {
        const { organization, user } = await createOrganizationWithOwner(owner(1));
        const { invitation, token } = await createInvitation({
          organizationId: organization._id,
          email: 'Ann@Studio.Test',
          role: 'operator',
          invitedBy: user._id,
          now: NOW,
        });
        expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
        const stored = await Invitation.findById(invitation.id).lean();
        expect(stored?.tokenHash).toBe(hashInvitationToken(token));
        expect(JSON.stringify(stored)).not.toContain(token);
        expect(stored).toMatchObject({ email: 'ann@studio.test', role: 'operator' });
        expect(stored!.expiresAt.getTime()).toBe(NOW.getTime() + 7 * 86_400_000);
      });

      it('replaces the pending invitation for the same email: the older token stops working', async () => {
        const { organization, user } = await createOrganizationWithOwner(owner(2));
        const first = await createInvitation({
          organizationId: organization._id,
          email: 'a@b.co',
          role: 'viewer',
          invitedBy: user._id,
          now: NOW,
        });
        const second = await createInvitation({
          organizationId: organization._id,
          email: 'a@b.co',
          role: 'operator',
          invitedBy: user._id,
          now: NOW,
        });
        expect(await code(findInvitation(first.token, NOW))).toBe('INVITATION_EXPIRED');
        expect((await findInvitation(second.token, NOW)).role).toBe('operator');
        expect(await Invitation.countDocuments({ revokedAt: null })).toBe(1);
      });

      it('refuses an email that already belongs to a member with ALREADY_MEMBER', async () => {
        const { organization, user } = await createOrganizationWithOwner(owner(3));
        expect(
          await code(
            createInvitation({
              organizationId: organization._id,
              email: 'OWNER3@studio.test',
              role: 'viewer',
              invitedBy: user._id,
              now: NOW,
            }),
          ),
        ).toBe('ALREADY_MEMBER');
        expect(await Invitation.countDocuments()).toBe(0);
      });
    });

    describe('findInvitation', () => {
      it('is INVITATION_NOT_FOUND for an unknown token, and INVITATION_EXPIRED for an expired, used or revoked one', async () => {
        const { organization, user } = await createOrganizationWithOwner(owner(4));
        expect(await code(findInvitation('nope', NOW))).toBe('INVITATION_NOT_FOUND');
        const { invitation, token } = await createInvitation({
          organizationId: organization._id,
          email: 'a@b.co',
          role: 'viewer',
          invitedBy: user._id,
          now: NOW,
        });
        expect((await findInvitation(token, NOW)).organizationName).toBe('Studio 4');
        expect(await code(findInvitation(token, new Date(NOW.getTime() + 7 * 86_400_000)))).toBe(
          'INVITATION_EXPIRED',
        );
        await Invitation.updateOne({ _id: invitation.id }, { acceptedAt: NOW });
        expect(await code(findInvitation(token, NOW))).toBe('INVITATION_EXPIRED');
        await Invitation.updateOne({ _id: invitation.id }, { acceptedAt: null, revokedAt: NOW });
        expect(await code(findInvitation(token, NOW))).toBe('INVITATION_EXPIRED');
      });
    });

    describe('acceptInvitationAsMember', () => {
      it('adds a membership with the invited role and uses the invitation up', async () => {
        const { organization, user } = await createOrganizationWithOwner(owner(5));
        const { token } = await createInvitation({
          organizationId: organization._id,
          email: 'ann@studio.test',
          role: 'operator',
          invitedBy: user._id,
          now: NOW,
        });
        const ann = await newUser('ann@studio.test');
        const result = await acceptInvitationAsMember({
          token,
          userId: ann._id,
          userEmail: ann.email,
          now: NOW,
        });
        expect(result.membership.role).toBe('operator');
        expect(String(result.organization._id)).toBe(String(organization._id));
        expect(
          await code(
            acceptInvitationAsMember({ token, userId: ann._id, userEmail: ann.email, now: NOW }),
          ),
        ).toBe('INVITATION_EXPIRED');
        expect(await Membership.countDocuments({ organizationId: organization._id })).toBe(2);
      });

      it('refuses another email with INVITATION_EMAIL_MISMATCH and leaves the invitation usable', async () => {
        const { organization, user } = await createOrganizationWithOwner(owner(6));
        const { token } = await createInvitation({
          organizationId: organization._id,
          email: 'ann@studio.test',
          role: 'viewer',
          invitedBy: user._id,
          now: NOW,
        });
        const bob = await newUser('bob@studio.test');
        expect(
          await code(
            acceptInvitationAsMember({ token, userId: bob._id, userEmail: bob.email, now: NOW }),
          ),
        ).toBe('INVITATION_EMAIL_MISMATCH');
        expect((await findInvitation(token, NOW)).email).toBe('ann@studio.test');
        expect(await Membership.countDocuments({ organizationId: organization._id })).toBe(1);
      });

      it('rolls the acceptance back when the user is already a member (ALREADY_MEMBER), keeping the invitation usable', async () => {
        const { organization, user } = await createOrganizationWithOwner(owner(7));
        const { token } = await createInvitation({
          organizationId: organization._id,
          email: 'ann@studio.test',
          role: 'viewer',
          invitedBy: user._id,
          now: NOW,
        });
        const ann = await newUser('ann@studio.test');
        await Membership.create({
          userId: ann._id,
          organizationId: organization._id,
          role: 'owner',
        });
        expect(
          await code(
            acceptInvitationAsMember({ token, userId: ann._id, userEmail: ann.email, now: NOW }),
          ),
        ).toBe('ALREADY_MEMBER');
        expect(await Invitation.countDocuments({ acceptedAt: { $ne: null } })).toBe(0);
        expect(await roleOf(ann._id, organization._id)).toBe('owner');
      });

      it('lets exactly one of 20 racing accepts through', async () => {
        const { organization, user } = await createOrganizationWithOwner(owner(8));
        const { token } = await createInvitation({
          organizationId: organization._id,
          email: 'ann@studio.test',
          role: 'viewer',
          invitedBy: user._id,
          now: NOW,
        });
        const ann = await newUser('ann@studio.test');
        const results = await Promise.allSettled(
          Array.from({ length: 20 }, () =>
            acceptInvitationAsMember({ token, userId: ann._id, userEmail: ann.email, now: NOW }),
          ),
        );
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(await Membership.countDocuments({ userId: ann._id })).toBe(1);
      });
    });

    describe('a removed member (REV-207 review)', () => {
      it('can be invited again and rejoin with the same account', async () => {
        const { organization, user } = await createOrganizationWithOwner(owner(60));
        const ann = await newUser('ann@studio.test');
        await Membership.create({
          userId: ann._id,
          organizationId: organization._id,
          role: 'operator',
        });
        await removeMember({ organizationId: organization._id, userId: ann._id });
        expect(await roleOf(ann._id, organization._id)).toBeUndefined();
        const { token } = await createInvitation({
          organizationId: organization._id,
          email: 'ann@studio.test',
          role: 'viewer',
          invitedBy: user._id,
          now: NOW,
        });
        const result = await acceptInvitationAsMember({
          token,
          userId: ann._id,
          userEmail: ann.email,
          now: NOW,
        });
        expect(result.membership.role).toBe('viewer');
        expect(await User.countDocuments({ email: 'ann@studio.test' })).toBe(1);
      });
    });

    describe('concurrent invitations for one address', () => {
      it('leave exactly one pending: only the newest link works', async () => {
        const { organization, user } = await createOrganizationWithOwner(owner(61));
        const created = await Promise.all(
          Array.from({ length: 10 }, () =>
            createInvitation({
              organizationId: organization._id,
              email: 'ann@studio.test',
              role: 'viewer',
              invitedBy: user._id,
              now: NOW,
            }),
          ),
        );
        expect(
          await Invitation.countDocuments({
            organizationId: organization._id,
            acceptedAt: null,
            revokedAt: null,
          }),
        ).toBe(1);
        const usable = await Promise.all(
          created.map((c) =>
            findInvitation(c.token, NOW).then(
              () => true,
              () => false,
            ),
          ),
        );
        expect(usable.filter(Boolean)).toHaveLength(1);
      });
    });

    describe('registerWithInvitation', () => {
      it('creates the user and the membership with the invited role in one go, and uses the invitation up', async () => {
        const { organization, user } = await createOrganizationWithOwner(owner(9));
        const { token } = await createInvitation({
          organizationId: organization._id,
          email: 'ann@studio.test',
          role: 'viewer',
          invitedBy: user._id,
          now: NOW,
        });
        const result = await registerWithInvitation({
          token,
          email: 'ann@studio.test',
          passwordHash: 'scrypt$s$h',
          name: 'Ann',
          now: NOW,
        });
        expect(result.membership.role).toBe('viewer');
        expect(result.user.name).toBe('Ann');
        expect(
          await code(
            registerWithInvitation({
              token,
              email: 'ann@studio.test',
              passwordHash: 'scrypt$s$h',
              now: NOW,
            }),
          ),
        ).toBe('INVITATION_EXPIRED');
        expect(await User.countDocuments({ email: 'ann@studio.test' })).toBe(1);
      });

      it('refuses another email, and leaves no user and a usable invitation when the email is taken', async () => {
        const { organization, user } = await createOrganizationWithOwner(owner(10));
        const { token } = await createInvitation({
          organizationId: organization._id,
          email: 'ann@studio.test',
          role: 'viewer',
          invitedBy: user._id,
          now: NOW,
        });
        expect(
          await code(
            registerWithInvitation({
              token,
              email: 'bob@studio.test',
              passwordHash: 'x',
              now: NOW,
            }),
          ),
        ).toBe('INVITATION_EMAIL_MISMATCH');
        await newUser('ann@studio.test');
        expect(
          await code(
            registerWithInvitation({
              token,
              email: 'ann@studio.test',
              passwordHash: 'x',
              now: NOW,
            }),
          ),
        ).toBe(11000);
        expect(await Invitation.countDocuments({ acceptedAt: { $ne: null } })).toBe(0);
        expect(await Membership.countDocuments({ organizationId: organization._id })).toBe(1);
      });
    });

    describe('changeMemberRole and removeMember', () => {
      const withTwoOwners = async () => {
        const { organization, user } = await createOrganizationWithOwner(owner(20));
        const second = await newUser('second@studio.test');
        await Membership.create({
          userId: second._id,
          organizationId: organization._id,
          role: 'owner',
        });
        return { organization, first: user, second };
      };

      it('changes a role and reports a missing member as MEMBER_NOT_FOUND', async () => {
        const { organization, first, second } = await withTwoOwners();
        await changeMemberRole({
          organizationId: organization._id,
          userId: second._id,
          role: 'viewer',
        });
        expect(await roleOf(second._id, organization._id)).toBe('viewer');
        expect(await roleOf(first._id, organization._id)).toBe('owner');
        expect(
          await code(
            changeMemberRole({
              organizationId: organization._id,
              userId: new Types.ObjectId(),
              role: 'viewer',
            }),
          ),
        ).toBe('MEMBER_NOT_FOUND');
      });

      it('refuses to demote or remove the last owner with LAST_OWNER', async () => {
        const { organization, user } = await createOrganizationWithOwner(owner(21));
        expect(
          await code(
            changeMemberRole({
              organizationId: organization._id,
              userId: user._id,
              role: 'operator',
            }),
          ),
        ).toBe('LAST_OWNER');
        expect(
          await code(removeMember({ organizationId: organization._id, userId: user._id })),
        ).toBe('LAST_OWNER');
        expect(await roleOf(user._id, organization._id)).toBe('owner');
      });

      it('lets an owner be demoted or removed while another owner exists, and keeps the user account', async () => {
        const { organization, first, second } = await withTwoOwners();
        await removeMember({ organizationId: organization._id, userId: second._id });
        expect(await roleOf(second._id, organization._id)).toBeUndefined();
        expect(await User.findById(second._id).lean()).not.toBeNull();
        expect(
          await code(removeMember({ organizationId: organization._id, userId: first._id })),
        ).toBe('LAST_OWNER');
      });

      it('never leaves an organization without an owner when two owners demote each other at once', async () => {
        for (let round = 0; round < 5; round++) {
          const { organization, user: a } = await createOrganizationWithOwner(owner(30 + round));
          const b = await newUser(`b${round}@studio.test`);
          await Membership.create({
            userId: b._id,
            organizationId: organization._id,
            role: 'owner',
          });
          await Promise.allSettled([
            changeMemberRole({ organizationId: organization._id, userId: a._id, role: 'viewer' }),
            changeMemberRole({ organizationId: organization._id, userId: b._id, role: 'viewer' }),
          ]);
          expect(
            await Membership.countDocuments({ organizationId: organization._id, role: 'owner' }),
          ).toBe(1);
        }
      });

      it('never leaves an organization without an owner when two owners remove each other at once', async () => {
        const { organization, user: a } = await createOrganizationWithOwner(owner(40));
        const b = await newUser('b40@studio.test');
        await Membership.create({ userId: b._id, organizationId: organization._id, role: 'owner' });
        await Promise.allSettled([
          removeMember({ organizationId: organization._id, userId: a._id }),
          removeMember({ organizationId: organization._id, userId: b._id }),
        ]);
        expect(
          await Membership.countDocuments({ organizationId: organization._id, role: 'owner' }),
        ).toBe(1);
      });

      it('does not touch another organization with the same user', async () => {
        const { organization, user } = await createOrganizationWithOwner(owner(41));
        const other = await createOrganizationWithOwner({
          ...owner(42),
          email: 'other42@studio.test',
        });
        await Membership.create({
          userId: user._id,
          organizationId: other.organization._id,
          role: 'viewer',
        });
        await removeMember({ organizationId: other.organization._id, userId: user._id }).catch(
          () => undefined,
        );
        expect(await roleOf(user._id, organization._id)).toBe('owner');
      });
    });

    describe('listOrganizationMembers', () => {
      it('lists members with their user and only pending invitations', async () => {
        const { organization, user } = await createOrganizationWithOwner(owner(50));
        const pending = await createInvitation({
          organizationId: organization._id,
          email: 'p@studio.test',
          role: 'viewer',
          invitedBy: user._id,
          now: NOW,
        });
        const used = await createInvitation({
          organizationId: organization._id,
          email: 'u@studio.test',
          role: 'viewer',
          invitedBy: user._id,
          now: NOW,
        });
        await Invitation.updateOne({ _id: used.invitation.id }, { acceptedAt: NOW });
        const expired = await createInvitation({
          organizationId: organization._id,
          email: 'e@studio.test',
          role: 'viewer',
          invitedBy: user._id,
          now: new Date(NOW.getTime() - 8 * 86_400_000),
        });
        const list = await listOrganizationMembers(organization._id, NOW);
        expect(list.members).toEqual([
          expect.objectContaining({ email: 'owner50@studio.test', role: 'owner' }),
        ]);
        expect(list.invitations.map((i) => i.email)).toEqual(['p@studio.test']);
        expect(JSON.stringify(list)).not.toContain('passwordHash');
        expect(JSON.stringify(list)).not.toContain(pending.token);
        expect(expired.invitation).toBeDefined();
      });
    });
  });
  // REV-208: the shared business and the tenant-owned lead
  describe('business and lead indexes (REV-208)', () => {
    const lead = (n: number, extra: Record<string, unknown> = {}) => ({
      businessName: `Clinic ${n}`,
      originalUrl: `https://clinic${n}.example`,
      domain: `clinic${n}.example`,
      niche: 'dental',
      status: 'QUEUED',
      ...extra,
    });
    const code = (promise: Promise<unknown>) =>
      promise.then(
        () => undefined,
        (e: { code?: unknown }) => e.code,
      );

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-business-test' });
      await Promise.all([Business.init(), Lead.init(), Audit.init()]);
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await Promise.all([Business.deleteMany({}), Lead.deleteMany({}), Audit.deleteMany({})]);
    });

    it('keeps one business per domain', async () => {
      await Business.create({
        domain: 'clinic1.example',
        originalUrl: 'https://clinic1.example',
        businessName: 'Clinic',
        niche: 'dental',
      });
      expect(
        await code(
          Business.create({
            domain: 'clinic1.example',
            originalUrl: 'https://www.clinic1.example',
            businessName: 'Again',
            niche: 'dental',
          }),
        ),
      ).toBe(11000);
      expect(await Business.countDocuments()).toBe(1);
    });

    it('lowercases the domain and requires it', async () => {
      const business = await Business.create({
        domain: 'Clinic2.Example',
        originalUrl: 'https://clinic2.example',
        businessName: 'C',
        niche: 'dental',
      });
      expect(business.domain).toBe('clinic2.example');
      await expect(
        Business.create({ originalUrl: 'https://x.example', businessName: 'C', niche: 'dental' }),
      ).rejects.toThrow(/domain/i);
    });

    it('lets one studio have one lead per business, and two studios share a business', async () => {
      const business = await Business.create({
        domain: 'clinic3.example',
        originalUrl: 'https://clinic3.example',
        businessName: 'C',
        niche: 'dental',
      });
      const studioA = new Types.ObjectId();
      const studioB = new Types.ObjectId();
      await Lead.create(lead(3, { tenantId: studioA, businessId: business._id }));
      expect(
        await code(Lead.create(lead(3, { tenantId: studioA, businessId: business._id }))),
      ).toBe(11000);
      await Lead.create(lead(3, { tenantId: studioB, businessId: business._id }));
      const other = await Business.create({
        domain: 'clinic4.example',
        originalUrl: 'https://clinic4.example',
        businessName: 'D',
        niche: 'dental',
      });
      await Lead.create(lead(4, { tenantId: studioA, businessId: other._id }));
      expect(await Lead.countDocuments()).toBe(3);
    });

    it('does not restrict leads made before the split: any number without a tenant or a business', async () => {
      const studio = new Types.ObjectId();
      const business = await Business.create({
        domain: 'clinic5.example',
        originalUrl: 'https://clinic5.example',
        businessName: 'C',
        niche: 'dental',
      });
      await Lead.create([
        lead(5),
        lead(5),
        lead(5, { businessId: business._id }),
        lead(5, { businessId: business._id }),
        lead(5, { tenantId: studio }),
        lead(5, { tenantId: studio }),
      ]);
      expect(await Lead.countDocuments()).toBe(6);
    });

    it('stores the business of an audit', async () => {
      const business = await Business.create({
        domain: 'clinic6.example',
        originalUrl: 'https://clinic6.example',
        businessName: 'C',
        niche: 'dental',
      });
      const audit = await Audit.create({
        leadId: new Types.ObjectId(),
        businessId: business._id,
        status: 'COMPLETED',
      });
      expect(String((await Audit.findById(audit._id).lean())?.businessId)).toBe(
        String(business._id),
      );
    });
  });
  describe('addLeadToBusiness (REV-208)', () => {
    const studioA = new Types.ObjectId();
    const studioB = new Types.ObjectId();
    const leadOf = (domain: string, extra: Record<string, unknown> = {}) => ({
      businessName: 'Harbor Dental',
      originalUrl: `https://${domain}`,
      domain,
      niche: 'dental',
      city: 'Gdansk',
      status: 'QUEUED',
      ...extra,
    });
    /** What the API passes in: the lead fields an audit decides */
    const derive = (audit: { scores?: { total?: number }; siteComplexity?: unknown }) => ({
      set: { totalScore: audit.scores?.total, onePageBrochure: false },
      clearsEmailGuess: false,
    });
    const add = (
      domain: string,
      tenantId: Types.ObjectId | undefined,
      extra: Record<string, unknown> = {},
    ) =>
      addLeadToBusiness({
        tenantId,
        lead: leadOf(domain, extra),
        deriveFromAudit: derive as never,
      });

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-addlead-test' });
      await Promise.all([Business.init(), Lead.init(), Audit.init()]);
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await Promise.all([Business.deleteMany({}), Lead.deleteMany({}), Audit.deleteMany({})]);
    });

    it('the first add creates the business, the lead and its audit together, and the lead waits for the audit', async () => {
      const result = await add('harbor.example', studioA);
      expect(result.reused).toBe(false);
      expect(result.lead.status).toBe('QUEUED');
      expect(String(result.lead.tenantId)).toBe(String(studioA));
      expect(String(result.lead.businessId)).toBe(String(result.business._id));
      expect(result.audit).toMatchObject({ status: 'QUEUED' });
      expect(String(result.audit!.leadId)).toBe(String(result.lead._id));
      expect(String(result.audit!.businessId)).toBe(String(result.business._id));
      expect(
        await Promise.all([
          Business.countDocuments(),
          Lead.countDocuments(),
          Audit.countDocuments(),
        ]),
      ).toEqual([1, 1, 1]);
    });

    it('leaves nothing behind when the audit insert fails', async () => {
      vi.spyOn(Audit, 'create').mockRejectedValueOnce(new Error('audit insert failed'));
      await expect(add('harbor.example', studioA)).rejects.toThrow('audit insert failed');
      expect(
        await Promise.all([
          Business.countDocuments(),
          Lead.countDocuments(),
          Audit.countDocuments(),
        ]),
      ).toEqual([0, 0, 0]);
      vi.restoreAllMocks();
    });

    it('a second studio adding a site with a completed audit gets an AUDITED lead from it, and no new audit', async () => {
      const first = await add('harbor.example', studioA);
      await Audit.updateOne({ _id: first.audit!._id }, { status: 'COMPLETED', 'scores.total': 71 });
      const second = await add('harbor.example', studioB);
      expect(second.reused).toBe(true);
      expect(second.audit).toBeUndefined();
      expect(second.lead.status).toBe('AUDITED');
      expect(second.lead.totalScore).toBe(71);
      expect(String(second.business._id)).toBe(String(first.business._id));
      expect(String(second.lead.tenantId)).toBe(String(studioB));
      expect(
        await Promise.all([
          Business.countDocuments(),
          Lead.countDocuments(),
          Audit.countDocuments(),
        ]),
      ).toEqual([1, 2, 1]);
    });

    it.each(['QUEUED', 'PROCESSING', 'FAILED'])(
      'a business whose audit is %s gives the second studio a normal QUEUED lead with its own audit',
      async (status) => {
        const first = await add('harbor.example', studioA);
        await Audit.updateOne({ _id: first.audit!._id }, { status });
        const second = await add('harbor.example', studioB);
        expect(second.reused).toBe(false);
        expect(second.lead.status).toBe('QUEUED');
        expect(String(second.audit!.leadId)).toBe(String(second.lead._id));
        expect(await Audit.countDocuments()).toBe(2);
      },
    );

    it('takes the newest completed audit of the business', async () => {
      const first = await add('harbor.example', studioA);
      // `createdAt` is immutable through Mongoose, so the dates are written straight to the collection
      await Audit.collection.updateOne(
        { _id: first.audit!._id },
        { $set: { status: 'COMPLETED', 'scores.total': 40, createdAt: new Date('2026-01-01') } },
      );
      const newer = await Audit.create({
        leadId: first.lead._id,
        businessId: first.business._id,
        status: 'COMPLETED',
        scores: { total: 88 },
      });
      await Audit.collection.updateOne(
        { _id: newer._id },
        { $set: { createdAt: new Date('2026-06-01') } },
      );
      expect((await add('harbor.example', studioB)).lead.totalScore).toBe(88);
    });

    it('refuses a second lead of one studio on one site with LEAD_ALREADY_EXISTS and the id of the first', async () => {
      const first = await add('harbor.example', studioA);
      const error = await add('harbor.example', studioA).catch((e) => e);
      expect(error).toBeInstanceOf(LeadAlreadyExistsError);
      expect(error).toMatchObject({ code: 'LEAD_ALREADY_EXISTS', leadId: String(first.lead._id) });
      expect(await Promise.all([Lead.countDocuments(), Audit.countDocuments()])).toEqual([1, 1]);
    });

    it('looks the business up by the domain in any letter case (the caller normalizes www and ports with `normalizeDomain`)', async () => {
      const first = await add('harbor.example', studioA);
      const again = await add('HARBOR.example', studioB);
      expect(String(again.business._id)).toBe(String(first.business._id));
    });

    it('lets a lead without a tenant (a script, a legacy path) be added; the same site twice is not restricted', async () => {
      await add('harbor.example', undefined);
      await add('harbor.example', undefined);
      expect(await Promise.all([Business.countDocuments(), Lead.countDocuments()])).toEqual([1, 2]);
    });

    it('keeps one business and one lead per studio when two studios race 20 adds of a new site', async () => {
      const studios = Array.from({ length: 4 }, () => new Types.ObjectId());
      const results = await Promise.allSettled(
        Array.from({ length: 20 }, (_, i) => add('race.example', studios[i % 4])),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(4);
      for (const r of results.filter((r) => r.status === 'rejected')) {
        expect((r as PromiseRejectedResult).reason).toBeInstanceOf(LeadAlreadyExistsError);
      }
      expect(await Promise.all([Business.countDocuments(), Lead.countDocuments()])).toEqual([1, 4]);
    });

    it('applies the audit-derived fields and drops the guessed-email tag when told to', async () => {
      const first = await add('harbor.example', studioA);
      await Audit.updateOne({ _id: first.audit!._id }, { status: 'COMPLETED', 'scores.total': 55 });
      const result = await addLeadToBusiness({
        tenantId: studioB,
        lead: leadOf('harbor.example', {
          contactEmail: 'info@harbor.example',
          tags: ['email-guessed', 'manual'],
        }),
        deriveFromAudit: () => ({
          set: { contactEmail: 'hello@harbor.example' },
          clearsEmailGuess: true,
        }),
      });
      expect(result.lead.contactEmail).toBe('hello@harbor.example');
      expect(result.lead.tags).toEqual(['manual']);
    });
  });
  describe('addLeadToBusiness claims the contact right (REV-225)', () => {
    const durations = { rightDays: 14, cooldownDays: 30 };
    const day = 24 * 60 * 60 * 1000;
    const t0 = new Date('2026-11-01T00:00:00Z');
    const studioA = new Types.ObjectId();
    const studioB = new Types.ObjectId();
    const derive = (audit: { scores?: { total?: number } }) => ({
      set: { totalScore: audit.scores?.total },
      clearsEmailGuess: false,
    });
    const add = (
      domain: string,
      tenantId: Types.ObjectId | undefined,
      opts: { claim?: boolean; now?: Date; email?: string } = {},
    ) =>
      addLeadToBusiness({
        tenantId,
        lead: {
          businessName: 'Claim Dental',
          originalUrl: `https://${domain}`,
          domain,
          niche: 'dental',
          status: 'QUEUED',
          ...(opts.email ? { contactEmail: opts.email } : {}),
        },
        deriveFromAudit: derive as never,
        ...(opts.claim === false
          ? {}
          : { contactRight: { durations, source: 'ADD_LEAD' as const, now: opts.now ?? t0 } }),
      });

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-addlead-right-test' });
      await Promise.all([
        Business.init(),
        Lead.init(),
        Audit.init(),
        ContactRight.init(),
        SuppressedAddress.init(),
      ]);
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await Promise.all([
        Business.deleteMany({}),
        Lead.deleteMany({}),
        Audit.deleteMany({}),
        ContactRight.deleteMany({}),
        SuppressedAddress.deleteMany({}),
      ]);
    });

    it('a free business gives the studio a right for rightDays, copied into the hold', async () => {
      const result = await add('free.example', studioA);
      expect(result.contactRight?.expiresAt).toEqual(new Date(t0.getTime() + 14 * day));
      expect(String(result.contactRight?.leadId)).toBe(String(result.lead._id));
      const business = await Business.findOne({ domain: 'free.example' }).lean();
      expect(String(business?.contactHold?.rightId)).toBe(String(result.contactRight?._id));
      expect(await ContactRight.countDocuments()).toBe(1);
    });

    it('the reused-audit path claims the right too', async () => {
      const first = await add('reuse.example', studioA, { claim: false });
      await Audit.updateOne({ _id: first.audit!._id }, { status: 'COMPLETED', 'scores.total': 70 });
      const result = await add('reuse.example', studioB);
      expect(result.reused).toBe(true);
      expect(result.contactRight?.expiresAt).toEqual(new Date(t0.getTime() + 14 * day));
      expect(String(result.contactRight?.tenantId)).toBe(String(studioB));
    });

    it('a business held by studio A refuses studio B with held and the expiry; no lead, no audit', async () => {
      const first = await add('held.example', studioA);
      const error = await add('held.example', studioB).catch((e) => e);
      expect(error).toBeInstanceOf(ContactRightRefusedError);
      expect(error.reason).toBe('held');
      expect(error.until).toEqual(first.contactRight!.expiresAt);
      expect(await Lead.countDocuments({ tenantId: studioB })).toBe(0);
      expect(await Audit.countDocuments()).toBe(1);
    });

    it('a business in cooldown refuses with the date it is available', async () => {
      const first = await add('cool.example', studioA);
      const later = new Date(first.contactRight!.expiresAt.getTime() + day);
      const error = await add('cool.example', studioB, { now: later }).catch((e) => e);
      expect(error).toBeInstanceOf(ContactRightRefusedError);
      expect(error.reason).toBe('cooldown');
      expect(error.until).toEqual(first.contactRight!.cooldownUntil);
    });

    it('an opted-out business refuses with opted_out', async () => {
      await Business.create({
        domain: 'out.example',
        originalUrl: 'https://out.example',
        businessName: 'Out',
        optedOutAt: t0,
      });
      const error = await add('out.example', studioA).catch((e) => e);
      expect(error).toBeInstanceOf(ContactRightRefusedError);
      expect(error.reason).toBe('opted_out');
      expect(error.until).toBeUndefined();
    });

    it('a refused add leaves no lead, no audit and no new business', async () => {
      await SuppressedAddress.create({ hash: hashAddress('stop@fresh.example') });
      const error = await add('fresh.example', studioA, { email: 'stop@fresh.example' }).catch(
        (e) => e,
      );
      expect(error).toBeInstanceOf(ContactRightRefusedError);
      expect(error.reason).toBe('opted_out');
      expect(await Business.countDocuments({ domain: 'fresh.example' })).toBe(0);
      expect(
        await Promise.all([
          Lead.countDocuments(),
          Audit.countDocuments(),
          ContactRight.countDocuments(),
        ]),
      ).toEqual([0, 0, 0]);
    });

    it('two studios adding one new site at once: one lead, one right, one CONTACT_RIGHT_HELD', async () => {
      const results = await Promise.allSettled([
        add('both.example', studioA),
        add('both.example', studioB),
      ]);
      const ok = results.filter((r) => r.status === 'fulfilled');
      const refused = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
      expect(ok).toHaveLength(1);
      expect(refused).toHaveLength(1);
      expect(refused[0]!.reason).toBeInstanceOf(ContactRightRefusedError);
      expect(refused[0]!.reason.reason).toBe('held');
      expect(
        await Promise.all([
          Lead.countDocuments(),
          ContactRight.countDocuments(),
          Business.countDocuments(),
        ]),
      ).toEqual([1, 1, 1]);
    });

    it('without contactRight (a script) no right is written', async () => {
      const result = await add('script.example', studioA, { claim: false });
      expect(result.contactRight).toBeUndefined();
      expect(await ContactRight.countDocuments()).toBe(0);
      expect(
        (await Business.findOne({ domain: 'script.example' }).lean())?.contactHold,
      ).toBeUndefined();
    });
  });
  describe('contactAvailabilityByDomain (REV-225)', () => {
    const day = 24 * 60 * 60 * 1000;
    const now = new Date('2026-11-10T00:00:00Z');
    const hold = (expiresAt: Date, cooldownUntil: Date) => ({
      rightId: new Types.ObjectId(),
      tenantId: new Types.ObjectId(),
      expiresAt,
      cooldownUntil,
    });
    const make = (domain: string, extra: Record<string, unknown> = {}) =>
      Business.create({ domain, originalUrl: `https://${domain}`, businessName: domain, ...extra });

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-availability-test' });
      await Promise.all([Business.init(), SuppressedAddress.init()]);
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await Promise.all([Business.deleteMany({}), SuppressedAddress.deleteMany({})]);
    });

    it('marks held, cooldown and opted-out domains with their reason and date; free and unknown ones are absent', async () => {
      const expires = new Date(now.getTime() + 3 * day);
      const cooldownEnd = new Date(now.getTime() + 20 * day);
      await make('held.test', { contactHold: hold(expires, cooldownEnd) });
      await make('cool.test', { contactHold: hold(new Date(now.getTime() - day), cooldownEnd) });
      await make('flag.test', { optedOutAt: now });
      await make('free.test');
      await make('over.test', {
        contactHold: hold(new Date(now.getTime() - 40 * day), new Date(now.getTime() - 10 * day)),
      });
      await make('mail.test');
      await SuppressedAddress.create({ hash: hashAddress('Stop@mail.test') });

      const map = await contactAvailabilityByDomain(
        [
          { domain: 'held.test' },
          { domain: 'cool.test' },
          { domain: 'flag.test' },
          { domain: 'free.test' },
          { domain: 'over.test' },
          { domain: 'unknown.test' },
          { domain: 'mail.test', email: 'stop@mail.test' },
        ],
        now,
      );
      expect(map.get('held.test')).toEqual({ reason: 'held', until: expires });
      expect(map.get('cool.test')).toEqual({ reason: 'cooldown', until: cooldownEnd });
      expect(map.get('flag.test')).toEqual({ reason: 'opted_out' });
      expect(map.get('mail.test')).toEqual({ reason: 'opted_out' });
      expect([...map.keys()].sort()).toEqual(['cool.test', 'flag.test', 'held.test', 'mail.test']);
    });

    it('an opt-out wins over a hold, and an empty list reads nothing', async () => {
      await make('both.test', {
        optedOutAt: now,
        contactHold: hold(new Date(now.getTime() + day), new Date(now.getTime() + 9 * day)),
      });
      expect(
        (await contactAvailabilityByDomain([{ domain: 'both.test' }], now)).get('both.test'),
      ).toEqual({ reason: 'opted_out' });
      expect((await contactAvailabilityByDomain([], now)).size).toBe(0);
    });
  });
  describe('findAuditForLead (REV-208)', () => {
    const studioA = new Types.ObjectId();
    const studioB = new Types.ObjectId();
    const domain = 'lookup.example';
    const derive = () => ({ set: {}, clearsEmailGuess: false });
    const add = (tenantId: Types.ObjectId) =>
      addLeadToBusiness({
        tenantId,
        lead: {
          businessName: 'Lookup',
          originalUrl: `https://${domain}`,
          domain,
          niche: 'dental',
          status: 'QUEUED',
        },
        deriveFromAudit: derive as never,
      });
    const finish = (id: unknown, total: number) =>
      Audit.updateOne({ _id: id }, { status: 'COMPLETED', 'scores.total': total });

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-lookup-test' });
      await Promise.all([Business.init(), Lead.init(), Audit.init()]);
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await Promise.all([Business.deleteMany({}), Lead.deleteMany({}), Audit.deleteMany({})]);
    });

    it("gives a lead its own newest audit, whatever its status, before the business's", async () => {
      const a = await add(studioA);
      expect(String((await findAuditForLead(a.lead))!._id)).toBe(String(a.audit!._id));
      await finish(a.audit!._id, 70);
      const retry = await Audit.create({
        leadId: a.lead._id,
        businessId: a.business._id,
        status: 'FAILED',
      });
      expect(String((await findAuditForLead(a.lead))!._id)).toBe(String(retry._id));
    });

    it('gives a lead that reused an audit the completed audit of its business', async () => {
      const a = await add(studioA);
      await finish(a.audit!._id, 70);
      const b = await add(studioB);
      expect(b.audit).toBeUndefined();
      expect(String((await findAuditForLead(b.lead))!._id)).toBe(String(a.audit!._id));
    });

    it("does not let studio A's retry or failure change what studio B sees", async () => {
      const a = await add(studioA);
      await finish(a.audit!._id, 70);
      const b = await add(studioB);
      await Audit.create({ leadId: a.lead._id, businessId: a.business._id, status: 'FAILED' });
      await Audit.create({ leadId: a.lead._id, businessId: a.business._id, status: 'PROCESSING' });
      expect(String((await findAuditForLead(b.lead))!._id)).toBe(String(a.audit!._id));
      expect((await findAuditForLead(b.lead, { completedOnly: true }))!.status).toBe('COMPLETED');
    });

    it('with completedOnly skips the lead own unfinished audits, then falls back to the business', async () => {
      const a = await add(studioA);
      await finish(a.audit!._id, 70);
      const b = await add(studioB);
      await Audit.create({ leadId: b.lead._id, businessId: b.business._id, status: 'QUEUED' });
      expect(String((await findAuditForLead(b.lead, { completedOnly: true }))!._id)).toBe(
        String(a.audit!._id),
      );
      expect((await findAuditForLead(b.lead))!.status).toBe('QUEUED');
    });

    it('finds nothing for a lead with no audit and no completed one in its business', async () => {
      const a = await add(studioA);
      await Audit.deleteMany({});
      expect(await findAuditForLead(a.lead)).toBeNull();
    });

    it('treats a lead made before the split (no business) as before: its own audits only', async () => {
      const legacy = await Lead.create({
        businessName: 'Old',
        originalUrl: 'https://old.example',
        domain: 'old.example',
        niche: 'dental',
      });
      expect(await findAuditForLead(legacy)).toBeNull();
      const own = await Audit.create({ leadId: legacy._id, status: 'COMPLETED' });
      expect(String((await findAuditForLead(legacy, { completedOnly: true }))!._id)).toBe(
        String(own._id),
      );
      const other = await Audit.create({
        leadId: new Types.ObjectId(),
        businessId: new Types.ObjectId(),
        status: 'COMPLETED',
      });
      expect(String((await findAuditForLead(legacy, { completedOnly: true }))!._id)).not.toBe(
        String(other._id),
      );
    });

    it('auditBelongsToLead: own audit and an audit of its business yes, another business no', async () => {
      const a = await add(studioA);
      await finish(a.audit!._id, 70);
      const b = await add(studioB);
      expect(await auditBelongsToLead(a.audit!._id, a.lead)).toBe(true);
      expect(await auditBelongsToLead(a.audit!._id, b.lead)).toBe(true);
      const stranger = await Audit.create({
        leadId: new Types.ObjectId(),
        businessId: new Types.ObjectId(),
        status: 'COMPLETED',
      });
      expect(await auditBelongsToLead(stranger._id, b.lead)).toBe(false);
      expect(await auditBelongsToLead(new Types.ObjectId(), b.lead)).toBe(false);
    });
  });
  describe('findGenerationAudit (REV-55, REV-208, REV-68)', () => {
    const studioA = new Types.ObjectId();
    const studioB = new Types.ObjectId();
    const domain = 'generation.example';
    const derive = () => ({ set: {}, clearsEmailGuess: false });
    const add = (tenantId: Types.ObjectId) =>
      addLeadToBusiness({
        tenantId,
        lead: {
          businessName: 'Generation',
          originalUrl: `https://${domain}`,
          domain,
          niche: 'dental',
          status: 'QUEUED',
        },
        deriveFromAudit: derive as never,
      });
    const finish = (id: unknown) =>
      Audit.updateOne({ _id: id }, { status: 'COMPLETED', 'scores.total': 70 });
    const idOf = (audit: { _id: unknown } | null) => String(audit?._id);

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-generation-audit-test' });
      await Promise.all([Business.init(), Lead.init(), Audit.init()]);
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await Promise.all([Business.deleteMany({}), Lead.deleteMany({}), Audit.deleteMany({})]);
    });

    it('uses the given audit when it is completed and is the lead own', async () => {
      const a = await add(studioA);
      await finish(a.audit!._id);
      const newer = await Audit.create({
        leadId: a.lead._id,
        businessId: a.business._id,
        status: 'COMPLETED',
      });
      expect(idOf(await findGenerationAudit(String(a.lead._id), String(a.audit!._id)))).toBe(
        String(a.audit!._id),
      );
      expect(idOf(await findGenerationAudit(String(a.lead._id)))).toBe(String(newer._id));
    });

    it('uses the given audit when it is completed and belongs to the lead business', async () => {
      const a = await add(studioA);
      await finish(a.audit!._id);
      const b = await add(studioB);
      expect(idOf(await findGenerationAudit(String(b.lead._id), String(a.audit!._id)))).toBe(
        String(a.audit!._id),
      );
    });

    it.each(['FAILED', 'PROCESSING', 'QUEUED'] as const)(
      'falls back to the newest completed audit of the lead when the given one is %s',
      async (status) => {
        const a = await add(studioA);
        await finish(a.audit!._id);
        const given = await Audit.create({
          leadId: a.lead._id,
          businessId: a.business._id,
          status,
        });
        // a newer unfinished audit is skipped, the older completed one is found
        expect(idOf(await findGenerationAudit(String(a.lead._id), String(given._id)))).toBe(
          String(a.audit!._id),
        );
      },
    );

    it('refuses a given audit of neither the lead nor its business, and falls back', async () => {
      const a = await add(studioA);
      await finish(a.audit!._id);
      const stranger = await Audit.create({
        leadId: new Types.ObjectId(),
        businessId: new Types.ObjectId(),
        status: 'COMPLETED',
      });
      expect(idOf(await findGenerationAudit(String(a.lead._id), String(stranger._id)))).toBe(
        String(a.audit!._id),
      );
    });

    it('falls back when the given audit does not exist, or the id is not an ObjectId, without an error', async () => {
      const a = await add(studioA);
      await finish(a.audit!._id);
      expect(
        idOf(await findGenerationAudit(String(a.lead._id), String(new Types.ObjectId()))),
      ).toBe(String(a.audit!._id));
      expect(idOf(await findGenerationAudit(String(a.lead._id), 'lead-or-garbage'))).toBe(
        String(a.audit!._id),
      );
    });

    it("gives a lead that took another studio's audit the completed audit of its business", async () => {
      const a = await add(studioA);
      await finish(a.audit!._id);
      const b = await add(studioB);
      await Audit.create({ leadId: b.lead._id, businessId: b.business._id, status: 'FAILED' });
      expect(idOf(await findGenerationAudit(String(b.lead._id)))).toBe(String(a.audit!._id));
    });

    it('works for a lead made before the split: no business, its own audits only', async () => {
      const legacy = await Lead.create({
        businessName: 'Old',
        originalUrl: 'https://old-generation.example',
        domain: 'old-generation.example',
        niche: 'dental',
      });
      await Audit.create({
        leadId: new Types.ObjectId(),
        businessId: new Types.ObjectId(),
        status: 'COMPLETED',
      });
      expect(await findGenerationAudit(String(legacy._id))).toBeNull();
      const own = await Audit.create({ leadId: legacy._id, status: 'COMPLETED' });
      expect(idOf(await findGenerationAudit(String(legacy._id)))).toBe(String(own._id));
    });

    it('returns null when there is no completed audit', async () => {
      const a = await add(studioA);
      expect(await findGenerationAudit(String(a.lead._id))).toBeNull();
      expect(await findGenerationAudit(String(a.lead._id), String(a.audit!._id))).toBeNull();
    });

    it('for a missing lead reads only the audits that name that id as their lead', async () => {
      const ghost = new Types.ObjectId();
      expect(await findGenerationAudit(String(ghost))).toBeNull();
      const own = await Audit.create({ leadId: ghost, status: 'COMPLETED' });
      expect(idOf(await findGenerationAudit(String(ghost)))).toBe(String(own._id));
    });

    it('findGenerationAuditForLead takes the lead as an object and the audit id as an ObjectId', async () => {
      const a = await add(studioA);
      await finish(a.audit!._id);
      const retry = await Audit.create({
        leadId: a.lead._id,
        businessId: a.business._id,
        status: 'FAILED',
      });
      expect(idOf(await findGenerationAuditForLead(a.lead, a.audit!._id))).toBe(
        String(a.audit!._id),
      );
      expect(idOf(await findGenerationAuditForLead(a.lead, retry._id))).toBe(String(a.audit!._id));
      expect(idOf(await findGenerationAuditForLead(a.lead))).toBe(String(a.audit!._id));
    });
  });
  describe('migrateBusinesses (REV-208)', () => {
    const legacyLead = (
      domain: string,
      createdAt: string,
      extra: Record<string, unknown> = {},
    ) => ({
      businessName: `Clinic ${domain}`,
      originalUrl: `https://${domain}`,
      domain,
      niche: 'dental',
      city: 'Gdansk',
      status: 'AUDITED',
      createdAt: new Date(createdAt),
      ...extra,
    });

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-business-migration-test' });
      await Promise.all([Business.init(), Lead.init(), Audit.init()]);
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await Promise.all([Business.deleteMany({}), Lead.deleteMany({}), Audit.deleteMany({})]);
    });

    const seedLegacy = async () => {
      // Written to the collection directly: leads made before the split have neither field
      const docs = [
        legacyLead('a.example', '2026-01-01'),
        legacyLead('a.example', '2026-02-01', { businessName: 'Second copy' }),
        legacyLead('b.example', '2026-03-01'),
      ];
      const inserted = await Lead.collection.insertMany(
        docs.map((d) => ({ ...d, updatedAt: d.createdAt })),
      );
      const ids = Object.values(inserted.insertedIds);
      await Audit.collection.insertMany([
        { leadId: ids[0], status: 'COMPLETED', createdAt: new Date(), updatedAt: new Date() },
        { leadId: ids[0], status: 'FAILED', createdAt: new Date(), updatedAt: new Date() },
        { leadId: ids[2], status: 'COMPLETED', createdAt: new Date(), updatedAt: new Date() },
      ]);
      return ids;
    };

    it('a dry run reports what it would do and writes nothing', async () => {
      await seedLegacy();
      const report = await migrateBusinesses({ apply: false });
      expect(report).toMatchObject({
        applied: false,
        leadsToLink: 3,
        businessesToCreate: 2,
        auditsToLink: 3,
      });
      expect(
        await Promise.all([
          Business.countDocuments(),
          Lead.countDocuments({ businessId: { $exists: true } }),
          Audit.countDocuments({ businessId: { $exists: true } }),
        ]),
      ).toEqual([0, 0, 0]);
    });

    it('applying gives leads that share a domain one business, from the oldest lead, and links the audits', async () => {
      const ids = await seedLegacy();
      const report = await migrateBusinesses({ apply: true });
      expect(report).toMatchObject({
        applied: true,
        leadsToLink: 3,
        businessesToCreate: 2,
        auditsToLink: 3,
      });
      const businesses = await Business.find().sort({ domain: 1 }).lean();
      expect(businesses.map((b) => b.domain)).toEqual(['a.example', 'b.example']);
      expect(businesses[0]).toMatchObject({
        businessName: 'Clinic a.example',
        originalUrl: 'https://a.example',
        niche: 'dental',
        city: 'Gdansk',
      });
      const leads = await Lead.find({ _id: { $in: ids } }).lean();
      const businessOf = (id: unknown) =>
        String(leads.find((l) => String(l._id) === String(id))!.businessId);
      expect(businessOf(ids[0])).toBe(String(businesses[0]!._id));
      expect(businessOf(ids[1])).toBe(String(businesses[0]!._id));
      expect(businessOf(ids[2])).toBe(String(businesses[1]!._id));
      expect(await Audit.countDocuments({ businessId: { $exists: false } })).toBe(0);
      expect(await Audit.countDocuments({ leadId: ids[0], businessId: businesses[0]!._id })).toBe(
        2,
      );
      // No tenant is assigned here: that is REV-210
      expect(await Lead.countDocuments({ tenantId: { $exists: true } })).toBe(0);
    });

    it('is idempotent: a second run changes nothing', async () => {
      await seedLegacy();
      await migrateBusinesses({ apply: true });
      const before = await Business.find().lean();
      const report = await migrateBusinesses({ apply: true });
      expect(report).toMatchObject({ leadsToLink: 0, businessesToCreate: 0, auditsToLink: 0 });
      expect(await Business.find().lean()).toEqual(before);
    });

    it('reuses a business that already exists for the domain and leaves already linked leads and audits alone', async () => {
      const existing = await Business.create({
        domain: 'a.example',
        originalUrl: 'https://a.example',
        businessName: 'Kept',
        niche: 'dental',
      });
      const linked = await Lead.create({
        ...legacyLead('a.example', '2026-01-01'),
        businessId: existing._id,
      });
      await Audit.create({ leadId: linked._id, businessId: existing._id, status: 'COMPLETED' });
      await Lead.collection.insertOne({
        ...legacyLead('a.example', '2026-04-01'),
        updatedAt: new Date(),
      });
      const report = await migrateBusinesses({ apply: true });
      expect(report).toMatchObject({ leadsToLink: 1, businessesToCreate: 0, auditsToLink: 0 });
      expect(await Business.countDocuments()).toBe(1);
      expect((await Business.findOne().lean())!.businessName).toBe('Kept');
    });

    it('checkBusinessLinks warns while a lead has no business, with the command to run, and is quiet after', async () => {
      await seedLegacy();
      const warnings = await checkBusinessLinks(mongoose.connection);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('3 lead(s)');
      expect(warnings[0]).toContain(MIGRATE_BUSINESSES_COMMAND);
      await migrateBusinesses({ apply: true });
      expect(await checkBusinessLinks(mongoose.connection)).toEqual([]);
    });

    it('links an audit that has no business although its lead is linked (an old API during a rolling deploy)', async () => {
      const business = await Business.create({
        domain: 'a.example',
        originalUrl: 'https://a.example',
        businessName: 'A',
        niche: 'dental',
      });
      const lead = await Lead.create({
        ...legacyLead('a.example', '2026-01-01'),
        businessId: business._id,
      });
      await Audit.collection.insertOne({
        leadId: lead._id,
        status: 'COMPLETED',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const warnings = await checkBusinessLinks(mongoose.connection);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('1 audit(s)');
      const report = await migrateBusinesses({ apply: true });
      expect(report).toMatchObject({ leadsToLink: 0, businessesToCreate: 0, auditsToLink: 1 });
      expect(String((await Audit.findOne({ leadId: lead._id }).lean())!.businessId)).toBe(
        String(business._id),
      );
      expect(await checkBusinessLinks(mongoose.connection)).toEqual([]);
    });

    it('does not fail when the API creates the business of a domain while the backfill does', async () => {
      await seedLegacy();
      const original = Business.findOneAndUpdate.bind(Business);
      let raced = false;
      vi.spyOn(Business, 'findOneAndUpdate').mockImplementation(((
        ...args: Parameters<typeof original>
      ) => {
        if (!raced) {
          raced = true;
          // Another process wins the unique domain between the lookup and the upsert
          return {
            lean: () =>
              Promise.reject(Object.assign(new Error('E11000 duplicate key'), { code: 11000 })),
          } as never;
        }
        return original(...args);
      }) as never);
      const report = await migrateBusinesses({ apply: true });
      vi.restoreAllMocks();
      expect(report.leadsToLink).toBe(3);
      expect(await Lead.countDocuments({ businessId: { $exists: false } })).toBe(0);
    });

    it('checkBusinessLinks is quiet on an empty database', async () => {
      expect(await checkBusinessLinks(mongoose.connection)).toEqual([]);
    });
  });
  describe('review fixes (REV-208)', () => {
    const studio = new Types.ObjectId();
    const derive = () => ({ set: {}, clearsEmailGuess: false });

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-review-fixes-test' });
      await Promise.all([
        Business.init(),
        Lead.init(),
        Audit.init(),
        Organization.init(),
        User.init(),
        Membership.init(),
      ]);
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await Promise.all([
        Business.deleteMany({}),
        Lead.deleteMany({}),
        Audit.deleteMany({}),
        Organization.deleteMany({}),
        User.deleteMany({}),
        Membership.deleteMany({}),
      ]);
    });

    it('audits are indexed by business, status and date: the lookups of a shared audit do not scan every completed audit', async () => {
      const indexes = await Audit.collection.indexes();
      expect(
        indexes.some(
          (i) =>
            JSON.stringify(i.key) === JSON.stringify({ businessId: 1, status: 1, createdAt: -1 }),
        ),
      ).toBe(true);
    });

    it('a studio with other leads still gets LEAD_ALREADY_EXISTS (not a raw duplicate-key error) when its adds of one new site race', async () => {
      // The studio already has leads of other sites: a fallback that picks "any lead of the studio" would pick one of those
      for (const domain of ['one.example', 'two.example', 'three.example']) {
        await addLeadToBusiness({
          tenantId: studio,
          deriveFromAudit: derive as never,
          lead: {
            businessName: domain,
            originalUrl: `https://${domain}`,
            domain,
            niche: 'dental',
            status: 'QUEUED',
          },
        });
      }
      const results = await Promise.allSettled(
        Array.from({ length: 12 }, () =>
          addLeadToBusiness({
            tenantId: studio,
            deriveFromAudit: derive as never,
            lead: {
              businessName: 'New',
              originalUrl: 'https://new.example',
              domain: 'new.example',
              niche: 'dental',
              status: 'QUEUED',
            },
          }),
        ),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const r of results.filter((r) => r.status === 'rejected')) {
        expect((r as PromiseRejectedResult).reason).toBeInstanceOf(LeadAlreadyExistsError);
      }
      expect(await Lead.countDocuments({ tenantId: studio, domain: 'new.example' })).toBe(1);
    });

    describe('seeding a database that was seeded before the split and then backfilled', () => {
      const ds = buildDemoDataset(new Date('2026-11-21T12:00:00.000Z'));

      /** The state the README describes: seeded long ago, no businesses, then `migrate:businesses --apply` ran */
      const preSplitThenBackfilled = async () => {
        await seedDemoDataset(ds, { reset: false });
        await Business.deleteMany({});
        await Lead.updateMany({}, { $unset: { businessId: 1, tenantId: 1 } });
        await Audit.updateMany({}, { $unset: { businessId: 1 } });
        await migrateBusinesses({ apply: true });
        expect(
          await Business.countDocuments({ _id: { $in: ds.businesses.map((b) => b._id) } }),
        ).toBe(0);
      };

      it('a plain run keeps the backfilled businesses, and a demo lead it has to insert points at them', async () => {
        await preSplitThenBackfilled();
        const gone = ds.leads[0]!;
        await Lead.deleteOne({ _id: gone._id });
        await Audit.deleteMany({ leadId: gone._id });
        const report = await seedDemoDataset(ds, { reset: false });
        expect(report.businesses).toEqual({ inserted: 0, kept: ds.businesses.length });
        expect(await Business.countDocuments()).toBe(ds.leads.length);
        const reinserted = await Lead.findById(gone._id).lean();
        const business = await Business.findOne({ domain: gone.domain }).lean();
        expect(String(reinserted!.businessId)).toBe(String(business!._id));
        expect(String((await Audit.findOne({ leadId: gone._id }).lean())!.businessId)).toBe(
          String(business!._id),
        );
      });

      it('a reset replaces the backfilled businesses of the demo domains with the seed ones, leaving none behind', async () => {
        await preSplitThenBackfilled();
        await seedDemoDataset(ds, { reset: true });
        const seedIds = new Set(ds.businesses.map((b) => String(b._id)));
        const businesses = await Business.find().lean();
        expect(businesses).toHaveLength(ds.leads.length);
        expect(businesses.every((b) => seedIds.has(String(b._id)))).toBe(true);
        const leads = await Lead.find().lean();
        expect(leads.every((l) => seedIds.has(String(l.businessId)))).toBe(true);
      });

      it('a reset leaves the business and the lead of a real studio alone', async () => {
        await preSplitThenBackfilled();
        const real = await Lead.create({
          businessName: 'Real',
          originalUrl: 'https://real.example',
          domain: 'real.example',
          niche: 'dental',
        });
        const realBusiness = await Business.create({
          domain: 'real.example',
          originalUrl: 'https://real.example',
          businessName: 'Real',
          niche: 'dental',
        });
        await Lead.updateOne({ _id: real._id }, { businessId: realBusiness._id });
        await seedDemoDataset(ds, { reset: true });
        expect(await Business.findById(realBusiness._id).lean()).not.toBeNull();
        expect(await Lead.findById(real._id).lean()).not.toBeNull();
      });
    });
  });
  describe('tenant indexes (REV-209)', () => {
    const SORT = { onePageBrochure: -1, createdAt: -1 } as const;
    const keyOf = (indexes: { key: Record<string, number> }[], key: Record<string, number>) =>
      indexes.some((i) => JSON.stringify(i.key) === JSON.stringify(key));

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-tenant-index-test' });
      await Promise.all([
        Lead.init(),
        MvpProject.init(),
        EmailCampaign.init(),
        AnalyticsEvent.init(),
      ]);
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await Lead.deleteMany({});
    });

    it("has the studio's list and status indexes on leads and a studio index on each child collection", async () => {
      const leads = await Lead.collection.indexes();
      expect(keyOf(leads, { tenantId: 1, onePageBrochure: -1, createdAt: -1 })).toBe(true);
      expect(keyOf(leads, { tenantId: 1, status: 1 })).toBe(true);
      for (const model of [MvpProject, EmailCampaign, AnalyticsEvent]) {
        expect(keyOf(await model.collection.indexes(), { tenantId: 1 }), model.modelName).toBe(
          true,
        );
      }
    });

    it("answers a studio's lead list and status filter from an index, with no in-memory sort", async () => {
      const studioA = new Types.ObjectId();
      const studioB = new Types.ObjectId();
      await Lead.insertMany(
        Array.from({ length: 60 }, (_, i) => ({
          businessName: `Lead ${i}`,
          originalUrl: `https://l${i}.example`,
          domain: `l${i}.example`,
          niche: 'dental',
          tenantId: i % 2 ? studioA : studioB,
          status: i % 3 ? 'QUEUED' : 'AUDITED',
          onePageBrochure: i % 5 === 0,
        })),
      );
      // Only the winning plan counts: the planner also lists the plans it rejected
      const plan = async (query: ReturnType<typeof Lead.find>) =>
        JSON.stringify(
          ((await query.explain('queryPlanner')) as { queryPlanner: { winningPlan: unknown } })
            .queryPlanner.winningPlan,
        );
      const list = await plan(Lead.find({ tenantId: studioA }).sort(SORT).limit(20));
      expect(list).toContain('tenantId_1_onePageBrochure_-1_createdAt_-1');
      expect(list).not.toContain('"stage":"SORT"');
      const filtered = await plan(Lead.find({ tenantId: studioA, status: 'QUEUED' }));
      expect(filtered).toContain('IXSCAN');
      expect(filtered).not.toContain('COLLSCAN');
    });
  });
  describe('migrateTenants and checkTenantLinks (REV-209)', () => {
    let older: Types.ObjectId;
    let newer: Types.ObjectId;

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-tenant-migration-test' });
      await Promise.all([
        Lead.init(),
        MvpProject.init(),
        EmailCampaign.init(),
        AnalyticsEvent.init(),
        Organization.init(),
      ]);
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await Promise.all([
        Lead.deleteMany({}),
        MvpProject.deleteMany({}),
        EmailCampaign.deleteMany({}),
        AnalyticsEvent.deleteMany({}),
        Organization.deleteMany({}),
      ]);
      // createdAt is immutable through Mongoose updates: the age is written through the collection
      older = new Types.ObjectId();
      newer = new Types.ObjectId();
      await Organization.collection.insertMany([
        {
          _id: newer,
          name: 'Newer Studio',
          createdAt: new Date('2026-06-01'),
          updatedAt: new Date('2026-06-01'),
        },
        {
          _id: older,
          name: 'Older Studio',
          createdAt: new Date('2026-01-01'),
          updatedAt: new Date('2026-01-01'),
        },
      ]);
    });

    const leadDoc = (domain: string, extra: Record<string, unknown> = {}) => ({
      businessName: `Clinic ${domain}`,
      originalUrl: `https://${domain}`,
      domain,
      niche: 'dental',
      status: 'AUDITED',
      createdAt: new Date(),
      updatedAt: new Date(),
      ...extra,
    });

    /** Records as they were before the tenants: none has a studio */
    const seedLegacy = async () => {
      const [a, b] = Object.values(
        (await Lead.collection.insertMany([leadDoc('a.example'), leadDoc('b.example')]))
          .insertedIds,
      );
      await MvpProject.collection.insertMany([
        { leadId: a, ...mvpFields(1) },
        { leadId: b, ...mvpFields(2) },
      ]);
      await EmailCampaign.collection.insertOne({ leadId: a, ...campaignFields(1) });
      await AnalyticsEvent.collection.insertMany([
        { leadId: a, eventType: 'open', timestamp: new Date() },
        { eventType: 'open', timestamp: new Date() },
      ]);
      return { a: a!, b: b! };
    };

    it('a dry run reports what it would do and writes nothing', async () => {
      await seedLegacy();
      const report = await migrateTenants({ apply: false });
      expect(report).toMatchObject({
        applied: false,
        conflicts: [],
        organizationId: String(older),
        leadsToAssign: 2,
        mvpsToAssign: 2,
        campaignsToAssign: 1,
        eventsToAssign: 1,
      });
      expect(
        await Promise.all(
          [Lead, MvpProject, EmailCampaign, AnalyticsEvent].map((m) =>
            m.countDocuments({ tenantId: { $exists: true } }),
          ),
        ),
      ).toEqual([0, 0, 0, 0]);
    });

    it('gives the leads to the oldest organization by default, and each child the studio of its lead', async () => {
      const { a, b } = await seedLegacy();
      await Lead.collection.updateOne({ _id: b }, { $set: { tenantId: newer } });
      const report = await migrateTenants({ apply: true });
      expect(report).toMatchObject({ applied: true, leadsToAssign: 1 });
      expect(String((await Lead.findById(a).lean())?.tenantId)).toBe(String(older));
      // b kept the studio it had; its MVP follows it, not the chosen organization
      expect(String((await Lead.findById(b).lean())?.tenantId)).toBe(String(newer));
      expect(String((await MvpProject.findOne({ leadId: a }).lean())?.tenantId)).toBe(
        String(older),
      );
      expect(String((await MvpProject.findOne({ leadId: b }).lean())?.tenantId)).toBe(
        String(newer),
      );
      expect(String((await EmailCampaign.findOne({ leadId: a }).lean())?.tenantId)).toBe(
        String(older),
      );
      expect(String((await AnalyticsEvent.findOne({ leadId: a }).lean())?.tenantId)).toBe(
        String(older),
      );
    });

    it('uses the organization it is given', async () => {
      const { a } = await seedLegacy();
      await migrateTenants({ apply: true, organizationId: String(newer) });
      expect(String((await Lead.findById(a).lean())?.tenantId)).toBe(String(newer));
    });

    it('leaves an event that names no lead in no studio, and gives an MVP whose lead is gone to the chosen organization', async () => {
      await seedLegacy();
      await MvpProject.collection.insertOne({ leadId: new Types.ObjectId(), ...mvpFields(3) });
      await migrateTenants({ apply: true });
      expect(
        await AnalyticsEvent.countDocuments({
          leadId: { $exists: false },
          tenantId: { $exists: true },
        }),
      ).toBe(0);
      expect(await MvpProject.countDocuments({ tenantId: { $exists: false } })).toBe(0);
    });

    it('is idempotent: a second run changes nothing', async () => {
      await seedLegacy();
      await migrateTenants({ apply: true });
      const before = await Promise.all(
        [Lead, MvpProject, EmailCampaign, AnalyticsEvent].map((m) => m.find().lean()),
      );
      const report = await migrateTenants({ apply: true });
      expect(report).toMatchObject({
        leadsToAssign: 0,
        mvpsToAssign: 0,
        campaignsToAssign: 0,
        eventsToAssign: 0,
      });
      expect(
        await Promise.all(
          [Lead, MvpProject, EmailCampaign, AnalyticsEvent].map((m) => m.find().lean()),
        ),
      ).toEqual(before);
    });

    it('reports two leads on one business as a conflict and refuses to apply, writing nothing (the unique { tenantId, businessId } index)', async () => {
      const business = new Types.ObjectId();
      const [x, y] = Object.values(
        (
          await Lead.collection.insertMany([
            leadDoc('dup.example', { businessId: business }),
            leadDoc('dup.example', { businessId: business }),
          ])
        ).insertedIds,
      );
      const report = await migrateTenants({ apply: false });
      expect(report.conflicts).toEqual([
        { businessId: String(business), leadIds: [String(x), String(y)] },
      ]);
      await expect(migrateTenants({ apply: true })).rejects.toBeInstanceOf(TenantMigrationError);
      expect(await Lead.countDocuments({ tenantId: { $exists: true } })).toBe(0);
    });

    it('also finds a conflict with a lead the target organization already has', async () => {
      const business = new Types.ObjectId();
      await Lead.collection.insertOne(
        leadDoc('own.example', { businessId: business, tenantId: older }),
      );
      await Lead.collection.insertOne(leadDoc('own.example', { businessId: business }));
      const report = await migrateTenants({ apply: false });
      expect(report.conflicts).toHaveLength(1);
      // Another organization as the target has no conflict
      expect(
        (await migrateTenants({ apply: false, organizationId: String(newer) })).conflicts,
      ).toEqual([]);
    });

    it('refuses an unknown organization, an invalid id, and a database with no organization, writing nothing', async () => {
      await seedLegacy();
      await expect(
        migrateTenants({ apply: true, organizationId: String(new Types.ObjectId()) }),
      ).rejects.toBeInstanceOf(TenantMigrationError);
      await expect(migrateTenants({ apply: true, organizationId: 'nope' })).rejects.toBeInstanceOf(
        TenantMigrationError,
      );
      expect(await Lead.countDocuments({ tenantId: { $exists: true } })).toBe(0);
      await Organization.deleteMany({});
      await expect(migrateTenants({ apply: true })).rejects.toThrow('No organization exists');
    });

    it('checkTenantLinks warns with the command while a record has no studio, and is quiet after the migration', async () => {
      expect(await checkTenantLinks(mongoose.connection)).toEqual([]);
      await seedLegacy();
      const [warning] = await checkTenantLinks(mongoose.connection);
      expect(warning).toContain('2 lead(s), 2 MVP(s), 1 campaign(s), 1 event(s)');
      expect(warning).toContain(MIGRATE_TENANTS_COMMAND);
      await migrateTenants({ apply: true });
      expect(await checkTenantLinks(mongoose.connection)).toEqual([]);
    });
  });
  describe('tenant filters the workers use (REV-210)', () => {
    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-worker-tenant-test' });
      await Lead.init();
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await Lead.deleteMany({});
    });

    const fields = {
      businessName: 'W',
      originalUrl: 'https://w.test',
      domain: 'w.test',
      niche: 'other',
    };

    it("a status update filtered by the job's studio, given as a string, leaves another studio's lead and a lead with no studio alone", async () => {
      const a = new Types.ObjectId();
      const b = new Types.ObjectId();
      const own = await Lead.create({ ...fields, tenantId: a, status: 'AUDITING' });
      const foreign = await Lead.create({
        ...fields,
        domain: 'x.test',
        tenantId: b,
        status: 'AUDITING',
      });
      const legacy = await Lead.create({ ...fields, domain: 'y.test', status: 'AUDITING' });
      for (const lead of [own, foreign, legacy]) {
        // The failure handlers pass the job's tenantId as the string it travels as
        await Lead.findOneAndUpdate(
          { _id: lead._id, status: 'AUDITING', tenantId: String(a) },
          { $set: { status: 'AUDIT_FAILED' } },
        );
      }
      expect((await Lead.findById(own._id).lean())?.status).toBe('AUDIT_FAILED');
      expect((await Lead.findById(foreign._id).lean())?.status).toBe('AUDITING');
      expect((await Lead.findById(legacy._id).lean())?.status).toBe('AUDITING');
    });

    it("the audit worker's foreign-lead probe { tenantId: { $ne } } finds another studio's lead and a lead with no studio, not its own", async () => {
      const a = new Types.ObjectId();
      const own = await Lead.create({ ...fields, tenantId: a });
      const foreign = await Lead.create({
        ...fields,
        domain: 'x.test',
        tenantId: new Types.ObjectId(),
      });
      const legacy = await Lead.create({ ...fields, domain: 'y.test' });
      const probe = (id: Types.ObjectId) => Lead.exists({ _id: id, tenantId: { $ne: a } });
      expect(await probe(own._id)).toBeNull();
      expect(await probe(foreign._id)).not.toBeNull();
      expect(await probe(legacy._id)).not.toBeNull();
    });
  });
  describe('contact registry (REV-224)', () => {
    const durations = { rightDays: 14, cooldownDays: 30 };
    const day = 24 * 60 * 60 * 1000;
    const t0 = at('2026-11-01T00:00:00Z');
    const expires = new Date(t0.getTime() + 14 * day);
    const cooldownEnd = new Date(expires.getTime() + 30 * day);

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-contact-registry-test' });
      await Promise.all([Business.init(), ContactRight.init(), SuppressedAddress.init()]);
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await Promise.all([
        Business.deleteMany({}),
        ContactRight.deleteMany({}),
        SuppressedAddress.deleteMany({}),
      ]);
    });

    const makeBusiness = (n = 1, extra: Record<string, unknown> = {}) =>
      Business.create({
        domain: `b${n}.test`,
        originalUrl: `https://b${n}.test`,
        businessName: `B${n}`,
        ...extra,
      });
    const grant = (
      businessId: Types.ObjectId,
      extra: Partial<Parameters<typeof grantContactRight>[0]> = {},
    ) =>
      grantContactRight({
        tenantId: new Types.ObjectId(),
        businessId,
        leadId: new Types.ObjectId(),
        source: 'ADD_LEAD',
        durations,
        now: t0,
        ...extra,
      });

    it('grants a free business and writes the hold', async () => {
      const business = await makeBusiness();
      const result = await grant(business._id);
      expect(result.granted).toBe(true);
      if (!result.granted) return;
      expect(result.right.expiresAt).toEqual(expires);
      expect(result.right.cooldownUntil).toEqual(cooldownEnd);
      const stored = await Business.findById(business._id).lean();
      expect(String(stored?.contactHold?.rightId)).toBe(String(result.right._id));
      expect(String(stored?.contactHold?.tenantId)).toBe(String(result.right.tenantId));
      expect(stored?.contactHold?.expiresAt).toEqual(expires);
      expect(await ContactRight.countDocuments()).toBe(1);
    });

    it('refuses another studio while held, with expiresAt, writing nothing', async () => {
      const business = await makeBusiness();
      await grant(business._id);
      const refused = await grant(business._id, { now: new Date(t0.getTime() + day) });
      expect(refused).toEqual({ granted: false, reason: 'held', expiresAt: expires });
      expect(await ContactRight.countDocuments()).toBe(1);
    });

    it('refuses the same studio while held', async () => {
      const business = await makeBusiness();
      const tenantId = new Types.ObjectId();
      await grant(business._id, { tenantId });
      const refused = await grant(business._id, { tenantId, now: new Date(t0.getTime() + day) });
      expect(refused).toMatchObject({ granted: false, reason: 'held' });
    });

    it('at expiresAt it is cooldown with availableAt, and at cooldownUntil a new grant succeeds', async () => {
      const business = await makeBusiness();
      const first = await grant(business._id);
      expect(first.granted).toBe(true);
      expect(await grant(business._id, { now: new Date(expires.getTime() - 1) })).toMatchObject({
        granted: false,
        reason: 'held',
      });
      expect(await grant(business._id, { now: expires })).toEqual({
        granted: false,
        reason: 'cooldown',
        availableAt: cooldownEnd,
      });
      expect(await grant(business._id, { now: new Date(cooldownEnd.getTime() - 1) })).toMatchObject(
        { granted: false, reason: 'cooldown' },
      );
      const next = await grant(business._id, { now: cooldownEnd });
      expect(next.granted).toBe(true);
      if (!next.granted) return;
      const stored = await Business.findById(business._id).lean();
      expect(String(stored?.contactHold?.rightId)).toBe(String(next.right._id));
      expect(await ContactRight.countDocuments()).toBe(2);
    });

    it('the cooldown blocks the former holder too', async () => {
      const business = await makeBusiness();
      const tenantId = new Types.ObjectId();
      await grant(business._id, { tenantId });
      expect(
        await grant(business._id, { tenantId, now: new Date(expires.getTime() + day) }),
      ).toMatchObject({ granted: false, reason: 'cooldown' });
    });

    it('refuses an opted-out business', async () => {
      const business = await makeBusiness(1, { optedOutAt: t0 });
      expect(await grant(business._id)).toEqual({ granted: false, reason: 'opted_out' });
      expect(await ContactRight.countDocuments()).toBe(0);
      expect((await Business.findById(business._id).lean())?.contactHold).toBeUndefined();
    });

    it('opted_out wins over held', async () => {
      const business = await makeBusiness();
      await grant(business._id);
      await Business.updateOne({ _id: business._id }, { $set: { optedOutAt: t0 } });
      expect(await grant(business._id, { now: new Date(t0.getTime() + day) })).toEqual({
        granted: false,
        reason: 'opted_out',
      });
    });

    it('refuses a lead whose contact email is suppressed under another business', async () => {
      const other = await makeBusiness(1);
      const business = await makeBusiness(2);
      await SuppressedAddress.create({ hash: hashAddress('Owner@Example.com') });
      expect(other.optedOutAt).toBeUndefined();
      const refused = await grant(business._id, { contactEmail: ' owner@example.COM ' });
      expect(refused).toEqual({ granted: false, reason: 'opted_out' });
      expect(await ContactRight.countDocuments()).toBe(0);
      expect((await Business.findById(business._id).lean())?.contactHold).toBeUndefined();
      expect((await grant(business._id, { contactEmail: 'someone@else.test' })).granted).toBe(true);
    });

    it('throws for a business that does not exist', async () => {
      await expect(grant(new Types.ObjectId())).rejects.toThrow('not found');
    });

    it('20 concurrent grants leave exactly one right', async () => {
      const business = await makeBusiness();
      const results = await Promise.allSettled(
        Array.from({ length: 20 }, () =>
          mongoose.connection.transaction((session) => grant(business._id, { session })),
        ),
      );
      expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
      const values = results.map(
        (r) => (r as PromiseFulfilledResult<Awaited<ReturnType<typeof grant>>>).value,
      );
      expect(values.filter((v) => v.granted)).toHaveLength(1);
      expect(values.filter((v) => !v.granted && v.reason === 'held')).toHaveLength(19);
      expect(await ContactRight.countDocuments({ businessId: business._id })).toBe(1);
      const stored = await Business.findById(business._id).lean();
      const right = await ContactRight.findOne({ businessId: business._id }).lean();
      expect(String(stored?.contactHold?.rightId)).toBe(String(right?._id));
    });

    it('20 concurrent grants without a session also leave exactly one right', async () => {
      const business = await makeBusiness();
      const results = await Promise.all(Array.from({ length: 20 }, () => grant(business._id)));
      expect(results.filter((r) => r.granted)).toHaveLength(1);
      expect(await ContactRight.countDocuments({ businessId: business._id })).toBe(1);
    });

    it('a grant in a transaction that aborts leaves no hold and no right', async () => {
      const business = await makeBusiness();
      await expect(
        mongoose.connection.transaction(async (session) => {
          expect((await grant(business._id, { session })).granted).toBe(true);
          throw new Error('enqueue failed');
        }),
      ).rejects.toThrow('enqueue failed');
      expect(await ContactRight.countDocuments()).toBe(0);
      expect((await Business.findById(business._id).lean())?.contactHold).toBeUndefined();
      expect((await grant(business._id)).granted).toBe(true);
    });

    it('findActiveContactRight finds the right by studio and business and by lead while active', async () => {
      const business = await makeBusiness();
      const tenantId = new Types.ObjectId();
      const leadId = new Types.ObjectId();
      const result = await grant(business._id, { tenantId, leadId });
      if (!result.granted) throw new Error('expected a grant');
      const during = new Date(t0.getTime() + day);
      expect(
        String((await findActiveContactRight({ tenantId, businessId: business._id }, during))?._id),
      ).toBe(String(result.right._id));
      expect(String((await findActiveContactRight({ leadId }, during))?._id)).toBe(
        String(result.right._id),
      );
      expect(
        await findActiveContactRight(
          { tenantId: new Types.ObjectId(), businessId: business._id },
          during,
        ),
      ).toBeNull();
      expect(await findActiveContactRight({ leadId }, new Date(t0.getTime() - 1))).toBeNull();
      expect(await findActiveContactRight({ leadId }, expires)).toBeNull();
      expect(
        await findActiveContactRight({ leadId }, new Date(expires.getTime() + day)),
      ).toBeNull();
    });

    it('findActiveContactRight returns null after endContactRight, and the cooldown starts at the end time', async () => {
      const business = await makeBusiness();
      const leadId = new Types.ObjectId();
      const result = await grant(business._id, { leadId });
      if (!result.granted) throw new Error('expected a grant');
      const end = new Date(t0.getTime() + 3 * day);
      await endContactRight(result.right._id, { at: end, reason: 'opted_out' });
      expect(await findActiveContactRight({ leadId }, new Date(end.getTime() - 1))).toBeNull();
      const stored = await ContactRight.findById(result.right._id).lean();
      expect(stored?.endedAt).toEqual(end);
      expect(stored?.endReason).toBe('opted_out');
      const hold = (await Business.findById(business._id).lean())?.contactHold;
      expect(hold?.expiresAt).toEqual(end);
      expect(hold?.cooldownUntil).toEqual(new Date(end.getTime() + 30 * day));
      expect(await grant(business._id, { now: end })).toMatchObject({
        granted: false,
        reason: 'cooldown',
      });
    });
  });
  describe('migrateContactRights and checkContactRights (REV-224)', () => {
    const durations = { rightDays: 14, cooldownDays: 30 };
    const day = 24 * 60 * 60 * 1000;
    const now = at('2026-11-10T00:00:00Z');

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-contact-migration-test' });
      await Promise.all([
        Business.init(),
        ContactRight.init(),
        SuppressedAddress.init(),
        Lead.init(),
      ]);
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await Promise.all([
        Business.deleteMany({}),
        ContactRight.deleteMany({}),
        SuppressedAddress.deleteMany({}),
        Lead.deleteMany({}),
      ]);
    });

    const studioA = new Types.ObjectId();
    const studioB = new Types.ObjectId();
    const business = (n: number) =>
      Business.create({
        domain: `m${n}.test`,
        originalUrl: `https://m${n}.test`,
        businessName: `M${n}`,
      });
    const lead = (
      b: { _id: Types.ObjectId },
      tenantId: Types.ObjectId | undefined,
      extra: Record<string, unknown> = {},
    ) =>
      Lead.create({
        businessName: 'L',
        originalUrl: 'https://l.test',
        domain: `l-${new Types.ObjectId().toString()}.test`,
        businessId: b._id,
        ...(tenantId ? { tenantId } : {}),
        ...extra,
      });

    async function seedWorld() {
      const shared = await business(1);
      const older = await lead(shared, studioA, { createdAt: at('2026-10-01T00:00:00Z') });
      const newer = await lead(shared, studioB, { createdAt: at('2026-10-05T00:00:00Z') });
      const solo = await business(2);
      const soloLead = await lead(solo, studioA, { createdAt: at('2026-10-02T00:00:00Z') });
      const gone = await business(3);
      const goneLead = await lead(gone, studioB, {
        status: 'UNSUBSCRIBED',
        contactEmail: 'Boss@Gone.test',
        createdAt: at('2026-10-03T00:00:00Z'),
      });
      // Mongoose stamps updatedAt on create; set it directly
      await Lead.collection.updateOne(
        { _id: goneLead._id },
        { $set: { updatedAt: at('2026-10-20T00:00:00Z') } },
      );
      const legacy = await business(4);
      await lead(legacy, undefined);
      return { shared, older, newer, solo, soloLead, gone, goneLead, legacy };
    }

    it('a dry run reports and writes nothing', async () => {
      await seedWorld();
      const report = await migrateContactRights({ apply: false, durations, now });
      expect(report).toMatchObject({
        applied: false,
        rightsToGrant: 2,
        businessesToOptOut: 1,
        addressesToSuppress: 1,
      });
      expect(await ContactRight.countDocuments()).toBe(0);
      expect(await SuppressedAddress.countDocuments()).toBe(0);
      expect(
        await Business.countDocuments({
          $or: [{ contactHold: { $exists: true } }, { optedOutAt: { $exists: true } }],
        }),
      ).toBe(0);
    });

    it('an apply grants the oldest studio lead of each business and lists the other studio lead as a conflict', async () => {
      const w = await seedWorld();
      const report = await migrateContactRights({ apply: true, durations, now });
      expect(report.applied).toBe(true);
      expect(report.conflicts).toEqual([
        {
          businessId: String(w.shared._id),
          keptLeadId: String(w.older._id),
          otherLeadIds: [String(w.newer._id)],
        },
      ]);
      const rights = await ContactRight.find().lean();
      expect(rights).toHaveLength(2);
      const sharedRight = rights.find((r) => String(r.businessId) === String(w.shared._id))!;
      expect(String(sharedRight.leadId)).toBe(String(w.older._id));
      expect(String(sharedRight.tenantId)).toBe(String(studioA));
      expect(sharedRight.source).toBe('MIGRATION');
      expect(sharedRight.grantedAt).toEqual(now);
      expect(sharedRight.expiresAt).toEqual(new Date(now.getTime() + 14 * day));
      expect(String(rights.find((r) => String(r.businessId) === String(w.solo._id))?.leadId)).toBe(
        String(w.soloLead._id),
      );
      expect((await Business.findById(w.shared._id).lean())?.contactHold?.rightId).toEqual(
        sharedRight._id,
      );
      // a lead without a studio is skipped
      expect((await Business.findById(w.legacy._id).lean())?.contactHold).toBeUndefined();
    });

    it('a business with an UNSUBSCRIBED lead gets optedOutAt and a suppressed hash, and no right', async () => {
      const w = await seedWorld();
      await migrateContactRights({ apply: true, durations, now });
      const stored = await Business.findById(w.gone._id).lean();
      expect(stored?.optedOutAt).toEqual(at('2026-10-20T00:00:00Z'));
      expect(stored?.contactHold).toBeUndefined();
      expect(await ContactRight.countDocuments({ businessId: w.gone._id })).toBe(0);
      const hashes = (await SuppressedAddress.find().lean()).map((a) => a.hash);
      expect(hashes).toEqual([hashAddress('boss@gone.test')]);
    });

    it('a second apply changes nothing', async () => {
      await seedWorld();
      await migrateContactRights({ apply: true, durations, now });
      const before = {
        rights: await ContactRight.find().sort({ _id: 1 }).lean(),
        businesses: await Business.find().sort({ _id: 1 }).lean(),
        hashes: await SuppressedAddress.find().sort({ _id: 1 }).lean(),
      };
      const later = new Date(now.getTime() + day);
      const report = await migrateContactRights({ apply: true, durations, now: later });
      expect(report).toMatchObject({
        rightsToGrant: 0,
        businessesToOptOut: 0,
        addressesToSuppress: 0,
        conflicts: [],
      });
      expect({
        rights: await ContactRight.find().sort({ _id: 1 }).lean(),
        businesses: await Business.find().sort({ _id: 1 }).lean(),
        hashes: await SuppressedAddress.find().sort({ _id: 1 }).lean(),
      }).toEqual(before);
    });

    it('does not touch a business a studio already holds through the normal path', async () => {
      const held = await business(5);
      const mine = await lead(held, studioA);
      await lead(held, studioB);
      const granted = await grantContactRight({
        tenantId: studioB,
        businessId: held._id,
        leadId: mine._id,
        source: 'ADD_LEAD',
        durations,
        now,
      });
      expect(granted.granted).toBe(true);
      const report = await migrateContactRights({ apply: true, durations, now });
      expect(report).toMatchObject({ rightsToGrant: 0, conflicts: [] });
      expect(await ContactRight.countDocuments()).toBe(1);
    });

    it('never gives the right to a closed lead: a newer live lead of another studio holds it, with no conflict', async () => {
      const x = await business(6);
      const studioC = new Types.ObjectId();
      await lead(x, studioA, { status: 'REJECTED', createdAt: at('2026-10-01T00:00:00Z') });
      const live = await lead(x, studioC, {
        status: 'NEEDS_APPROVAL',
        createdAt: at('2026-10-05T00:00:00Z'),
      });
      const report = await migrateContactRights({ apply: true, durations, now });
      expect(report.conflicts).toEqual([]);
      const right = await ContactRight.findOne({ businessId: x._id }).lean();
      expect(String(right?.leadId)).toBe(String(live._id));
      expect(String(right?.tenantId)).toBe(String(studioC));
    });

    it('a business whose only lead is closed gets no right, and checkContactRights does not warn about it', async () => {
      const x = await business(7);
      await lead(x, studioA, { status: 'AUDIT_FAILED' });
      expect(await checkContactRights(mongoose.connection)).toEqual([]);
      const report = await migrateContactRights({ apply: true, durations, now });
      expect(report).toMatchObject({ rightsToGrant: 0, conflicts: [] });
      expect(await ContactRight.countDocuments()).toBe(0);
      expect((await Business.findById(x._id).lean())?.contactHold).toBeUndefined();
    });

    it('checkContactRights warns with the command before the migration and returns [] after it', async () => {
      expect(await checkContactRights(mongoose.connection)).toEqual([]);
      await seedWorld();
      const [warning, ...rest] = await checkContactRights(mongoose.connection);
      expect(rest).toEqual([]);
      expect(warning).toContain(MIGRATE_CONTACT_RIGHTS_COMMAND);
      expect(warning).toContain('3 business(es)');
      await migrateContactRights({ apply: true, durations, now });
      expect(await checkContactRights(mongoose.connection)).toEqual([]);
    });
  });

  describe('recordBusinessOptOut (REV-227)', () => {
    const durations = { rightDays: 14, cooldownDays: 30 };
    const day = 24 * 60 * 60 * 1000;
    const t0 = at('2026-11-01T00:00:00Z');
    const optOutAt = at('2026-11-03T00:00:00Z');
    const statuses = [
      'QUEUED',
      'AUDITING',
      'AUDITED',
      'GENERATING',
      'NEEDS_APPROVAL',
      'SCHEDULED',
      'SENT',
      'OPENED',
      'CLICKED',
      'ENGAGED',
    ] as const;
    const studioA = new Types.ObjectId();
    const studioC = new Types.ObjectId();
    const studioD = new Types.ObjectId();

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-optout-test' });
      await Promise.all([
        Business.init(),
        Lead.init(),
        EmailCampaign.init(),
        ContactRight.init(),
        SuppressedAddress.init(),
      ]);
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await Promise.all([
        Business.deleteMany({}),
        Lead.deleteMany({}),
        EmailCampaign.deleteMany({}),
        ContactRight.deleteMany({}),
        SuppressedAddress.deleteMany({}),
      ]);
    });

    const makeBusiness = (n: number) =>
      Business.create({
        domain: `x${n}.test`,
        originalUrl: `https://x${n}.test`,
        businessName: `X${n}`,
      });
    const makeLead = (
      business: { _id: Types.ObjectId },
      tenantId: Types.ObjectId,
      status: string,
    ) =>
      Lead.create({
        businessName: 'X',
        originalUrl: 'https://x.test',
        domain: `x-${new Types.ObjectId().toString()}.test`,
        businessId: business._id,
        tenantId,
        status,
      });
    const makeCampaign = (
      lead: { _id: Types.ObjectId },
      tenantId: Types.ObjectId,
      status: string,
      n: number,
    ) => EmailCampaign.create({ ...campaignFields(n), leadId: lead._id, tenantId, status });

    it("an opt-out closes every studio's lead and open campaign of the business", async () => {
      const x = await makeBusiness(1);
      const other = await makeBusiness(2);
      const leadA = await makeLead(x, studioA, 'SENT');
      const leadC = await makeLead(x, studioC, 'SCHEDULED');
      const leadD = await makeLead(x, studioD, 'AUDITED');
      const leadOther = await makeLead(other, studioA, 'SCHEDULED');
      const campaignA = await makeCampaign(leadA, studioA, 'DELIVERED', 1);
      const campaignC = await makeCampaign(leadC, studioC, 'SCHEDULED', 2);
      const campaignOther = await makeCampaign(leadOther, studioA, 'SCHEDULED', 3);

      const result = await recordBusinessOptOut({
        businessId: x._id,
        recipientEmail: 'owner@example.com',
        unsubscribableStatuses: statuses,
        now: optOutAt,
      });

      expect(result).toMatchObject({
        newlyOptedOut: true,
        leadsUnsubscribed: 3,
        campaignsClosed: 1,
        addressSuppressed: true,
      });
      expect((await Business.findById(x._id).lean())?.optedOutAt).toEqual(optOutAt);
      for (const lead of [leadA, leadC, leadD]) {
        const stored = await Lead.findById(lead._id).lean();
        expect(stored?.status).toBe('UNSUBSCRIBED');
        expect(stored?.tags).toContain('unsubscribed');
      }
      const closed = await EmailCampaign.findById(campaignC._id).lean();
      expect(closed?.status).toBe('UNSUBSCRIBED');
      expect(closed?.unsubscribedAt).toEqual(optOutAt);
      expect((await EmailCampaign.findById(campaignA._id).lean())?.status).toBe('DELIVERED');
      // another business is untouched
      expect((await Lead.findById(leadOther._id).lean())?.status).toBe('SCHEDULED');
      expect((await EmailCampaign.findById(campaignOther._id).lean())?.status).toBe('SCHEDULED');
    });

    it('ends the active right and starts its cooldown at the opt-out', async () => {
      const x = await makeBusiness(1);
      const lead = await makeLead(x, studioA, 'SCHEDULED');
      const granted = await grantContactRight({
        tenantId: studioA,
        businessId: x._id,
        leadId: lead._id,
        source: 'ADD_LEAD',
        durations,
        now: t0,
      });
      expect(granted.granted).toBe(true);

      const result = await recordBusinessOptOut({
        businessId: x._id,
        recipientEmail: 'o@example.com',
        unsubscribableStatuses: statuses,
        now: optOutAt,
      });

      expect(result.rightEnded).toBe(true);
      const hold = (await Business.findById(x._id).lean())?.contactHold;
      expect(hold?.expiresAt).toEqual(optOutAt);
      expect(hold?.cooldownUntil).toEqual(new Date(optOutAt.getTime() + 30 * day));
      expect(await findActiveContactRight({ leadId: lead._id }, optOutAt)).toBeNull();
      // the opt-out outlasts the cooldown
      const later = new Date(optOutAt.getTime() + 60 * day);
      expect(
        await grantContactRight({
          tenantId: studioC,
          businessId: x._id,
          leadId: new Types.ObjectId(),
          source: 'ADD_LEAD',
          durations,
          now: later,
        }),
      ).toEqual({
        granted: false,
        reason: 'opted_out',
      });
    });

    it('stores only the hash of the address', async () => {
      const x = await makeBusiness(1);
      await recordBusinessOptOut({
        businessId: x._id,
        recipientEmail: 'Owner@Example.com ',
        unsubscribableStatuses: statuses,
        now: optOutAt,
      });
      const docs = await SuppressedAddress.find({}).lean();
      expect(docs).toHaveLength(1);
      expect(docs[0]?.hash).toBe(hashAddress('owner@example.com'));
      const serialized = JSON.stringify(docs).toLowerCase();
      expect(serialized).not.toContain('owner@example.com');
      expect(serialized).not.toContain('example.com');
    });

    it('a second call changes nothing', async () => {
      const x = await makeBusiness(1);
      const lead = await makeLead(x, studioC, 'SCHEDULED');
      await makeCampaign(lead, studioC, 'SCHEDULED', 1);
      const input = {
        businessId: x._id,
        recipientEmail: 'owner@example.com',
        unsubscribableStatuses: statuses,
      };
      await recordBusinessOptOut({ ...input, now: optOutAt });
      const again = await recordBusinessOptOut({
        ...input,
        now: new Date(optOutAt.getTime() + day),
      });
      expect(again).toEqual({
        newlyOptedOut: false,
        rightEnded: false,
        leadsUnsubscribed: 0,
        campaignsClosed: 0,
        addressSuppressed: false,
      });
      expect((await Business.findById(x._id).lean())?.optedOutAt).toEqual(optOutAt);
      expect(await SuppressedAddress.countDocuments()).toBe(1);
    });

    it('isAddressSuppressed normalizes the address, and is false without one', async () => {
      const x = await makeBusiness(1);
      await recordBusinessOptOut({
        businessId: x._id,
        recipientEmail: 'owner@example.com',
        unsubscribableStatuses: statuses,
        now: optOutAt,
      });
      expect(await isAddressSuppressed(' Owner@Example.COM ')).toBe(true);
      expect(await isAddressSuppressed('other@example.com')).toBe(false);
      expect(await isAddressSuppressed(undefined)).toBe(false);
      expect(await isAddressSuppressed('')).toBe(false);
      expect(await isBusinessOptedOut(x._id)).toBe(true);
      expect(await isBusinessOptedOut(undefined)).toBe(false);
      expect(await isBusinessOptedOut((await makeBusiness(2))._id)).toBe(false);
    });

    it('without a businessId only the address is suppressed', async () => {
      const x = await makeBusiness(1);
      const lead = await makeLead(x, studioA, 'SCHEDULED');
      const result = await recordBusinessOptOut({
        recipientEmail: 'legacy@example.com',
        unsubscribableStatuses: statuses,
        now: optOutAt,
      });
      expect(result).toEqual({
        newlyOptedOut: false,
        rightEnded: false,
        leadsUnsubscribed: 0,
        campaignsClosed: 0,
        addressSuppressed: true,
      });
      expect(await isAddressSuppressed('legacy@example.com')).toBe(true);
      expect((await Lead.findById(lead._id).lean())?.status).toBe('SCHEDULED');
      expect((await Business.findById(x._id).lean())?.optedOutAt).toBeUndefined();
    });
  });

  describe('lots and platform audits (REV-232)', () => {
    const durations = { rightDays: 14, cooldownDays: 30 };
    const day = 24 * 60 * 60 * 1000;
    const t0 = at('2026-11-01T00:00:00Z');
    const studioA = new Types.ObjectId();
    const price = {
      amountCents: 5000,
      currency: 'EUR',
      need: 0.6,
      band: 'B' as const,
      signals: [{ signal: 'siteEra', value: 4, need: 0.6, weight: 1 }],
    };
    const platform = (domain: string, city = 'Vilnius') =>
      createPlatformAudit({
        domain,
        originalUrl: `https://${domain}`,
        businessName: 'Lot Co',
        niche: 'dental',
        city,
      });
    const derive = (audit: { scores?: { total?: number } }) => ({
      set: { totalScore: audit.scores?.total },
      clearsEmailGuess: false,
    });
    const addAsStudio = (domain: string, tenantId: Types.ObjectId, now = t0) =>
      addLeadToBusiness({
        tenantId,
        lead: {
          businessName: 'Lot Co',
          originalUrl: `https://${domain}`,
          domain,
          niche: 'dental',
          status: 'QUEUED',
        },
        deriveFromAudit: derive as never,
        contactRight: { durations, source: 'ADD_LEAD', now },
        withdrawLots: { statuses: ['DRAFT', 'OPEN'], now },
      });
    const completedBusiness = async (domain: string) => {
      const { business, audit } = await platform(domain);
      await Audit.updateOne({ _id: audit._id }, { status: 'COMPLETED', 'scores.total': 60 });
      return { business, audit };
    };
    const lotFor = async (domain: string, status?: 'OPEN') => {
      const { business, audit } = await completedBusiness(domain);
      const lot = await createLot({ businessId: business._id, auditId: audit._id, price });
      if (status === 'OPEN') await transitionLot(lot._id, 'OPEN', { allowedFrom: ['DRAFT'] });
      return { business, audit, lot };
    };

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-lots-test' });
      await Promise.all([
        Business.init(),
        Lead.init(),
        Audit.init(),
        ContactRight.init(),
        SuppressedAddress.init(),
        Lot.init(),
      ]);
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await Promise.all([
        Business.deleteMany({}),
        Lead.deleteMany({}),
        Audit.deleteMany({}),
        ContactRight.deleteMany({}),
        SuppressedAddress.deleteMany({}),
        Lot.deleteMany({}),
      ]);
    });

    describe('createPlatformAudit', () => {
      it('creates a business and a QUEUED audit with no leadId', async () => {
        const r = await platform('new.example');
        expect(r.queued).toBe(true);
        expect(r.audit.status).toBe('QUEUED');
        expect(r.audit.leadId).toBeUndefined();
        expect(String(r.audit.businessId)).toBe(String(r.business._id));
        expect(r.business.city).toBe('Vilnius');
        expect(await Audit.countDocuments({ leadId: { $exists: true } })).toBe(0);
      });

      it('a second call returns the same audit and queues nothing', async () => {
        const first = await platform('twice.example');
        const second = await platform('twice.example');
        expect(second.queued).toBe(false);
        expect(String(second.audit._id)).toBe(String(first.audit._id));
        expect(await Audit.countDocuments()).toBe(1);
        expect(await Business.countDocuments()).toBe(1);
      });

      it('returns a COMPLETED audit with queued false', async () => {
        const first = await platform('done.example');
        await Audit.updateOne({ _id: first.audit._id }, { status: 'COMPLETED' });
        const again = await platform('done.example');
        expect(again.queued).toBe(false);
        expect(again.audit.status).toBe('COMPLETED');
        expect(await Audit.countDocuments()).toBe(1);
      });

      it('does not reuse a QUEUED audit of a studio lead, and keeps an existing city', async () => {
        const lead = await addLeadToBusiness({
          tenantId: studioA,
          lead: {
            businessName: 'Lot Co',
            originalUrl: 'https://own.example',
            domain: 'own.example',
            niche: 'dental',
            status: 'QUEUED',
            city: 'Kaunas',
          },
          deriveFromAudit: derive as never,
        });
        const r = await platform('own.example', 'Vilnius');
        expect(r.queued).toBe(true);
        expect(String(r.audit._id)).not.toBe(String(lead.audit!._id));
        expect((await Business.findById(lead.business._id).lean())?.city).toBe('Kaunas');
        expect(await Audit.countDocuments()).toBe(2);
      });

      it('a QUEUED or PROCESSING audit older than the stale limit is failed and a new one is queued', async () => {
        for (const status of ['QUEUED', 'PROCESSING'] as const) {
          const domain = `stale-${status.toLowerCase()}.example`;
          const first = await platform(domain);
          await Audit.updateOne({ _id: first.audit._id }, { status });
          const later = new Date(Date.now() + PLATFORM_AUDIT_STALE_MS + 60_000);
          const again = await createPlatformAudit({
            domain,
            originalUrl: `https://${domain}`,
            businessName: 'Lot Co',
            niche: 'dental',
            city: 'Vilnius',
            now: later,
          });
          expect(again.queued).toBe(true);
          expect(String(again.audit._id)).not.toBe(String(first.audit._id));
          expect(again.audit.status).toBe('QUEUED');
          const old = await Audit.findById(first.audit._id).lean();
          expect(old).toMatchObject({
            status: 'FAILED',
            errorMessage: 'The platform audit did not finish in time; a new one was queued',
          });
        }
      });

      it('a fresh running audit is still returned with queued false', async () => {
        const first = await platform('fresh.example');
        const soon = new Date(Date.now() + PLATFORM_AUDIT_STALE_MS - 60_000);
        const again = await createPlatformAudit({
          domain: 'fresh.example',
          originalUrl: 'https://fresh.example',
          businessName: 'Lot Co',
          niche: 'dental',
          city: 'Vilnius',
          now: soon,
        });
        expect(again.queued).toBe(false);
        expect(String(again.audit._id)).toBe(String(first.audit._id));
        expect((await Audit.findById(first.audit._id).lean())?.status).toBe('QUEUED');
      });

      it('sets the city on a business that has none', async () => {
        await Business.create({
          domain: 'nocity.example',
          originalUrl: 'https://nocity.example',
          businessName: 'N',
        });
        await platform('nocity.example', 'Riga');
        expect((await Business.findOne({ domain: 'nocity.example' }).lean())?.city).toBe('Riga');
      });
    });

    describe('createLot', () => {
      it('creates a DRAFT lot with the price, niche and city', async () => {
        const { lot, business, audit } = await lotFor('lot.example');
        expect(lot.status).toBe('DRAFT');
        expect(lot.priceCents).toBe(5000);
        expect(lot.band).toBe('B');
        expect(lot.city).toBe('Vilnius');
        expect(lot.niche).toBe('dental');
        expect(lot.live).toBe(true);
        expect(String(lot.businessId)).toBe(String(business._id));
        expect(String(lot.auditId)).toBe(String(audit._id));
      });

      it.each([
        ['opted out', { optedOutAt: t0 }],
        [
          'held',
          {
            contactHold: {
              rightId: new Types.ObjectId(),
              tenantId: studioA,
              expiresAt: new Date(t0.getTime() + day),
              cooldownUntil: new Date(t0.getTime() + 31 * day),
            },
          },
        ],
        [
          'in cooldown',
          {
            contactHold: {
              rightId: new Types.ObjectId(),
              tenantId: studioA,
              expiresAt: new Date(t0.getTime() - day),
              cooldownUntil: new Date(t0.getTime() + day),
            },
          },
        ],
      ])('refuses a business that is %s', async (_name, patch) => {
        const { business, audit } = await completedBusiness('refused.example');
        await Business.updateOne({ _id: business._id }, { $set: patch });
        const error = await createLot({
          businessId: business._id,
          auditId: audit._id,
          price,
          now: t0,
        }).catch((e) => e);
        expect(error).toBeInstanceOf(LotError);
        expect(error.code).toBe('LOT_NOT_ELIGIBLE');
        expect(await Lot.countDocuments()).toBe(0);
      });

      it('accepts a business whose cooldown passed', async () => {
        const { business, audit } = await completedBusiness('after.example');
        await Business.updateOne(
          { _id: business._id },
          {
            $set: {
              contactHold: {
                rightId: new Types.ObjectId(),
                tenantId: studioA,
                expiresAt: new Date(t0.getTime() - 40 * day),
                cooldownUntil: new Date(t0.getTime() - day),
              },
            },
          },
        );
        const lot = await createLot({
          businessId: business._id,
          auditId: audit._id,
          price,
          now: t0,
        });
        expect(lot.status).toBe('DRAFT');
      });

      it('refuses a business without a city and a missing business', async () => {
        const business = await Business.create({
          domain: 'nocity2.example',
          originalUrl: 'https://nocity2.example',
          businessName: 'N',
        });
        const e1 = await createLot({
          businessId: business._id,
          auditId: new Types.ObjectId(),
          price,
        }).catch((e) => e);
        expect(e1.code).toBe('LOT_NOT_ELIGIBLE');
        const e2 = await createLot({
          businessId: new Types.ObjectId(),
          auditId: new Types.ObjectId(),
          price,
        }).catch((e) => e);
        expect(e2.code).toBe('LOT_NOT_ELIGIBLE');
      });

      it('five concurrent creates for one business: one winner, the rest LOT_ALREADY_LIVE', async () => {
        const { business, audit } = await completedBusiness('race.example');
        const results = await Promise.allSettled(
          Array.from({ length: 5 }, () =>
            createLot({ businessId: business._id, auditId: audit._id, price }),
          ),
        );
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
        expect(rejected).toHaveLength(4);
        for (const r of rejected) expect((r.reason as LotError).code).toBe('LOT_ALREADY_LIVE');
        expect(await Lot.countDocuments({ businessId: business._id })).toBe(1);
      });

      it('createLot racing an add that claims the contact right never leaves a live lot on a held business', async () => {
        const holdsRight = async (businessId: Types.ObjectId) => {
          const b = await Business.findById(businessId).lean();
          return Boolean(b?.contactHold && b.contactHold.cooldownUntil.getTime() > Date.now());
        };
        for (let round = 0; round < 15; round++) {
          const domain = `race-claim-${round}.example`;
          const { business, audit } = await completedBusiness(domain);
          const now = new Date();
          await Promise.allSettled([
            createLot({ businessId: business._id, auditId: audit._id, price, now }),
            addLeadToBusiness({
              tenantId: studioA,
              lead: {
                businessName: 'Lot Co',
                originalUrl: `https://${domain}`,
                domain,
                niche: 'dental',
                status: 'QUEUED',
              },
              deriveFromAudit: derive as never,
              contactRight: { durations, source: 'ADD_LEAD', now },
              withdrawLots: { statuses: ['DRAFT', 'OPEN'], now },
            }),
          ]);
          expect(await holdsRight(business._id), `round ${round}: the add must win the hold`).toBe(
            true,
          );
          expect(
            await Lot.countDocuments({ businessId: business._id, live: true }),
            `round ${round}: live lot on a held business`,
          ).toBe(0);
        }
      });

      it('a WITHDRAWN lot does not block a new one', async () => {
        const { business, audit, lot } = await lotFor('again.example');
        await transitionLot(lot._id, 'WITHDRAWN', {
          allowedFrom: ['DRAFT', 'OPEN', 'RESERVED'],
          set: { withdrawReason: 'admin' },
        });
        const next = await createLot({ businessId: business._id, auditId: audit._id, price });
        expect(String(next._id)).not.toBe(String(lot._id));
        expect(await Lot.countDocuments({ businessId: business._id })).toBe(2);
      });
    });

    describe('an opt-out withdraws the lots of the business (REV-232)', () => {
      it('withdraws DRAFT, OPEN and RESERVED lots with reason opted_out and leaves another business alone', async () => {
        const a = await lotFor('optout-a.example');
        const b = await lotFor('optout-b.example', 'OPEN');
        const c = await lotFor('optout-c.example', 'OPEN');
        await Lot.updateOne({ _id: c.lot._id }, { status: 'RESERVED' });
        const other = await lotFor('optout-other.example', 'OPEN');
        const now = at('2026-12-03T00:00:00Z');
        for (const x of [a, b, c]) {
          await recordBusinessOptOut({
            businessId: x.business._id,
            unsubscribableStatuses: ['QUEUED'],
            withdrawLotStatuses: ['DRAFT', 'OPEN', 'RESERVED'],
            now,
          });
          const lot = await Lot.findById(x.lot._id).lean();
          expect(lot).toMatchObject({
            status: 'WITHDRAWN',
            withdrawReason: 'opted_out',
            withdrawnAt: now,
          });
          expect(lot?.live).toBeUndefined();
        }
        const untouched = await Lot.findById(other.lot._id).lean();
        expect(untouched?.status).toBe('OPEN');
        expect(untouched?.live).toBe(true);
      });

      it('without withdrawLotStatuses the lots stay (existing callers)', async () => {
        const a = await lotFor('optout-keep.example', 'OPEN');
        await recordBusinessOptOut({
          businessId: a.business._id,
          unsubscribableStatuses: ['QUEUED'],
        });
        expect((await Lot.findById(a.lot._id).lean())?.status).toBe('OPEN');
      });
    });

    describe('transitionLot', () => {
      it('DRAFT to OPEN sets releaseAt', async () => {
        const { lot } = await lotFor('open.example');
        const releaseAt = at('2026-12-01T10:00:00Z');
        const opened = await transitionLot(lot._id, 'OPEN', {
          allowedFrom: ['DRAFT'],
          set: { releaseAt },
        });
        expect(opened?.status).toBe('OPEN');
        expect(opened?.releaseAt).toEqual(releaseAt);
        expect(opened?.live).toBe(true);
      });

      it('OPEN to WITHDRAWN unsets live and records the reason', async () => {
        const { lot } = await lotFor('wd.example', 'OPEN');
        const now = at('2026-12-02T00:00:00Z');
        const out = await transitionLot(lot._id, 'WITHDRAWN', {
          allowedFrom: ['DRAFT', 'OPEN', 'RESERVED'],
          set: { withdrawReason: 'admin' },
          now,
        });
        expect(out?.status).toBe('WITHDRAWN');
        expect(out?.live).toBeUndefined();
        expect(out?.withdrawReason).toBe('admin');
        expect(out?.withdrawnAt).toEqual(now);
      });

      it('a wrong allowedFrom returns null and writes nothing', async () => {
        const { lot } = await lotFor('wrong.example', 'OPEN');
        expect(await transitionLot(lot._id, 'OPEN', { allowedFrom: ['DRAFT'] })).toBeNull();
        expect(
          await transitionLot(new Types.ObjectId(), 'OPEN', { allowedFrom: ['DRAFT'] }),
        ).toBeNull();
        const fresh = await Lot.findById(lot._id).lean();
        expect(fresh?.status).toBe('OPEN');
        expect(fresh?.live).toBe(true);
      });
    });

    describe('addLeadToBusiness withdraws a lot of the business', () => {
      it('an OPEN lot is withdrawn, the lead reuses the platform audit and no audit is added', async () => {
        const { lot, audit } = await lotFor('claim.example', 'OPEN');
        const result = await addAsStudio('claim.example', studioA);
        expect(result.withdrawnLots).toBe(1);
        expect(result.reused).toBe(true);
        expect(result.audit).toBeUndefined();
        expect(String(result.sourceAudit?._id)).toBe(String(audit._id));
        expect(result.lead.status).toBe('AUDITED');
        expect(await Audit.countDocuments()).toBe(1);
        const after = await Lot.findById(lot._id).lean();
        expect(after?.status).toBe('WITHDRAWN');
        expect(after?.withdrawReason).toBe('claimed_by_studio');
        expect(after?.live).toBeUndefined();
        expect(after?.withdrawnAt).toEqual(t0);
      });

      it('an OPEN lot not yet released: the lead gets its own QUEUED audit, never the platform audit, and the lot is withdrawn (REV-237)', async () => {
        const { lot, audit } = await lotFor('prerelease.example', 'OPEN');
        await Lot.updateOne({ _id: lot._id }, { releaseAt: new Date(t0.getTime() + 3600_000) });
        const result = await addAsStudio('prerelease.example', studioA);
        expect(result.reused).toBe(false);
        expect(result.sourceAudit).toBeUndefined();
        expect(result.lead.status).toBe('QUEUED');
        expect(result.audit).toBeDefined();
        expect(String(result.audit!._id)).not.toBe(String(audit._id));
        expect(await Audit.countDocuments()).toBe(2);
        expect(result.withdrawnLots).toBe(1);
        expect((await Lot.findById(lot._id).lean())?.status).toBe('WITHDRAWN');
      });

      it('an OPEN lot whose release time has come: the platform audit is reused as before (REV-237)', async () => {
        const { lot, audit } = await lotFor('released.example', 'OPEN');
        await Lot.updateOne({ _id: lot._id }, { releaseAt: new Date(t0.getTime() - 1000) });
        const result = await addAsStudio('released.example', studioA);
        expect(result.reused).toBe(true);
        expect(String(result.sourceAudit?._id)).toBe(String(audit._id));
        expect(result.lead.status).toBe('AUDITED');
        expect(await Audit.countDocuments()).toBe(1);
        expect(result.withdrawnLots).toBe(1);
      });

      it('a DRAFT lot: the lead gets its own audit (REV-237)', async () => {
        const { lot } = await lotFor('draftaudit.example');
        const result = await addAsStudio('draftaudit.example', studioA);
        expect(result.reused).toBe(false);
        expect(result.lead.status).toBe('QUEUED');
        expect(await Audit.countDocuments()).toBe(2);
        expect((await Lot.findById(lot._id).lean())?.status).toBe('WITHDRAWN');
      });

      it('a DRAFT lot is withdrawn too', async () => {
        const { lot } = await lotFor('draft.example');
        const result = await addAsStudio('draft.example', studioA);
        expect(result.withdrawnLots).toBe(1);
        expect((await Lot.findById(lot._id).lean())?.status).toBe('WITHDRAWN');
      });

      it('a RESERVED lot is not touched: the add is held until its reservation ends (REV-234)', async () => {
        const { lot } = await lotFor('reserved.example', 'OPEN');
        const endsAt = at('2026-11-01T00:10:00Z');
        await Lot.updateOne(
          { _id: lot._id },
          {
            status: 'RESERVED',
            reservation: { id: new Types.ObjectId(), tenantId: studioA, expiresAt: endsAt },
          },
        );
        const error = await addAsStudio('reserved.example', studioA).catch((e) => e);
        expect(error).toBeInstanceOf(ContactRightRefusedError);
        expect(error).toMatchObject({ reason: 'held', until: endsAt });
        expect((await Lot.findById(lot._id).lean())?.status).toBe('RESERVED');
      });

      it('a refused right leaves the lot OPEN', async () => {
        const { business, lot } = await lotFor('refused2.example', 'OPEN');
        await Business.updateOne({ _id: business._id }, { $set: { optedOutAt: t0 } });
        const error = await addAsStudio('refused2.example', studioA).catch((e) => e);
        expect(error).toBeInstanceOf(ContactRightRefusedError);
        const after = await Lot.findById(lot._id).lean();
        expect(after?.status).toBe('OPEN');
        expect(after?.live).toBe(true);
        expect(await Lead.countDocuments()).toBe(0);
      });

      it('without withdrawLots the lot stays, and a business without a lot reports 0', async () => {
        const { lot } = await lotFor('keep.example', 'OPEN');
        const result = await addLeadToBusiness({
          tenantId: studioA,
          lead: {
            businessName: 'Lot Co',
            originalUrl: 'https://keep.example',
            domain: 'keep.example',
            niche: 'dental',
            status: 'QUEUED',
          },
          deriveFromAudit: derive as never,
          contactRight: { durations, source: 'ADD_LEAD', now: t0 },
        });
        expect(result.withdrawnLots).toBe(0);
        expect((await Lot.findById(lot._id).lean())?.status).toBe('OPEN');
        const plain = await addAsStudio('nolot.example', studioA);
        expect(plain.withdrawnLots).toBe(0);
      });

      it('an add on the own-audit branch (no completed audit) also withdraws', async () => {
        const { business } = await platform('own2.example');
        // a lot needs a completed audit: make one from another business, then point the lot at this business
        const other = await completedBusiness('other2.example');
        await Lot.create({
          businessId: business._id,
          auditId: other.audit._id,
          niche: 'dental',
          city: 'Vilnius',
          priceCents: 1500,
          currency: 'EUR',
          band: 'D',
          need: 0.1,
          status: 'OPEN',
          live: true,
        });
        const result = await addAsStudio('own2.example', studioA);
        expect(result.reused).toBe(false);
        expect(result.withdrawnLots).toBe(1);
      });
    });
  });
  describe('masked lot listings (REV-233)', () => {
    const now = new Date('2026-11-28T12:00:00.000Z');
    const past = new Date(now.getTime() - 60_000);
    let seq = 0;
    const mk = (over: Record<string, unknown> = {}) =>
      Lot.create({
        businessId: new Types.ObjectId(),
        auditId: new Types.ObjectId(),
        niche: 'dental',
        city: 'Vilnius',
        priceCents: 1000 + seq++,
        currency: 'EUR',
        band: 'B',
        need: 0.6,
        priceSignals: [{ signal: 'siteEra', value: 4, need: 0.6, weight: 1 }],
        status: 'OPEN',
        live: true,
        releaseAt: past,
        ...over,
      });
    const many = async (n: number, over: Record<string, unknown> = {}) => {
      for (let i = 0; i < n; i++) await mk(over);
    };
    const list = (over: Record<string, unknown> = {}) =>
      listMaskedLots({ page: 1, limit: 20, minGroup: 3, now, ...over });

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-masked-lots-test' });
      await Lot.init();
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await Lot.deleteMany({});
    });

    it("returns the audit's complexity class, and none for an audit without one (REV-124)", async () => {
      const complex = new Types.ObjectId();
      const plain = new Types.ObjectId();
      await Audit.collection.insertMany([
        { _id: complex, siteComplexity: { class: 'COMPLEX', reasons: ['internal_pages:32'] } },
        { _id: plain },
      ]);
      await mk({ auditId: complex });
      await mk({ auditId: plain });
      await mk({ auditId: new Types.ObjectId() });
      const { items } = await list({ minGroup: 1 });
      expect(items.filter((i) => i.complexityClass === 'COMPLEX')).toHaveLength(1);
      expect(items.filter((i) => i.complexityClass === undefined)).toHaveLength(2);
      await Audit.collection.deleteMany({});
    });

    it('lists a group of exactly k and withholds k-1', async () => {
      await many(3);
      await many(2, { niche: 'auto', city: 'Kaunas', band: 'A' });
      const result = await list();
      expect(result.total).toBe(3);
      expect(result.items).toHaveLength(3);
      expect(result.items.every((i) => i.niche === 'dental')).toBe(true);
    });

    it('two spellings of one city form one group: 2 + 2 lots with k = 3 are all listed (REV-237)', async () => {
      await many(2, { city: 'Vilnius' });
      await many(2, { city: 'vilnius' });
      const result = await list();
      expect(result.total).toBe(4);
      expect(result.items).toHaveLength(4);
      // a different city is still its own group
      await many(2, { city: 'Kaunas' });
      expect((await list()).total).toBe(4);
    });

    it('a band filter selecting a group of 3 returns 3 with total 3', async () => {
      await many(3, { band: 'B' });
      await many(5, { band: 'C' });
      const result = await list({ band: 'B' });
      expect(result.total).toBe(3);
      expect(result.items).toHaveLength(3);
    });

    it('a lot released exactly now is listed, one ms later is not, and a future lot does not count toward k', async () => {
      await many(2);
      await mk({ releaseAt: now });
      expect((await list()).total).toBe(3);
      await Lot.deleteMany({});
      await many(2);
      await mk({ releaseAt: new Date(now.getTime() + 1) });
      expect((await list()).total).toBe(0);
    });

    it('never lists DRAFT, RESERVED, SOLD or WITHDRAWN lots, and they do not count toward k', async () => {
      await many(2);
      for (const status of ['DRAFT', 'RESERVED', 'SOLD', 'WITHDRAWN']) {
        await mk({ status, live: status === 'SOLD' || status === 'WITHDRAWN' ? undefined : true });
      }
      expect((await list()).total).toBe(0);
      await many(1);
      expect((await list()).total).toBe(3);
    });

    it('filters by niche, city (case-insensitive, escaped) and band', async () => {
      await many(3, { niche: 'dental', city: 'Vilnius' });
      await many(3, { niche: 'auto', city: 'Kaunas', band: 'A' });
      await many(3, { niche: 'auto', city: 'a.b', band: 'C' });
      await many(3, { niche: 'auto', city: 'axb', band: 'C' });
      expect((await list({ niche: 'auto' })).total).toBe(9);
      expect((await list({ city: 'vilnius' })).total).toBe(3);
      expect((await list({ city: 'a.b' })).total).toBe(3);
      expect((await list({ band: 'A' })).items[0]?.city).toBe('Kaunas');
      expect((await list({ city: 'Vil' })).total).toBe(0);
    });

    it('pages in a stable order, newest release first', async () => {
      for (let i = 0; i < 5; i++) await mk({ releaseAt: new Date(past.getTime() - i * 1000) });
      const p1 = await list({ limit: 2, page: 1 });
      const p2 = await list({ limit: 2, page: 2 });
      const p3 = await list({ limit: 2, page: 3 });
      expect(p1.total).toBe(5);
      expect([p1.items.length, p2.items.length, p3.items.length]).toEqual([2, 2, 1]);
      const all = [...p1.items, ...p2.items, ...p3.items];
      expect(new Set(all.map((i) => i.id)).size).toBe(5);
      const times = all.map((i) => i.releaseAt.getTime());
      expect(times).toEqual([...times].sort((a, b) => b - a));
    });

    it('projects exactly the allow-listed keys, signals carry only signal and need', async () => {
      await many(3);
      const { items } = await list();
      expect(Object.keys(items[0]!).sort()).toEqual([
        'band',
        'city',
        'currency',
        'id',
        'niche',
        'origin',
        'priceCents',
        'releaseAt',
        'signals',
        'verifiedOwnerRequest',
      ]);
      expect(items[0]!.signals).toEqual([{ signal: 'siteEra', need: 0.6 }]);
      expect(typeof items[0]!.id).toBe('string');
    });

    describe('inbound lots (REV-257)', () => {
      const inboundLot = (over: Record<string, unknown> = {}) =>
        mk({ origin: 'INBOUND', ownerRequestId: new Types.ObjectId(), priceCents: 14900, ...over });

      it('an inbound lot is listed alone in its group (below k)', async () => {
        await inboundLot();
        const result = await list();
        expect(result.total).toBe(1);
        expect(result.items[0]).toMatchObject({ priceCents: 14900 });
      });

      it('an inbound lot does not count toward k: two platform lots plus one inbound lot in a group with k = 3 lists only the inbound one', async () => {
        await many(2);
        await inboundLot();
        const result = await list();
        expect(result.total).toBe(1);
        expect(result.items[0]).toMatchObject({ verifiedOwnerRequest: true });
      });

      it('three platform lots plus one inbound lot list all four', async () => {
        await many(3);
        await inboundLot();
        const result = await list();
        expect(result.total).toBe(4);
        expect(result.items.filter((i) => i.verifiedOwnerRequest)).toHaveLength(1);
      });

      it('a lot without origin (made before REV-257) counts as PLATFORM', async () => {
        const old = (n: number) =>
          Lot.collection.insertOne({
            businessId: new Types.ObjectId(),
            auditId: new Types.ObjectId(),
            niche: 'dental',
            city: 'Vilnius',
            priceCents: 2000 + n,
            currency: 'EUR',
            band: 'B',
            need: 0.6,
            priceSignals: [{ signal: 'siteEra', value: 4, need: 0.6, weight: 1 }],
            status: 'OPEN',
            live: true,
            releaseAt: past,
          });
        await old(1);
        await old(2);
        await old(3);
        const result = await list();
        expect(result.total).toBe(3);
        expect(result.items.every((i) => i.verifiedOwnerRequest === false)).toBe(true);
      });

      it('each row carries verifiedOwnerRequest', async () => {
        await many(3);
        const result = await list();
        expect(result.items.every((i) => i.verifiedOwnerRequest === false)).toBe(true);
        expect(Object.keys(result.items[0]!).sort()).toEqual([
          'band',
          'city',
          'currency',
          'id',
          'niche',
          'origin',
          'priceCents',
          'releaseAt',
          'signals',
          'verifiedOwnerRequest',
        ]);
      });

      it('an unreleased inbound lot is not listed', async () => {
        await inboundLot({ releaseAt: new Date(now.getTime() + 60_000) });
        expect((await list()).total).toBe(0);
      });
    });
  });

  describe('platform scans (REV-237)', () => {
    const day = 24 * 60 * 60 * 1000;
    const t0 = at('2026-12-01T10:00:00Z');
    const ask = (over: Record<string, unknown> = {}) =>
      requestScan({
        niche: 'dental',
        city: 'Vilnius',
        cityKey: 'vilnius',
        trigger: 'demand',
        demandStudios: 3,
        now: t0,
        repeatDays: 7,
        ...over,
      } as never);

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-scans-test' });
      await PlatformScan.init();
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await PlatformScan.deleteMany({});
    });

    it('creates a QUEUED scan with zero counts', async () => {
      const scan = await ask();
      expect(scan).toMatchObject({
        niche: 'dental',
        city: 'Vilnius',
        cityKey: 'vilnius',
        trigger: 'demand',
        status: 'QUEUED',
        demandStudios: 3,
      });
      expect(scan.counts).toMatchObject({ found: 0, eligible: 0, audited: 0, skipped: 0, lots: 0 });
    });

    it('lets one of five concurrent requests for an area win, the others get SCAN_ALREADY_ACTIVE', async () => {
      const results = await Promise.allSettled(Array.from({ length: 5 }, () => ask()));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const r of results.filter((r) => r.status === 'rejected')) {
        expect((r as PromiseRejectedResult).reason).toMatchObject({ code: 'SCAN_ALREADY_ACTIVE' });
      }
      expect(await PlatformScan.countDocuments({})).toBe(1);
    });

    it('lets two different niches or cities scan at once', async () => {
      await ask();
      await expect(ask({ niche: 'auto' })).resolves.toBeDefined();
      await expect(ask({ city: 'Kaunas', cityKey: 'kaunas' })).resolves.toBeDefined();
    });

    it('refuses an area that scanned within the repeat window, with the time it is free again', async () => {
      const first = await ask();
      await startScan(first._id);
      await finishScan(first._id, {}, t0);
      const error = await ask({ now: new Date(t0.getTime() + 2 * day) }).catch((e) => e);
      expect(error).toBeInstanceOf(ScanError);
      expect(error).toMatchObject({ code: 'SCAN_TOO_RECENT' });
      expect(error.details.availableAt.toISOString()).toBe(
        new Date(t0.getTime() + 7 * day).toISOString(),
      );
      await expect(ask({ now: new Date(t0.getTime() + 7 * day + 1000) })).resolves.toBeDefined();
    });

    it('does not count a failed scan as a recent one', async () => {
      const first = await ask();
      await failScan(first._id, 'Could not queue the scan', t0);
      await expect(ask({ now: new Date(t0.getTime() + 1000) })).resolves.toBeDefined();
    });

    it('backs a demand scan off after a scan that failed for its own reasons, with the time it is free again (REV-237)', async () => {
      const first = await ask();
      await failScan(first._id, 'Location not found: Nowhere', t0);
      const soon = new Date(t0.getTime() + 3600_000);
      const error = await ask({ now: soon, failedBackoffHours: 24 }).catch((e) => e);
      expect(error).toMatchObject({ code: 'SCAN_TOO_RECENT' });
      expect(error.details.availableAt.toISOString()).toBe(
        new Date(t0.getTime() + 24 * 3600_000).toISOString(),
      );
      await expect(
        ask({ now: new Date(t0.getTime() + 24 * 3600_000 + 1000), failedBackoffHours: 24 }),
      ).resolves.toBeDefined();
    });

    it('does not back off after a failure to queue the job, and an admin skips the backoff (REV-237)', async () => {
      const queued = await ask();
      await failScan(queued._id, SCAN_QUEUE_ERROR, t0);
      const again = await ask({ now: new Date(t0.getTime() + 1000), failedBackoffHours: 24 });
      await failScan(again._id, 'Location not found', new Date(t0.getTime() + 2000));
      await expect(
        ask({ now: new Date(t0.getTime() + 3000), failedBackoffHours: 24 }),
      ).rejects.toMatchObject({ code: 'SCAN_TOO_RECENT' });
      await expect(
        ask({
          now: new Date(t0.getTime() + 3000),
          failedBackoffHours: 24,
          trigger: 'admin',
          requestedBy: new Types.ObjectId(),
        }),
      ).resolves.toBeDefined();
    });

    it('fails a scan that stopped moving before it blocks the area, and keeps a fresh active scan (REV-237)', async () => {
      const stuck = await ask();
      await startScan(stuck._id, { now: t0 });
      const later = new Date(t0.getTime() + 61 * 60_000);
      await PlatformScan.collection.updateOne({ _id: stuck._id }, { $set: { updatedAt: t0 } });
      // 59 minutes later it is still fresh
      await expect(
        ask({ now: new Date(t0.getTime() + 59 * 60_000), staleMinutes: 60 }),
      ).rejects.toMatchObject({ code: 'SCAN_ALREADY_ACTIVE' });
      const fresh = await ask({
        now: later,
        staleMinutes: 60,
        trigger: 'admin',
        requestedBy: new Types.ObjectId(),
      });
      expect(fresh.status).toBe('QUEUED');
      const old = await PlatformScan.findById(stuck._id).lean();
      expect(old).toMatchObject({ status: 'FAILED', error: 'The scan stopped before it finished' });
      expect(old?.finishedAt).toEqual(later);
    });

    it('a stale QUEUED scan is failed too, and a stale scan of another area is left alone (REV-237)', async () => {
      const queued = await ask();
      const other = await ask({ niche: 'auto' });
      const later = new Date(t0.getTime() + 2 * 3600_000);
      await PlatformScan.collection.updateMany({}, { $set: { updatedAt: t0 } });
      await expect(
        ask({ now: later, staleMinutes: 60, trigger: 'admin', requestedBy: new Types.ObjectId() }),
      ).resolves.toBeDefined();
      expect((await PlatformScan.findById(queued._id).lean())?.status).toBe('FAILED');
      expect((await PlatformScan.findById(other._id).lean())?.status).toBe('QUEUED');
    });

    it('lets an admin scan an area inside the window but not one that is active', async () => {
      const first = await ask();
      await expect(
        ask({ trigger: 'admin', requestedBy: new Types.ObjectId() }),
      ).rejects.toMatchObject({ code: 'SCAN_ALREADY_ACTIVE' });
      await startScan(first._id);
      await finishScan(first._id, {}, t0);
      const admin = await ask({
        trigger: 'admin',
        requestedBy: new Types.ObjectId(),
        now: new Date(t0.getTime() + day),
      });
      expect(admin.trigger).toBe('admin');
      expect(admin.requestedBy).toBeDefined();
    });

    it('shares an area between spellings of the city that have one key', async () => {
      await ask({ city: 'Vilnius', cityKey: 'vilnius' });
      await expect(ask({ city: '  VILNIUS ', cityKey: 'vilnius' })).rejects.toMatchObject({
        code: 'SCAN_ALREADY_ACTIVE',
      });
    });

    it('moves QUEUED to RUNNING to DONE once and never backwards', async () => {
      const scan = await ask();
      expect(await startScan(scan._id, { now: t0 })).toMatchObject({ status: 'RUNNING' });
      expect(await startScan(scan._id)).toBeNull();
      await incrementScanCounts(scan._id, { lots: 1, skipped: 2 });
      await incrementScanCounts(scan._id, { lots: 1 });
      const done = await finishScan(
        scan._id,
        { found: 5, eligible: 3, audited: 2, skipped: 1 },
        t0,
      );
      expect(done).toMatchObject({ status: 'DONE' });
      expect(done!.counts).toMatchObject({
        found: 5,
        eligible: 3,
        audited: 2,
        skipped: 3,
        lots: 2,
      });
      expect(done!.finishedAt).toEqual(t0);
      expect(await finishScan(scan._id, {})).toBeNull();
      expect(await failScan(scan._id, 'late')).toBeNull();
      expect(await startScan(scan._id)).toBeNull();
      expect((await PlatformScan.findById(scan._id))!.status).toBe('DONE');
    });

    it('does not finish a QUEUED scan, and fails a QUEUED or RUNNING one with its error', async () => {
      const queued = await ask();
      expect(await finishScan(queued._id, {})).toBeNull();
      expect(await failScan(queued._id, 'Could not queue the scan', t0)).toMatchObject({
        status: 'FAILED',
        error: 'Could not queue the scan',
      });
      const running = await ask();
      await startScan(running._id);
      expect(await failScan(running._id, 'boom')).toMatchObject({ status: 'FAILED' });
    });

    it('a retried job takes a RUNNING scan back with retry, a DONE one never', async () => {
      const scan = await ask();
      await startScan(scan._id);
      expect(await startScan(scan._id, { retry: true })).toMatchObject({ status: 'RUNNING' });
      await finishScan(scan._id, {});
      expect(await startScan(scan._id, { retry: true })).toBeNull();
    });
  });

  describe('interests (REV-236)', () => {
    const studio = new Types.ObjectId();
    const user = new Types.ObjectId();
    const make = (over: Record<string, unknown> = {}) =>
      Interest.create({
        tenantId: studio,
        niche: 'dental',
        city: 'Vilnius',
        cityKey: 'vilnius',
        createdBy: user,
        ...over,
      });

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-interests-test' });
      await Interest.init();
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await Interest.deleteMany({});
    });

    it('refuses a second interest with the same studio, niche and city key', async () => {
      await make();
      await expect(make({ city: ' vilnius' })).rejects.toMatchObject({ code: 11000 });
    });

    it('allows the same niche and city for another studio, and another niche or city for the same studio', async () => {
      await make();
      await expect(make({ tenantId: new Types.ObjectId() })).resolves.toBeDefined();
      await expect(make({ niche: 'auto' })).resolves.toBeDefined();
      await expect(make({ city: 'Kaunas', cityKey: 'kaunas' })).resolves.toBeDefined();
    });

    it.each(['tenantId', 'niche', 'city', 'cityKey', 'createdBy'])('requires %s', async (field) => {
      await expect(make({ [field]: undefined })).rejects.toThrow(/required/);
    });

    it('refuses a niche outside the enum', async () => {
      await expect(make({ niche: 'plumber' })).rejects.toThrow(/niche/);
    });
  });
  describe('owner requests (REV-254)', () => {
    const EXPIRABLE = ['AUDITING', 'AUDITED', 'FAILED', 'CONFIRMATION_SENT', 'CONFIRMED'] as const;
    const INTO = { AUDITED: ['AUDITING'], FAILED: ['AUDITING'] } as const;
    const base = () => ({
      businessId: new Types.ObjectId(),
      auditId: new Types.ObjectId(),
      domain: 'example.com',
      niche: 'dental' as const,
      city: 'Vilnius',
      auditStatus: 'QUEUED' as const,
      requesterIp: '203.0.113.9',
      ipHashKey: 'test-ip-hash-key',
      ttlDays: 30,
    });

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-owner-requests-test' });
      await OwnerRequest.init();
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await OwnerRequest.deleteMany({});
    });

    it('returns a 43 character token and stores only its hash', async () => {
      const { request, viewToken } = await createOwnerRequest(base());
      expect(viewToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(
        await OwnerRequest.findOne({ viewTokenHash: hashOwnerToken(viewToken) }),
      ).not.toBeNull();
      const raw = (await OwnerRequest.collection.findOne({ _id: request._id })) as Record<
        string,
        unknown
      >;
      expect(Object.values(raw).map(String)).not.toContain(viewToken);
      expect(raw['requesterIpHash']).toMatch(/^[a-f0-9]{64}$/);
      expect(JSON.stringify(raw)).not.toContain('203.0.113.9');
    });

    it('hashes the requester IP with an HMAC under the given key, not a plain SHA-256', async () => {
      const { request } = await createOwnerRequest(base());
      const plain = createHash('sha256').update('203.0.113.9').digest('hex');
      const keyed = createHmac('sha256', 'test-ip-hash-key').update('203.0.113.9').digest('hex');
      expect(request.requesterIpHash).toBe(keyed);
      expect(request.requesterIpHash).not.toBe(plain);
    });

    it('starts AUDITED, AUDITING or FAILED by the status of the audit, and expires in exactly ttlDays', async () => {
      const now = at('2026-11-30T10:00:00.000Z');
      const completed = await createOwnerRequest({ ...base(), auditStatus: 'COMPLETED', now });
      const queued = await createOwnerRequest({ ...base(), auditStatus: 'QUEUED', now });
      const failed = await createOwnerRequest({ ...base(), auditStatus: 'FAILED', now });
      expect([completed.request.status, queued.request.status, failed.request.status]).toEqual([
        'AUDITED',
        'AUDITING',
        'FAILED',
      ]);
      expect(queued.request.expiresAt.toISOString()).toBe('2026-12-30T10:00:00.000Z');
    });

    it('allows two requests for one business with different hashes', async () => {
      const input = base();
      const a = await createOwnerRequest(input);
      const b = await createOwnerRequest(input);
      expect(a.request.viewTokenHash).not.toBe(b.request.viewTokenHash);
      expect(await OwnerRequest.countDocuments({ businessId: input.businessId })).toBe(2);
    });

    it('refuses a duplicate view token hash', async () => {
      const { request } = await createOwnerRequest(base());
      const copy = {
        ...base(),
        viewTokenHash: request.viewTokenHash,
        requesterIpHash: request.requesterIpHash,
        expiresAt: request.expiresAt,
      };
      await expect(OwnerRequest.create(copy)).rejects.toMatchObject({ code: 11000 });
    });

    describe('findOwnerRequestByViewToken', () => {
      it('answers null for an unknown token and the request for a valid one', async () => {
        const { request, viewToken } = await createOwnerRequest(base());
        expect(
          await findOwnerRequestByViewToken('x'.repeat(43), { expirable: EXPIRABLE }),
        ).toBeNull();
        expect(
          String((await findOwnerRequestByViewToken(viewToken, { expirable: EXPIRABLE }))?._id),
        ).toBe(String(request._id));
      });

      it('answers null past expiresAt and stores EXPIRED', async () => {
        const { request, viewToken } = await createOwnerRequest(base());
        const now = new Date(request.expiresAt.getTime() + 1);
        expect(
          await findOwnerRequestByViewToken(viewToken, { expirable: EXPIRABLE, now }),
        ).toBeNull();
        expect((await OwnerRequest.findById(request._id))?.status).toBe('EXPIRED');
        expect(await findOwnerRequestByViewToken(viewToken, { expirable: EXPIRABLE })).toBeNull();
      });

      it('expires a FAILED request past its date too', async () => {
        const { request, viewToken } = await createOwnerRequest({
          ...base(),
          auditStatus: 'FAILED',
        });
        const now = new Date(request.expiresAt.getTime() + 1);
        expect(
          await findOwnerRequestByViewToken(viewToken, { expirable: EXPIRABLE, now }),
        ).toBeNull();
        expect((await OwnerRequest.findById(request._id))?.status).toBe('EXPIRED');
      });

      it('still returns a request that is not expirable past its date (CONSENTED)', async () => {
        const { request, viewToken } = await createOwnerRequest(base());
        await OwnerRequest.updateOne({ _id: request._id }, { $set: { status: 'CONSENTED' } });
        const now = new Date(request.expiresAt.getTime() + 1);
        expect(
          (await findOwnerRequestByViewToken(viewToken, { expirable: EXPIRABLE, now }))?.status,
        ).toBe('CONSENTED');
      });
    });

    describe('syncOwnerRequestWithAudit', () => {
      it('moves AUDITING to AUDITED with a COMPLETED audit and to FAILED with a FAILED one', async () => {
        const a = await createOwnerRequest(base());
        const b = await createOwnerRequest(base());
        expect((await syncOwnerRequestWithAudit(a.request._id, 'COMPLETED', INTO))?.status).toBe(
          'AUDITED',
        );
        expect((await syncOwnerRequestWithAudit(b.request._id, 'FAILED', INTO))?.status).toBe(
          'FAILED',
        );
      });

      it('leaves an AUDITING request while its audit still runs', async () => {
        const { request } = await createOwnerRequest(base());
        expect((await syncOwnerRequestWithAudit(request._id, 'PROCESSING', INTO))?.status).toBe(
          'AUDITING',
        );
      });

      it('never moves an EXPIRED request', async () => {
        const { request } = await createOwnerRequest(base());
        await OwnerRequest.updateOne({ _id: request._id }, { $set: { status: 'EXPIRED' } });
        expect((await syncOwnerRequestWithAudit(request._id, 'COMPLETED', INTO))?.status).toBe(
          'EXPIRED',
        );
      });
    });

    describe('createPlatformAudit with reuseCompleted owner-checks (REV-254)', () => {
      const input = {
        domain: 'owner-reuse.test',
        originalUrl: 'https://owner-reuse.test/',
        businessName: 'owner-reuse.test',
        niche: 'dental' as const,
        city: 'Vilnius',
      };

      beforeAll(async () => {
        await Promise.all([Business.init(), Audit.init()]);
      });
      beforeEach(async () => {
        await Promise.all([Business.deleteMany({}), Audit.deleteMany({})]);
      });

      const seedBusiness = async () => (await createPlatformAudit(input)).business;

      it('does not reuse a COMPLETED lead audit: it queues a fresh platform audit', async () => {
        const business = await seedBusiness();
        await Audit.deleteMany({});
        const leadAudit = await Audit.create({
          businessId: business._id,
          leadId: new Types.ObjectId(),
          status: 'COMPLETED',
        });
        const result = await createPlatformAudit(input, { reuseCompleted: 'owner-checks' });
        expect(result.queued).toBe(true);
        expect(String(result.audit._id)).not.toBe(String(leadAudit._id));
        expect(result.audit.status).toBe('QUEUED');
        expect(result.audit.leadId).toBeUndefined();
      });

      it('does not reuse a COMPLETED admin or scan platform audit', async () => {
        const business = await seedBusiness();
        await Audit.updateMany({ businessId: business._id }, { $set: { status: 'COMPLETED' } });
        const result = await createPlatformAudit(input, { reuseCompleted: 'owner-checks' });
        expect(result.queued).toBe(true);
        expect(result.audit.status).toBe('QUEUED');
      });

      it('reuses a COMPLETED audit that an earlier OwnerRequest of the business used', async () => {
        const business = await seedBusiness();
        const audit = await Audit.findOne({ businessId: business._id });
        await Audit.updateOne({ _id: audit!._id }, { $set: { status: 'COMPLETED' } });
        await OwnerRequest.deleteMany({});
        await createOwnerRequest({
          businessId: business._id,
          auditId: audit!._id,
          domain: input.domain,
          niche: 'dental',
          city: 'Vilnius',
          auditStatus: 'COMPLETED',
          requesterIp: '1.1.1.1',
          ttlDays: 30,
          ipHashKey: 'k',
        });
        const result = await createPlatformAudit(input, { reuseCompleted: 'owner-checks' });
        expect(result.queued).toBe(false);
        expect(String(result.audit._id)).toBe(String(audit!._id));
      });

      it('still reuses a running platform audit', async () => {
        const first = await createPlatformAudit(input, { reuseCompleted: 'owner-checks' });
        const again = await createPlatformAudit(input, { reuseCompleted: 'owner-checks' });
        expect(again.queued).toBe(false);
        expect(String(again.audit._id)).toBe(String(first.audit._id));
      });

      it('keeps reusing any COMPLETED audit by default', async () => {
        const business = await seedBusiness();
        await Audit.updateMany({ businessId: business._id }, { $set: { status: 'COMPLETED' } });
        const result = await createPlatformAudit(input);
        expect(result.queued).toBe(false);
        expect(result.audit.status).toBe('COMPLETED');
      });
    });
  });
  describe('lot purchase (REV-234)', () => {
    const durations = { rightDays: 14, cooldownDays: 30 };
    const t0 = at('2026-11-01T00:00:00Z');
    const price = {
      amountCents: 5000,
      currency: 'EUR',
      need: 0.6,
      band: 'B' as const,
      signals: [{ signal: 'siteEra', value: 4, need: 0.6, weight: 1 }],
    };
    const derive = (() => ({
      set: { totalScore: 60, contactEmail: 'owner@buy.test' },
      clearsEmailGuess: false,
    })) as never;
    const studioA = new Types.ObjectId();
    const studioB = new Types.ObjectId();
    const user = new Types.ObjectId();
    let seq = 0;

    const openLot = async (releaseAt: Date | undefined = at('2026-10-31T00:00:00Z')) => {
      const domain = `buy-${++seq}.example`;
      const { business, audit } = await createPlatformAudit({
        domain,
        originalUrl: `https://${domain}`,
        businessName: 'Buy Co',
        niche: 'dental',
        city: 'Vilnius',
      });
      await Audit.updateOne({ _id: audit._id }, { status: 'COMPLETED', 'scores.total': 60 });
      const lot = await createLot({ businessId: business._id, auditId: audit._id, price });
      await transitionLot(lot._id, 'OPEN', {
        allowedFrom: ['DRAFT'],
        set: releaseAt ? { releaseAt } : {},
      });
      return { business, audit, lot };
    };
    const reserve = (
      lotId: Types.ObjectId | string,
      tenantId = studioA,
      over: Record<string, unknown> = {},
    ) =>
      reserveLot({
        lotId,
        tenantId,
        userId: user,
        now: t0,
        minutes: 10,
        maxPurchasedRights: 10,
        ...over,
      });
    let piSeq = 0;
    const reserveWithIntent = async (lotId: Types.ObjectId | string, tenantId = studioA) => {
      const { reservation } = await reserve(lotId, tenantId);
      const paymentIntentId = `pi_${++piSeq}`;
      await attachPaymentIntent(reservation._id, paymentIntentId);
      return { reservation, paymentIntentId };
    };
    // The webhook step (REV-235): PENDING to PAID
    const pay = (paymentIntentId: string, over: Record<string, unknown> = {}) =>
      markReservationPaid({
        paymentIntentId,
        eventId: `evt_${++piSeq}`,
        amountCents: 5000,
        currency: 'eur',
        now: at('2026-11-01T00:05:00Z'),
        inbound: inboundSettings,
        ...over,
      });
    // The worker step: the grant from PAID
    const grant = (reservationId: Types.ObjectId | string, over: Record<string, unknown> = {}) =>
      completeLotPurchase({
        reservationId,
        durations,
        deriveFromAudit: derive,
        now: at('2026-11-01T00:06:00Z'),
        inbound: inboundSettings,
        ...over,
      });
    const payAndGrant = async (r: {
      reservation: { _id: Types.ObjectId };
      paymentIntentId: string;
    }) => {
      const paid = await pay(r.paymentIntentId);
      if (paid.outcome !== 'paid') throw new Error(`not paid: ${paid.outcome}`);
      return grant(r.reservation._id);
    };

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-purchase-test' });
      await Promise.all([
        Business.init(),
        Lead.init(),
        Audit.init(),
        ContactRight.init(),
        SuppressedAddress.init(),
        Lot.init(),
        LotReservation.init(),
        LedgerEntry.init(),
        RightRefund.init(),
      ]);
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await Promise.all([
        Business.deleteMany({}),
        Lead.deleteMany({}),
        Audit.deleteMany({}),
        ContactRight.deleteMany({}),
        SuppressedAddress.deleteMany({}),
        Lot.deleteMany({}),
        LotReservation.deleteMany({}),
        LedgerEntry.collection.deleteMany({}),
        Organization.deleteMany({}),
        RightRefund.deleteMany({}),
      ]);
      // The studios exist: the limit check writes the studio's document to serialize its own reservations
      await Organization.create([
        { _id: studioA, name: 'Studio A' },
        { _id: studioB, name: 'Studio B' },
      ]);
    });

    describe('reserveLot', () => {
      it('of five simultaneous reservations exactly one wins, the rest see LOT_NOT_AVAILABLE', async () => {
        const { lot } = await openLot();
        const studios = [studioA, studioB, new Types.ObjectId(), new Types.ObjectId(), studioA];
        const results = await Promise.allSettled(
          studios.map((tenantId) => reserve(lot._id, tenantId)),
        );
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        for (const r of results.filter((x) => x.status === 'rejected')) {
          expect((r as PromiseRejectedResult).reason).toMatchObject({ code: 'LOT_NOT_AVAILABLE' });
        }
        expect(await LotReservation.countDocuments({ lotId: lot._id })).toBe(1);
        const after = await Lot.findById(lot._id).lean();
        expect(after?.status).toBe('RESERVED');
        expect(String(after?.reservation?.id)).toBe(
          String((await LotReservation.findOne({ lotId: lot._id }))?._id),
        );
      });

      it('writes the reservation with the lot price and an end time, and the lot with its reservation', async () => {
        const { lot } = await openLot();
        const { reservation } = await reserve(lot._id);
        expect(reservation).toMatchObject({
          status: 'PENDING',
          amountCents: 5000,
          currency: 'EUR',
        });
        expect(reservation.expiresAt).toEqual(at('2026-11-01T00:10:00Z'));
        expect((await Lot.findById(lot._id).lean())?.reservation?.expiresAt).toEqual(
          reservation.expiresAt,
        );
      });

      describe('reserveLot price (REV-242)', () => {
        it('charges the price priceOf returns and leaves the stored audit price alone', async () => {
          const { lot } = await openLot();
          const { reservation } = await reserve(lot._id, studioA, { priceOf: () => 3500 });
          expect(reservation.amountCents).toBe(3500);
          expect((await Lot.findById(lot._id).lean())?.priceCents).toBe(5000);
        });

        it('charges the stored price without priceOf', async () => {
          const { lot } = await openLot();
          expect((await reserve(lot._id)).reservation.amountCents).toBe(5000);
        });

        it.each([5500, -1, 3500.5, Number.NaN])(
          'refuses a price of %s and writes nothing',
          async (bad) => {
            const { lot } = await openLot();
            await expect(reserve(lot._id, studioA, { priceOf: () => bad })).rejects.toThrow();
            expect((await Lot.findById(lot._id).lean())?.status).toBe('OPEN');
            expect(await LotReservation.countDocuments({})).toBe(0);
          },
        );

        it('passes the lot and the reservation time to priceOf', async () => {
          const { lot } = await openLot();
          const priceOf = vi.fn(() => 4000);
          await reserve(lot._id, studioA, { priceOf });
          expect(priceOf).toHaveBeenCalledTimes(1);
          const [seenLot, seenNow] = priceOf.mock.calls[0] as unknown as [
            { priceCents: number; releaseAt?: Date },
            Date,
          ];
          expect(seenNow).toEqual(t0);
          expect(seenLot.priceCents).toBe(5000);
          expect(seenLot.releaseAt).toEqual(at('2026-10-31T00:00:00Z'));
        });
      });

      it.each([
        ['a lot not released yet', () => openLot(at('2026-12-01T00:00:00Z'))],
        ['a missing lot', async () => ({ lot: { _id: new Types.ObjectId() } })],
      ])('refuses %s with LOT_NOT_AVAILABLE', async (_name, make) => {
        const { lot } = await make();
        await expect(reserve(lot._id)).rejects.toBeInstanceOf(LotPurchaseError);
        await expect(reserve(lot._id)).rejects.toMatchObject({ code: 'LOT_NOT_AVAILABLE' });
        expect(await LotReservation.countDocuments({})).toBe(0);
      });

      it.each(['DRAFT', 'SOLD', 'WITHDRAWN', 'RESERVED'])('refuses a %s lot', async (status) => {
        const { lot } = await openLot();
        await Lot.updateOne({ _id: lot._id }, { status });
        await expect(reserve(lot._id)).rejects.toMatchObject({ code: 'LOT_NOT_AVAILABLE' });
      });

      it('refuses a lot whose business is held, cooling down or opted out', async () => {
        const held = await openLot();
        await Business.updateOne(
          { _id: held.business._id },
          {
            contactHold: {
              rightId: new Types.ObjectId(),
              tenantId: studioB,
              expiresAt: at('2026-11-10T00:00:00Z'),
              cooldownUntil: at('2026-12-10T00:00:00Z'),
            },
          },
        );
        await expect(reserve(held.lot._id)).rejects.toMatchObject({ code: 'LOT_NOT_AVAILABLE' });
        const out = await openLot();
        await Business.updateOne({ _id: out.business._id }, { optedOutAt: t0 });
        await expect(reserve(out.lot._id)).rejects.toMatchObject({ code: 'LOT_NOT_AVAILABLE' });
        expect((await Lot.findById(out.lot._id).lean())?.status).toBe('OPEN');
      });

      it('counts only PURCHASE rights and PENDING reservations against the studio limit', async () => {
        const first = await openLot();
        const second = await openLot();
        await reserve(first.lot._id, studioA, { maxPurchasedRights: 2 });
        // An ADD_LEAD right, an ended right and an expired right do not count
        const other = (source: 'ADD_LEAD' | 'PURCHASE', over: Record<string, unknown>) =>
          ContactRight.create({
            tenantId: studioA,
            businessId: new Types.ObjectId(),
            leadId: new Types.ObjectId(),
            source,
            grantedAt: at('2026-10-01T00:00:00Z'),
            expiresAt: at('2026-12-01T00:00:00Z'),
            cooldownUntil: at('2027-01-01T00:00:00Z'),
            ...over,
          });
        await other('ADD_LEAD', {});
        await other('PURCHASE', { endedAt: at('2026-10-02T00:00:00Z'), endReason: 'opted_out' });
        await other('PURCHASE', { expiresAt: at('2026-10-20T00:00:00Z') });
        const ok = await reserve(second.lot._id, studioA, { maxPurchasedRights: 2 });
        expect(ok.reservation.status).toBe('PENDING');
        const third = await openLot();
        await expect(
          reserve(third.lot._id, studioA, { maxPurchasedRights: 2 }),
        ).rejects.toMatchObject({ code: 'RIGHTS_LIMIT_REACHED' });
        // Another studio is not affected, and an active PURCHASE right counts
        await expect(
          reserve(third.lot._id, studioB, { maxPurchasedRights: 2 }),
        ).resolves.toBeDefined();
        await other('PURCHASE', {});
        const fourth = await openLot();
        await expect(
          reserve(fourth.lot._id, studioA, { maxPurchasedRights: 3 }),
        ).rejects.toMatchObject({ code: 'RIGHTS_LIMIT_REACHED' });
        expect((await Lot.findById(third.lot._id).lean())?.status).toBe('RESERVED');
        expect((await Lot.findById(fourth.lot._id).lean())?.status).toBe('OPEN');
      });

      it('lets one studio with a limit of 1 reserve only one of two simultaneous lots', async () => {
        const a = await openLot();
        const b = await openLot();
        const results = await Promise.allSettled([
          reserve(a.lot._id, studioA, { maxPurchasedRights: 1 }),
          reserve(b.lot._id, studioA, { maxPurchasedRights: 1 }),
        ]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(await LotReservation.countDocuments({ tenantId: studioA })).toBe(1);
      });
    });

    describe('attachPaymentIntent', () => {
      it('sets the id once', async () => {
        const { lot } = await openLot();
        const { reservation } = await reserve(lot._id);
        expect(await attachPaymentIntent(reservation._id, 'pi_a')).toBe(true);
        expect(await attachPaymentIntent(reservation._id, 'pi_b')).toBe(false);
        expect((await LotReservation.findById(reservation._id))?.paymentIntentId).toBe('pi_a');
      });
    });

    describe('completeLotPurchase', () => {
      it('grants the right and creates the lead once when the same event arrives three times and once under a new id', async () => {
        const { lot, business } = await openLot();
        const { reservation, paymentIntentId } = await reserveWithIntent(lot._id);
        const same = { eventId: 'evt_same' };
        const paid = await Promise.all([
          pay(paymentIntentId, same),
          pay(paymentIntentId, same),
          pay(paymentIntentId, same),
        ]);
        paid.push(await pay(paymentIntentId, { eventId: 'evt_other' }));
        expect(paid.filter((r) => r.outcome === 'paid')).toHaveLength(1);
        expect(paid.filter((r) => r.outcome === 'already')).toHaveLength(3);
        const results = await Promise.all([
          grant(reservation._id),
          grant(reservation._id),
          grant(reservation._id),
        ]);
        results.push(await grant(reservation._id));
        expect(results.filter((r) => r.outcome === 'granted')).toHaveLength(1);
        expect(results.filter((r) => r.outcome === 'already_done')).toHaveLength(3);
        expect(await Lead.countDocuments({ tenantId: studioA, businessId: business._id })).toBe(1);
        const rights = await ContactRight.find({ businessId: business._id }).lean();
        expect(rights).toHaveLength(1);
        expect(rights[0]).toMatchObject({ source: 'PURCHASE', tenantId: studioA });
        expect(
          await LedgerEntry.countDocuments({
            reservationId: reservation._id,
            type: 'PAYMENT_SUCCEEDED',
          }),
        ).toBe(1);
        const done = await LotReservation.findById(reservation._id).lean();
        expect(done?.status).toBe('SUCCEEDED');
        expect(String(done?.rightId)).toBe(String(rights[0]!._id));
        const sold = await Lot.findById(lot._id).lean();
        expect(sold?.status).toBe('SOLD');
        expect(sold?.live).toBeUndefined();
        expect(sold?.reservation).toBeUndefined();
        expect((await Business.findById(business._id).lean())?.contactHold?.tenantId).toEqual(
          studioA,
        );
      });

      it('creates the lead AUDITED with the business, the audit-derived fields and the purchased tag', async () => {
        const { lot, business } = await openLot();
        const r = await reserveWithIntent(lot._id);
        const result = await payAndGrant(r);
        if (result.outcome !== 'granted') throw new Error(result.outcome);
        expect(result.lead).toMatchObject({
          businessName: 'Buy Co',
          domain: business.domain,
          status: 'AUDITED',
          source: 'manual',
          totalScore: 60,
          contactEmail: 'owner@buy.test',
        });
        expect(result.lead.tags).toContain('purchased');
        expect(String(result.right.leadId)).toBe(String(result.lead._id));
      });

      it('reuses the studio lead of the business without changing its status', async () => {
        const { lot, business } = await openLot();
        const existing = await Lead.create({
          tenantId: studioA,
          businessId: business._id,
          businessName: 'Buy Co',
          originalUrl: 'https://x.test',
          domain: business.domain,
          status: 'REJECTED',
        });
        const r = await reserveWithIntent(lot._id);
        const result = await payAndGrant(r);
        if (result.outcome !== 'granted') throw new Error(result.outcome);
        expect(String(result.lead._id)).toBe(String(existing._id));
        expect((await Lead.findById(existing._id).lean())?.status).toBe('REJECTED');
        expect(await Lead.countDocuments({ businessId: business._id })).toBe(1);
      });

      it('refunds a payment that arrives after the reservation expired and leaves the studio that re-reserved the lot alone', async () => {
        const { lot } = await openLot();
        const first = await reserveWithIntent(lot._id, studioA);
        expect(
          (
            await expireLotReservation(first.reservation._id, {
              now: at('2026-11-01T00:11:00Z'),
              inbound: inboundSettings,
            })
          ).ended,
        ).toBe(true);
        const second = await reserveWithIntent(lot._id, studioB);
        const late = await pay(first.paymentIntentId);
        expect(late).toMatchObject({ outcome: 'refund', reason: 'expired' });
        expect(await ContactRight.countDocuments({})).toBe(0);
        expect(await Lead.countDocuments({})).toBe(0);
        expect(await LotReservation.findById(first.reservation._id).lean()).toMatchObject({
          status: 'REFUNDING',
          refundReason: 'expired',
        });
        expect((await LotReservation.findById(second.reservation._id).lean())?.status).toBe(
          'PENDING',
        );
        const lotNow = await Lot.findById(lot._id).lean();
        expect(lotNow?.status).toBe('RESERVED');
        expect(String(lotNow?.reservation?.id)).toBe(String(second.reservation._id));
        expect(
          await LedgerEntry.countDocuments({
            reservationId: first.reservation._id,
            type: 'PAYMENT_SUCCEEDED',
          }),
        ).toBe(1);
      });

      it('refunds a payment for a canceled reservation', async () => {
        const { lot } = await openLot();
        const r = await reserveWithIntent(lot._id);
        await cancelLotReservation(r.reservation._id, studioA, { inbound: inboundSettings });
        expect(await pay(r.paymentIntentId)).toMatchObject({
          outcome: 'refund',
          reason: 'canceled',
        });
      });

      it('refunds a payment after an opt-out withdrew the RESERVED lot (opted_out)', async () => {
        const { lot, business } = await openLot();
        const r = await reserveWithIntent(lot._id);
        await recordBusinessOptOut({
          businessId: business._id,
          unsubscribableStatuses: ['QUEUED'],
          withdrawLotStatuses: ['DRAFT', 'OPEN', 'RESERVED'],
          now: at('2026-11-01T00:02:00Z'),
        });
        expect(await pay(r.paymentIntentId)).toMatchObject({
          outcome: 'refund',
          reason: 'opted_out',
        });
        expect(await ContactRight.countDocuments({ businessId: business._id })).toBe(0);
        expect((await Lot.findById(lot._id).lean())?.status).toBe('WITHDRAWN');
      });

      it('refunds with lot_unavailable when an admin withdrew the lot', async () => {
        const { lot } = await openLot();
        const r = await reserveWithIntent(lot._id);
        await transitionLot(lot._id, 'WITHDRAWN', {
          allowedFrom: ['OPEN', 'RESERVED'],
          set: { withdrawReason: 'admin' },
        });
        expect(await pay(r.paymentIntentId)).toMatchObject({
          outcome: 'refund',
          reason: 'lot_unavailable',
        });
      });

      it('refunds an amount or currency mismatch and reopens the lot', async () => {
        const { lot } = await openLot();
        const r = await reserveWithIntent(lot._id);
        expect(await pay(r.paymentIntentId, { amountCents: 4999 })).toMatchObject({
          outcome: 'refund',
          reason: 'lot_unavailable',
        });
        const reopened = await Lot.findById(lot._id).lean();
        expect(reopened?.status).toBe('OPEN');
        expect(reopened?.reservation).toBeUndefined();
        expect(await ContactRight.countDocuments({})).toBe(0);
      });

      it('rolls back the sale and the lead when the grant is refused, takes the lot off sale and refunds', async () => {
        const { lot, business } = await openLot();
        const r = await reserveWithIntent(lot._id);
        // The owner address was suppressed after the reservation
        await SuppressedAddress.create({ hash: hashAddress('owner@buy.test') });
        const result = await payAndGrant(r);
        expect(result).toMatchObject({ outcome: 'refund', reason: 'opted_out' });
        expect(await Lead.countDocuments({ businessId: business._id })).toBe(0);
        expect(await ContactRight.countDocuments({})).toBe(0);
        expect((await Business.findById(business._id).lean())?.contactHold).toBeFalsy();
        expect(await LotReservation.findById(r.reservation._id).lean()).toMatchObject({
          status: 'REFUNDING',
          refundReason: 'opted_out',
        });
        expect((await Lot.findById(lot._id).lean())?.status).toBe('WITHDRAWN');
      });

      it('answers already for a REFUNDING or REFUNDED reservation (the sweep retries a failed refund)', async () => {
        const { lot } = await openLot();
        const r = await reserveWithIntent(lot._id);
        await cancelLotReservation(r.reservation._id, studioA, { inbound: inboundSettings });
        expect((await pay(r.paymentIntentId)).outcome).toBe('refund');
        expect((await pay(r.paymentIntentId)).outcome).toBe('already');
        expect(
          await LedgerEntry.countDocuments({
            reservationId: r.reservation._id,
            type: 'PAYMENT_SUCCEEDED',
          }),
        ).toBe(1);
        expect(await markRefunded(r.reservation._id, 're_1')).toBe(true);
        expect(await markRefunded(r.reservation._id, 're_1')).toBe(false);
        expect((await pay(r.paymentIntentId)).outcome).toBe('already');
        expect(
          await LedgerEntry.countDocuments({
            reservationId: r.reservation._id,
            type: 'REFUND_SUCCEEDED',
          }),
        ).toBe(1);
      });

      it('throws for a payment no reservation has', async () => {
        await expect(pay('pi_unknown')).rejects.toThrow(/No reservation/);
      });
    });

    describe('purchase re-check (REV-235)', () => {
      const paidReservation = async () => {
        const made = await openLot();
        const r = await reserveWithIntent(made.lot._id);
        const paid = await pay(r.paymentIntentId);
        if (paid.outcome !== 'paid') throw new Error(paid.outcome);
        return { ...made, ...r };
      };
      const invalid = (
        reservationId: Types.ObjectId | string,
        reason?: 'unreachable' | 'closed' | 'redesigned' | 'blocked',
      ) =>
        markReservationInvalid({
          reservationId,
          ...(reason ? { reason } : {}),
          now: at('2026-11-01T00:07:00Z'),
          inbound: inboundSettings,
        });

      it('moves PENDING to PAID once, keeps the lot RESERVED and writes one PAYMENT_SUCCEEDED when the webhook arrives twice', async () => {
        const { lot } = await openLot();
        const r = await reserveWithIntent(lot._id);
        const results = await Promise.all([
          pay(r.paymentIntentId, { eventId: 'evt_a' }),
          pay(r.paymentIntentId, { eventId: 'evt_a' }),
          pay(r.paymentIntentId, { eventId: 'evt_b' }),
        ]);
        expect(results.filter((x) => x.outcome === 'paid')).toHaveLength(1);
        expect(results.filter((x) => x.outcome === 'already')).toHaveLength(2);
        const reservation = await LotReservation.findById(r.reservation._id).lean();
        expect(reservation).toMatchObject({ status: 'PAID', paidAt: at('2026-11-01T00:05:00Z') });
        const held = await Lot.findById(lot._id).lean();
        expect(held?.status).toBe('RESERVED');
        // PAID itself holds the lot: the lot's hold is not extended
        expect(held?.reservation?.expiresAt).toEqual(at('2026-11-01T00:10:00Z'));
        expect(
          await LedgerEntry.countDocuments({
            reservationId: r.reservation._id,
            type: 'PAYMENT_SUCCEEDED',
          }),
        ).toBe(1);
        expect(await ContactRight.countDocuments({})).toBe(0);
        expect(await Lead.countDocuments({})).toBe(0);
      });

      it('refunds a payment for an expired reservation straight from the webhook step', async () => {
        const { lot } = await openLot();
        const r = await reserveWithIntent(lot._id);
        await expireLotReservation(r.reservation._id, {
          now: at('2026-11-01T00:11:00Z'),
          inbound: inboundSettings,
        });
        expect(await pay(r.paymentIntentId)).toMatchObject({
          outcome: 'refund',
          reason: 'expired',
        });
      });

      it('lets the expiry job change nothing for a PAID reservation and keeps the lot RESERVED', async () => {
        const { lot, reservation } = await paidReservation();
        const late = await expireLotReservation(reservation._id, {
          now: at('2026-11-01T01:00:00Z'),
          inbound: inboundSettings,
        });
        expect(late).toMatchObject({ ended: false, status: 'PAID' });
        expect((await Lot.findById(lot._id).lean())?.status).toBe('RESERVED');
        expect((await LotReservation.findById(reservation._id).lean())?.status).toBe('PAID');
        await expect(
          cancelLotReservation(reservation._id, studioA, { inbound: inboundSettings }),
        ).resolves.toMatchObject({ ended: false, status: 'PAID' });
      });

      it('refuses to grant a reservation that was never paid', async () => {
        const { lot } = await openLot();
        const r = await reserveWithIntent(lot._id);
        await expect(grant(r.reservation._id)).rejects.toThrow(/PENDING/);
        expect(await ContactRight.countDocuments({})).toBe(0);
        expect((await LotReservation.findById(r.reservation._id).lean())?.status).toBe('PENDING');
      });

      it('marks a PAID reservation invalid once: REFUNDING, lot WITHDRAWN, one BUSINESS_INVALID, no right and no lead', async () => {
        const { lot, reservation, business } = await paidReservation();
        const results = await Promise.all([
          invalid(reservation._id, 'closed'),
          invalid(reservation._id, 'closed'),
          invalid(reservation._id, 'unreachable'),
        ]);
        expect(results.filter((x) => x.moved)).toHaveLength(1);
        const done = await LotReservation.findById(reservation._id).lean();
        // Whichever verdict won the race is the one recorded, on the reservation and in the ledger alike
        const winner = done?.invalidReason;
        expect(['closed', 'unreachable']).toContain(winner);
        expect(done).toMatchObject({ status: 'REFUNDING', refundReason: 'invalid_business' });
        expect(await Lot.findById(lot._id).lean()).toMatchObject({
          status: 'WITHDRAWN',
          withdrawReason: 'invalid_business',
          withdrawnAt: at('2026-11-01T00:07:00Z'),
        });
        expect((await Lot.findById(lot._id).lean())?.reservation).toBeUndefined();
        const entries = await LedgerEntry.find({
          reservationId: reservation._id,
          type: 'BUSINESS_INVALID',
        }).lean();
        expect(entries).toHaveLength(1);
        expect(entries[0]).toMatchObject({
          reason: winner,
          amountCents: 5000,
          currency: 'EUR',
          tenantId: studioA,
        });
        expect(await ContactRight.countDocuments({ businessId: business._id })).toBe(0);
        expect(await Lead.countDocuments({ businessId: business._id })).toBe(0);
        // A second call changes nothing
        expect((await invalid(reservation._id, 'closed')).moved).toBe(false);
        expect(
          await LedgerEntry.countDocuments({
            reservationId: reservation._id,
            type: 'BUSINESS_INVALID',
          }),
        ).toBe(1);
      });

      it('marks verification_failed with no invalid reason and no BUSINESS_INVALID entry', async () => {
        const { lot, reservation } = await paidReservation();
        expect((await invalid(reservation._id)).moved).toBe(true);
        const done = await LotReservation.findById(reservation._id).lean();
        expect(done).toMatchObject({ status: 'REFUNDING', refundReason: 'verification_failed' });
        expect(done?.invalidReason).toBeUndefined();
        // Our own outage is not the business's fault: the lot goes back on sale
        const reopened = await Lot.findById(lot._id).lean();
        expect(reopened?.status).toBe('OPEN');
        expect(reopened?.reservation).toBeUndefined();
        expect(reopened?.withdrawReason).toBeUndefined();
        expect(reopened?.live).toBe(true);
        expect(
          await LedgerEntry.countDocuments({
            reservationId: reservation._id,
            type: 'BUSINESS_INVALID',
          }),
        ).toBe(0);
      });

      it('lets exactly one of a grant and an invalid verdict win a race, with no right when the verdict wins', async () => {
        const { reservation, business } = await paidReservation();
        const [g, i] = await Promise.allSettled([
          grant(reservation._id),
          invalid(reservation._id, 'redesigned'),
        ]);
        const status = (await LotReservation.findById(reservation._id).lean())?.status;
        const rights = await ContactRight.countDocuments({ businessId: business._id });
        if (status === 'SUCCEEDED') {
          expect(rights).toBe(1);
          if (i.status === 'fulfilled') expect(i.value.moved).toBe(false);
        } else {
          expect(status).toBe('REFUNDING');
          expect(rights).toBe(0);
          expect(g.status === 'fulfilled' ? g.value.outcome : 'rejected').not.toBe('granted');
        }
      });

      it('answers refund for a grant after the verdict and does not move a SUCCEEDED reservation', async () => {
        const { reservation } = await paidReservation();
        await invalid(reservation._id, 'blocked');
        expect(await grant(reservation._id)).toMatchObject({
          outcome: 'refund',
          reason: 'invalid_business',
        });
        const second = await paidReservation();
        expect((await grant(second.reservation._id)).outcome).toBe('granted');
        expect((await invalid(second.reservation._id, 'closed')).moved).toBe(false);
        expect((await LotReservation.findById(second.reservation._id).lean())?.status).toBe(
          'SUCCEEDED',
        );
      });

      it('refunds a PAID reservation whose lot an opt-out withdrew during the check', async () => {
        const { lot, reservation, business } = await paidReservation();
        await recordBusinessOptOut({
          businessId: business._id,
          unsubscribableStatuses: ['QUEUED'],
          withdrawLotStatuses: ['DRAFT', 'OPEN', 'RESERVED'],
          now: at('2026-11-01T00:06:00Z'),
        });
        expect(await grant(reservation._id)).toMatchObject({
          outcome: 'refund',
          reason: 'opted_out',
        });
        expect((await Lot.findById(lot._id).lean())?.status).toBe('WITHDRAWN');
        expect(await ContactRight.countDocuments({})).toBe(0);
      });
    });

    describe('expireLotReservation and cancelLotReservation', () => {
      it('expires a due reservation once, reopens the lot and does nothing the second time', async () => {
        const { lot } = await openLot();
        const r = await reserveWithIntent(lot._id);
        const due = at('2026-11-01T00:10:00Z');
        expect(
          await expireLotReservation(r.reservation._id, { now: due, inbound: inboundSettings }),
        ).toMatchObject({ ended: true, paymentIntentId: r.paymentIntentId, status: 'EXPIRED' });
        expect(
          await expireLotReservation(r.reservation._id, { now: due, inbound: inboundSettings }),
        ).toMatchObject({ ended: false, status: 'EXPIRED' });
        const reopened = await Lot.findById(lot._id).lean();
        expect(reopened?.status).toBe('OPEN');
        expect(reopened?.reservation).toBeUndefined();
        expect(reopened?.live).toBe(true);
      });

      it('changes nothing before the reservation is due', async () => {
        const { lot } = await openLot();
        const r = await reserveWithIntent(lot._id);
        const early = await expireLotReservation(r.reservation._id, {
          now: at('2026-11-01T00:09:59Z'),
          inbound: inboundSettings,
        });
        expect(early).toMatchObject({
          ended: false,
          status: 'PENDING',
          expiresAt: r.reservation.expiresAt,
        });
        expect((await Lot.findById(lot._id).lean())?.status).toBe('RESERVED');
        expect((await LotReservation.findById(r.reservation._id).lean())?.status).toBe('PENDING');
      });

      it('writes nothing for a reservation that already succeeded', async () => {
        const { lot } = await openLot();
        const r = await reserveWithIntent(lot._id);
        await payAndGrant(r);
        expect(
          await expireLotReservation(r.reservation._id, {
            now: at('2026-12-01T00:00:00Z'),
            inbound: inboundSettings,
          }),
        ).toMatchObject({ ended: false, status: 'SUCCEEDED' });
        expect((await Lot.findById(lot._id).lean())?.status).toBe('SOLD');
      });

      it('does not reopen a lot another studio reserved in the meantime', async () => {
        const { lot } = await openLot();
        const first = await reserveWithIntent(lot._id, studioA);
        await expireLotReservation(first.reservation._id, {
          now: at('2026-11-01T00:11:00Z'),
          inbound: inboundSettings,
        });
        const second = await reserveWithIntent(lot._id, studioB);
        // A repeated expiry of the first reservation
        await expireLotReservation(first.reservation._id, {
          now: at('2026-11-01T00:12:00Z'),
          inbound: inboundSettings,
        });
        expect(String((await Lot.findById(lot._id).lean())?.reservation?.id)).toBe(
          String(second.reservation._id),
        );
      });

      it("cancels only the studio's own PENDING reservation", async () => {
        const { lot } = await openLot();
        const r = await reserveWithIntent(lot._id, studioA);
        expect(
          await cancelLotReservation(r.reservation._id, studioB, { inbound: inboundSettings }),
        ).toEqual({ ended: false });
        expect((await Lot.findById(lot._id).lean())?.status).toBe('RESERVED');
        expect(
          await cancelLotReservation(r.reservation._id, studioA, { inbound: inboundSettings }),
        ).toMatchObject({ ended: true, status: 'CANCELED', paymentIntentId: r.paymentIntentId });
        expect((await Lot.findById(lot._id).lean())?.status).toBe('OPEN');
        expect(
          await cancelLotReservation(r.reservation._id, studioA, { inbound: inboundSettings }),
        ).toMatchObject({ ended: false, status: 'CANCELED' });
      });
    });

    describe('Add lead of a business whose lot is RESERVED by a PAID reservation (REV-235 review)', () => {
      const addLead = (domain: string, now: Date, heldMinutes?: number) =>
        addLeadToBusiness({
          tenantId: studioA,
          lead: {
            businessName: 'Buy Co',
            originalUrl: `https://${domain}`,
            domain,
            niche: 'dental',
            status: 'QUEUED',
          },
          deriveFromAudit: derive,
          contactRight: {
            durations,
            source: 'ADD_LEAD',
            now,
            ...(heldMinutes ? { heldMinutes } : {}),
          },
          withdrawLots: { statuses: ['DRAFT', 'OPEN'], now },
        }).catch((e: unknown) => e);

      it("is held until now plus the reservation window when the reservation's own end is already past, never until a past date", async () => {
        const { lot, business } = await openLot();
        const r = await reserveWithIntent(lot._id, studioB);
        await pay(r.paymentIntentId);
        const later = at('2026-11-01T00:30:00Z');
        const error = await addLead(business.domain, later, 10);
        expect(error).toBeInstanceOf(ContactRightRefusedError);
        expect(error).toMatchObject({ reason: 'held', until: at('2026-11-01T00:40:00Z') });
        expect(await Lead.countDocuments({})).toBe(0);
      });

      it("still reports the reservation's own end while it is in the future", async () => {
        const { lot, business } = await openLot();
        const r = await reserveWithIntent(lot._id, studioB);
        await pay(r.paymentIntentId);
        const error = await addLead(business.domain, at('2026-11-01T00:06:00Z'), 10);
        expect(error).toMatchObject({ reason: 'held', until: r.reservation.expiresAt });
      });
    });

    describe('Add lead of a business whose lot is RESERVED', () => {
      it('is held until the reservation ends and writes nothing', async () => {
        const { lot, business } = await openLot();
        const { reservation } = await reserve(lot._id, studioB);
        const error = await addLeadToBusiness({
          tenantId: studioA,
          lead: {
            businessName: 'Buy Co',
            originalUrl: `https://${business.domain}`,
            domain: business.domain,
            niche: 'dental',
            status: 'QUEUED',
          },
          deriveFromAudit: derive,
          contactRight: { durations, source: 'ADD_LEAD', now: t0 },
          withdrawLots: { statuses: ['DRAFT', 'OPEN'], now: t0 },
        }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ContactRightRefusedError);
        expect(error).toMatchObject({ reason: 'held', until: reservation.expiresAt });
        expect(await Lead.countDocuments({})).toBe(0);
        expect(await ContactRight.countDocuments({})).toBe(0);
        expect((await Lot.findById(lot._id).lean())?.status).toBe('RESERVED');
      });
    });

    describe('the ledger is append-only', () => {
      const entry = () => ({
        tenantId: studioA,
        reservationId: new Types.ObjectId(),
        lotId: new Types.ObjectId(),
        type: 'PAYMENT_FAILED' as const,
        amountCents: 5000,
        currency: 'EUR',
      });

      it('refuses every update and delete path', async () => {
        const written = await appendLedgerEntry(entry());
        if (written.duplicate) throw new Error('duplicate');
        const id = written.entry._id;
        await expect(
          LedgerEntry.updateOne({ _id: id }, { $set: { amountCents: 1 } }),
        ).rejects.toBeInstanceOf(LedgerAppendOnlyError);
        await expect(
          LedgerEntry.updateMany({}, { $set: { amountCents: 1 } }),
        ).rejects.toBeInstanceOf(LedgerAppendOnlyError);
        await expect(
          LedgerEntry.findOneAndUpdate({ _id: id }, { $set: { amountCents: 1 } }),
        ).rejects.toBeInstanceOf(LedgerAppendOnlyError);
        await expect(LedgerEntry.replaceOne({ _id: id }, entry())).rejects.toBeInstanceOf(
          LedgerAppendOnlyError,
        );
        await expect(LedgerEntry.deleteOne({ _id: id })).rejects.toBeInstanceOf(
          LedgerAppendOnlyError,
        );
        await expect(LedgerEntry.deleteMany({})).rejects.toBeInstanceOf(LedgerAppendOnlyError);
        await expect(LedgerEntry.findOneAndDelete({ _id: id })).rejects.toBeInstanceOf(
          LedgerAppendOnlyError,
        );
        const doc = await LedgerEntry.findById(id);
        doc!.amountCents = 1;
        await expect(doc!.save()).rejects.toBeInstanceOf(LedgerAppendOnlyError);
        await expect(doc!.deleteOne()).rejects.toBeInstanceOf(LedgerAppendOnlyError);
        expect((await LedgerEntry.findById(id).lean())?.amountCents).toBe(5000);
      });

      it('writes a replayed Stripe event once', async () => {
        const first = await appendLedgerEntry({ ...entry(), stripeEventId: 'evt_x' });
        const again = await appendLedgerEntry({ ...entry(), stripeEventId: 'evt_x' });
        expect(first.duplicate).toBe(false);
        expect(again).toEqual({ duplicate: true });
        expect(await LedgerEntry.countDocuments({ stripeEventId: 'evt_x' })).toBe(1);
      });

      it('writes the creation, success and refund entry of one reservation once, and failures as often as they happen', async () => {
        const base = entry();
        for (const type of ['PAYMENT_CREATED', 'REFUND_CREATED'] as const) {
          expect((await appendLedgerEntry({ ...base, type })).duplicate).toBe(false);
          expect((await appendLedgerEntry({ ...base, type })).duplicate).toBe(true);
        }
        expect((await appendLedgerEntry({ ...base, type: 'PAYMENT_FAILED' })).duplicate).toBe(
          false,
        );
        expect((await appendLedgerEntry({ ...base, type: 'PAYMENT_FAILED' })).duplicate).toBe(
          false,
        );
      });

      it('has no updatedAt', async () => {
        const written = await appendLedgerEntry(entry());
        if (written.duplicate) throw new Error('duplicate');
        const raw = await LedgerEntry.collection.findOne({ _id: written.entry._id });
        expect(raw).toHaveProperty('createdAt');
        expect(raw).not.toHaveProperty('updatedAt');
      });
    });

    describe('retries of a failed full refund (REV-241)', () => {
      const HOUR = REFUND_RETRY_SPACING_MS;
      const now = at('2026-11-10T12:00:00Z');
      const ago = (ms: number) => new Date(now.getTime() - ms);
      const refunding = async (paymentIntentId = `pi_${new Types.ObjectId().toHexString()}`) =>
        LotReservation.create({
          tenantId: studioA,
          lotId: new Types.ObjectId(),
          businessId: new Types.ObjectId(),
          auditId: new Types.ObjectId(),
          userId: user,
          amountCents: 5000,
          currency: 'EUR',
          status: 'REFUNDING',
          refundReason: 'invalid_business',
          paymentIntentId,
          expiresAt: ago(10 * HOUR),
        });
      const entry = (
        reservation: { _id: Types.ObjectId; lotId: Types.ObjectId; paymentIntentId?: string },
        type: 'REFUND_CREATED' | 'REFUND_RETRY_CREATED' | 'REFUND_FAILED',
        age: number,
        extra: {
          attempt?: number;
          reason?: string;
          stripeEventId?: string;
          refundId?: string;
        } = {},
      ) =>
        LedgerEntry.create({
          tenantId: studioA,
          reservationId: reservation._id,
          lotId: reservation.lotId,
          type,
          amountCents: 5000,
          currency: 'EUR',
          paymentIntentId: reservation.paymentIntentId,
          createdAt: ago(age),
          ...extra,
        });
      const stateOf = async (id: Types.ObjectId) =>
        refundRetryState(
          await LedgerEntry.find({ reservationId: id }).sort({ createdAt: 1, _id: 1 }).lean(),
          now,
        );

      beforeEach(async () => {
        await LotReservation.deleteMany({});
        await LedgerEntry.collection.deleteMany({});
      });

      it('fixes the limit at three retries an hour apart', () => {
        expect(REFUND_RETRY_LIMIT).toBe(3);
        expect(REFUND_RETRY_SPACING_MS).toBe(3_600_000);
      });

      it('is not due while the failure is under an hour old, and due after it, as attempt 1', async () => {
        const young = await refunding();
        await entry(young, 'REFUND_CREATED', 3 * HOUR, { refundId: 're_young' });
        await entry(young, 'REFUND_FAILED', HOUR - 1000, {
          stripeEventId: 'evt_young',
          refundId: 're_young',
        });
        expect(await stateOf(young._id)).toMatchObject({ due: false, attemptsMade: 0 });
        const old = await refunding();
        await entry(old, 'REFUND_CREATED', 3 * HOUR, { refundId: 're_old' });
        await entry(old, 'REFUND_FAILED', HOUR, { stripeEventId: 'evt_old', refundId: 're_old' });
        expect(await stateOf(old._id)).toMatchObject({
          due: true,
          exhausted: false,
          attemptsMade: 0,
        });
        const due = await listRefundsToRetry(now);
        expect(due).toEqual([
          {
            reservationId: String(old._id),
            paymentIntentId: old.paymentIntentId,
            attempt: 1,
          },
        ]);
      });

      it('never retries a refund still pending at Stripe (the latest entry is a creation)', async () => {
        const first = await refunding();
        await entry(first, 'REFUND_CREATED', 5 * HOUR);
        const retried = await refunding();
        await entry(retried, 'REFUND_CREATED', 9 * HOUR, { refundId: 're_a' });
        await entry(retried, 'REFUND_FAILED', 8 * HOUR, {
          stripeEventId: 'evt_p1',
          refundId: 're_a',
        });
        await entry(retried, 'REFUND_RETRY_CREATED', 6 * HOUR, { attempt: 1, refundId: 're_b' });
        expect(await stateOf(first._id)).toMatchObject({ due: false, exhausted: false });
        expect(await stateOf(retried._id)).toMatchObject({ due: false, attemptsMade: 1 });
        expect(await listRefundsToRetry(now)).toEqual([]);
      });

      it('does not retry a reservation that has no REFUND_CREATED (sweep b owns it)', async () => {
        const r = await refunding();
        await entry(r, 'REFUND_FAILED', 5 * HOUR, { stripeEventId: 'evt_nocreate' });
        expect(await listRefundsToRetry(now)).toEqual([]);
      });

      it('numbers the attempts and is exhausted after three retries, never due again', async () => {
        const r = await refunding();
        await entry(r, 'REFUND_CREATED', 20 * HOUR, { refundId: 're_0' });
        await entry(r, 'REFUND_FAILED', 19 * HOUR, { stripeEventId: 'evt_a0', refundId: 're_0' });
        await entry(r, 'REFUND_RETRY_CREATED', 15 * HOUR, { attempt: 1, refundId: 're_1' });
        await entry(r, 'REFUND_FAILED', 14 * HOUR, { stripeEventId: 'evt_a1', refundId: 're_1' });
        expect(await stateOf(r._id)).toMatchObject({ due: true, attemptsMade: 1 });
        expect((await listRefundsToRetry(now))[0]).toMatchObject({ attempt: 2 });
        // a refused retry writes its own failure with the attempt, no event id
        await entry(r, 'REFUND_FAILED', 10 * HOUR, { attempt: 2, reason: 'charge_disputed' });
        expect((await listRefundsToRetry(now))[0]).toMatchObject({ attempt: 3 });
        await entry(r, 'REFUND_FAILED', 2 * HOUR, { attempt: 3, reason: 'charge_disputed' });
        expect(await stateOf(r._id)).toMatchObject({
          due: false,
          exhausted: true,
          attemptsMade: 3,
        });
        expect(await listRefundsToRetry(now)).toEqual([]);
        expect(await listExhaustedRefunds()).toEqual([
          {
            reservationId: String(r._id),
            tenantId: String(studioA),
            lotId: String(r.lotId),
            amountCents: 5000,
            currency: 'EUR',
            attempts: 3,
            reason: 'charge_disputed',
            lastFailedAt: ago(2 * HOUR),
            paymentIntentId: r.paymentIntentId,
          },
        ]);
      });

      it("is due when the webhook failure was written before the attempt's created entry, and exhausted at attempt 3", async () => {
        const r = await refunding();
        await entry(r, 'REFUND_CREATED', 30 * HOUR, { refundId: 're_0' });
        await entry(r, 'REFUND_FAILED', 29 * HOUR, { stripeEventId: 'evt_b0', refundId: 're_0' });
        // Stripe answered failed and fired the event before the worker appended REFUND_RETRY_CREATED
        await entry(r, 'REFUND_FAILED', 20 * HOUR + 2000, {
          stripeEventId: 'evt_b1',
          refundId: 're_1',
        });
        await entry(r, 'REFUND_RETRY_CREATED', 20 * HOUR, { attempt: 1, refundId: 're_1' });
        expect(await stateOf(r._id)).toMatchObject({
          due: true,
          exhausted: false,
          attemptsMade: 1,
        });
        expect((await listRefundsToRetry(now))[0]).toMatchObject({ attempt: 2 });
        await entry(r, 'REFUND_RETRY_CREATED', 10 * HOUR, { attempt: 2, refundId: 're_2' });
        await entry(r, 'REFUND_FAILED', 10 * HOUR + 2000, {
          stripeEventId: 'evt_b2',
          refundId: 're_2',
        });
        await entry(r, 'REFUND_FAILED', 2 * HOUR + 2000, {
          stripeEventId: 'evt_b3',
          refundId: 're_3',
          reason: 'expired_or_canceled_card',
        });
        await entry(r, 'REFUND_RETRY_CREATED', 2 * HOUR, { attempt: 3, refundId: 're_3' });
        expect(await stateOf(r._id)).toMatchObject({
          due: false,
          exhausted: true,
          attemptsMade: 3,
        });
        expect(await listRefundsToRetry(now)).toEqual([]);
        expect(await listExhaustedRefunds()).toMatchObject([
          { attempts: 3, reason: 'expired_or_canceled_card', lastFailedAt: ago(2 * HOUR + 2000) },
        ]);
      });

      it('ignores a late failure of an older refund while the current attempt is pending', async () => {
        const r = await refunding();
        await entry(r, 'REFUND_CREATED', 9 * HOUR, { refundId: 're_0' });
        await entry(r, 'REFUND_FAILED', 8 * HOUR, { stripeEventId: 'evt_l0', refundId: 're_0' });
        await entry(r, 'REFUND_RETRY_CREATED', 5 * HOUR, { attempt: 1, refundId: 're_1' });
        // the webhook of the first refund arrives again, as a second event, after attempt 1 was created
        await entry(r, 'REFUND_FAILED', 3 * HOUR, { stripeEventId: 'evt_l0b', refundId: 're_0' });
        expect(await stateOf(r._id)).toMatchObject({
          due: false,
          exhausted: false,
          attemptsMade: 1,
        });
        expect(await listRefundsToRetry(now)).toEqual([]);
      });

      it('lists no reservation that is not exhausted, or that finished', async () => {
        const open = await refunding();
        await entry(open, 'REFUND_CREATED', 5 * HOUR, { refundId: 're_open' });
        await entry(open, 'REFUND_FAILED', 4 * HOUR, {
          stripeEventId: 'evt_open',
          refundId: 're_open',
        });
        const done = await refunding();
        await entry(done, 'REFUND_CREATED', 20 * HOUR);
        await entry(done, 'REFUND_FAILED', 2 * HOUR, { attempt: 3, reason: 'x' });
        await LotReservation.updateOne({ _id: done._id }, { status: 'REFUNDED' });
        expect(await listExhaustedRefunds()).toEqual([]);
      });

      it('writes each attempt once: a second retry creation or refusal with the same attempt is a duplicate', async () => {
        const r = await refunding();
        const base = {
          tenantId: studioA,
          reservationId: r._id,
          lotId: r.lotId,
          amountCents: 5000,
          currency: 'EUR',
        };
        const created = { ...base, type: 'REFUND_RETRY_CREATED' as const, attempt: 1 };
        expect((await appendLedgerEntry(created)).duplicate).toBe(false);
        expect((await appendLedgerEntry(created)).duplicate).toBe(true);
        expect((await appendLedgerEntry({ ...created, attempt: 2 })).duplicate).toBe(false);
        const refused = { ...base, type: 'REFUND_FAILED' as const, attempt: 1, reason: 'x' };
        expect((await appendLedgerEntry(refused)).duplicate).toBe(false);
        expect((await appendLedgerEntry(refused)).duplicate).toBe(true);
      });

      it('leaves the webhook REFUND_FAILED (no attempt) as often as Stripe sends one, and refuses an attempt of 0 or 4', async () => {
        const r = await refunding();
        const base = {
          tenantId: studioA,
          reservationId: r._id,
          lotId: r.lotId,
          type: 'REFUND_FAILED' as const,
          amountCents: 5000,
          currency: 'EUR',
        };
        expect((await appendLedgerEntry({ ...base, stripeEventId: 'evt_w1' })).duplicate).toBe(
          false,
        );
        expect((await appendLedgerEntry({ ...base, stripeEventId: 'evt_w2' })).duplicate).toBe(
          false,
        );
        await expect(appendLedgerEntry({ ...base, attempt: 4 })).rejects.toThrow();
        await expect(appendLedgerEntry({ ...base, attempt: 0 })).rejects.toThrow();
      });

      it('still refuses updates and deletes of a retry entry', async () => {
        const r = await refunding();
        const written = await entry(r, 'REFUND_RETRY_CREATED', HOUR, { attempt: 1 });
        await expect(
          LedgerEntry.updateOne({ _id: written._id }, { $set: { attempt: 2 } }),
        ).rejects.toBeInstanceOf(LedgerAppendOnlyError);
        await expect(LedgerEntry.deleteOne({ _id: written._id })).rejects.toBeInstanceOf(
          LedgerAppendOnlyError,
        );
      });

      it('hasRefundCreated is true only once REFUND_CREATED exists', async () => {
        const r = await refunding();
        expect(await hasRefundCreated(r._id)).toBe(false);
        await entry(r, 'REFUND_RETRY_CREATED', HOUR, { attempt: 1 });
        expect(await hasRefundCreated(r._id)).toBe(false);
        await entry(r, 'REFUND_CREATED', 2 * HOUR);
        expect(await hasRefundCreated(String(r._id))).toBe(true);
      });
    });

    describe('inbound lots in the purchase flow (REV-257)', () => {
      const inbound = inboundSettings;
      const consentAt = t0;
      let rSeq = 0;
      const confirmedFor = async (
        business: { _id: Types.ObjectId; domain?: string },
        audit: { _id: Types.ObjectId },
        email = 'owner@shop.example',
      ) => {
        const n = ++rSeq;
        return OwnerRequest.create({
          businessId: business._id,
          auditId: audit._id,
          domain: business.domain ?? 'x.example',
          niche: 'dental',
          city: 'Vilnius',
          status: 'CONFIRMED',
          viewTokenHash: createHash('sha256').update(`pv-${n}`).digest('hex'),
          requesterIpHash: 'b'.repeat(64),
          expiresAt: at('2027-06-01T00:00:00Z'),
          confirmation: {
            email,
            tokenHash: createHash('sha256').update(`pc-${n}`).digest('hex'),
            expiresAt: at('2027-06-01T00:00:00Z'),
            sentAt: at('2026-10-30T00:00:00Z'),
            confirmedAt: at('2026-10-30T01:00:00Z'),
          },
        });
      };
      const consentFor = (requestId: Types.ObjectId | string, now = consentAt) =>
        recordOwnerConsent({
          requestId,
          into: ['CONFIRMED'],
          textVersion: 'v1',
          text: 'I agree for owner@shop.example',
          ipHash: 'c'.repeat(64),
          lotPrice: {
            amountCents: 14900,
            currency: 'EUR',
            need: 0.6,
            band: 'B',
            signals: [{ signal: 'siteEra', value: 4, need: 0.6, weight: 1 }],
          },
          settings: inbound,
          now,
        });
      const invalid = (
        reservationId: Types.ObjectId | string,
        reason?: 'unreachable' | 'closed' | 'redesigned' | 'blocked',
      ) =>
        markReservationInvalid({
          reservationId,
          ...(reason ? { reason } : {}),
          now: at('2026-11-01T00:07:00Z'),
          inbound,
        });
      const storedRequest = async (id: Types.ObjectId) =>
        (await OwnerRequest.collection.findOne({ _id: id })) as Record<string, any>;
      const lotsOf = async (businessId: Types.ObjectId) =>
        (await Lot.collection.find({ businessId }).toArray()) as Record<string, any>[];
      const inboundLotOf = async (businessId: Types.ObjectId) =>
        (await lotsOf(businessId)).find((l) => l.origin === 'INBOUND');

      beforeEach(async () => {
        await OwnerRequest.deleteMany({});
      });

      describe('the RESERVED hook', () => {
        // A platform lot RESERVED by studio A with a consent pending on it
        const pendingSetup = async (email = 'owner@shop.example') => {
          const { business, audit, lot } = await openLot();
          const r = await reserveWithIntent(lot._id);
          const request = await confirmedFor(business, audit, email);
          await consentFor(request._id, at('2026-11-01T00:01:00Z'));
          expect((await storedRequest(request._id)).consent.placement).toBe('PENDING_RESERVATION');
          return { business, audit, lot, r, request };
        };
        const expectSuperseded = async (
          setup: Awaited<ReturnType<typeof pendingSetup>>,
          platformStatus = 'WITHDRAWN',
          platformReason = 'superseded_by_inbound',
        ) => {
          const lots = await lotsOf(setup.business._id);
          const platform = lots.find((l) => String(l._id) === String(setup.lot._id))!;
          expect([platform.status, platform.withdrawReason]).toEqual([
            platformStatus,
            platformReason,
          ]);
          const created = lots.find((l) => l.origin === 'INBOUND')!;
          expect(created).toMatchObject({ status: 'OPEN', live: true, priceCents: 14900 });
          const doc = await storedRequest(setup.request._id);
          expect(doc.consent.placement).toBe('LOT_CREATED');
          expect(String(doc.lotId)).toBe(String(created._id));
        };

        it('expireLotReservation: the reopened platform lot is superseded and the inbound lot is created in the same transaction', async () => {
          const setup = await pendingSetup();
          expect(
            (
              await expireLotReservation(setup.r.reservation._id, {
                now: at('2026-11-01T00:11:00Z'),
                inbound,
              })
            ).ended,
          ).toBe(true);
          await expectSuperseded(setup);
        });

        it('cancelLotReservation: the same', async () => {
          const setup = await pendingSetup();
          expect(
            (await cancelLotReservation(setup.r.reservation._id, studioA, { inbound })).ended,
          ).toBe(true);
          await expectSuperseded(setup);
        });

        it('markReservationPaid with an amount mismatch: the same', async () => {
          const setup = await pendingSetup();
          const out = await pay(setup.r.paymentIntentId, { amountCents: 4999 });
          expect(out.outcome).toBe('refund');
          await expectSuperseded(setup);
        });

        it('markReservationInvalid verification_failed: the same', async () => {
          const setup = await pendingSetup();
          await pay(setup.r.paymentIntentId);
          expect((await invalid(setup.r.reservation._id)).moved).toBe(true);
          await expectSuperseded(setup);
        });

        it('markReservationInvalid invalid_business: the platform lot stays WITHDRAWN invalid_business and the inbound lot is created', async () => {
          const setup = await pendingSetup();
          await pay(setup.r.paymentIntentId);
          expect((await invalid(setup.r.reservation._id, 'closed')).moved).toBe(true);
          await expectSuperseded(setup, 'WITHDRAWN', 'invalid_business');
        });

        it('completeLotPurchase granted: the platform lot is SOLD, the consent is LINKED_TO_RIGHT to the buyer PURCHASE right, the buyer lead shows the consent, no inbound lot', async () => {
          const setup = await pendingSetup();
          const out = await payAndGrant(setup.r);
          expect(out.outcome).toBe('granted');
          if (out.outcome !== 'granted') return;
          expect(await inboundLotOf(setup.business._id)).toBeUndefined();
          const platform = (await lotsOf(setup.business._id))[0]!;
          expect(platform.status).toBe('SOLD');
          const doc = await storedRequest(setup.request._id);
          expect(doc.consent.placement).toBe('LINKED_TO_RIGHT');
          expect(String(doc.rightId)).toBe(String(out.right._id));
          const lead = (await Lead.collection.findOne({ _id: out.lead._id })) as Record<
            string,
            any
          >;
          expect(String(lead.ownerRequestId)).toBe(String(setup.request._id));
          expect(lead.ownerConsentEmail).toBe('owner@shop.example');
          // The buyer's own contact address (from the audit) is not replaced by the owner's
          expect(lead.contactEmail).toBe('owner@buy.test');
          const right = (await ContactRight.collection.findOne({ _id: out.right._id })) as Record<
            string,
            any
          >;
          expect([right.source, String(right.ownerRequestId)]).toEqual([
            'PURCHASE',
            String(setup.request._id),
          ]);
        });

        it('completeLotPurchase opted out after consent: refund, platform lot WITHDRAWN, consent BLOCKED_OPTED_OUT, no inbound lot', async () => {
          const setup = await pendingSetup();
          await pay(setup.r.paymentIntentId);
          await recordBusinessOptOut({
            businessId: setup.business._id,
            recipientEmail: 'optout@shop.example',
            unsubscribableStatuses: ['AUDITED'],
            withdrawLotStatuses: ['DRAFT', 'OPEN', 'RESERVED'],
            now: at('2026-11-01T00:05:30Z'),
          });
          const out = await grant(setup.r.reservation._id);
          expect(out).toMatchObject({ outcome: 'refund', reason: 'opted_out' });
          expect(await inboundLotOf(setup.business._id)).toBeUndefined();
          expect((await storedRequest(setup.request._id)).consent.placement).toBe(
            'BLOCKED_OPTED_OUT',
          );
        });

        it('completeLotPurchase refused by the grant: the refund transaction withdraws the lot and the hook creates the inbound lot', async () => {
          const setup = await pendingSetup();
          await pay(setup.r.paymentIntentId);
          // The studio lead's address (from the audit) is suppressed, so the grant is refused while the business is not opted out
          await SuppressedAddress.create({ hash: hashAddress('owner@buy.test') });
          const out = await grant(setup.r.reservation._id);
          expect(out).toMatchObject({ outcome: 'refund', reason: 'opted_out' });
          await expectSuperseded(setup, 'WITHDRAWN', 'opted_out');
          expect((await storedRequest(setup.request._id)).consent.placement).toBe('LOT_CREATED');
        });

        it('an expired reservation whose lot was withdrawn by an opt-out still resolves the pending consent', async () => {
          const setup = await pendingSetup();
          await recordBusinessOptOut({
            businessId: setup.business._id,
            recipientEmail: 'optout@shop.example',
            unsubscribableStatuses: ['AUDITED'],
            withdrawLotStatuses: ['DRAFT', 'OPEN', 'RESERVED'],
            now: at('2026-11-01T00:02:00Z'),
          });
          await expireLotReservation(setup.r.reservation._id, {
            now: at('2026-11-01T00:11:00Z'),
            inbound,
          });
          expect((await storedRequest(setup.request._id)).consent.placement).toBe(
            'BLOCKED_OPTED_OUT',
          );
          expect(await inboundLotOf(setup.business._id)).toBeUndefined();
        });

        it('without a pending consent the functions behave exactly as before', async () => {
          const { business, lot } = await openLot();
          const r = await reserveWithIntent(lot._id);
          expect(
            (
              await expireLotReservation(r.reservation._id, {
                now: at('2026-11-01T00:11:00Z'),
                inbound,
              })
            ).ended,
          ).toBe(true);
          const lots = await lotsOf(business._id);
          expect(lots).toHaveLength(1);
          expect(lots[0]!.status).toBe('OPEN');
        });

        it('a pending consent of a request that is no longer CONSENTED is not placed', async () => {
          const setup = await pendingSetup();
          await OwnerRequest.updateOne(
            { _id: setup.request._id },
            { $set: { status: 'WITHDRAWN' } },
          );
          await expireLotReservation(setup.r.reservation._id, {
            now: at('2026-11-01T00:11:00Z'),
            inbound,
          });
          expect(await inboundLotOf(setup.business._id)).toBeUndefined();
          const platform = (await lotsOf(setup.business._id))[0]!;
          expect(platform.status).toBe('OPEN');
          expect((await storedRequest(setup.request._id)).consent.placement).toBe(
            'PENDING_RESERVATION',
          );
        });
      });

      describe('the RESERVED hook against a concurrent consent (write skew)', () => {
        // The consent and the reservation's end read each other's state but, without a shared write, never conflict:
        // the outcome must be PENDING with a RESERVED lot, or LOT_CREATED with an inbound lot, never PENDING with an OPEN lot
        const rounds = 10;
        const race = async (end: (reservationId: Types.ObjectId) => Promise<unknown>) => {
          for (let i = 0; i < rounds; i++) {
            const { business, audit, lot } = await openLot();
            const r = await reserveWithIntent(lot._id);
            const request = await confirmedFor(business, audit);
            await Promise.all([
              consentFor(request._id, at('2026-11-01T00:01:00Z')),
              end(r.reservation._id),
            ]);
            const doc = await storedRequest(request._id);
            const lots = await lotsOf(business._id);
            const platform = lots.find((l) => String(l._id) === String(lot._id))!;
            const created = lots.find((l) => l.origin === 'INBOUND');
            if (doc.consent.placement === 'PENDING_RESERVATION') {
              expect(platform.status, `round ${i}`).toBe('RESERVED');
              expect(created).toBeUndefined();
            } else {
              expect(doc.consent.placement, `round ${i}`).toBe('LOT_CREATED');
              expect(created, `round ${i}`).toMatchObject({ status: 'OPEN', live: true });
              expect(String(doc.lotId)).toBe(String(created!._id));
            }
          }
        };

        it('a consent racing expireLotReservation is never left pending on an OPEN lot', async () => {
          await race((id) =>
            expireLotReservation(id, { now: at('2026-11-01T00:11:00Z'), inbound }),
          );
        });

        it('a consent racing cancelLotReservation is never left pending on an OPEN lot', async () => {
          await race((id) => cancelLotReservation(id, studioA, { inbound }));
        });
      });

      describe('buying an inbound lot', () => {
        const OWNER = 'owner@shop.example';
        // A consented, released INBOUND lot; the buyer pays its fixed price
        const inboundLot = async (email = OWNER) => {
          // The platform OPEN lot of the business is replaced by the consent
          const { business, audit } = await openLot();
          const request = await confirmedFor(business, audit, email);
          await consentFor(request._id);
          const lot = (await inboundLotOf(business._id))!;
          await Lot.updateOne(
            { _id: lot._id },
            { $set: { releaseAt: at('2026-10-31T00:00:00Z') } },
          );
          return { business, audit, request, lot };
        };
        const buyInbound = async (lotId: Types.ObjectId, tenantId = studioA) => {
          const { reservation } = await reserve(lotId, tenantId);
          const paymentIntentId = `pi_in_${++piSeq}`;
          await attachPaymentIntent(reservation._id, paymentIntentId);
          const paid = await pay(paymentIntentId, { amountCents: 14900 });
          if (paid.outcome !== 'paid') throw new Error(`not paid: ${paid.outcome}`);
          return { reservation, paymentIntentId };
        };

        it('completeLotPurchase grants an INBOUND right with ownerRequestId; the request gets rightId', async () => {
          const { request, lot } = await inboundLot();
          const bought = await buyInbound(lot._id);
          const out = await grant(bought.reservation._id);
          expect(out.outcome).toBe('granted');
          if (out.outcome !== 'granted') return;
          const right = (await ContactRight.collection.findOne({ _id: out.right._id })) as Record<
            string,
            any
          >;
          expect([right.source, String(right.ownerRequestId)]).toEqual([
            'INBOUND',
            String(request._id),
          ]);
          expect(String((await storedRequest(request._id)).rightId)).toBe(String(out.right._id));
          expect(
            ((await Lot.collection.findOne({ _id: lot._id })) as Record<string, any>).status,
          ).toBe('SOLD');
        });

        it('a new buyer lead gets contactEmail = the confirmed address, the consent fields and no email-guessed tag', async () => {
          const { request, lot } = await inboundLot();
          const bought = await buyInbound(lot._id);
          const out = await grant(bought.reservation._id);
          if (out.outcome !== 'granted') throw new Error('not granted');
          const lead = (await Lead.collection.findOne({ _id: out.lead._id })) as Record<
            string,
            any
          >;
          expect(lead).toMatchObject({
            status: 'AUDITED',
            contactEmail: OWNER,
            ownerConsentEmail: OWNER,
            tags: ['purchased'],
          });
          expect(String(lead.ownerRequestId)).toBe(String(request._id));
          expect(lead.ownerConsentedAt).toEqual(consentAt);
        });

        it('an existing UNSUBSCRIBED buyer lead returns to AUDITED through the new edge, loses the unsubscribed tag and outreachError, and gets the confirmed address', async () => {
          const { business, lot } = await inboundLot();
          const existing = await Lead.create({
            tenantId: studioA,
            businessId: business._id,
            businessName: 'Buy Co',
            originalUrl: 'https://buy.example',
            domain: business.domain,
            niche: 'dental',
            status: 'UNSUBSCRIBED',
            tags: ['purchased', 'unsubscribed', EMAIL_GUESSED_TAG],
            contactEmail: 'info@buy.example',
            outreachError: { code: 'CONTACT_OPTED_OUT', message: 'opted out', at: t0 },
          });
          const bought = await buyInbound(lot._id);
          const out = await grant(bought.reservation._id);
          if (out.outcome !== 'granted') throw new Error('not granted');
          const lead = (await Lead.collection.findOne({ _id: existing._id })) as Record<
            string,
            any
          >;
          expect(lead.status).toBe('AUDITED');
          expect(lead.tags).toEqual(['purchased']);
          expect(lead.outreachError).toBeUndefined();
          expect(lead.contactEmail).toBe(OWNER);
        });

        it('an existing buyer lead in another status keeps its status and gets the confirmed address', async () => {
          const { business, lot } = await inboundLot();
          const existing = await Lead.create({
            tenantId: studioA,
            businessId: business._id,
            businessName: 'Buy Co',
            originalUrl: 'https://buy.example',
            domain: business.domain,
            niche: 'dental',
            status: 'REJECTED',
            contactEmail: 'info@buy.example',
          });
          const bought = await buyInbound(lot._id);
          const out = await grant(bought.reservation._id);
          if (out.outcome !== 'granted') throw new Error('not granted');
          const lead = (await Lead.collection.findOne({ _id: existing._id })) as Record<
            string,
            any
          >;
          expect([lead.status, lead.contactEmail, lead.ownerConsentEmail]).toEqual([
            'REJECTED',
            OWNER,
            OWNER,
          ]);
        });

        it('exactly-once grant for an inbound lot: five concurrent completeLotPurchase calls give one right, one lead and four already_done', async () => {
          const { business, lot } = await inboundLot();
          const bought = await buyInbound(lot._id);
          const outs = await Promise.all(
            Array.from({ length: 5 }, () => grant(bought.reservation._id)),
          );
          expect(outs.filter((o) => o.outcome === 'granted')).toHaveLength(1);
          expect(outs.filter((o) => o.outcome === 'already_done')).toHaveLength(4);
          expect(
            await ContactRight.countDocuments({ businessId: business._id, source: 'INBOUND' }),
          ).toBe(1);
          expect(await Lead.countDocuments({ businessId: business._id })).toBe(1);
        });

        it('an inbound grant whose request is no longer CONSENTED is refused and refunded (opted_out)', async () => {
          const { business, request, lot } = await inboundLot();
          const bought = await buyInbound(lot._id);
          await OwnerRequest.updateOne({ _id: request._id }, { $set: { status: 'WITHDRAWN' } });
          expect(await grant(bought.reservation._id)).toMatchObject({
            outcome: 'refund',
            reason: 'opted_out',
          });
          expect(await ContactRight.countDocuments({ businessId: business._id })).toBe(0);
          expect(await Lead.countDocuments({ businessId: business._id })).toBe(0);
          expect(
            ((await Lot.collection.findOne({ _id: lot._id })) as Record<string, any>).status,
          ).toBe('WITHDRAWN');
        });

        // REV-258: the owner's withdrawal against the sale of the inbound lot
        const withdrawInbound = async (requestId: Types.ObjectId) => {
          const withdrawToken = generateOwnerToken();
          await OwnerRequest.updateOne(
            { _id: requestId },
            { $set: { 'confirmation.withdrawTokenHash': hashOwnerToken(withdrawToken) } },
          );
          return withdrawOwnerConsent({
            withdrawToken,
            into: ['CONSENTED'],
            withdrawLotStatuses: ['DRAFT', 'OPEN', 'RESERVED'],
            now: at('2026-11-01T00:06:30Z'),
            unsubscribableStatuses: [
              'QUEUED',
              'AUDITING',
              'AUDITED',
              'GENERATING',
              'NEEDS_APPROVAL',
              'SCHEDULED',
              'SENT',
              'OPENED',
              'CLICKED',
              'ENGAGED',
            ],
          });
        };

        it('withdrawal while the inbound lot is being paid for (PAID): completeLotPurchase refuses and refunds in full (opted_out) (REV-258)', async () => {
          const { business, request, lot } = await inboundLot();
          const bought = await buyInbound(lot._id);
          expect((await withdrawInbound(request._id)).withdrawn).toBe(true);
          expect(await grant(bought.reservation._id)).toMatchObject({
            outcome: 'refund',
            reason: 'opted_out',
          });
          expect(await ContactRight.countDocuments({ businessId: business._id })).toBe(0);
          expect(await RightRefund.countDocuments()).toBe(0);
        });

        it('withdrawal racing completeLotPurchase: either a full refund of the reservation or a granted right that is ended at once with a pro-rata refund, never a kept payment without a right (REV-258)', async () => {
          for (let round = 0; round < 10; round++) {
            const { business, request, lot } = await inboundLot();
            const bought = await buyInbound(lot._id);
            const [granted] = await Promise.all([
              grant(bought.reservation._id),
              withdrawInbound(request._id),
            ]);
            const right = await ContactRight.findOne({ businessId: business._id }).lean();
            if (granted.outcome === 'granted') {
              expect(right?.endedAt).toBeDefined();
              const rows = await RightRefund.find({ businessId: business._id }).lean();
              expect(rows).toHaveLength(1);
              expect(rows[0]).toMatchObject({ cause: 'owner_withdrawal', priceCents: 14900 });
            } else {
              expect(granted).toMatchObject({ outcome: 'refund', reason: 'opted_out' });
              expect(right).toBeNull();
              expect(await RightRefund.countDocuments({ businessId: business._id })).toBe(0);
            }
          }
        }, 120_000);

        it('the confirmed address suppressed again after consent: grant refused, refund opted_out', async () => {
          const { business, lot } = await inboundLot();
          const bought = await buyInbound(lot._id);
          await SuppressedAddress.create({ hash: hashAddress(OWNER) });
          expect(await grant(bought.reservation._id)).toMatchObject({
            outcome: 'refund',
            reason: 'opted_out',
          });
          expect(await ContactRight.countDocuments({ businessId: business._id })).toBe(0);
        });

        it('INBOUND rights count toward MAX_PURCHASED_RIGHTS_PER_STUDIO', async () => {
          const { lot } = await openLot();
          const base = {
            tenantId: studioA,
            grantedAt: t0,
            expiresAt: at('2026-11-10T00:00:00Z'),
            cooldownUntil: at('2026-12-10T00:00:00Z'),
          };
          await ContactRight.create([
            {
              ...base,
              businessId: new Types.ObjectId(),
              leadId: new Types.ObjectId(),
              source: 'INBOUND',
            },
            {
              ...base,
              businessId: new Types.ObjectId(),
              leadId: new Types.ObjectId(),
              source: 'PURCHASE',
            },
          ]);
          await expect(reserve(lot._id, studioA, { maxPurchasedRights: 2 })).rejects.toMatchObject({
            code: 'RIGHTS_LIMIT_REACHED',
          });
        });

        it('reserveLot hands the lot origin to priceOf and charges the stored price of an inbound lot', async () => {
          const { lot } = await inboundLot();
          const seen: unknown[] = [];
          const { reservation } = await reserve(lot._id, studioA, {
            priceOf: (l: { priceCents: number; origin?: string }) => {
              seen.push(l.origin);
              return l.origin === 'INBOUND' ? l.priceCents : 1000;
            },
          });
          expect(seen).toEqual(['INBOUND']);
          expect(reservation.amountCents).toBe(14900);
        });
      });

      describe('Add lead and a live inbound lot', () => {
        const add = (domain: string, now = t0) =>
          addLeadToBusiness({
            tenantId: studioA,
            lead: {
              businessName: 'Buy Co',
              originalUrl: `https://${domain}`,
              domain,
              niche: 'dental',
              status: 'QUEUED',
            },
            deriveFromAudit: derive,
            contactRight: { durations, source: 'ADD_LEAD', now, heldMinutes: 15 },
            withdrawLots: { statuses: ['DRAFT', 'OPEN'], now },
          });

        it('Add lead of a business with an OPEN inbound lot (released or not) is refused held with no date and the lot stays', async () => {
          const { business, request, lot } = await (async () => {
            const made = await openLot();
            const request = await confirmedFor(made.business, made.audit);
            await consentFor(request._id);
            return { ...made, request, lot: (await inboundLotOf(made.business._id))! };
          })();
          // Not yet released
          await expect(add(business.domain)).rejects.toMatchObject({
            code: 'CONTACT_RIGHT_REFUSED',
            reason: 'held',
            until: undefined,
          });
          // Released
          await Lot.updateOne(
            { _id: lot._id },
            { $set: { releaseAt: at('2026-10-31T00:00:00Z') } },
          );
          await expect(add(business.domain)).rejects.toMatchObject({
            code: 'CONTACT_RIGHT_REFUSED',
            reason: 'held',
            until: undefined,
          });
          expect(
            ((await Lot.collection.findOne({ _id: lot._id })) as Record<string, any>).status,
          ).toBe('OPEN');
          expect(await Lead.countDocuments({ businessId: business._id })).toBe(0);
          expect(request.status).toBe('CONFIRMED');
        });

        it('Add lead still withdraws a DRAFT/OPEN platform lot (REV-232 ruling unchanged)', async () => {
          const { business, lot } = await openLot();
          await add(business.domain);
          expect(
            ((await Lot.collection.findOne({ _id: lot._id })) as Record<string, any>)
              .withdrawReason,
          ).toBe('claimed_by_studio');
        });

        it('consent racing Add lead: either the consent links to the new right or Add lead is refused held, never both a hold and an inbound lot', async () => {
          for (let round = 0; round < 10; round++) {
            const made = await openLot();
            const request = await confirmedFor(made.business, made.audit);
            const [added] = await Promise.allSettled([
              add(made.business.domain),
              consentFor(request._id),
            ]);
            const live = (await lotsOf(made.business._id)).filter((l) => l.live);
            const placement = (await storedRequest(request._id)).consent.placement;
            if (added.status === 'fulfilled') {
              expect([placement, live.length]).toEqual(['LINKED_TO_RIGHT', 0]);
            } else {
              expect(added.reason).toMatchObject({ code: 'CONTACT_RIGHT_REFUSED', reason: 'held' });
              expect([placement, live.map((l) => l.origin)]).toEqual(['LOT_CREATED', ['INBOUND']]);
            }
          }
        }, 120_000);
      });
    });
  });
  describe('owner address confirmation (REV-255)', () => {
    const RECORD_INTO = ['AUDITED', 'CONFIRMATION_SENT'] as const;
    const CONFIRM_INTO = ['CONFIRMATION_SENT'] as const;
    const message = {
      from: 'Revamp <no-reply@revampdemo.com>',
      subject: 'Confirm your address for example.com',
      text: (token: string) => `Open https://app.test/check/confirm#${token}`,
      html: (token: string) => `<a href="https://app.test/check/confirm#${token}">Confirm</a>`,
    };
    const base = () => ({
      businessId: new Types.ObjectId(),
      auditId: new Types.ObjectId(),
      domain: 'example.com',
      niche: 'dental' as const,
      city: 'Vilnius',
      auditStatus: 'COMPLETED' as const,
      requesterIp: '203.0.113.9',
      ipHashKey: 'test-ip-hash-key',
      ttlDays: 30,
    });
    const tokenOf = (text: string): string => /#([A-Za-z0-9_-]{43})/.exec(text)![1]!;
    const record = (
      requestId: unknown,
      email = 'info@example.com',
      extra: { now?: Date; into?: readonly ('AUDITED' | 'CONFIRMATION_SENT' | 'AUDITING')[] } = {},
    ) =>
      recordOwnerConfirmation({
        requestId: requestId as Types.ObjectId,
        email,
        message,
        ttlHours: 24,
        into: extra.into ?? RECORD_INTO,
        ...(extra.now ? { now: extra.now } : {}),
      });

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-owner-confirm-test' });
      await OwnerRequest.init();
      await PlatformEmail.init();
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await OwnerRequest.deleteMany({});
      await PlatformEmail.deleteMany({});
    });

    it('recordOwnerConfirmation stores the SHA-256 of a new withdrawal token and passes the raw token to the message builders only (REV-258)', async () => {
      const seen: string[] = [];
      const withMessage = {
        ...message,
        text: (token: string, _expiresAt: Date, withdrawToken: string) =>
          `confirm #${token} withdraw #${withdrawToken}`,
        html: (token: string, _expiresAt: Date, withdrawToken: string) => {
          seen.push(withdrawToken);
          return `<a>${token}</a><a>${withdrawToken}</a>`;
        },
      };
      const { request } = await createOwnerRequest(base());
      const out = await recordOwnerConfirmation({
        requestId: request._id,
        email: 'info@example.com',
        message: withMessage,
        ttlHours: 24,
        into: RECORD_INTO,
      });
      const [, confirmToken, withdrawToken] =
        /confirm #([A-Za-z0-9_-]{43}) withdraw #([A-Za-z0-9_-]{43})/.exec(out!.email.text)!;
      expect(withdrawToken).not.toBe(confirmToken);
      expect(seen).toEqual([withdrawToken]);
      const stored = (await OwnerRequest.collection.findOne({ _id: request._id })) as Record<
        string,
        any
      >;
      expect(stored.confirmation.withdrawTokenHash).toBe(hashOwnerToken(withdrawToken!));
      expect(JSON.stringify(stored)).not.toContain(withdrawToken!);
    });

    it('a resend replaces the withdrawal token: the old one no longer finds the request (REV-258)', async () => {
      const withMessage = {
        ...message,
        text: (_t: string, _e: Date, w: string) => `w #${w}`,
        html: (_t: string, _e: Date, w: string) => `w #${w}`,
      };
      const { request } = await createOwnerRequest(base());
      const first = await recordOwnerConfirmation({
        requestId: request._id,
        email: 'a@example.com',
        message: withMessage,
        ttlHours: 24,
        into: RECORD_INTO,
      });
      const second = await recordOwnerConfirmation({
        requestId: request._id,
        email: 'b@example.com',
        message: withMessage,
        ttlHours: 24,
        into: RECORD_INTO,
      });
      const oldToken = tokenOf(first!.email.text);
      const newToken = tokenOf(second!.email.text);
      expect(oldToken).not.toBe(newToken);
      expect(await findOwnerRequestByWithdrawToken(oldToken)).toBeNull();
      expect(String((await findOwnerRequestByWithdrawToken(newToken))?._id)).toBe(
        String(request._id),
      );
    });

    it('records the confirmation from AUDITED: status, a hashed token, and a simulated message holding the raw token', async () => {
      const now = at('2026-11-30T10:00:00.000Z');
      const { request } = await createOwnerRequest({ ...base(), now });
      const result = await record(request._id, 'Info@Example.com', { now });
      expect(result).not.toBeNull();
      expect(result!.request.status).toBe('CONFIRMATION_SENT');
      expect(result!.request.confirmation?.email).toBe('info@example.com');
      expect(result!.request.confirmation?.expiresAt.toISOString()).toBe(
        '2026-12-01T10:00:00.000Z',
      );
      expect(result!.email.deliveryMode).toBe('SIMULATED');
      expect(result!.email.kind).toBe('OWNER_CONFIRMATION');
      expect(result!.email.to).toBe('info@example.com');
      expect(result!.email.ownerRequestId.toString()).toBe(request._id.toString());
      const token = tokenOf(result!.email.text);
      expect(result!.email.html).toContain(token);
      expect(result!.request.confirmation?.tokenHash).toBe(hashOwnerToken(token));
      const raw = (await OwnerRequest.collection.findOne({ _id: request._id })) as Record<
        string,
        unknown
      >;
      expect(JSON.stringify(raw)).not.toContain(token);
    });

    it('replaces the token on a resend, so the old link stops working (stale link)', async () => {
      const { request } = await createOwnerRequest(base());
      const first = await record(request._id, 'a@example.com');
      const second = await record(request._id, 'b@example.com');
      expect(second!.request.status).toBe('CONFIRMATION_SENT');
      expect(second!.request.confirmation?.email).toBe('b@example.com');
      expect(await PlatformEmail.countDocuments({ ownerRequestId: request._id })).toBe(2);
      expect(
        await confirmOwnerAddress(tokenOf(first!.email.text), { into: CONFIRM_INTO }),
      ).toBeNull();
      expect((await OwnerRequest.findById(request._id))?.status).toBe('CONFIRMATION_SENT');
      expect(
        await confirmOwnerAddress(tokenOf(second!.email.text), { into: CONFIRM_INTO }),
      ).not.toBeNull();
    });

    it('records nothing from AUDITING, CONFIRMED or an expired request, and writes no message', async () => {
      const auditing = await createOwnerRequest({ ...base(), auditStatus: 'QUEUED' });
      expect(await record(auditing.request._id)).toBeNull();
      const confirmed = await createOwnerRequest(base());
      await OwnerRequest.updateOne(
        { _id: confirmed.request._id },
        { $set: { status: 'CONFIRMED' } },
      );
      expect(await record(confirmed.request._id)).toBeNull();
      const old = await createOwnerRequest(base());
      expect(
        await record(old.request._id, 'info@example.com', {
          now: new Date(old.request.expiresAt.getTime() + 1),
        }),
      ).toBeNull();
      expect(await PlatformEmail.countDocuments({})).toBe(0);
      expect((await OwnerRequest.findById(old.request._id))?.status).toBe('AUDITED');
    });

    it('confirms with the right token: CONFIRMED with confirmedAt', async () => {
      const { request } = await createOwnerRequest(base());
      const recorded = await record(request._id);
      const now = new Date();
      const confirmed = await confirmOwnerAddress(tokenOf(recorded!.email.text), {
        into: CONFIRM_INTO,
        now,
      });
      expect(confirmed?.status).toBe('CONFIRMED');
      expect(confirmed?.confirmation?.confirmedAt?.getTime()).toBe(now.getTime());
      expect((await OwnerRequest.findById(request._id))?.status).toBe('CONFIRMED');
    });

    it('answers null for an unknown token and for the same token twice', async () => {
      const { request } = await createOwnerRequest(base());
      const token = tokenOf((await record(request._id))!.email.text);
      expect(await confirmOwnerAddress('x'.repeat(43), { into: CONFIRM_INTO })).toBeNull();
      expect(await confirmOwnerAddress(token, { into: CONFIRM_INTO })).not.toBeNull();
      expect(await confirmOwnerAddress(token, { into: CONFIRM_INTO })).toBeNull();
    });

    it('lets exactly one of two racing confirms win', async () => {
      const { request } = await createOwnerRequest(base());
      const token = tokenOf((await record(request._id))!.email.text);
      const results = await Promise.all([
        confirmOwnerAddress(token, { into: CONFIRM_INTO }),
        confirmOwnerAddress(token, { into: CONFIRM_INTO }),
      ]);
      expect(results.filter((r) => r !== null)).toHaveLength(1);
    });

    it('refuses a token past its own expiry and one past the request expiry', async () => {
      const { request } = await createOwnerRequest(base());
      const token = tokenOf((await record(request._id))!.email.text);
      const stored = (await OwnerRequest.findById(request._id))!;
      expect(
        await confirmOwnerAddress(token, {
          into: CONFIRM_INTO,
          now: new Date(stored.confirmation!.expiresAt.getTime() + 1),
        }),
      ).toBeNull();
      // A token still inside its 24 hours, on a request that expires sooner
      await OwnerRequest.updateOne(
        { _id: request._id },
        { $set: { expiresAt: new Date(Date.now() + 1000) } },
      );
      expect(
        await confirmOwnerAddress(token, { into: CONFIRM_INTO, now: new Date(Date.now() + 5000) }),
      ).toBeNull();
      expect((await OwnerRequest.findById(request._id))?.status).toBe('CONFIRMATION_SENT');
    });

    it('refuses a token whose request is no longer in a status that may confirm', async () => {
      const { request } = await createOwnerRequest(base());
      const token = tokenOf((await record(request._id))!.email.text);
      await OwnerRequest.updateOne({ _id: request._id }, { $set: { status: 'EXPIRED' } });
      expect(await confirmOwnerAddress(token, { into: CONFIRM_INTO })).toBeNull();
    });

    it('lists the outbox newest first, paged', async () => {
      const { request } = await createOwnerRequest(base());
      for (let i = 0; i < 5; i++)
        await record(request._id, `u${i}@example.com`, { now: new Date(Date.now() + i) });
      const page1 = await listPlatformEmails({ page: 1, limit: 2 });
      const page3 = await listPlatformEmails({ page: 3, limit: 2 });
      expect(page1.total).toBe(5);
      expect(page1.items.map((m) => m.to)).toEqual(['u4@example.com', 'u3@example.com']);
      expect(page3.items.map((m) => m.to)).toEqual(['u0@example.com']);
    });

    it('refuses a message over 20000 characters and an unknown kind', async () => {
      const bad = {
        kind: 'OWNER_CONFIRMATION',
        deliveryMode: 'SIMULATED',
        from: 'a',
        to: 'b',
        subject: 's',
        text: 't',
        html: 'h',
        ownerRequestId: new Types.ObjectId(),
      };
      await expect(PlatformEmail.create({ ...bad, text: 'x'.repeat(20001) })).rejects.toThrow(
        /text/,
      );
      await expect(PlatformEmail.create({ ...bad, kind: 'OTHER' })).rejects.toThrow(/kind/);
      await expect(PlatformEmail.create({ ...bad, deliveryMode: undefined })).rejects.toThrow(
        /deliveryMode/,
      );
    });
  });

  describe('owner previews (REV-256)', () => {
    // The caller passes the status sets of the tables; these are the ones the tables give
    const REQUEST_OK = ['CONFIRMED', 'CONSENTED'] as const;
    const EXPIRABLE = ['AUDITING', 'AUDITED', 'FAILED', 'CONFIRMATION_SENT', 'CONFIRMED'] as const;
    const INTO_QUEUED = ['FAILED'] as const;
    const INTO_GENERATING = ['QUEUED', 'WAITING', 'GENERATING'] as const;
    const INTO_READY = ['QUEUED', 'WAITING', 'GENERATING'] as const;
    const INTO_FAILED = ['QUEUED', 'WAITING', 'GENERATING'] as const;
    const INTO_WAITING = ['QUEUED', 'WAITING'] as const;
    const INTO_DELETED = ['QUEUED', 'WAITING', 'GENERATING', 'READY', 'FAILED'] as const;
    const base = (businessId = new Types.ObjectId()) => ({
      businessId,
      auditId: new Types.ObjectId(),
      domain: 'example.com',
      niche: 'dental' as const,
      city: 'Vilnius',
      auditStatus: 'COMPLETED' as const,
      requesterIp: '203.0.113.9',
      ipHashKey: 'test-ip-hash-key',
      ttlDays: 30,
    });
    const confirmed = async (
      opts: { businessId?: Types.ObjectId; now?: Date; ttlDays?: number } = {},
    ) => {
      const { request } = await createOwnerRequest({
        ...base(opts.businessId),
        ttlDays: opts.ttlDays ?? 30,
        ...(opts.now ? { now: opts.now } : {}),
      });
      await OwnerRequest.updateOne({ _id: request._id }, { $set: { status: 'CONFIRMED' } });
      return request;
    };
    const storage = (id: Types.ObjectId) =>
      `owner-previews/${id.toString()}/${'A'.repeat(22)}/index.html`;
    const readyAt = async (
      requestId: Types.ObjectId,
      when: Date,
      extra: Record<string, unknown> = {},
    ) => {
      await OwnerRequest.updateOne(
        { _id: requestId },
        {
          $set: {
            preview: {
              status: 'READY',
              attempts: 1,
              queuedAt: when,
              readyAt: when,
              storagePath: storage(requestId),
              url: 'http://files/x',
              ...extra,
            },
          },
        },
      );
    };
    const stored = async (id: Types.ObjectId) =>
      (await OwnerRequest.collection.findOne({ _id: id })) as Record<string, any>;

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-owner-preview-test' });
      await OwnerRequest.init();
      await Lead.init();
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await OwnerRequest.deleteMany({});
      await Lead.deleteMany({});
    });

    it('queueOwnerPreview runs once', async () => {
      const request = await confirmed();
      const results = await Promise.all([
        queueOwnerPreview(request._id, { requestStatuses: REQUEST_OK, expirable: EXPIRABLE }),
        queueOwnerPreview(request._id, { requestStatuses: REQUEST_OK, expirable: EXPIRABLE }),
      ]);
      expect(results.filter((r) => r !== null)).toHaveLength(1);
      const doc = await stored(request._id);
      expect(doc.preview.status).toBe('QUEUED');
      expect(doc.preview.attempts).toBe(0);
    });

    it('queueOwnerPreview refuses an AUDITED, an EXPIRED and a past-expiresAt request', async () => {
      const audited = (await createOwnerRequest(base())).request;
      const expired = await confirmed();
      await OwnerRequest.updateOne({ _id: expired._id }, { $set: { status: 'EXPIRED' } });
      const past = await confirmed({ now: at('2026-01-01T00:00:00.000Z'), ttlDays: 1 });
      for (const r of [audited, expired, past]) {
        expect(
          await queueOwnerPreview(r._id, {
            requestStatuses: REQUEST_OK,
            expirable: EXPIRABLE,
            now: at('2026-12-01T00:00:00.000Z'),
          }),
        ).toBeNull();
        expect((await stored(r._id)).preview).toBeUndefined();
      }
    });

    it('retryOwnerPreview moves FAILED to QUEUED below the limit and refuses at the limit', async () => {
      const request = await confirmed();
      await OwnerRequest.updateOne(
        { _id: request._id },
        {
          $set: {
            preview: {
              status: 'FAILED',
              attempts: 3,
              queuedAt: new Date(),
              error: { code: 'call_failed', message: 'x', at: new Date() },
            },
          },
        },
      );
      const opts = {
        into: INTO_QUEUED,
        requestStatuses: REQUEST_OK,
        expirable: EXPIRABLE,
        maxAttempts: 3,
      };
      expect(await retryOwnerPreview(request._id, opts)).toBeNull();
      await OwnerRequest.updateOne({ _id: request._id }, { $set: { 'preview.attempts': 1 } });
      const retried = await retryOwnerPreview(request._id, opts);
      expect(retried?.preview?.status).toBe('QUEUED');
      expect(retried?.preview?.error).toBeUndefined();
      expect((await stored(request._id)).preview.error).toBeUndefined();
      // a second retry while QUEUED matches nothing
      expect(await retryOwnerPreview(request._id, opts)).toBeNull();
    });

    it('retryOwnerPreview refuses a demo_data failure', async () => {
      const request = await confirmed();
      await OwnerRequest.updateOne(
        { _id: request._id },
        {
          $set: {
            preview: {
              status: 'FAILED',
              attempts: 0,
              queuedAt: new Date(),
              error: { code: 'demo_data', message: 'x', at: new Date() },
            },
          },
        },
      );
      expect(
        await retryOwnerPreview(request._id, {
          into: INTO_QUEUED,
          requestStatuses: REQUEST_OK,
          expirable: EXPIRABLE,
          maxAttempts: 3,
        }),
      ).toBeNull();
    });

    it('claimOwnerPreview increments attempts and refuses READY', async () => {
      const request = await confirmed();
      await queueOwnerPreview(request._id, { requestStatuses: REQUEST_OK, expirable: EXPIRABLE });
      const first = await claimOwnerPreview(request._id, {
        into: INTO_GENERATING,
        requestStatuses: REQUEST_OK,
        expirable: EXPIRABLE,
      });
      expect(first?.preview?.status).toBe('GENERATING');
      expect(first?.preview?.attempts).toBe(1);
      expect(first?.preview?.startedAt).toBeInstanceOf(Date);
      await readyAt(request._id, new Date());
      expect(
        await claimOwnerPreview(request._id, {
          into: INTO_GENERATING,
          requestStatuses: REQUEST_OK,
          expirable: EXPIRABLE,
        }),
      ).toBeNull();
    });

    it('markOwnerPreviewWaiting sets the time and failOwnerPreview cuts the message', async () => {
      const request = await confirmed();
      await queueOwnerPreview(request._id, { requestStatuses: REQUEST_OK, expirable: EXPIRABLE });
      const until = at('2026-12-04T00:00:00.000Z');
      const waiting = await markOwnerPreviewWaiting(request._id, until, { into: INTO_WAITING });
      expect(waiting?.preview?.status).toBe('WAITING');
      expect(waiting?.preview?.waitingUntil?.toISOString()).toBe(until.toISOString());
      const failed = await failOwnerPreview(request._id, {
        code: 'call_failed',
        message: 'm'.repeat(500),
        into: INTO_FAILED,
      });
      expect(failed?.preview?.status).toBe('FAILED');
      expect(failed?.preview?.error?.message).toHaveLength(300);
      expect((await stored(request._id)).preview.waitingUntil).toBeUndefined();
      // READY is not failable
      await readyAt(request._id, new Date());
      expect(
        await failOwnerPreview(request._id, { code: 'stalled', message: 'x', into: INTO_FAILED }),
      ).toBeNull();
    });

    it('finishOwnerPreview sets READY, and refuses an expired request', async () => {
      const request = await confirmed();
      await queueOwnerPreview(request._id, { requestStatuses: REQUEST_OK, expirable: EXPIRABLE });
      await claimOwnerPreview(request._id, {
        into: INTO_GENERATING,
        requestStatuses: REQUEST_OK,
        expirable: EXPIRABLE,
      });
      const done = await finishOwnerPreview(request._id, {
        storagePath: storage(request._id),
        url: 'http://files/x',
        into: INTO_READY,
        requestStatuses: REQUEST_OK,
        expirable: EXPIRABLE,
      });
      expect(done?.preview?.status).toBe('READY');
      expect(done?.preview?.url).toBe('http://files/x');

      const late = await confirmed({ now: at('2026-01-01T00:00:00.000Z'), ttlDays: 1 });
      await OwnerRequest.updateOne(
        { _id: late._id },
        { $set: { preview: { status: 'GENERATING', attempts: 1, queuedAt: new Date() } } },
      );
      expect(
        await finishOwnerPreview(late._id, {
          storagePath: storage(late._id),
          url: 'u',
          into: INTO_READY,
          requestStatuses: REQUEST_OK,
          expirable: EXPIRABLE,
          now: at('2026-12-01T00:00:00.000Z'),
        }),
      ).toBeNull();
      expect((await stored(late._id)).preview.status).toBe('GENERATING');
    });

    it('findReusableOwnerPreview returns the newest READY preview of the business within the window', async () => {
      const now = at('2026-12-03T12:00:00.000Z');
      const day = 24 * 60 * 60 * 1000;
      const businessId = new Types.ObjectId();
      const recent = await confirmed({ businessId, now });
      const old = await confirmed({ businessId, now });
      const failed = await confirmed({ businessId, now });
      const self = await confirmed({ businessId, now });
      const other = await confirmed({ now });
      const expired = await confirmed({ businessId, now });
      await readyAt(recent._id, new Date(now.getTime() - 10 * day));
      await readyAt(old._id, new Date(now.getTime() - 40 * day));
      await OwnerRequest.updateOne(
        { _id: failed._id },
        { $set: { preview: { status: 'FAILED', attempts: 1, queuedAt: now } } },
      );
      await readyAt(other._id, new Date(now.getTime() - 1 * day));
      await readyAt(expired._id, new Date(now.getTime() - 2 * day));
      await OwnerRequest.updateOne({ _id: expired._id }, { $set: { status: 'EXPIRED' } });
      await readyAt(self._id, new Date(now.getTime() - 1 * day));

      const found = await findReusableOwnerPreview({
        businessId,
        excludeRequestId: self._id,
        since: new Date(now.getTime() - 30 * day),
        now,
      });
      expect(found?._id.toString()).toBe(recent._id.toString());
      expect(
        await findReusableOwnerPreview({
          businessId,
          excludeRequestId: recent._id,
          since: new Date(now.getTime() - 0.5 * day),
          now,
        }),
      ).toBeNull();
    });

    describe('owner standards offer (REV-302)', () => {
      const standards = {
        checks: { metaDescription: false, title: true },
        failed: ['metaDescription' as const],
        fixes: [
          { check: 'metaDescription' as const, snippet: '<meta name="description" content="x">' },
        ],
        scoreBefore: 70,
        scoreAfter: 90,
      };
      const offerOpts = (over: Record<string, unknown> = {}) => ({
        reasons: ['complexity:internal_pages:32'],
        standards,
        into: INTO_READY,
        requestStatuses: REQUEST_OK,
        expirable: EXPIRABLE,
        ...over,
      });
      const queuedRequest = async (opts: Parameters<typeof confirmed>[0] = {}) => {
        const request = await confirmed(opts);
        await OwnerRequest.updateOne(
          { _id: request._id },
          { $set: { preview: { status: 'QUEUED', attempts: 0, queuedAt: new Date() } } },
        );
        return request;
      };

      it('stores the offer and moves a QUEUED preview to READY without a page', async () => {
        const request = await queuedRequest();
        const done = await finishOwnerStandardsOffer(request._id, offerOpts());
        expect(done?.preview?.status).toBe('READY');
        expect(done?.preview?.kind).toBe('standards');
        expect(done?.preview?.reasons).toEqual(['complexity:internal_pages:32']);
        const doc = await stored(request._id);
        expect(doc.preview.standards.failed).toEqual(['metaDescription']);
        expect(doc.preview.standards.scoreAfter).toBe(90);
        expect(doc.preview.url).toBeUndefined();
        expect(doc.preview.storagePath).toBeUndefined();
        expect(doc.preview.readyAt).toBeInstanceOf(Date);
      });

      it('writes nothing on an expired or withdrawn request', async () => {
        const late = await queuedRequest({ now: at('2026-01-01T00:00:00.000Z'), ttlDays: 1 });
        expect(
          await finishOwnerStandardsOffer(
            late._id,
            offerOpts({ now: at('2026-12-01T00:00:00.000Z') }),
          ),
        ).toBeNull();
        expect((await stored(late._id)).preview.status).toBe('QUEUED');
        const withdrawn = await queuedRequest();
        await OwnerRequest.updateOne({ _id: withdrawn._id }, { $set: { status: 'WITHDRAWN' } });
        expect(await finishOwnerStandardsOffer(withdrawn._id, offerOpts())).toBeNull();
        expect((await stored(withdrawn._id)).preview.status).toBe('QUEUED');
      });

      it('is not reused and not swept', async () => {
        const businessId = new Types.ObjectId();
        const request = await queuedRequest({ businessId });
        await finishOwnerStandardsOffer(request._id, offerOpts());
        expect(
          await findReusableOwnerPreview({
            businessId,
            excludeRequestId: new Types.ObjectId(),
            since: new Date(Date.now() - 1000 * 60 * 60 * 24),
          }),
        ).toBeNull();
        await OwnerRequest.updateOne({ _id: request._id }, { $set: { status: 'EXPIRED' } });
        expect(
          await ownerPreviewsToDelete(100, { requestStatuses: ['EXPIRED', 'WITHDRAWN'] }),
        ).toHaveLength(0);
      });

      it('clears an earlier error and the waiting time', async () => {
        const request = await confirmed();
        await OwnerRequest.updateOne(
          { _id: request._id },
          {
            $set: {
              preview: {
                status: 'WAITING',
                attempts: 1,
                queuedAt: new Date(),
                waitingUntil: new Date(),
                error: { code: 'call_failed', message: 'x', at: new Date() },
              },
            },
          },
        );
        await finishOwnerStandardsOffer(request._id, offerOpts());
        const doc = await stored(request._id);
        expect(doc.preview.error).toBeUndefined();
        expect(doc.preview.waitingUntil).toBeUndefined();
      });
    });

    it('expireOwnerRequests expires only expirable requests past expiresAt', async () => {
      const past = at('2026-01-01T00:00:00.000Z');
      const now = at('2026-12-01T00:00:00.000Z');
      const confirmedOld = await confirmed({ now: past, ttlDays: 1 });
      const consentedOld = await confirmed({ now: past, ttlDays: 1 });
      await OwnerRequest.updateOne({ _id: consentedOld._id }, { $set: { status: 'CONSENTED' } });
      const fresh = await confirmed({ now });
      const count = await expireOwnerRequests({
        expirable: ['AUDITING', 'AUDITED', 'CONFIRMATION_SENT', 'CONFIRMED', 'FAILED'],
        now,
      });
      expect(count).toBe(1);
      expect((await stored(confirmedOld._id)).status).toBe('EXPIRED');
      expect((await stored(consentedOld._id)).status).toBe('CONSENTED');
      expect((await stored(fresh._id)).status).toBe('CONFIRMED');
    });

    it('ownerPreviewsToDelete lists EXPIRED requests with files that are not yet deleted, and markOwnerPreviewDeleted closes them', async () => {
      const a = await confirmed();
      const b = await confirmed();
      const c = await confirmed();
      for (const r of [a, b, c]) await readyAt(r._id, new Date());
      await OwnerRequest.updateMany(
        { _id: { $in: [a._id, b._id] } },
        { $set: { status: 'EXPIRED' } },
      );
      await OwnerRequest.updateOne({ _id: b._id }, { $set: { 'preview.status': 'DELETED' } });
      const list = await ownerPreviewsToDelete(10, { requestStatuses: ['EXPIRED'] });
      expect(list.map((r) => r._id.toString())).toEqual([a._id.toString()]);
      const done = await markOwnerPreviewDeleted(a._id, { into: INTO_DELETED });
      expect(done?.preview?.status).toBe('DELETED');
      expect(done?.preview?.url).toBeUndefined();
      expect(done?.preview?.deletedAt).toBeInstanceOf(Date);
      expect(await ownerPreviewsToDelete(10, { requestStatuses: ['EXPIRED'] })).toHaveLength(0);
    });

    it('ownerPreviewsToDelete with requestStatuses EXPIRED and WITHDRAWN returns the prototypes of both, never a CONSENTED one (REV-258)', async () => {
      const expired = await confirmed();
      const withdrawn = await confirmed();
      const consented = await confirmed();
      for (const r of [expired, withdrawn, consented]) await readyAt(r._id, new Date());
      await OwnerRequest.updateOne({ _id: expired._id }, { $set: { status: 'EXPIRED' } });
      await OwnerRequest.updateOne({ _id: withdrawn._id }, { $set: { status: 'WITHDRAWN' } });
      await OwnerRequest.updateOne({ _id: consented._id }, { $set: { status: 'CONSENTED' } });
      const both = await ownerPreviewsToDelete(10, { requestStatuses: ['EXPIRED', 'WITHDRAWN'] });
      expect(both.map((r) => r._id.toString()).sort()).toEqual(
        [expired._id.toString(), withdrawn._id.toString()].sort(),
      );
      const onlyExpired = await ownerPreviewsToDelete(10, { requestStatuses: ['EXPIRED'] });
      expect(onlyExpired.map((r) => r._id.toString())).toEqual([expired._id.toString()]);
    });

    it('the recovery filter matches CONFIRMED QUEUED and WAITING previews, and businessHasDemoLead finds a demo-seed lead', async () => {
      const queued = await confirmed();
      const waiting = await confirmed();
      const generating = await confirmed();
      await OwnerRequest.updateOne(
        { _id: queued._id },
        { $set: { preview: { status: 'QUEUED', attempts: 0, queuedAt: new Date() } } },
      );
      await OwnerRequest.updateOne(
        { _id: waiting._id },
        { $set: { preview: { status: 'WAITING', attempts: 0, queuedAt: new Date() } } },
      );
      await OwnerRequest.updateOne(
        { _id: generating._id },
        { $set: { preview: { status: 'GENERATING', attempts: 1, queuedAt: new Date() } } },
      );
      const consented = await confirmed();
      await OwnerRequest.updateOne(
        { _id: consented._id },
        {
          $set: {
            status: 'CONSENTED',
            preview: { status: 'QUEUED', attempts: 0, queuedAt: new Date() },
          },
        },
      );
      const filter = ownerPreviewRecoveryFilter(new Date(), {
        previewStatuses: ['QUEUED', 'WAITING'],
        requestStatuses: ['CONFIRMED', 'CONSENTED'],
        expirable: EXPIRABLE,
      });
      const ids = (await OwnerRequest.find(filter)).map((r) => r._id.toString()).sort();
      expect(ids).toEqual(
        [queued._id.toString(), waiting._id.toString(), consented._id.toString()].sort(),
      );

      const businessId = queued.businessId;
      expect(await businessHasDemoLead(businessId)).toBe(false);
      await Lead.create({
        tenantId: new Types.ObjectId(),
        businessId,
        businessName: 'Seed',
        originalUrl: 'https://seed.test',
        domain: 'seed.test',
        niche: 'dental',
        tags: ['demo-seed'],
      });
      expect(await businessHasDemoLead(businessId)).toBe(true);
      expect(await businessHasDemoLead(new Types.ObjectId())).toBe(false);
    });

    it('refuses a storage path that is not an owner-previews key', async () => {
      const request = await confirmed();
      await expect(
        OwnerRequest.updateOne(
          { _id: request._id },
          {
            $set: {
              preview: { status: 'READY', attempts: 1, queuedAt: new Date(), storagePath: '../x' },
            },
          },
          { runValidators: true },
        ),
      ).rejects.toThrow(/storagePath/);
    });

    describe('a CONSENTED request past expiresAt (REV-257)', () => {
      const past = at('2026-12-01T00:00:00Z');
      const after = at('2026-12-02T00:00:00Z');
      // A request made 30 days before `past` expires at `past`
      const made = async (status: 'CONFIRMED' | 'CONSENTED') => {
        const request = await confirmed({ now: at('2026-11-01T00:00:00Z'), ttlDays: 30 });
        await OwnerRequest.updateOne({ _id: request._id }, { $set: { status, expiresAt: past } });
        return request;
      };

      it('claimOwnerPreview claims a QUEUED preview of a CONSENTED request past expiresAt', async () => {
        const request = await made('CONSENTED');
        await OwnerRequest.updateOne(
          { _id: request._id },
          { $set: { preview: { status: 'QUEUED', attempts: 0, queuedAt: past } } },
        );
        const claimed = await claimOwnerPreview(request._id, {
          into: INTO_GENERATING,
          requestStatuses: REQUEST_OK,
          expirable: EXPIRABLE,
          now: after,
        });
        expect(claimed?.preview?.status).toBe('GENERATING');
      });

      it('queueOwnerPreview queues the CONSENTED request past expiresAt', async () => {
        const request = await made('CONSENTED');
        const queued = await queueOwnerPreview(request._id, {
          requestStatuses: REQUEST_OK,
          expirable: EXPIRABLE,
          now: after,
        });
        expect(queued?.preview?.status).toBe('QUEUED');
      });

      it('finishOwnerPreview finishes it', async () => {
        const request = await made('CONSENTED');
        await OwnerRequest.updateOne(
          { _id: request._id },
          { $set: { preview: { status: 'GENERATING', attempts: 1, queuedAt: past } } },
        );
        const done = await finishOwnerPreview(request._id, {
          storagePath: storage(request._id),
          url: 'http://files/x',
          into: INTO_READY,
          requestStatuses: REQUEST_OK,
          expirable: EXPIRABLE,
          now: after,
        });
        expect(done?.preview?.status).toBe('READY');
      });

      it('retryOwnerPreview retries its FAILED preview', async () => {
        const request = await made('CONSENTED');
        await OwnerRequest.updateOne(
          { _id: request._id },
          {
            $set: {
              preview: {
                status: 'FAILED',
                attempts: 1,
                queuedAt: past,
                error: { code: 'call_failed', message: 'x', at: past },
              },
            },
          },
        );
        const retried = await retryOwnerPreview(request._id, {
          into: INTO_QUEUED,
          requestStatuses: REQUEST_OK,
          expirable: EXPIRABLE,
          maxAttempts: 3,
          now: after,
        });
        expect(retried?.preview?.status).toBe('QUEUED');
      });

      it('ownerPreviewRecoveryFilter includes it', async () => {
        const request = await made('CONSENTED');
        await OwnerRequest.updateOne(
          { _id: request._id },
          { $set: { preview: { status: 'QUEUED', attempts: 0, queuedAt: past } } },
        );
        const found = await OwnerRequest.find(
          ownerPreviewRecoveryFilter(after, {
            previewStatuses: ['QUEUED', 'WAITING', 'GENERATING'],
            requestStatuses: REQUEST_OK,
            expirable: EXPIRABLE,
          }),
        );
        expect(found.map((r) => String(r._id))).toEqual([String(request._id)]);
      });

      it('a CONFIRMED request past expiresAt is still refused by all four', async () => {
        const request = await made('CONFIRMED');
        const opts = { requestStatuses: REQUEST_OK, expirable: EXPIRABLE, now: after };
        expect(await queueOwnerPreview(request._id, opts)).toBeNull();
        await OwnerRequest.updateOne(
          { _id: request._id },
          { $set: { preview: { status: 'QUEUED', attempts: 0, queuedAt: past } } },
        );
        expect(await claimOwnerPreview(request._id, { ...opts, into: INTO_GENERATING })).toBeNull();
        expect(
          await finishOwnerPreview(request._id, {
            ...opts,
            storagePath: storage(request._id),
            url: 'http://files/x',
            into: INTO_READY,
          }),
        ).toBeNull();
        await OwnerRequest.updateOne(
          { _id: request._id },
          { $set: { 'preview.status': 'FAILED' } },
        );
        expect(
          await retryOwnerPreview(request._id, { ...opts, into: INTO_QUEUED, maxAttempts: 3 }),
        ).toBeNull();
        const found = await OwnerRequest.find(
          ownerPreviewRecoveryFilter(after, {
            previewStatuses: ['QUEUED', 'FAILED'],
            requestStatuses: REQUEST_OK,
            expirable: EXPIRABLE,
          }),
        );
        expect(found).toHaveLength(0);
      });
    });
  });

  describe('partial refunds on opt-out (REV-258)', () => {
    const day = 24 * 60 * 60 * 1000;
    const grantedAt = at('2026-11-01T00:00:00Z');
    const optOutAt = new Date(grantedAt.getTime() + 30 * day);
    const durations = { rightDays: 90, cooldownDays: 30 };
    const statuses = [
      'QUEUED',
      'AUDITING',
      'AUDITED',
      'GENERATING',
      'NEEDS_APPROVAL',
      'SCHEDULED',
      'SENT',
      'OPENED',
      'CLICKED',
      'ENGAGED',
    ] as const;
    const studio = new Types.ObjectId();
    const optOutInput = (businessId: Types.ObjectId, over: Record<string, unknown> = {}) => ({
      businessId,
      recipientEmail: 'owner@example.com',
      unsubscribableStatuses: statuses,
      now: optOutAt,
      ...over,
    });
    const intoCreated = ['PENDING'] as const;
    const intoSucceeded = ['CREATED'] as const;
    const intoFailed = ['PENDING', 'CREATED', 'SUCCEEDED'] as const;

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-partial-refund-test' });
      await Promise.all([
        Business.init(),
        Lead.init(),
        EmailCampaign.init(),
        ContactRight.init(),
        SuppressedAddress.init(),
        RightRefund.init(),
        LedgerEntry.init(),
        LotReservation.init(),
      ]);
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await Promise.all([
        Business.deleteMany({}),
        Lead.deleteMany({}),
        EmailCampaign.deleteMany({}),
        ContactRight.deleteMany({}),
        SuppressedAddress.deleteMany({}),
        RightRefund.deleteMany({}),
        LedgerEntry.collection.deleteMany({}),
        LotReservation.deleteMany({}),
      ]);
    });

    /** A business held by `source`, a SUCCEEDED reservation of `price` for a right granted at `grantedAt` */
    const setup = async (
      source: 'PURCHASE' | 'INBOUND' | 'ADD_LEAD' | 'MIGRATION',
      opts: { reservation?: boolean; price?: number } = {},
    ) => {
      const n = new Types.ObjectId().toString();
      const business = await Business.create({
        domain: `pr-${n}.test`,
        originalUrl: `https://pr-${n}.test`,
        businessName: 'PR',
      });
      const lead = await Lead.create({
        businessName: 'PR',
        originalUrl: 'https://pr.test',
        domain: `pr-${n}.test`,
        businessId: business._id,
        tenantId: studio,
        status: 'SCHEDULED',
      });
      const granted = await grantContactRight({
        tenantId: studio,
        businessId: business._id,
        leadId: lead._id,
        source,
        durations,
        now: grantedAt,
      });
      if (!granted.granted) throw new Error('grant refused');
      const right = granted.right;
      let reservation;
      if (opts.reservation !== false) {
        reservation = await LotReservation.create({
          tenantId: studio,
          lotId: new Types.ObjectId(),
          businessId: business._id,
          auditId: new Types.ObjectId(),
          userId: new Types.ObjectId(),
          amountCents: opts.price ?? 14900,
          currency: 'EUR',
          status: 'SUCCEEDED',
          paymentIntentId: `pi_${n}`,
          expiresAt: grantedAt,
          rightId: right._id,
        });
      }
      return { business, lead, right, reservation };
    };

    describe('optOutInSession', () => {
      it('ending an active PURCHASE right writes one PENDING RightRefund with the reservation, price, clock and cause opt_out, in the same transaction', async () => {
        const { business, right, reservation } = await setup('PURCHASE');
        const result = await recordBusinessOptOut(optOutInput(business._id));
        expect(result.rightEnded).toBe(true);
        const rows = await RightRefund.find({}).lean();
        expect(rows).toHaveLength(1);
        const row = rows[0]!;
        expect(row).toMatchObject({
          status: 'PENDING',
          cause: 'opt_out',
          priceCents: 14900,
          currency: 'EUR',
          paymentIntentId: reservation!.paymentIntentId,
        });
        expect(String(row.rightId)).toBe(String(right._id));
        expect(String(row.reservationId)).toBe(String(reservation!._id));
        expect(String(row.lotId)).toBe(String(reservation!.lotId));
        expect(String(row.tenantId)).toBe(String(studio));
        expect(String(row.businessId)).toBe(String(business._id));
        expect(row.clock).toEqual({ grantedAt, expiresAt: right.expiresAt, endedAt: optOutAt });
        expect(row.amountCents).toBe(
          proRataRefundCents({
            priceCents: 14900,
            grantedAt,
            expiresAt: right.expiresAt,
            endedAt: optOutAt,
          }),
        );
        expect(row.amountCents).toBe(9933);
        expect(result.rightRefund).toEqual({ id: String(row._id), tenantId: String(studio) });
      });

      it('an INBOUND right is refunded the same way', async () => {
        const { business } = await setup('INBOUND');
        await recordBusinessOptOut(optOutInput(business._id, { cause: 'owner_withdrawal' }));
        const rows = await RightRefund.find({}).lean();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ cause: 'owner_withdrawal', status: 'PENDING' });
      });

      it('an ADD_LEAD or MIGRATION right writes no row', async () => {
        for (const source of ['ADD_LEAD', 'MIGRATION'] as const) {
          const { business } = await setup(source, { reservation: false });
          const result = await recordBusinessOptOut(optOutInput(business._id));
          expect(result.rightEnded).toBe(true);
          expect(result.rightRefund).toBeUndefined();
        }
        expect(await RightRefund.countDocuments()).toBe(0);
      });

      it('a right with under one cent left writes no row (zero amount)', async () => {
        const { business, right } = await setup('PURCHASE');
        const result = await recordBusinessOptOut(
          optOutInput(business._id, { now: new Date(right.expiresAt.getTime() - 1) }),
        );
        expect(result.rightEnded).toBe(true);
        expect(result.rightRefund).toBeUndefined();
        expect(await RightRefund.countDocuments()).toBe(0);
      });

      it('an expired right is not ended and writes no row', async () => {
        const { business, right } = await setup('PURCHASE');
        const result = await recordBusinessOptOut(
          optOutInput(business._id, { now: new Date(right.expiresAt.getTime() + day) }),
        );
        expect(result.rightEnded).toBe(false);
        expect(await RightRefund.countDocuments()).toBe(0);
        expect((await ContactRight.findById(right._id).lean())?.endedAt).toBeUndefined();
      });

      it('a repeat opt-out writes no second row and reports no refund', async () => {
        const { business } = await setup('PURCHASE');
        await recordBusinessOptOut(optOutInput(business._id));
        const again = await recordBusinessOptOut(
          optOutInput(business._id, { now: new Date(optOutAt.getTime() + day) }),
        );
        expect(again.rightRefund).toBeUndefined();
        expect(await RightRefund.countDocuments()).toBe(1);
      });

      it('a failing write after the row aborts everything: no row, the right not ended, the business not opted out', async () => {
        const { business, right } = await setup('PURCHASE');
        const spy = vi.spyOn(Lead, 'updateMany').mockRejectedValueOnce(new Error('boom'));
        try {
          await expect(recordBusinessOptOut(optOutInput(business._id))).rejects.toThrow('boom');
        } finally {
          spy.mockRestore();
        }
        expect(await RightRefund.countDocuments()).toBe(0);
        expect((await ContactRight.findById(right._id).lean())?.endedAt).toBeUndefined();
        expect((await Business.findById(business._id).lean())?.optedOutAt).toBeUndefined();
        expect(await SuppressedAddress.countDocuments()).toBe(0);
      });

      it('a purchased right without a SUCCEEDED reservation is ended, writes no row and logs the right id only', async () => {
        const { business, right } = await setup('PURCHASE', { reservation: false });
        const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
          const result = await recordBusinessOptOut(optOutInput(business._id));
          expect(result.rightEnded).toBe(true);
          expect(result.rightRefund).toBeUndefined();
          const logged = JSON.stringify(spy.mock.calls);
          expect(logged).toContain(String(right._id));
          expect(logged).not.toContain('owner@example.com');
        } finally {
          spy.mockRestore();
        }
        expect(await RightRefund.countDocuments()).toBe(0);
      });

      it('the business document is written even when it was already opted out', async () => {
        const { business } = await setup('ADD_LEAD', { reservation: false });
        await recordBusinessOptOut(optOutInput(business._id));
        const later = new Date(optOutAt.getTime() + day);
        await recordBusinessOptOut(optOutInput(business._id, { now: later }));
        const stored = await Business.findById(business._id).lean();
        expect(stored?.updatedAt).toEqual(later);
        expect(stored?.optedOutAt).toEqual(optOutAt);
      });

      it('optOutInSession runs inside the caller transaction: the caller aborting undoes the row', async () => {
        const { business, right } = await setup('PURCHASE');
        await expect(
          mongoose.connection.transaction(async (session) => {
            const out = await optOutInSession(
              optOutInput(business._id) as never,
              session,
              optOutAt,
            );
            expect(out.rightRefund).toBeDefined();
            throw new Error('abort');
          }),
        ).rejects.toThrow('abort');
        expect(await RightRefund.countDocuments()).toBe(0);
        expect((await ContactRight.findById(right._id).lean())?.endedAt).toBeUndefined();
      });

      it('an unsubscribe and a withdrawal at once: exactly one RightRefund', async () => {
        for (let i = 0; i < 10; i++) {
          const { business, right } = await setup('PURCHASE');
          const [a, b] = await Promise.all([
            recordBusinessOptOut(optOutInput(business._id)),
            recordBusinessOptOut(optOutInput(business._id, { cause: 'owner_withdrawal' })),
          ]);
          expect(await RightRefund.countDocuments({ rightId: right._id })).toBe(1);
          expect([a.rightRefund, b.rightRefund].filter(Boolean)).toHaveLength(1);
        }
      });
    });

    describe('refund status moves', () => {
      const pending = async () => {
        const { business, reservation } = await setup('PURCHASE');
        const result = await recordBusinessOptOut(optOutInput(business._id));
        return { id: result.rightRefund!.id, reservation: reservation! };
      };
      const ledger = (reservationId: unknown) =>
        LedgerEntry.find({ reservationId }).sort({ createdAt: 1 }).lean();

      it('markRightRefundCreated moves PENDING to CREATED with refundId and appends PARTIAL_REFUND_CREATED (amount, reservation, lot, studio, cause as reason)', async () => {
        const { id, reservation } = await pending();
        const row = await markRightRefundCreated({
          id,
          refundId: 're_1',
          into: intoCreated,
          now: optOutAt,
        });
        expect(row).toMatchObject({ status: 'CREATED', refundId: 're_1' });
        expect(row?.refundCreatedAt).toEqual(optOutAt);
        const entries = await ledger(reservation._id);
        expect(entries).toHaveLength(1);
        expect(entries[0]).toMatchObject({
          type: 'PARTIAL_REFUND_CREATED',
          amountCents: 9933,
          currency: 'EUR',
          refundId: 're_1',
          reason: 'opt_out',
          paymentIntentId: reservation.paymentIntentId,
        });
        expect(String(entries[0]!.tenantId)).toBe(String(studio));
        expect(String(entries[0]!.lotId)).toBe(String(reservation.lotId));
      });

      it('a second markRightRefundCreated writes nothing and returns null', async () => {
        const { id, reservation } = await pending();
        await markRightRefundCreated({ id, refundId: 're_1', into: intoCreated });
        expect(
          await markRightRefundCreated({ id, refundId: 're_2', into: intoCreated }),
        ).toBeNull();
        expect(await ledger(reservation._id)).toHaveLength(1);
        expect((await RightRefund.findById(id).lean())?.refundId).toBe('re_1');
      });

      it('markRightRefundSucceeded by refundId moves CREATED to SUCCEEDED with settledAt and appends PARTIAL_REFUND_SUCCEEDED with the event id', async () => {
        const { id, reservation } = await pending();
        await markRightRefundCreated({ id, refundId: 're_1', into: intoCreated });
        const row = await markRightRefundSucceeded({
          refundId: 're_1',
          stripeEventId: 'evt_1',
          into: intoSucceeded,
          now: optOutAt,
        });
        expect(row).toMatchObject({ status: 'SUCCEEDED' });
        expect(row?.settledAt).toEqual(optOutAt);
        const entries = await ledger(reservation._id);
        expect(entries.map((e) => e.type)).toEqual([
          'PARTIAL_REFUND_CREATED',
          'PARTIAL_REFUND_SUCCEEDED',
        ]);
        expect(entries[1]).toMatchObject({
          stripeEventId: 'evt_1',
          amountCents: 9933,
          refundId: 're_1',
        });
      });

      it('a replayed succeeded event writes nothing', async () => {
        const { id, reservation } = await pending();
        await markRightRefundCreated({ id, refundId: 're_1', into: intoCreated });
        await markRightRefundSucceeded({
          refundId: 're_1',
          stripeEventId: 'evt_1',
          into: intoSucceeded,
        });
        expect(
          await markRightRefundSucceeded({
            refundId: 're_1',
            stripeEventId: 'evt_1',
            into: intoSucceeded,
          }),
        ).toBeNull();
        expect(await ledger(reservation._id)).toHaveLength(2);
      });

      it('markRightRefundFailed from PENDING (no refund id) and from CREATED appends PARTIAL_REFUND_FAILED with the failure reason', async () => {
        const first = await pending();
        const failedPending = await markRightRefundFailed({
          id: first.id,
          failure: { code: 'no_payment', message: 'no payment intent' },
          into: intoFailed,
          now: optOutAt,
        });
        expect(failedPending).toMatchObject({
          status: 'FAILED',
          failure: { code: 'no_payment', message: 'no payment intent' },
        });
        expect(failedPending?.failure?.at).toEqual(optOutAt);
        expect((await ledger(first.reservation._id)).map((e) => [e.type, e.reason])).toEqual([
          ['PARTIAL_REFUND_FAILED', 'no_payment'],
        ]);

        const second = await pending();
        await markRightRefundCreated({ id: second.id, refundId: 're_9', into: intoCreated });
        const failedCreated = await markRightRefundFailed({
          refundId: 're_9',
          failure: { code: 'stripe_failed', message: 'card closed' },
          stripeEventId: 'evt_9',
          into: intoFailed,
        });
        expect(failedCreated?.status).toBe('FAILED');
        const entries = await ledger(second.reservation._id);
        expect(entries.map((e) => e.type)).toEqual([
          'PARTIAL_REFUND_CREATED',
          'PARTIAL_REFUND_FAILED',
        ]);
        expect(entries[1]).toMatchObject({ reason: 'stripe_failed', stripeEventId: 'evt_9' });
      });

      it('a SUCCEEDED refund that later fails moves to FAILED with a PARTIAL_REFUND_FAILED entry (item 3)', async () => {
        const a = await pending();
        await markRightRefundCreated({ id: a.id, refundId: 're_s', into: intoCreated });
        await markRightRefundSucceeded({ refundId: 're_s', into: intoSucceeded });
        const failed = await markRightRefundFailed({
          refundId: 're_s',
          failure: { code: 'stripe_failed', message: 'bounced' },
          into: intoFailed,
        });
        expect(failed?.status).toBe('FAILED');
        expect((await ledger(a.reservation._id)).map((e) => e.type)).toEqual([
          'PARTIAL_REFUND_CREATED',
          'PARTIAL_REFUND_SUCCEEDED',
          'PARTIAL_REFUND_FAILED',
        ]);
      });

      it('createdRightRefundsToCheck returns CREATED rows older than the cutoff only (item 4)', async () => {
        const stuck = await pending();
        const fresh = await pending();
        const waiting = await pending();
        for (const [row, refundId] of [
          [stuck, 're_k1'],
          [fresh, 're_k2'],
        ] as const)
          await markRightRefundCreated({ id: row.id, refundId, into: intoCreated });
        await RightRefund.collection.updateOne(
          { _id: new Types.ObjectId(stuck.id) },
          { $set: { updatedAt: at('2026-12-01T00:00:00Z') } },
        );
        await RightRefund.collection.updateOne(
          { _id: new Types.ObjectId(fresh.id) },
          { $set: { updatedAt: at('2026-12-01T02:00:00Z') } },
        );
        await RightRefund.collection.updateOne(
          { _id: new Types.ObjectId(waiting.id) },
          { $set: { updatedAt: at('2026-12-01T00:00:00Z') } },
        );
        const rows = await createdRightRefundsToCheck(at('2026-12-01T01:00:00Z'));
        expect(rows.map((r) => String(r._id))).toEqual([stuck.id]);
        expect(await createdRightRefundsToCheck(at('2026-12-01T01:00:00Z'), 0)).toEqual([]);
      });

      it('FAILED never moves again, and SUCCEEDED only to FAILED', async () => {
        const a = await pending();
        await markRightRefundCreated({ id: a.id, refundId: 're_a', into: intoCreated });
        await markRightRefundSucceeded({ refundId: 're_a', into: intoSucceeded });
        const b = await pending();
        await markRightRefundFailed({
          id: b.id,
          failure: { code: 'x', message: 'y' },
          into: intoFailed,
        });
        expect(
          await markRightRefundCreated({ id: b.id, refundId: 're_b', into: intoCreated }),
        ).toBeNull();
        expect(
          await markRightRefundSucceeded({ refundId: 're_b', into: intoSucceeded }),
        ).toBeNull();
        expect((await RightRefund.findById(b.id).lean())?.status).toBe('FAILED');
      });

      it('pendingRightRefundsToRequeue returns PENDING rows older than the cutoff only', async () => {
        const old = await pending();
        const fresh = await pending();
        const created = await pending();
        await markRightRefundCreated({ id: created.id, refundId: 're_c', into: intoCreated });
        const cutoff = at('2026-12-01T00:10:00Z');
        await RightRefund.collection.updateOne(
          { _id: new Types.ObjectId(old.id) },
          { $set: { updatedAt: at('2026-12-01T00:00:00Z') } },
        );
        await RightRefund.collection.updateOne(
          { _id: new Types.ObjectId(fresh.id) },
          { $set: { updatedAt: at('2026-12-01T00:20:00Z') } },
        );
        await RightRefund.collection.updateOne(
          { _id: new Types.ObjectId(created.id) },
          { $set: { updatedAt: at('2026-12-01T00:00:00Z') } },
        );
        const rows = await pendingRightRefundsToRequeue(cutoff);
        expect(rows.map((r) => String(r._id))).toEqual([old.id]);
        expect(await pendingRightRefundsToRequeue(cutoff, 0)).toEqual([]);
      });
    });
  });

  describe('owner consent models (REV-257)', () => {
    const consent = (over: Record<string, unknown> = {}) => ({
      at: at('2026-12-05T10:00:00Z'),
      textVersion: 'v1',
      text: 'I consent',
      email: 'Owner@Shop.example',
      source: 'public_check',
      ipHash: 'a'.repeat(64),
      lotPrice: {
        amountCents: 14900,
        currency: 'EUR',
        need: 0.6,
        band: 'B',
        signals: [{ signal: 'siteEra', value: 4, need: 0.6, weight: 1 }],
      },
      placement: 'LOT_CREATED',
      ...over,
    });
    const requestFields = (over: Record<string, unknown> = {}) => ({
      businessId: new Types.ObjectId(),
      auditId: new Types.ObjectId(),
      domain: `consent-${new Types.ObjectId().toString()}.example`,
      niche: 'dental',
      city: 'Vilnius',
      status: 'CONSENTED',
      viewTokenHash: new Types.ObjectId().toString().padEnd(64, '0'),
      requesterIpHash: 'b'.repeat(64),
      expiresAt: at('2027-01-01T00:00:00Z'),
      ...over,
    });

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-consent-models-test' });
      await Promise.all([Lot.init(), OwnerRequest.init(), ContactRight.init(), Lead.init()]);
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });

    it('a lot defaults to origin PLATFORM', async () => {
      const lot = await Lot.create({
        businessId: new Types.ObjectId(),
        auditId: new Types.ObjectId(),
        niche: 'dental',
        city: 'Vilnius',
        priceCents: 5000,
        currency: 'EUR',
        band: 'B',
        need: 0.6,
      });
      expect(lot.origin).toBe('PLATFORM');
    });

    it('an INBOUND lot without ownerRequestId fails validation', async () => {
      const fields = {
        businessId: new Types.ObjectId(),
        auditId: new Types.ObjectId(),
        niche: 'dental',
        city: 'Vilnius',
        priceCents: 14900,
        currency: 'EUR',
        band: 'B',
        need: 0.6,
        origin: 'INBOUND',
      };
      await expect(Lot.create(fields)).rejects.toThrow(/ownerRequestId/);
      const lot = await Lot.create({ ...fields, ownerRequestId: new Types.ObjectId() });
      expect(String(lot.ownerRequestId)).toMatch(/^[a-f0-9]{24}$/);
    });

    it('a request with a stored v1 consent still validates and saves (REV-259: v2 is current, v1 stays valid)', async () => {
      const request = await OwnerRequest.create(
        requestFields({ consent: consent({ textVersion: 'v1' }) }),
      );
      const loaded = await OwnerRequest.findById(request._id);
      loaded!.city = 'Kaunas';
      await expect(loaded!.save()).resolves.toBeDefined();
      expect((await OwnerRequest.findById(request._id))!.consent?.textVersion).toBe('v1');
      await expect(
        OwnerRequest.create(requestFields({ consent: consent({ textVersion: 'v2' }) })),
      ).resolves.toBeDefined();
    });

    it('consent.language (REV-176) accepts each operator language, is optional, and refuses another one', async () => {
      for (const language of ['en', 'pl', 'lt', 'be', 'ru']) {
        const request = await OwnerRequest.create(
          requestFields({ consent: consent({ textVersion: 'v3', language }) }),
        );
        const stored = (await OwnerRequest.collection.findOne({ _id: request._id })) as Record<
          string,
          any
        >;
        expect(stored.consent.language).toBe(language);
        expect(stored.consent.textVersion).toBe('v3');
      }
      // a v1 or v2 consent made before REV-176 has no language and stays valid
      const old = await OwnerRequest.create(
        requestFields({ consent: consent({ textVersion: 'v2' }) }),
      );
      expect(
        ((await OwnerRequest.collection.findOne({ _id: old._id })) as Record<string, any>).consent
          .language,
      ).toBeUndefined();
      await expect(
        OwnerRequest.create(
          requestFields({ consent: consent({ textVersion: 'v3', language: 'de' }) }),
        ),
      ).rejects.toThrow(/language/);
    });

    it('OwnerRequest.consent keeps at, text, textVersion, email, source, ipHash, liftedOptOutAt, lotPrice and placement', async () => {
      const request = await OwnerRequest.create(
        requestFields({
          consent: consent({
            liftedOptOutAt: at('2026-11-01T00:00:00Z'),
            placedAt: at('2026-12-05T10:00:01Z'),
          }),
        }),
      );
      const stored = (await OwnerRequest.collection.findOne({ _id: request._id })) as Record<
        string,
        any
      >;
      expect(stored.consent).toMatchObject({
        textVersion: 'v1',
        text: 'I consent',
        email: 'owner@shop.example',
        source: 'public_check',
        placement: 'LOT_CREATED',
      });
      expect(stored.consent.at).toEqual(at('2026-12-05T10:00:00Z'));
      expect(stored.consent.ipHash).toBe('a'.repeat(64));
      expect(stored.consent.liftedOptOutAt).toEqual(at('2026-11-01T00:00:00Z'));
      expect(stored.consent.lotPrice).toMatchObject({
        amountCents: 14900,
        currency: 'EUR',
        need: 0.6,
        band: 'B',
      });
      expect(stored.consent.lotPrice.signals).toHaveLength(1);
    });

    it('consent.ipHash must be 64 hex characters and consent.source public_check', async () => {
      await expect(
        OwnerRequest.create(requestFields({ consent: consent({ ipHash: '203.0.113.9' }) })),
      ).rejects.toThrow(/ipHash/);
      await expect(
        OwnerRequest.create(requestFields({ consent: consent({ source: 'email' }) })),
      ).rejects.toThrow(/source/);
      await expect(
        OwnerRequest.create(requestFields({ consent: consent({ placement: 'SOMEWHERE' }) })),
      ).rejects.toThrow(/placement/);
    });

    it('OwnerRequest keeps lotId and rightId', async () => {
      const lotId = new Types.ObjectId();
      const rightId = new Types.ObjectId();
      const request = await OwnerRequest.create(
        requestFields({ consent: consent(), lotId, rightId }),
      );
      const stored = (await OwnerRequest.collection.findOne({ _id: request._id })) as Record<
        string,
        any
      >;
      expect(String(stored.lotId)).toBe(String(lotId));
      expect(String(stored.rightId)).toBe(String(rightId));
    });

    it('ContactRight accepts source INBOUND and an ownerRequestId', async () => {
      const ownerRequestId = new Types.ObjectId();
      const right = await ContactRight.create({
        tenantId: new Types.ObjectId(),
        businessId: new Types.ObjectId(),
        leadId: new Types.ObjectId(),
        source: 'INBOUND',
        grantedAt: at('2026-12-05T10:00:00Z'),
        expiresAt: at('2026-12-19T10:00:00Z'),
        cooldownUntil: at('2027-01-18T10:00:00Z'),
        ownerRequestId,
      });
      const stored = (await ContactRight.collection.findOne({ _id: right._id })) as Record<
        string,
        any
      >;
      expect(stored.source).toBe('INBOUND');
      expect(String(stored.ownerRequestId)).toBe(String(ownerRequestId));
    });

    it('Lead keeps ownerRequestId, ownerConsentedAt and ownerConsentEmail', async () => {
      const ownerRequestId = new Types.ObjectId();
      const lead = await Lead.create({
        businessName: 'Consent Co',
        originalUrl: 'https://consent.example',
        domain: 'consent.example',
        niche: 'dental',
        ownerRequestId,
        ownerConsentedAt: at('2026-12-05T10:00:00Z'),
        ownerConsentEmail: 'Owner@Shop.example',
      });
      const stored = (await Lead.collection.findOne({ _id: lead._id })) as Record<string, any>;
      expect(String(stored.ownerRequestId)).toBe(String(ownerRequestId));
      expect(stored.ownerConsentedAt).toEqual(at('2026-12-05T10:00:00Z'));
      expect(stored.ownerConsentEmail).toBe('owner@shop.example');
    });
  });

  describe('right refund models (REV-258)', () => {
    const refundFields = (over: Record<string, unknown> = {}) => ({
      tenantId: new Types.ObjectId(),
      rightId: new Types.ObjectId(),
      reservationId: new Types.ObjectId(),
      lotId: new Types.ObjectId(),
      businessId: new Types.ObjectId(),
      paymentIntentId: 'pi_test_1',
      amountCents: 7450,
      priceCents: 14900,
      currency: 'eur',
      clock: {
        grantedAt: at('2026-12-01T00:00:00Z'),
        expiresAt: at('2027-03-01T00:00:00Z'),
        endedAt: at('2027-01-15T00:00:00Z'),
      },
      cause: 'opt_out',
      ...over,
    });

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-right-refund-models-test' });
      await Promise.all([RightRefund.init(), LedgerEntry.init(), OwnerRequest.init()]);
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });

    it('a RightRefund keeps tenantId, rightId, reservationId, lotId, businessId, paymentIntentId, amountCents, priceCents, currency, clock, cause, status, refundId and failure', async () => {
      const row = await RightRefund.create(
        refundFields({
          refundId: 're_1',
          failure: { code: 'x', message: 'y', at: at('2027-01-16T00:00:00Z') },
        }),
      );
      const stored = (await RightRefund.collection.findOne({ _id: row._id })) as Record<
        string,
        any
      >;
      expect(stored).toMatchObject({
        paymentIntentId: 'pi_test_1',
        amountCents: 7450,
        priceCents: 14900,
        currency: 'EUR',
        cause: 'opt_out',
        status: 'PENDING',
        refundId: 're_1',
      });
      expect(stored.clock.endedAt).toEqual(at('2027-01-15T00:00:00Z'));
      expect(stored.failure).toMatchObject({ code: 'x', message: 'y' });
      for (const k of ['tenantId', 'rightId', 'reservationId', 'lotId', 'businessId'])
        expect(stored[k]).toBeInstanceOf(Types.ObjectId);
    });

    it('rightId is unique', async () => {
      const rightId = new Types.ObjectId();
      await RightRefund.create(refundFields({ rightId }));
      await expect(RightRefund.create(refundFields({ rightId }))).rejects.toMatchObject({
        code: 11000,
      });
    });

    it('refundId is unique when present, and many rows may have none', async () => {
      await RightRefund.create(refundFields({ refundId: 're_dup' }));
      await expect(RightRefund.create(refundFields({ refundId: 're_dup' }))).rejects.toMatchObject({
        code: 11000,
      });
      await RightRefund.create(refundFields());
      await RightRefund.create(refundFields());
    });

    it('amountCents must be at least 1', async () => {
      await expect(RightRefund.create(refundFields({ amountCents: 0 }))).rejects.toThrow(
        /amountCents/,
      );
    });

    it('status and cause are enums', async () => {
      await expect(RightRefund.create(refundFields({ status: 'DONE' }))).rejects.toThrow(/status/);
      await expect(RightRefund.create(refundFields({ cause: 'because' }))).rejects.toThrow(/cause/);
    });

    it('a second PARTIAL_REFUND_CREATED / _SUCCEEDED / _FAILED of one reservation is a duplicate', async () => {
      for (const type of [
        'PARTIAL_REFUND_CREATED',
        'PARTIAL_REFUND_SUCCEEDED',
        'PARTIAL_REFUND_FAILED',
      ] as const) {
        const entry = {
          tenantId: new Types.ObjectId(),
          reservationId: new Types.ObjectId(),
          lotId: new Types.ObjectId(),
          type,
          amountCents: 100,
          currency: 'EUR',
        };
        expect((await appendLedgerEntry(entry)).duplicate).toBe(false);
        expect(await appendLedgerEntry(entry)).toEqual({ duplicate: true });
      }
    });

    it('REFUND_FAILED may still repeat for one reservation', async () => {
      const entry = {
        tenantId: new Types.ObjectId(),
        reservationId: new Types.ObjectId(),
        lotId: new Types.ObjectId(),
        type: 'REFUND_FAILED' as const,
        amountCents: 100,
        currency: 'EUR',
      };
      expect((await appendLedgerEntry(entry)).duplicate).toBe(false);
      expect((await appendLedgerEntry(entry)).duplicate).toBe(false);
    });

    it('confirmation.withdrawTokenHash is stored and unique when present', async () => {
      const base = (over: Record<string, unknown>) => ({
        businessId: new Types.ObjectId(),
        auditId: new Types.ObjectId(),
        domain: `wd-${new Types.ObjectId().toString()}.example`,
        niche: 'dental',
        city: 'Vilnius',
        status: 'CONFIRMATION_SENT',
        viewTokenHash: new Types.ObjectId().toString().padEnd(64, '1'),
        requesterIpHash: 'b'.repeat(64),
        expiresAt: at('2027-01-01T00:00:00Z'),
        ...over,
      });
      const conf = (n: string, withdraw?: string) => ({
        email: 'o@shop.example',
        tokenHash: n.repeat(64),
        expiresAt: at('2027-01-01T00:00:00Z'),
        sentAt: at('2026-12-01T00:00:00Z'),
        ...(withdraw ? { withdrawTokenHash: withdraw.repeat(64) } : {}),
      });
      const first = await OwnerRequest.create(base({ confirmation: conf('1', 'a') }));
      const stored = (await OwnerRequest.collection.findOne({ _id: first._id })) as Record<
        string,
        any
      >;
      expect(stored.confirmation.withdrawTokenHash).toBe('a'.repeat(64));
      await expect(
        OwnerRequest.create(base({ confirmation: conf('2', 'a') })),
      ).rejects.toMatchObject({ code: 11000 });
      await OwnerRequest.create(base({ confirmation: conf('3') }));
      await OwnerRequest.create(base({ confirmation: conf('4') }));
    });
  });

  describe('owner consent (REV-257)', () => {
    const durations = { rightDays: 14, cooldownDays: 30 };
    const t0 = at('2026-12-05T10:00:00Z');
    const lotPrice = {
      amountCents: 14900,
      currency: 'EUR',
      need: 0.6,
      band: 'B' as const,
      signals: [{ signal: 'siteEra', value: 4, need: 0.6, weight: 1 }],
    };
    const price = {
      amountCents: 5000,
      currency: 'EUR',
      need: 0.6,
      band: 'B' as const,
      signals: [{ signal: 'siteEra', value: 4, need: 0.6, weight: 1 }],
    };
    const nextSlot = nextInboundSlot;
    const settings = inboundSettings;
    const studioA = new Types.ObjectId();
    const user = new Types.ObjectId();
    let seq = 0;

    const businessWithAudit = async () => {
      const domain = `consent-${++seq}.example`;
      const { business, audit } = await createPlatformAudit({
        domain,
        originalUrl: `https://${domain}`,
        businessName: 'Consent Co',
        niche: 'dental',
        city: 'Vilnius',
      });
      await Audit.updateOne({ _id: audit._id }, { status: 'COMPLETED', 'scores.total': 60 });
      return { business, audit, domain };
    };
    const confirmedRequest = async (
      opts: {
        businessId?: Types.ObjectId;
        auditId?: Types.ObjectId;
        domain?: string;
        email?: string;
        status?: string;
        confirmed?: boolean;
        expiresAt?: Date;
        withdrawToken?: string;
      } = {},
    ) => {
      const base = opts.businessId
        ? {
            business: { _id: opts.businessId },
            audit: { _id: opts.auditId ?? new Types.ObjectId() },
            domain: opts.domain ?? 'x.example',
          }
        : await businessWithAudit();
      const n = ++seq;
      return OwnerRequest.create({
        businessId: base.business._id,
        auditId: base.audit._id,
        domain: base.domain,
        niche: 'dental',
        city: 'Vilnius',
        status: opts.status ?? 'CONFIRMED',
        viewTokenHash: createHash('sha256').update(`view-${n}`).digest('hex'),
        requesterIpHash: 'b'.repeat(64),
        expiresAt: opts.expiresAt ?? at('2027-01-01T00:00:00Z'),
        confirmation: {
          email: opts.email ?? 'owner@shop.example',
          tokenHash: createHash('sha256').update(`confirm-${n}`).digest('hex'),
          expiresAt: at('2027-01-01T00:00:00Z'),
          sentAt: at('2026-12-04T00:00:00Z'),
          ...(opts.confirmed === false ? {} : { confirmedAt: at('2026-12-04T01:00:00Z') }),
          ...(opts.withdrawToken ? { withdrawTokenHash: hashOwnerToken(opts.withdrawToken) } : {}),
        },
      });
    };
    const consent = (requestId: Types.ObjectId | string, over: Record<string, unknown> = {}) =>
      recordOwnerConsent({
        requestId,
        into: ['CONFIRMED'],
        textVersion: 'v1',
        text: 'I agree for owner@shop.example',
        ipHash: 'c'.repeat(64),
        lotPrice,
        settings,
        now: t0,
        ...over,
      });
    const storedRequest = async (id: Types.ObjectId) =>
      (await OwnerRequest.collection.findOne({ _id: id })) as Record<string, any>;
    const holderLead = async (businessId: Types.ObjectId, domain: string) => {
      const lead = await Lead.create({
        tenantId: studioA,
        businessId,
        businessName: 'Consent Co',
        originalUrl: `https://${domain}`,
        domain,
        niche: 'dental',
        status: 'AUDITED',
        contactEmail: 'studio-address@shop.example',
      });
      const granted = await grantContactRight({
        tenantId: studioA,
        businessId,
        leadId: lead._id,
        source: 'ADD_LEAD',
        durations,
        now: t0,
      });
      if (!granted.granted) throw new Error('not granted');
      return { lead, right: granted.right };
    };
    const platformLot = async (
      businessId: Types.ObjectId,
      auditId: Types.ObjectId,
      status: 'DRAFT' | 'OPEN' | 'RESERVED',
    ) => {
      const lot = await createLot({ businessId, auditId, price, now: t0 });
      if (status !== 'DRAFT')
        await transitionLot(lot._id, 'OPEN', {
          allowedFrom: ['DRAFT'],
          set: { releaseAt: at('2026-12-01T00:00:00Z') },
        });
      if (status === 'RESERVED') {
        await Lot.updateOne(
          { _id: lot._id },
          {
            $set: {
              status: 'RESERVED',
              reservation: {
                id: new Types.ObjectId(),
                tenantId: studioA,
                expiresAt: at('2026-12-05T10:10:00Z'),
              },
            },
          },
        );
      }
      return lot;
    };

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-consent-test' });
      await Promise.all([
        Business.init(),
        Lead.init(),
        Audit.init(),
        ContactRight.init(),
        SuppressedAddress.init(),
        Lot.init(),
        OwnerRequest.init(),
        LotReservation.init(),
      ]);
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await Promise.all([
        Business.deleteMany({}),
        Lead.deleteMany({}),
        Audit.deleteMany({}),
        ContactRight.deleteMany({}),
        SuppressedAddress.deleteMany({}),
        Lot.deleteMany({}),
        OwnerRequest.deleteMany({}),
        LotReservation.deleteMany({}),
        Organization.deleteMany({}),
      ]);
      await Organization.create([{ _id: studioA, name: 'Studio A' }]);
    });

    describe('recordOwnerConsent', () => {
      it('stores the time, the exact text and version, the confirmed address, the source and the IP hash', async () => {
        const request = await confirmedRequest({ email: 'Owner@Shop.example' });
        const result = await consent(request._id);
        expect(result.recorded).toBe(true);
        const doc = await storedRequest(request._id);
        expect(doc.status).toBe('CONSENTED');
        expect(doc.consent).toMatchObject({
          textVersion: 'v1',
          text: 'I agree for owner@shop.example',
          email: 'owner@shop.example',
          source: 'public_check',
          ipHash: 'c'.repeat(64),
        });
        expect(doc.consent.at).toEqual(t0);
        expect(doc.consent.lotPrice).toMatchObject({
          amountCents: 14900,
          currency: 'EUR',
          band: 'B',
        });
        expect(JSON.stringify(doc)).not.toContain('203.0.113');
      });

      it('stores the language the text was shown in (REV-176) and nothing when none is given', async () => {
        const polish = await confirmedRequest();
        await consent(polish._id, { textVersion: 'v3', language: 'pl', text: 'Zgoda' });
        expect((await storedRequest(polish._id)).consent).toMatchObject({
          textVersion: 'v3',
          language: 'pl',
          text: 'Zgoda',
        });
        const legacy = await confirmedRequest();
        await consent(legacy._id);
        expect((await storedRequest(legacy._id)).consent.language).toBeUndefined();
      });

      it('moves CONFIRMED to CONSENTED once; a second call writes nothing and reports recorded: false', async () => {
        const request = await confirmedRequest();
        expect((await consent(request._id)).recorded).toBe(true);
        const before = await storedRequest(request._id);
        const again = await consent(request._id, {
          now: at('2026-12-06T10:00:00Z'),
          text: 'other text',
        });
        expect(again.recorded).toBe(false);
        expect(again.request?.status).toBe('CONSENTED');
        expect(await storedRequest(request._id)).toEqual(before);
        expect(await Lot.countDocuments({ origin: 'INBOUND' })).toBe(1);
      });

      it('two concurrent consents of one request: exactly one records', async () => {
        const request = await confirmedRequest();
        const results = await Promise.all(Array.from({ length: 5 }, () => consent(request._id)));
        expect(results.filter((r) => r.recorded)).toHaveLength(1);
        expect(await Lot.countDocuments({ origin: 'INBOUND' })).toBe(1);
        expect((await storedRequest(request._id)).consent.placement).toBe('LOT_CREATED');
      });

      it('refuses a request past expiresAt, an unconfirmed one and one in another status, writing nothing', async () => {
        const expired = await confirmedRequest({ expiresAt: at('2026-12-01T00:00:00Z') });
        const unconfirmed = await confirmedRequest({
          status: 'CONFIRMATION_SENT',
          confirmed: false,
        });
        const audited = await confirmedRequest({ status: 'AUDITED' });
        const unconfirmedButConfirmedStatus = await confirmedRequest({ confirmed: false });
        for (const request of [expired, unconfirmed, audited, unconfirmedButConfirmedStatus]) {
          const result = await consent(request._id);
          expect(result.recorded).toBe(false);
          expect((await storedRequest(request._id)).consent).toBeUndefined();
        }
        expect(await Lot.countDocuments({})).toBe(0);
      });

      it('lifts Business.optedOutAt and records it as liftedOptOutAt', async () => {
        const request = await confirmedRequest();
        await Business.updateOne(
          { _id: request.businessId },
          { $set: { optedOutAt: at('2026-11-01T00:00:00Z') } },
        );
        await consent(request._id);
        expect((await storedRequest(request._id)).consent.liftedOptOutAt).toEqual(
          at('2026-11-01T00:00:00Z'),
        );
        expect(
          (await Business.collection.findOne({ _id: request.businessId }))!['optedOutAt'],
        ).toBeUndefined();
      });

      it('without an earlier opt-out liftedOptOutAt is absent', async () => {
        const request = await confirmedRequest();
        await consent(request._id);
        expect((await storedRequest(request._id)).consent.liftedOptOutAt).toBeUndefined();
      });

      it('deletes the SuppressedAddress row of the confirmed address only', async () => {
        const request = await confirmedRequest();
        await SuppressedAddress.create([
          { hash: hashAddress('owner@shop.example') },
          { hash: hashAddress('other@shop.example') },
        ]);
        await consent(request._id);
        expect((await SuppressedAddress.find({}).lean()).map((r) => r.hash)).toEqual([
          hashAddress('other@shop.example'),
        ]);
      });

      it('runs the model validators: an IP hash that is not an HMAC writes nothing', async () => {
        const request = await confirmedRequest();
        await expect(consent(request._id, { ipHash: '203.0.113.9' })).rejects.toThrow(/ipHash/);
        expect((await storedRequest(request._id)).consent).toBeUndefined();
        expect((await storedRequest(request._id)).status).toBe('CONFIRMED');
        expect(await Lot.countDocuments({})).toBe(0);
      });

      it('without consent no lot is ever created', async () => {
        const request = await confirmedRequest();
        expect(await Lot.countDocuments({ origin: 'INBOUND' })).toBe(0);
        // createLot with `inbound` refuses an ownerRequestId whose request is not CONSENTED in the session
        await expect(
          mongoose.connection.transaction((session) =>
            createLot({
              businessId: request.businessId,
              auditId: request.auditId,
              price: lotPrice,
              now: t0,
              session,
              inbound: { ownerRequestId: request._id, releaseAt: nextSlot(t0) },
            }),
          ),
        ).rejects.toMatchObject({ code: 'LOT_NOT_ELIGIBLE' });
        expect(await Lot.countDocuments({})).toBe(0);
      });
    });

    describe('placement', () => {
      it('no conflict: an OPEN INBOUND lot at the next slot, fixed price, the audit band, ownerRequestId, lotId on the request (LOT_CREATED)', async () => {
        const request = await confirmedRequest();
        await consent(request._id);
        const lot = (await Lot.collection.findOne({ businessId: request.businessId })) as Record<
          string,
          any
        >;
        expect(lot).toMatchObject({
          origin: 'INBOUND',
          status: 'OPEN',
          priceCents: 14900,
          band: 'B',
          live: true,
          city: 'Vilnius',
        });
        expect(lot.releaseAt).toEqual(at('2026-12-05T17:00:00Z'));
        expect(String(lot.ownerRequestId)).toBe(String(request._id));
        const doc = await storedRequest(request._id);
        expect(doc.consent.placement).toBe('LOT_CREATED');
        expect(String(doc.lotId)).toBe(String(lot._id));
        expect(doc.consent.placedAt).toEqual(t0);
      });

      it('a studio holds an active right: no lot; consent linked to the right; the holder lead gets the consent; its contactEmail is unchanged (LINKED_TO_RIGHT)', async () => {
        const request = await confirmedRequest();
        const { lead, right } = await holderLead(request.businessId, 'holder.example');
        await consent(request._id);
        expect(await Lot.countDocuments({})).toBe(0);
        const doc = await storedRequest(request._id);
        expect(doc.consent.placement).toBe('LINKED_TO_RIGHT');
        expect(String(doc.rightId)).toBe(String(right._id));
        const storedRight = (await ContactRight.collection.findOne({ _id: right._id })) as Record<
          string,
          any
        >;
        expect(String(storedRight.ownerRequestId)).toBe(String(request._id));
        const storedLead = (await Lead.collection.findOne({ _id: lead._id })) as Record<
          string,
          any
        >;
        expect(String(storedLead.ownerRequestId)).toBe(String(request._id));
        expect(storedLead.ownerConsentedAt).toEqual(t0);
        expect(storedLead.ownerConsentEmail).toBe('owner@shop.example');
        expect(storedLead.contactEmail).toBe('studio-address@shop.example');
      });

      it('in cooldown: the lot opens at the first slot at or after cooldownUntil', async () => {
        const request = await confirmedRequest();
        await Business.updateOne(
          { _id: request.businessId },
          {
            $set: {
              contactHold: {
                rightId: new Types.ObjectId(),
                tenantId: studioA,
                expiresAt: at('2026-12-01T00:00:00Z'),
                cooldownUntil: at('2026-12-20T09:00:00Z'),
              },
            },
          },
        );
        await consent(request._id);
        const lot = (await Lot.collection.findOne({ businessId: request.businessId })) as Record<
          string,
          any
        >;
        expect(lot.status).toBe('OPEN');
        expect(lot.releaseAt).toEqual(at('2026-12-20T09:00:00Z'));
        expect((await storedRequest(request._id)).consent.placement).toBe('LOT_CREATED');
      });

      it('an opted-out business whose right ended: the consent lifts the opt-out and the lot waits for the cooldown', async () => {
        const request = await confirmedRequest();
        const { lead } = await holderLead(request.businessId, 'optout.example');
        await recordBusinessOptOut({
          businessId: request.businessId,
          recipientEmail: 'owner@shop.example',
          unsubscribableStatuses: ['AUDITED', 'GENERATING'],
          now: at('2026-12-02T00:00:00Z'),
        });
        await consent(request._id);
        const business = (await Business.collection.findOne({ _id: request.businessId })) as Record<
          string,
          any
        >;
        expect(business.optedOutAt).toBeUndefined();
        const lot = (await Lot.collection.findOne({ businessId: request.businessId })) as Record<
          string,
          any
        >;
        // The right ended at the opt-out on Dec 2; the 30 day cooldown ends on Jan 1
        expect(lot.releaseAt.getTime()).toBeGreaterThanOrEqual(
          at('2027-01-01T00:00:00Z').getTime(),
        );
        expect(lot.releaseAt.getTime()).toBeLessThan(at('2027-01-02T00:00:00Z').getTime());
        expect(await SuppressedAddress.countDocuments({})).toBe(0);
        // The studio's old lead stays UNSUBSCRIBED and gets no consent
        const stored = (await Lead.collection.findOne({ _id: lead._id })) as Record<string, any>;
        expect(stored.status).toBe('UNSUBSCRIBED');
        expect(stored.ownerRequestId).toBeUndefined();
      });

      it.each(['DRAFT', 'OPEN'] as const)(
        'a live %s platform lot is withdrawn as superseded_by_inbound and replaced',
        async (status) => {
          const request = await confirmedRequest();
          const platform = await platformLot(request.businessId, request.auditId, status);
          await consent(request._id);
          const old = (await Lot.collection.findOne({ _id: platform._id })) as Record<string, any>;
          expect(old).toMatchObject({
            status: 'WITHDRAWN',
            withdrawReason: 'superseded_by_inbound',
          });
          expect(old.live).toBeUndefined();
          expect(old.withdrawnAt).toEqual(t0);
          const inbound = (await Lot.collection.findOne({
            businessId: request.businessId,
            origin: 'INBOUND',
          })) as Record<string, any>;
          expect(inbound.status).toBe('OPEN');
          expect((await storedRequest(request._id)).consent.placement).toBe('LOT_CREATED');
        },
      );

      it('a RESERVED platform lot is left alone and the consent is PENDING_RESERVATION', async () => {
        const request = await confirmedRequest();
        const platform = await platformLot(request.businessId, request.auditId, 'RESERVED');
        await consent(request._id);
        const old = (await Lot.collection.findOne({ _id: platform._id })) as Record<string, any>;
        expect(old.status).toBe('RESERVED');
        expect(await Lot.countDocuments({ origin: 'INBOUND' })).toBe(0);
        const doc = await storedRequest(request._id);
        expect(doc.status).toBe('CONSENTED');
        expect(doc.consent.placement).toBe('PENDING_RESERVATION');
        expect(doc.lotId).toBeUndefined();
      });

      it('a second request of the same business joins the live inbound lot (JOINED_INBOUND_LOT), no second lot', async () => {
        const first = await confirmedRequest();
        const second = await confirmedRequest({
          businessId: first.businessId,
          auditId: first.auditId,
          email: 'second@shop.example',
        });
        await consent(first._id);
        await consent(second._id, { now: at('2026-12-05T10:05:00Z') });
        expect(await Lot.countDocuments({ origin: 'INBOUND' })).toBe(1);
        const lot = (await Lot.collection.findOne({ businessId: first.businessId })) as Record<
          string,
          any
        >;
        const doc = await storedRequest(second._id);
        expect(doc.consent.placement).toBe('JOINED_INBOUND_LOT');
        expect(String(doc.lotId)).toBe(String(lot._id));
        expect(String(lot.ownerRequestId)).toBe(String(first._id));
      });

      it('two requests of one business consenting at once: one LOT_CREATED, one JOINED_INBOUND_LOT', async () => {
        const first = await confirmedRequest();
        const second = await confirmedRequest({
          businessId: first.businessId,
          auditId: first.auditId,
          email: 'second@shop.example',
        });
        await Promise.all([consent(first._id), consent(second._id)]);
        expect(await Lot.countDocuments({ origin: 'INBOUND' })).toBe(1);
        const placements = [
          (await storedRequest(first._id)).consent.placement,
          (await storedRequest(second._id)).consent.placement,
        ].sort();
        expect(placements).toEqual(['JOINED_INBOUND_LOT', 'LOT_CREATED']);
      });

      it('consent racing reserveLot of the OPEN platform lot: never both a reservation and an inbound lot', async () => {
        for (let round = 0; round < 10; round++) {
          const request = await confirmedRequest();
          const platform = await platformLot(request.businessId, request.auditId, 'OPEN');
          const [reserved] = await Promise.allSettled([
            reserveLot({
              lotId: platform._id,
              tenantId: studioA,
              userId: user,
              now: t0,
              minutes: 10,
              maxPurchasedRights: 10,
            }),
            consent(request._id),
          ]);
          const lots = (await Lot.collection
            .find({ businessId: request.businessId })
            .toArray()) as Record<string, any>[];
          const live = lots.filter((l) => l.live);
          expect(live).toHaveLength(1);
          const placement = (await storedRequest(request._id)).consent.placement;
          if (reserved.status === 'fulfilled') {
            expect([live[0]!.status, live[0]!.origin ?? 'PLATFORM', placement]).toEqual([
              'RESERVED',
              'PLATFORM',
              'PENDING_RESERVATION',
            ]);
          } else {
            expect([live[0]!.status, live[0]!.origin, placement]).toEqual([
              'OPEN',
              'INBOUND',
              'LOT_CREATED',
            ]);
            expect(reserved.reason).toMatchObject({ code: 'LOT_NOT_AVAILABLE' });
          }
        }
      }, 120_000);
    });

    describe('owner withdrawal (REV-258)', () => {
      const withdrawAt = at('2026-12-07T10:00:00Z');
      const optStatuses = [
        'QUEUED',
        'AUDITING',
        'AUDITED',
        'GENERATING',
        'NEEDS_APPROVAL',
        'SCHEDULED',
        'SENT',
        'OPENED',
        'CLICKED',
        'ENGAGED',
      ] as const;
      const withdraw = (find: { withdrawToken: string }, over: Record<string, unknown> = {}) =>
        withdrawOwnerConsent({
          ...find,
          into: ['CONSENTED'],
          unsubscribableStatuses: optStatuses,
          withdrawLotStatuses: ['DRAFT', 'OPEN', 'RESERVED'],
          now: withdrawAt,
          ...over,
        });
      /** A CONFIRMED request with a known withdrawal token, then consented */
      const consented = async (opts: { email?: string } = {}) => {
        const withdrawToken = generateOwnerToken();
        const request = await confirmedRequest({
          withdrawToken,
          ...(opts.email ? { email: opts.email } : {}),
        });
        return { request, withdrawToken };
      };
      /** A studio holding the business with a right of `source`, a SUCCEEDED reservation for a bought one */
      const holderWith = async (
        businessId: Types.ObjectId,
        domain: string,
        source: 'ADD_LEAD' | 'PURCHASE' | 'INBOUND',
      ) => {
        const lead = await Lead.create({
          tenantId: studioA,
          businessId,
          businessName: 'Consent Co',
          originalUrl: `https://${domain}`,
          domain,
          niche: 'dental',
          status: 'SCHEDULED',
          contactEmail: 'studio-address@shop.example',
        });
        const granted = await grantContactRight({
          tenantId: studioA,
          businessId,
          leadId: lead._id,
          source,
          durations,
          now: t0,
        });
        if (!granted.granted) throw new Error('not granted');
        let reservation;
        if (source !== 'ADD_LEAD') {
          reservation = await LotReservation.create({
            tenantId: studioA,
            lotId: new Types.ObjectId(),
            businessId,
            auditId: new Types.ObjectId(),
            userId: user,
            amountCents: 14900,
            currency: 'EUR',
            status: 'SUCCEEDED',
            paymentIntentId: `pi_wd_${++seq}`,
            expiresAt: t0,
            rightId: granted.right._id,
          });
        }
        return { lead, right: granted.right, reservation };
      };

      beforeAll(async () => {
        await Promise.all([RightRefund.init(), EmailCampaign.init()]);
      });
      beforeEach(async () => {
        await Promise.all([RightRefund.deleteMany({}), EmailCampaign.deleteMany({})]);
      });

      describe('the withdrawal token', () => {
        it('findOwnerRequestByWithdrawToken finds a CONSENTED request past expiresAt, and nothing for another token', async () => {
          const withdrawToken = generateOwnerToken();
          const request = await confirmedRequest({
            withdrawToken,
            expiresAt: at('2026-12-06T00:00:00Z'),
          });
          await consent(request._id, { now: at('2026-12-05T00:00:00Z') });
          expect(String((await findOwnerRequestByWithdrawToken(withdrawToken))?._id)).toBe(
            String(request._id),
          );
          expect(await findOwnerRequestByWithdrawToken(generateOwnerToken())).toBeNull();
        });
      });

      describe('withdrawOwnerConsent', () => {
        it('moves CONSENTED to WITHDRAWN with consent.withdrawnAt and runs the opt-out: right ended, leads UNSUBSCRIBED, open campaigns closed, the confirmed address suppressed, the business opted out', async () => {
          const { request, withdrawToken } = await consented();
          const { lead, right } = await holderWith(request.businessId, 'wd.example', 'ADD_LEAD');
          const campaign = await EmailCampaign.create({
            ...campaignFields(1),
            leadId: lead._id,
            tenantId: studioA,
            status: 'SCHEDULED',
          });
          await consent(request._id);
          const out = await withdraw({ withdrawToken });
          expect(out.withdrawn).toBe(true);
          const doc = await storedRequest(request._id);
          expect(doc.status).toBe('WITHDRAWN');
          expect(doc.consent.withdrawnAt).toEqual(withdrawAt);
          expect((await ContactRight.findById(right._id).lean())?.endedAt).toEqual(withdrawAt);
          expect((await Lead.findById(lead._id).lean())?.status).toBe('UNSUBSCRIBED');
          expect((await EmailCampaign.findById(campaign._id).lean())?.status).toBe('UNSUBSCRIBED');
          expect(await isAddressSuppressed('owner@shop.example')).toBe(true);
          expect(await isBusinessOptedOut(request.businessId)).toBe(true);
        });

        it('a sold inbound lot: the INBOUND right is ended and one PENDING RightRefund with cause owner_withdrawal is written', async () => {
          const { request, withdrawToken } = await consented();
          await consent(request._id);
          const lot = (await Lot.collection.findOne({
            businessId: request.businessId,
            origin: 'INBOUND',
          })) as Record<string, any>;
          const { right, reservation } = await holderWith(
            request.businessId,
            'sold.example',
            'INBOUND',
          );
          await Lot.updateOne({ _id: lot._id }, { $set: { status: 'SOLD' }, $unset: { live: '' } });
          await OwnerRequest.updateOne({ _id: request._id }, { $set: { rightId: right._id } });
          const out = await withdraw({ withdrawToken });
          expect(out.withdrawn).toBe(true);
          const rows = await RightRefund.find({}).lean();
          expect(rows).toHaveLength(1);
          expect(rows[0]).toMatchObject({
            cause: 'owner_withdrawal',
            status: 'PENDING',
            priceCents: 14900,
          });
          expect(String(rows[0]!.reservationId)).toBe(String(reservation!._id));
          expect(rows[0]!.amountCents).toBe(
            proRataRefundCents({
              priceCents: 14900,
              grantedAt: t0,
              expiresAt: right.expiresAt,
              endedAt: withdrawAt,
            }),
          );
          if (out.withdrawn)
            expect(out.optOut.rightRefund).toEqual({
              id: String(rows[0]!._id),
              tenantId: String(studioA),
            });
          expect((await ContactRight.findById(right._id).lean())?.endedAt).toEqual(withdrawAt);
          // the sold lot stays sold
          expect(
            ((await Lot.collection.findOne({ _id: lot._id })) as Record<string, any>).status,
          ).toBe('SOLD');
        });

        it('consent linked to a holder PURCHASE right: that right is refunded pro rata', async () => {
          const { request, withdrawToken } = await consented();
          const { right } = await holderWith(request.businessId, 'pr.example', 'PURCHASE');
          await consent(request._id);
          expect((await storedRequest(request._id)).consent.placement).toBe('LINKED_TO_RIGHT');
          await withdraw({ withdrawToken });
          const rows = await RightRefund.find({}).lean();
          expect(rows).toHaveLength(1);
          expect(String(rows[0]!.rightId)).toBe(String(right._id));
        });

        it('consent linked to a holder ADD_LEAD right: the right ends, no refund', async () => {
          const { request, withdrawToken } = await consented();
          const { right } = await holderWith(request.businessId, 'al.example', 'ADD_LEAD');
          await consent(request._id);
          await withdraw({ withdrawToken });
          expect((await ContactRight.findById(right._id).lean())?.endedAt).toEqual(withdrawAt);
          expect(await RightRefund.countDocuments()).toBe(0);
        });

        it('before any sale: the OPEN inbound lot is WITHDRAWN (opted_out), no right, no refund', async () => {
          const { request, withdrawToken } = await consented();
          await consent(request._id);
          const lot = (await Lot.collection.findOne({
            businessId: request.businessId,
            origin: 'INBOUND',
          })) as Record<string, any>;
          expect(lot.status).toBe('OPEN');
          const out = await withdraw({ withdrawToken });
          expect(out.withdrawn).toBe(true);
          const after = (await Lot.collection.findOne({ _id: lot._id })) as Record<string, any>;
          expect([after.status, after.withdrawReason]).toEqual(['WITHDRAWN', 'opted_out']);
          expect(await ContactRight.countDocuments({ businessId: request.businessId })).toBe(0);
          expect(await RightRefund.countDocuments()).toBe(0);
        });

        it('a consent PENDING_RESERVATION is withdrawn and the hook never places it afterwards', async () => {
          const { request, withdrawToken } = await consented();
          await platformLot(request.businessId, request.auditId, 'RESERVED');
          await consent(request._id);
          expect((await storedRequest(request._id)).consent.placement).toBe('PENDING_RESERVATION');
          await withdraw({ withdrawToken });
          const placed = await mongoose.connection.transaction((session) =>
            applyPendingOwnerConsent(request.businessId, {
              session,
              now: at('2026-12-07T11:00:00Z'),
              settings,
            }),
          );
          expect(placed).toBe(0);
          expect(
            await Lot.countDocuments({ businessId: request.businessId, origin: 'INBOUND' }),
          ).toBe(0);
          expect((await storedRequest(request._id)).status).toBe('WITHDRAWN');
        });

        it('an admin-withdrawn inbound lot (Q2): withdrawal still opts out and moves to WITHDRAWN, no refund', async () => {
          const { request, withdrawToken } = await consented();
          await consent(request._id);
          await Lot.updateOne(
            { businessId: request.businessId, origin: 'INBOUND' },
            { $set: { status: 'WITHDRAWN', withdrawReason: 'admin' }, $unset: { live: '' } },
          );
          const out = await withdraw({ withdrawToken });
          expect(out.withdrawn).toBe(true);
          expect((await storedRequest(request._id)).status).toBe('WITHDRAWN');
          expect(await isBusinessOptedOut(request.businessId)).toBe(true);
          expect(await RightRefund.countDocuments()).toBe(0);
        });

        it('moves every CONSENTED request of the business to WITHDRAWN, not only the one whose link was used (item 6)', async () => {
          const first = await consented();
          const second = await confirmedRequest({
            businessId: first.request.businessId,
            auditId: first.request.auditId,
            email: 'second@shop.example',
          });
          const other = await consented({ email: 'unrelated@shop.example' });
          await consent(first.request._id);
          await consent(second._id);
          await consent(other.request._id);
          expect((await storedRequest(second._id)).status).toBe('CONSENTED');
          await withdraw({ withdrawToken: first.withdrawToken });
          for (const id of [first.request._id, second._id]) {
            const doc = await storedRequest(id);
            expect([doc.status, doc.consent.withdrawnAt]).toEqual(['WITHDRAWN', withdrawAt]);
          }
          // another business is untouched
          expect((await storedRequest(other.request._id)).status).toBe('CONSENTED');
        });

        it('an unknown token finds no request', async () => {
          expect(await withdraw({ withdrawToken: generateOwnerToken() })).toEqual({
            withdrawn: false,
            request: null,
          });
        });

        it('a repeat writes nothing and reports withdrawn: false with the WITHDRAWN request', async () => {
          const { request, withdrawToken } = await consented();
          await consent(request._id);
          await withdraw({ withdrawToken });
          const before = [
            await storedRequest(request._id),
            await Business.collection.findOne({ _id: request.businessId }),
          ];
          const again = await withdraw({ withdrawToken }, { now: at('2026-12-08T10:00:00Z') });
          expect(again.withdrawn).toBe(false);
          expect(again.request?.status).toBe('WITHDRAWN');
          expect([
            await storedRequest(request._id),
            await Business.collection.findOne({ _id: request.businessId }),
          ]).toEqual(before);
        });

        it('two withdrawals at once: exactly one winner', async () => {
          const { request, withdrawToken } = await consented();
          await consent(request._id);
          const results = await Promise.all([
            withdraw({ withdrawToken }),
            withdraw({ withdrawToken }),
            withdraw({ withdrawToken }),
            withdraw({ withdrawToken }),
            withdraw({ withdrawToken }),
          ]);
          expect(results.filter((r) => r.withdrawn)).toHaveLength(1);
          expect((await storedRequest(request._id)).status).toBe('WITHDRAWN');
        });

        it('a CONFIRMED, CONFIRMATION_SENT or EXPIRED request is not withdrawn and nothing is written', async () => {
          for (const status of ['CONFIRMED', 'CONFIRMATION_SENT', 'EXPIRED']) {
            const withdrawToken = generateOwnerToken();
            const request = await confirmedRequest({ status, withdrawToken });
            const before = await Business.collection.findOne({ _id: request.businessId });
            const out = await withdraw({ withdrawToken });
            expect(out.withdrawn).toBe(false);
            expect(out.request?.status).toBe(status);
            expect(await Business.collection.findOne({ _id: request.businessId })).toEqual(before);
            expect(await isAddressSuppressed('owner@shop.example')).toBe(false);
          }
        });

        it('an opt-out step that throws rolls the status back to CONSENTED', async () => {
          const { request, withdrawToken } = await consented();
          await consent(request._id);
          const spy = vi.spyOn(Lead, 'updateMany').mockRejectedValueOnce(new Error('boom'));
          try {
            await expect(withdraw({ withdrawToken })).rejects.toThrow('boom');
          } finally {
            spy.mockRestore();
          }
          const doc = await storedRequest(request._id);
          expect(doc.status).toBe('CONSENTED');
          expect(doc.consent.withdrawnAt).toBeUndefined();
          expect(await isBusinessOptedOut(request.businessId)).toBe(false);
        });
      });
    });

    describe('createLot inbound option', () => {
      const consented = async () => {
        const request = await confirmedRequest({ status: 'CONSENTED' });
        return request;
      };

      it('creates OPEN with releaseAt inside the caller session; an aborted session leaves no lot', async () => {
        const request = await consented();
        await expect(
          mongoose.connection.transaction(async (session) => {
            await createLot({
              businessId: request.businessId,
              auditId: request.auditId,
              price: lotPrice,
              now: t0,
              session,
              inbound: { ownerRequestId: request._id, releaseAt: nextSlot(t0) },
            });
            throw new Error('abort');
          }),
        ).rejects.toThrow('abort');
        expect(await Lot.countDocuments({})).toBe(0);
        const lot = await mongoose.connection.transaction((session) =>
          createLot({
            businessId: request.businessId,
            auditId: request.auditId,
            price: lotPrice,
            now: t0,
            session,
            inbound: { ownerRequestId: request._id, releaseAt: nextSlot(t0) },
          }),
        );
        expect(lot).toMatchObject({ status: 'OPEN', origin: 'INBOUND', live: true });
        expect(lot.releaseAt).toEqual(at('2026-12-05T17:00:00Z'));
      });

      it('allows a business in cooldown only with releaseAt >= cooldownUntil', async () => {
        const request = await consented();
        const cooldownUntil = at('2026-12-20T09:00:00Z');
        await Business.updateOne(
          { _id: request.businessId },
          {
            $set: {
              contactHold: {
                rightId: new Types.ObjectId(),
                tenantId: studioA,
                expiresAt: at('2026-12-01T00:00:00Z'),
                cooldownUntil,
              },
            },
          },
        );
        const make = (releaseAt: Date) =>
          createLot({
            businessId: request.businessId,
            auditId: request.auditId,
            price: lotPrice,
            now: t0,
            inbound: { ownerRequestId: request._id, releaseAt },
          });
        await expect(make(at('2026-12-20T08:59:59Z'))).rejects.toMatchObject({
          code: 'LOT_NOT_ELIGIBLE',
        });
        expect((await make(cooldownUntil)).status).toBe('OPEN');
      });

      it('still refuses an opted-out business, an active hold and a second live lot', async () => {
        const optedOut = await consented();
        await Business.updateOne(
          { _id: optedOut.businessId },
          { $set: { optedOutAt: at('2026-11-01T00:00:00Z') } },
        );
        const input = (r: typeof optedOut) => ({
          businessId: r.businessId,
          auditId: r.auditId,
          price: lotPrice,
          now: t0,
          inbound: { ownerRequestId: r._id, releaseAt: nextSlot(t0) },
        });
        await expect(createLot(input(optedOut))).rejects.toMatchObject({
          code: 'LOT_NOT_ELIGIBLE',
        });

        const held = await consented();
        await holderLead(held.businessId, 'held.example');
        await expect(createLot(input(held))).rejects.toMatchObject({ code: 'LOT_NOT_ELIGIBLE' });

        const twice = await consented();
        await createLot(input(twice));
        await expect(createLot(input(twice))).rejects.toMatchObject({ code: 'LOT_ALREADY_LIVE' });
      });
    });
  });
  describe('data-subject requests (REV-295)', () => {
    const KEY = 'privacy-test-key';
    const admin = new Types.ObjectId();
    const ctx = { subjectKey: KEY, actorUserId: admin };

    // A storage deleter that records what it was asked to delete and fails the targets in `failing`
    const storage = (failing: Set<string> = new Set()) => {
      const calls: StorageTarget[][] = [];
      const deleteStorage = async (targets: StorageTarget[]): Promise<StorageTarget[]> => {
        calls.push(targets);
        return targets.filter((t) => failing.has(t.key ?? t.prefix ?? ''));
      };
      return { calls, deleteStorage };
    };

    // One studio's lead with an audit, an MVP, a campaign and two events, all owned by `email`
    const makeLead = async (
      tenantId: Types.ObjectId,
      over: { email: string; domain: string; businessId?: Types.ObjectId },
    ) => {
      const lead = await Lead.create({
        tenantId,
        businessId: over.businessId,
        businessName: 'Smile Dental',
        originalUrl: `https://${over.domain}/contact?x=1`,
        domain: over.domain,
        niche: 'dental',
        contactEmail: over.email,
        contactPhone: '+37060000000',
        ownerName: 'Jane Doe',
        status: 'NEEDS_APPROVAL',
      });
      const audit = await Audit.create({
        leadId: lead._id,
        businessId: over.businessId,
        status: 'COMPLETED',
        extractedContacts: { email: over.email, phone: '+37060000000', socialLinks: [] },
        screenshotUrls: { desktopFull: 'http://s3/revamp-assets/screenshots/x/desktop-full.webp' },
      });
      const mvp = await MvpProject.create({
        tenantId,
        leadId: lead._id,
        auditId: audit._id,
        previewSlug: `slug-${lead._id}`,
        fullPreviewUrl: 'http://x/v/a/index.html',
        storageHtmlPath: `v/slug-${lead._id}/index.html`,
      });
      const campaign = await EmailCampaign.create({
        tenantId,
        leadId: lead._id,
        auditId: audit._id,
        mvpProjectId: mvp._id,
        status: 'NEEDS_APPROVAL',
        senderEmail: 'studio@example.com',
        recipientEmail: over.email,
        subject: 'Hello',
        bodyHtml: '<p>Hi</p>',
        bodyPlainText: 'Hi',
        trackingToken: `tok-${lead._id}`,
      });
      const events = await AnalyticsEvent.create([
        {
          tenantId,
          leadId: lead._id,
          campaignId: campaign._id,
          eventType: 'open',
          ipHash: 'a'.repeat(32),
        },
        { tenantId, leadId: lead._id, mvpProjectId: mvp._id, eventType: 'pageview' },
      ]);
      return { lead, audit, mvp, campaign, events };
    };

    const makeOwnerRequest = async (
      email: string,
      over: { businessId?: Types.ObjectId; domain?: string; consent?: boolean } = {},
    ) => {
      const businessId = over.businessId ?? new Types.ObjectId();
      const request = await OwnerRequest.create({
        businessId,
        auditId: new Types.ObjectId(),
        domain: over.domain ?? `owner-${businessId}.example`,
        niche: 'dental',
        city: 'Vilnius',
        status: over.consent ? 'CONSENTED' : 'CONFIRMED',
        viewTokenHash: new Types.ObjectId().toString().padEnd(64, '0'),
        requesterIpHash: 'b'.repeat(64),
        expiresAt: at('2027-01-01T00:00:00Z'),
        confirmation: {
          email,
          tokenHash: new Types.ObjectId().toString().padEnd(64, '1'),
          expiresAt: at('2027-01-01T00:00:00Z'),
          sentAt: at('2026-12-01T00:00:00Z'),
          confirmedAt: at('2026-12-01T01:00:00Z'),
          withdrawTokenHash: new Types.ObjectId().toString().padEnd(64, '2'),
        },
        preview: {
          status: 'READY',
          attempts: 1,
          queuedAt: at('2026-12-01T01:00:00Z'),
          storagePath: `owner-previews/${new Types.ObjectId()}/${'A'.repeat(22)}/index.html`,
          url: 'http://x/owner-previews/a',
        },
        ...(over.consent
          ? {
              consent: {
                at: at('2026-12-02T00:00:00Z'),
                textVersion: 'v3',
                text: 'I consent',
                email,
                source: 'public_check',
                ipHash: 'c'.repeat(64),
                lotPrice: {
                  amountCents: 14900,
                  currency: 'EUR',
                  need: 0.6,
                  band: 'B',
                  signals: [],
                },
                placement: 'LOT_CREATED',
              },
            }
          : {}),
      });
      const mail = await PlatformEmail.create({
        kind: 'OWNER_CONFIRMATION',
        deliveryMode: 'SIMULATED',
        from: 'Revamp <no-reply@revampdemo.com>',
        to: email,
        subject: 'Confirm',
        text: 'open https://app/check/withdraw#SECRETTOKEN',
        html: '<p>SECRETTOKEN</p>',
        ownerRequestId: request._id,
      });
      return { request, mail };
    };

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-privacy-test' });
      await Promise.all(
        [Lead, Audit, MvpProject, EmailCampaign, AnalyticsEvent, OwnerRequest, PlatformEmail].map(
          (model) => model.init(),
        ),
      );
    });
    beforeEach(async () => {
      await mongoose.connection.db!.dropDatabase();
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });

    it('subjects are normalised the way the code stores them and hashed with a key', () => {
      expect(normaliseSubject({ kind: 'email', value: '  Jane.Doe@Example.COM ' })).toEqual({
        kind: 'email',
        value: 'jane.doe@example.com',
      });
      expect(normaliseSubject({ kind: 'domain', value: ' WWW.Smile.example ' }).value).toBe(
        'smile.example',
      );
      const a = privacySubjectHash({ kind: 'email', value: 'A@x.example' }, KEY);
      expect(a).toMatch(/^[a-f0-9]{64}$/);
      expect(a).toBe(privacySubjectHash({ kind: 'email', value: ' a@X.example' }, KEY));
      expect(a).not.toBe(privacySubjectHash({ kind: 'email', value: 'a@x.example' }, 'other-key'));
      expect(a).not.toBe(privacySubjectHash({ kind: 'domain', value: 'a@x.example' }, KEY));
    });

    it('looks an email up across every collection, in any case, and records only its hash', async () => {
      const tenant = new Types.ObjectId();
      const business = await Business.create({
        domain: 'smile.example',
        originalUrl: 'https://smile.example',
        businessName: 'Smile',
      });
      const mine = await makeLead(tenant, {
        email: 'Jane@Smile.example',
        domain: 'smile.example',
        businessId: business._id,
      });
      const other = await makeLead(tenant, { email: 'other@else.example', domain: 'else.example' });
      const owner = await makeOwnerRequest('jane@smile.example', { consent: true });
      const user = await User.create({
        email: 'jane@smile.example',
        passwordHash: 'scrypt$aa$bb',
        name: 'Jane',
      });
      const org = await Organization.create({
        name: 'Studio',
        sender: { name: 'Jane', address: 'jane@smile.example' },
      });
      await Membership.create({ userId: user._id, organizationId: org._id, role: 'owner' });
      const invitation = await Invitation.create({
        organizationId: org._id,
        email: 'jane@smile.example',
        role: 'viewer',
        tokenHash: 'h'.repeat(64),
        invitedBy: user._id,
        expiresAt: at('2027-01-01T00:00:00Z'),
      });
      await SuppressedAddress.create({ hash: hashAddress('JANE@smile.example') });
      const reservation = await LotReservation.create({
        tenantId: org._id,
        lotId: new Types.ObjectId(),
        businessId: business._id,
        auditId: mine.audit._id,
        userId: user._id,
        amountCents: 1000,
        currency: 'EUR',
        status: 'SUCCEEDED',
        expiresAt: at('2027-01-01T00:00:00Z'),
      });

      const result = await lookupSubject({ kind: 'email', value: ' JANE@Smile.example ' }, ctx);
      const byName = Object.fromEntries(result.matches.map((m) => [m.collection, m]));
      expect(result.subject).toEqual({ kind: 'email', value: 'jane@smile.example' });
      expect(byName['users']!.ids).toEqual([String(user._id)]);
      expect(byName['memberships']!.count).toBe(1);
      expect(byName['invitations']!.ids).toEqual([String(invitation._id)]);
      expect(byName['organizations']!.ids).toEqual([String(org._id)]);
      expect(byName['leads']!.ids).toEqual([String(mine.lead._id)]);
      expect(byName['audits']!.ids).toEqual([String(mine.audit._id)]);
      expect(byName['mvpprojects']!.ids).toEqual([String(mine.mvp._id)]);
      expect(byName['emailcampaigns']!.ids).toEqual([String(mine.campaign._id)]);
      expect(byName['analyticsevents']!.count).toBe(2);
      expect(byName['ownerrequests']!.ids).toEqual([String(owner.request._id)]);
      expect(byName['platformemails']!.ids).toEqual([String(owner.mail._id)]);
      expect(byName['suppressedaddresses']).toMatchObject({ count: 1, ids: [] });
      expect(String(other.lead._id)).not.toBe(byName['leads']!.ids[0]);
      expect(result.retained.map((m) => m.collection)).toEqual(['lotreservations']);
      expect(result.retained[0]!.ids).toEqual([String(reservation._id)]);

      const record = (await PrivacyRequest.findById(result.requestId).lean())!;
      expect(record).toMatchObject({ kind: 'lookup', subjectKind: 'email' });
      expect(record.subjectHash).toBe(
        privacySubjectHash({ kind: 'email', value: 'jane@smile.example' }, KEY),
      );
      expect(String(record.actorUserId)).toBe(String(admin));
      const stored = JSON.stringify(await PrivacyRequest.collection.find().toArray());
      expect(stored).not.toMatch(/jane/i);
      expect(stored).not.toContain('smile.example');
    });

    it('looks a domain up through the business, its leads, platform audits and owner requests', async () => {
      const tenant = new Types.ObjectId();
      const business = await Business.create({
        domain: 'smile.example',
        originalUrl: 'https://smile.example',
        businessName: 'Smile',
      });
      const lead = await makeLead(tenant, {
        email: 'a@smile.example',
        domain: 'smile.example',
        businessId: business._id,
      });
      const platformAudit = await Audit.create({ businessId: business._id, status: 'COMPLETED' });
      const owner = await makeOwnerRequest('a@smile.example', {
        businessId: business._id,
        domain: 'smile.example',
      });
      await makeLead(tenant, { email: 'b@else.example', domain: 'else.example' });

      const result = await lookupSubject({ kind: 'domain', value: 'WWW.smile.example' }, ctx);
      const byName = Object.fromEntries(result.matches.map((m) => [m.collection, m.ids.sort()]));
      expect(byName['businesses']).toEqual([String(business._id)]);
      expect(byName['leads']).toEqual([String(lead.lead._id)]);
      expect(byName['audits']).toEqual([String(lead.audit._id), String(platformAudit._id)].sort());
      expect(byName['ownerrequests']).toEqual([String(owner.request._id)]);
      expect(byName['platformemails']).toEqual([String(owner.mail._id)]);
      expect(byName['users']).toBeUndefined();
    });

    it('exports the personal fields and no credential or secret', async () => {
      const tenant = new Types.ObjectId();
      await makeLead(tenant, { email: 'jane@smile.example', domain: 'smile.example' });
      await makeOwnerRequest('jane@smile.example', { consent: true });
      await User.create({
        email: 'jane@smile.example',
        passwordHash: 'scrypt$SALTSALT$HASHHASH',
        name: 'Jane',
      });
      await Invitation.create({
        organizationId: new Types.ObjectId(),
        email: 'jane@smile.example',
        role: 'viewer',
        tokenHash: 'TOKENHASH'.padEnd(64, 'x'),
        invitedBy: new Types.ObjectId(),
        expiresAt: at('2027-01-01T00:00:00Z'),
      });

      const exported = await exportSubject({ kind: 'email', value: 'jane@smile.example' }, ctx);
      expect(exported.collections['users']![0]).toMatchObject({
        email: 'jane@smile.example',
        name: 'Jane',
      });
      expect(exported.collections['leads']![0]).toMatchObject({
        contactEmail: 'jane@smile.example',
        contactPhone: '+37060000000',
        ownerName: 'Jane Doe',
      });
      expect(exported.collections['ownerrequests']![0]).toMatchObject({
        consent: { email: 'jane@smile.example', text: 'I consent' },
      });
      expect(exported.collections['platformemails']![0]).toMatchObject({
        to: 'jane@smile.example',
      });
      const text = JSON.stringify(exported);
      for (const secret of [
        'SALTSALT',
        'HASHHASH',
        'passwordHash',
        'TOKENHASH',
        'SECRETTOKEN',
        'tokenHash',
        'withdrawTokenHash',
        'viewTokenHash',
      ])
        expect(text).not.toContain(secret);
      const record = (await PrivacyRequest.findById(exported.requestId).lean())!;
      expect(record.kind).toBe('export');
    });

    describe('eraseLead', () => {
      it('deletes exactly the lead and what it owns and returns the storage to clear', async () => {
        const tenant = new Types.ObjectId();
        const gone = await makeLead(tenant, {
          email: 'jane@smile.example',
          domain: 'smile.example',
        });
        const stays = await makeLead(tenant, {
          email: 'other@else.example',
          domain: 'else.example',
        });

        const delta = await eraseLead(gone.lead._id);
        expect(await Lead.countDocuments({ _id: gone.lead._id })).toBe(0);
        expect(await Audit.countDocuments({ leadId: gone.lead._id })).toBe(0);
        expect(await MvpProject.countDocuments({ leadId: gone.lead._id })).toBe(0);
        expect(await EmailCampaign.countDocuments({ leadId: gone.lead._id })).toBe(0);
        expect(await AnalyticsEvent.countDocuments({ leadId: gone.lead._id })).toBe(0);
        expect(await AnalyticsEvent.countDocuments({ mvpProjectId: gone.mvp._id })).toBe(0);
        expect(await AnalyticsEvent.countDocuments({ campaignId: gone.campaign._id })).toBe(0);
        expect(await Lead.countDocuments({ _id: stays.lead._id })).toBe(1);
        expect(await Audit.countDocuments({ leadId: stays.lead._id })).toBe(1);
        expect(await EmailCampaign.countDocuments({ leadId: stays.lead._id })).toBe(1);
        expect(await AnalyticsEvent.countDocuments({ leadId: stays.lead._id })).toBe(2);
        expect(delta.deleted.leads).toHaveLength(1);
        expect(delta.deleted.analyticsevents).toHaveLength(2);
        expect(delta.storage).toEqual([
          { bucket: 'assets', prefix: `screenshots/${gone.lead._id}/` },
          { bucket: 'demos', prefix: `v/${gone.mvp.previewSlug}/` },
          { bucket: 'assets', key: `banners/${gone.mvp.previewSlug}.webp` },
        ]);
      });

      it('a second erase of the same lead changes nothing', async () => {
        const tenant = new Types.ObjectId();
        const lead = await makeLead(tenant, {
          email: 'jane@smile.example',
          domain: 'smile.example',
        });
        await eraseLead(lead.lead._id);
        const again = await eraseLead(lead.lead._id);
        expect(again).toEqual({ deleted: {}, anonymised: {}, storage: [] });
      });

      it('keeps a lead a right points at as an anonymised shell, closes it and keeps the audit a lot names', async () => {
        const tenant = new Types.ObjectId();
        const business = await Business.create({
          domain: 'smile.example',
          originalUrl: 'https://smile.example',
          businessName: 'Smile',
        });
        const lead = await makeLead(tenant, {
          email: 'jane@smile.example',
          domain: 'smile.example',
          businessId: business._id,
        });
        await ContactRight.create({
          tenantId: tenant,
          businessId: business._id,
          leadId: lead.lead._id,
          source: 'PURCHASE',
          grantedAt: at('2026-12-01T00:00:00Z'),
          expiresAt: at('2027-06-01T00:00:00Z'),
          cooldownUntil: at('2027-07-01T00:00:00Z'),
        });
        await Lot.create({
          businessId: business._id,
          auditId: lead.audit._id,
          niche: 'dental',
          city: 'Vilnius',
          priceCents: 5000,
          currency: 'EUR',
          band: 'B',
          need: 0.5,
        });

        const delta = await eraseLead(lead.lead._id, {
          rejectableStatuses: ['NEEDS_APPROVAL', 'AUDITED'],
        });
        const shell = (await Lead.collection.findOne({ _id: lead.lead._id }))!;
        expect(shell).toMatchObject({
          businessName: 'Erased lead',
          status: 'REJECTED',
          domain: 'smile.example',
        });
        expect(shell['originalUrl']).toBe('https://smile.example');
        for (const field of [
          'contactEmail',
          'contactPhone',
          'ownerName',
          'ownerConsentEmail',
          'phoneE164',
        ])
          expect(shell[field]).toBeUndefined();
        expect(shell['tags']).toContain(LEAD_ERASED_TAG);
        expect(delta.anonymised.leads).toHaveLength(1);
        const audit = (await Audit.collection.findOne({ _id: lead.audit._id }))!;
        expect(audit['extractedContacts']).toBeUndefined();
        expect(audit['screenshotUrls']).toBeUndefined();
        expect(audit['status']).toBe('COMPLETED');
        expect(delta.anonymised.audits).toHaveLength(1);
        expect(await ContactRight.countDocuments({ leadId: lead.lead._id })).toBe(1);
        // Already anonymised: the next call leaves it alone
        expect(await eraseLead(lead.lead._id)).toEqual({
          deleted: {},
          anonymised: {},
          storage: [],
        });
      });
    });

    describe('eraseOwnerRequest', () => {
      it('deletes a request with its outbox messages when no right or lot depends on it', async () => {
        const { request, mail } = await makeOwnerRequest('o@shop.example', { consent: true });
        const delta = await eraseOwnerRequest(request._id);
        expect(await OwnerRequest.countDocuments({ _id: request._id })).toBe(0);
        expect(await PlatformEmail.countDocuments({ _id: mail._id })).toBe(0);
        expect(delta.storage).toEqual([{ bucket: 'demos', key: request.preview!.storagePath }]);
        expect(await eraseOwnerRequest(request._id)).toEqual({
          deleted: {},
          anonymised: {},
          storage: [],
        });
      });

      it('scrubs a request whose consent a live right depends on and puts the address hash on the suppression list', async () => {
        const { request, mail } = await makeOwnerRequest('O@Shop.example', { consent: true });
        await ContactRight.create({
          tenantId: new Types.ObjectId(),
          businessId: request.businessId,
          leadId: new Types.ObjectId(),
          source: 'INBOUND',
          ownerRequestId: request._id,
          grantedAt: at('2026-12-02T00:00:00Z'),
          expiresAt: at('2999-01-01T00:00:00Z'),
          cooldownUntil: at('2999-01-01T00:00:00Z'),
        });
        const delta = await eraseOwnerRequest(request._id, at('2026-12-19T00:00:00Z'));
        const kept = (await OwnerRequest.collection.findOne({ _id: request._id }))!;
        const hash = hashAddress('o@shop.example');
        expect(kept['confirmation']).toMatchObject({ email: `erased:${hash}` });
        expect(kept['consent']).toMatchObject({
          email: `erased:${hash}`,
          text: 'I consent',
          textVersion: 'v3',
        });
        expect(kept['erasedAt']).toEqual(at('2026-12-19T00:00:00Z'));
        expect(kept['preview']).toMatchObject({
          status: 'DELETED',
          deletedAt: at('2026-12-19T00:00:00Z'),
        });
        expect((kept['preview'] as Record<string, unknown>)['storagePath']).toBeUndefined();
        expect(await PlatformEmail.countDocuments({ _id: mail._id })).toBe(0);
        expect(await isAddressSuppressed('o@shop.example')).toBe(true);
        expect(delta.anonymised.ownerrequests).toHaveLength(1);
        expect(await eraseOwnerRequest(request._id)).toEqual({
          deleted: {},
          anonymised: {},
          storage: [],
        });
      });

      it('REV-302: an anonymised request loses its standards offer and the preview is DELETED', async () => {
        const { request } = await makeOwnerRequest('o@shop.example', { consent: true });
        await OwnerRequest.updateOne(
          { _id: request._id },
          {
            $set: {
              'preview.kind': 'standards',
              'preview.reasons': ['complexity:ecommerce'],
              'preview.standards': {
                checks: { https: true },
                failed: [],
                fixes: [{ check: 'structuredData', snippet: '{"telephone":"+370 600 00000"}' }],
              },
            },
          },
        );
        await ContactRight.create({
          tenantId: new Types.ObjectId(),
          businessId: request.businessId,
          leadId: new Types.ObjectId(),
          source: 'INBOUND',
          ownerRequestId: request._id,
          grantedAt: at('2026-12-02T00:00:00Z'),
          expiresAt: at('2999-01-01T00:00:00Z'),
          cooldownUntil: at('2999-01-01T00:00:00Z'),
        });
        await eraseOwnerRequest(request._id, at('2026-12-19T00:00:00Z'));
        const kept = (await OwnerRequest.collection.findOne({ _id: request._id }))!;
        const preview = kept['preview'] as Record<string, unknown>;
        expect(preview['status']).toBe('DELETED');
        expect(preview['standards']).toBeUndefined();
        expect(preview['reasons']).toBeUndefined();
        expect(preview['kind']).toBeUndefined();
      });

      it('an ended right does not keep the request', async () => {
        const { request } = await makeOwnerRequest('o@shop.example', { consent: true });
        await ContactRight.create({
          tenantId: new Types.ObjectId(),
          businessId: request.businessId,
          leadId: new Types.ObjectId(),
          source: 'INBOUND',
          ownerRequestId: request._id,
          grantedAt: at('2026-12-02T00:00:00Z'),
          expiresAt: at('2999-01-01T00:00:00Z'),
          cooldownUntil: at('2999-01-01T00:00:00Z'),
          endedAt: at('2026-12-10T00:00:00Z'),
          endReason: 'opted_out',
        });
        await eraseOwnerRequest(request._id, at('2026-12-19T00:00:00Z'));
        expect(await OwnerRequest.countDocuments({ _id: request._id })).toBe(0);
      });
    });

    describe('anonymiseUser', () => {
      const studio = async (members: number) => {
        const org = await Organization.create({
          name: 'Studio',
          sender: { name: 'Jane', address: 'jane@studio.example' },
        });
        const owner = await User.create({
          email: 'jane@studio.example',
          passwordHash: 'scrypt$aa$bb',
          name: 'Jane',
        });
        await Membership.create({ userId: owner._id, organizationId: org._id, role: 'owner' });
        for (let i = 0; i < members; i++) {
          const member = await User.create({
            email: `m${i}@studio.example`,
            passwordHash: 'scrypt$aa$bb',
          });
          await Membership.create({ userId: member._id, organizationId: org._id, role: 'viewer' });
        }
        return { org, owner };
      };

      it('blocks the only owner of a studio with other members, a live payment and the admin themself', async () => {
        const { org, owner } = await studio(1);
        expect(await userBlockReasons(owner._id)).toEqual(['sole_owner_with_members']);
        expect(await userBlockReasons(owner._id, owner._id)).toEqual([
          'self',
          'sole_owner_with_members',
        ]);
        const alone = await studio(0);
        expect(await userBlockReasons(alone.owner._id)).toEqual([]);
        await LotReservation.create({
          tenantId: alone.org._id,
          lotId: new Types.ObjectId(),
          businessId: new Types.ObjectId(),
          auditId: new Types.ObjectId(),
          userId: alone.owner._id,
          amountCents: 1000,
          currency: 'EUR',
          status: 'PAID',
          expiresAt: at('2027-01-01T00:00:00Z'),
        });
        expect(await userBlockReasons(alone.owner._id)).toEqual(['live_reservations']);
        // A second owner lifts the block
        const second = await User.create({
          email: 'second@studio.example',
          passwordHash: 'scrypt$aa$bb',
        });
        await Membership.create({ userId: second._id, organizationId: org._id, role: 'owner' });
        expect(await userBlockReasons(owner._id)).toEqual([]);
      });

      it('removes memberships and invitations, blanks the account so sign-in finds nothing, and clears an emptied studio sender', async () => {
        const { org, owner } = await studio(0);
        await Invitation.create({
          organizationId: org._id,
          email: 'jane@studio.example',
          role: 'viewer',
          tokenHash: 'h'.repeat(64),
          invitedBy: owner._id,
          expiresAt: at('2027-01-01T00:00:00Z'),
        });
        const delta = await anonymiseUser(owner._id);
        const after = (await User.collection.findOne({ _id: owner._id }))!;
        expect(after['email']).toBe(`erased-${owner._id}@invalid.local`);
        expect(after['passwordHash']).toBe('erased');
        expect(after['name']).toBeUndefined();
        expect(await User.findOne({ email: 'jane@studio.example' })).toBeNull();
        expect(await Membership.countDocuments({ userId: owner._id })).toBe(0);
        expect(await Invitation.countDocuments({ email: 'jane@studio.example' })).toBe(0);
        expect(
          (await Organization.collection.findOne({ _id: org._id }))!['sender'],
        ).toBeUndefined();
        expect(delta.anonymised.users).toHaveLength(1);
        expect(await verifyPassword('anything', after['passwordHash'] as string)).toBe(false);
        expect(await anonymiseUser(owner._id)).toEqual({
          deleted: {},
          anonymised: {},
          storage: [],
        });
      });
    });

    describe('anonymiseBusiness', () => {
      it('deletes platform audits nothing names, strips the ones a lot names, keeps the business and its opt-out', async () => {
        const business = await Business.create({
          domain: 'smile.example',
          originalUrl: 'https://smile.example',
          businessName: 'Smile',
          optedOutAt: at('2026-12-01T00:00:00Z'),
        });
        const free = await Audit.create({ businessId: business._id, status: 'COMPLETED' });
        const named = await Audit.create({
          businessId: business._id,
          status: 'COMPLETED',
          scores: { total: 40 },
          extractedContacts: { email: 'a@smile.example', socialLinks: [] },
        });
        await Lot.create({
          businessId: business._id,
          auditId: named._id,
          niche: 'dental',
          city: 'Vilnius',
          priceCents: 5000,
          currency: 'EUR',
          band: 'B',
          need: 0.5,
        });
        const delta = await anonymiseBusiness(business._id);
        expect(await Audit.countDocuments({ _id: free._id })).toBe(0);
        const kept = (await Audit.collection.findOne({ _id: named._id }))!;
        expect(kept['extractedContacts']).toBeUndefined();
        expect(kept['scores']).toMatchObject({ total: 40 });
        expect(delta.storage).toEqual([]);
        expect((await Business.findById(business._id))!.optedOutAt).toEqual(
          at('2026-12-01T00:00:00Z'),
        );
        expect(await anonymiseBusiness(business._id)).toEqual({
          deleted: {},
          anonymised: {},
          storage: [],
        });
      });
    });

    describe('re-apply after a restore (REV-299)', () => {
      // A "backup" is every collection read raw; a "restore" drops the database and puts it back
      const dump = async () => {
        const out: Record<string, Record<string, unknown>[]> = {};
        for (const collection of await mongoose.connection.db!.collections())
          out[collection.collectionName] = await collection.find().toArray();
        return out;
      };
      const restore = async (backup: Record<string, Record<string, unknown>[]>) => {
        await mongoose.connection.db!.dropDatabase();
        for (const [name, docs] of Object.entries(backup))
          if (docs.length > 0)
            await mongoose.connection.db!.collection(name).insertMany(docs as never);
      };
      const world = async () => {
        const tenant = new Types.ObjectId();
        const gone = await makeLead(tenant, {
          email: 'jane@smile.example',
          domain: 'smile.example',
        });
        const stays = await makeLead(tenant, {
          email: 'other@else.example',
          domain: 'else.example',
        });
        const owner = await makeOwnerRequest('jane@smile.example');
        const business = await Business.create({
          domain: 'optout.example',
          originalUrl: 'https://optout.example',
          businessName: 'Opt Out Ltd',
        });
        return { gone, stays, owner, business };
      };

      it('erases again what was erased after the backup, re-inserts suppressions and opt-outs, and a second run changes nothing', async () => {
        const { gone, stays, owner, business } = await world();
        const backupTime = new Date(Date.now() - 1000);
        const backup = await dump();

        // After the backup: an erasure, a suppression, an opt-out and a lead the backup never had
        const store = storage();
        await eraseSubject({ kind: 'email', value: 'jane@smile.example' }, ctx, {
          deleteStorage: store.deleteStorage,
        });
        const optedOutAt = new Date(Date.now() + 5);
        await Business.updateOne({ _id: business._id }, { $set: { optedOutAt } });
        await SuppressedAddress.create({ hash: hashAddress('late@optout.example') });
        const newer = await makeLead(new Types.ObjectId(), {
          email: 'new@after.example',
          domain: 'after.example',
        });
        await Business.updateOne({ _id: business._id }, { $set: { optedOutAt } });

        const file = await exportReapplyFile(backupTime);
        expect(file.erasures).toHaveLength(1);
        expect(file.suppressedHashes).toEqual([hashAddress('late@optout.example')]);
        expect(file.optOuts).toEqual([
          { businessId: String(business._id), optedOutAt: optedOutAt.toISOString() },
        ]);
        // ids, hashes and times only
        expect(JSON.stringify(file)).not.toMatch(/jane|smile|optout\.example|late@/i);

        await restore(backup);
        expect(await Lead.countDocuments({ _id: gone.lead._id })).toBe(1);
        expect(await Audit.countDocuments({ leadId: gone.lead._id })).toBe(1);
        expect(await OwnerRequest.countDocuments({ _id: owner.request._id })).toBe(1);
        expect(await PrivacyRequest.countDocuments()).toBe(0);
        expect(await Lead.countDocuments({ _id: newer.lead._id })).toBe(0);

        const again = storage();
        const report = await applyReapplyFile(parseReapplyFile(JSON.parse(JSON.stringify(file))), {
          deleteStorage: again.deleteStorage,
        });
        expect(await Lead.countDocuments({ _id: gone.lead._id })).toBe(0);
        expect(await Audit.countDocuments({ leadId: gone.lead._id })).toBe(0);
        expect(await MvpProject.countDocuments({ leadId: gone.lead._id })).toBe(0);
        expect(await EmailCampaign.countDocuments({ leadId: gone.lead._id })).toBe(0);
        expect(await AnalyticsEvent.countDocuments({ leadId: gone.lead._id })).toBe(0);
        expect(await OwnerRequest.countDocuments({ _id: owner.request._id })).toBe(0);
        expect(await PlatformEmail.countDocuments({})).toBe(0);
        expect(await Lead.countDocuments({ _id: stays.lead._id })).toBe(1);
        expect(
          await SuppressedAddress.countDocuments({ hash: hashAddress('late@optout.example') }),
        ).toBe(1);
        expect((await Business.findById(business._id).lean())!.optedOutAt).toEqual(optedOutAt);
        expect(report.changed['leads']).toBe(1);
        expect(report.suppressionsAdded).toBe(1);
        expect(report.optOutsFlagged).toBe(1);
        // The stored objects the restored records point at are deleted again
        expect(again.calls[0]).toContainEqual({
          bucket: 'assets',
          prefix: `screenshots/${gone.lead._id}/`,
        });
        expect(report.storageFailed).toEqual([]);

        const second = await applyReapplyFile(file, { deleteStorage: again.deleteStorage });
        expect(second).toEqual({
          changed: {},
          suppressionsAdded: 0,
          optOutsFlagged: 0,
          storageFailed: [],
        });
        expect(again.calls).toHaveLength(1);
      });

      it('reports the objects the storage delete could not remove, and an empty window exports nothing', async () => {
        const { gone } = await world();
        const backupTime = new Date(Date.now() - 1000);
        const backup = await dump();
        await eraseSubject({ kind: 'email', value: 'jane@smile.example' }, ctx, {
          deleteStorage: storage().deleteStorage,
        });
        const file = await exportReapplyFile(backupTime);
        await restore(backup);
        const prefix = `screenshots/${gone.lead._id}/`;
        const report = await applyReapplyFile(file, {
          deleteStorage: storage(new Set([prefix])).deleteStorage,
        });
        expect(report.storageFailed).toEqual([{ bucket: 'assets', prefix }]);

        const empty = await exportReapplyFile(new Date(Date.now() + 60_000));
        expect(empty).toMatchObject({ erasures: [], suppressedHashes: [], optOuts: [] });
      });

      it('does not flag a business that already has an opt-out, and rejects a malformed file before applying anything', async () => {
        const business = await Business.create({
          domain: 'kept.example',
          originalUrl: 'https://kept.example',
          businessName: 'Kept',
          optedOutAt: at('2026-12-01T00:00:00Z'),
        });
        const report = await applyReapplyFile(
          {
            version: 1,
            since: '2026-12-10T00:00:00.000Z',
            exportedAt: '2026-12-16T00:00:00.000Z',
            erasures: [],
            suppressedHashes: [],
            optOuts: [{ businessId: String(business._id), optedOutAt: '2026-12-15T00:00:00.000Z' }],
          },
          { deleteStorage: storage().deleteStorage },
        );
        expect(report.optOutsFlagged).toBe(0);
        expect((await Business.findById(business._id).lean())!.optedOutAt).toEqual(
          at('2026-12-01T00:00:00Z'),
        );

        const base = {
          version: 1,
          since: '2026-12-10T00:00:00.000Z',
          exportedAt: '2026-12-16T00:00:00.000Z',
          erasures: [],
          suppressedHashes: [],
          optOuts: [],
        };
        for (const bad of [
          null,
          { ...base, version: 2 },
          { ...base, since: 'yesterday' },
          { ...base, suppressedHashes: ['not-a-hash'] },
          { ...base, optOuts: [{ businessId: 'x', optedOutAt: base.since }] },
          {
            ...base,
            erasures: [
              {
                requestId: String(new Types.ObjectId()),
                createdAt: base.since,
                erased: [{ collectionName: 'leads', mode: 'deleted', ids: ['zz'] }],
              },
            ],
          },
        ])
          expect(() => parseReapplyFile(bad)).toThrow(ReapplyFileError);
        expect(parseReapplyFile(base)).toEqual(base);
        await expect(exportReapplyFile(new Date('nope'))).rejects.toThrow(ReapplyFileError);
      });
    });

    describe('eraseSubject', () => {
      it('erases an address everywhere, keeps accounting and the opt-out, records ids and hash, and is a no-op the second time', async () => {
        const tenant = new Types.ObjectId();
        const gone = await makeLead(tenant, {
          email: 'jane@smile.example',
          domain: 'smile.example',
        });
        const stays = await makeLead(tenant, {
          email: 'other@else.example',
          domain: 'else.example',
        });
        const owner = await makeOwnerRequest('jane@smile.example');
        const user = await User.create({
          email: 'jane@smile.example',
          passwordHash: 'scrypt$aa$bb',
          name: 'Jane',
        });
        const org = await Organization.create({
          name: 'Studio',
          sender: { name: 'Jane', address: 'jane@smile.example' },
        });
        await Membership.create({ userId: user._id, organizationId: org._id, role: 'owner' });
        await SuppressedAddress.create({ hash: hashAddress('jane@smile.example') });
        const reservation = await LotReservation.create({
          tenantId: org._id,
          lotId: new Types.ObjectId(),
          businessId: new Types.ObjectId(),
          auditId: new Types.ObjectId(),
          userId: user._id,
          amountCents: 1000,
          currency: 'EUR',
          status: 'SUCCEEDED',
          expiresAt: at('2027-01-01T00:00:00Z'),
        });
        await appendLedgerEntry({
          tenantId: org._id,
          reservationId: reservation._id,
          lotId: reservation.lotId,
          type: 'PAYMENT_SUCCEEDED',
          amountCents: 1000,
          currency: 'EUR',
        } as never);
        const ledgerBefore = await LedgerEntry.countDocuments();
        expect(ledgerBefore).toBe(1);
        const store = storage();

        const result = await eraseSubject({ kind: 'email', value: ' Jane@Smile.example' }, ctx, {
          deleteStorage: store.deleteStorage,
        });
        const counts = Object.fromEntries(result.counts.map((c) => [c.collection, c]));
        expect(counts['users']).toMatchObject({ matched: 1, anonymised: 1, deleted: 0 });
        expect(counts['leads']).toMatchObject({ matched: 1, deleted: 1 });
        expect(counts['ownerrequests']).toMatchObject({ matched: 1, deleted: 1 });
        expect(counts['suppressedaddresses']).toMatchObject({
          matched: 1,
          retained: 1,
          deleted: 0,
        });
        expect(counts['lotreservations']).toMatchObject({ matched: 1, retained: 1, deleted: 0 });
        expect(await Lead.countDocuments({ _id: gone.lead._id })).toBe(0);
        expect(await Lead.countDocuments({ _id: stays.lead._id })).toBe(1);
        expect(await OwnerRequest.countDocuments({ _id: owner.request._id })).toBe(0);
        expect(await PlatformEmail.countDocuments({})).toBe(0);
        expect(await User.findOne({ email: 'jane@smile.example' })).toBeNull();
        expect(
          (await Organization.collection.findOne({ _id: org._id }))!['sender'],
        ).toBeUndefined();
        expect(
          await SuppressedAddress.countDocuments({ hash: hashAddress('jane@smile.example') }),
        ).toBe(1);
        expect(await LotReservation.countDocuments({ _id: reservation._id })).toBe(1);
        expect(await LedgerEntry.countDocuments()).toBe(ledgerBefore);
        expect(store.calls).toHaveLength(1);
        expect(store.calls[0]).toContainEqual({
          bucket: 'assets',
          prefix: `screenshots/${gone.lead._id}/`,
        });
        expect(store.calls[0]).toContainEqual({
          bucket: 'demos',
          key: owner.request.preview!.storagePath,
        });
        expect(result.storageFailed).toEqual([]);

        const record = (await PrivacyRequest.findById(result.requestId).lean())!;
        expect(record).toMatchObject({ kind: 'erase', subjectKind: 'email' });
        expect(record.completedAt).toBeInstanceOf(Date);
        expect(record.subjectHash).toBe(
          privacySubjectHash({ kind: 'email', value: 'jane@smile.example' }, KEY),
        );
        const leadsErased = record.erasedIds.find((e) => e.collectionName === 'leads')!;
        expect(leadsErased).toMatchObject({ mode: 'deleted' });
        expect(leadsErased.ids.map(String)).toEqual([String(gone.lead._id)]);
        expect(JSON.stringify(await PrivacyRequest.collection.find().toArray())).not.toMatch(
          /jane/i,
        );

        const again = await eraseSubject({ kind: 'email', value: 'jane@smile.example' }, ctx, {
          deleteStorage: store.deleteStorage,
        });
        expect(again.counts.filter((c) => c.deleted > 0 || c.anonymised > 0)).toEqual([]);
      });

      it('erases a domain: leads, owner requests and platform audits go, the business, its opt-out and its rights stay', async () => {
        const tenant = new Types.ObjectId();
        const business = await Business.create({
          domain: 'smile.example',
          originalUrl: 'https://smile.example',
          businessName: 'Smile',
          optedOutAt: at('2026-12-01T00:00:00Z'),
        });
        const lead = await makeLead(tenant, {
          email: 'a@smile.example',
          domain: 'smile.example',
          businessId: business._id,
        });
        const platformAudit = await Audit.create({ businessId: business._id, status: 'COMPLETED' });
        const owner = await makeOwnerRequest('a@smile.example', {
          businessId: business._id,
          domain: 'smile.example',
        });
        const right = await ContactRight.create({
          tenantId: tenant,
          businessId: business._id,
          leadId: lead.lead._id,
          source: 'ADD_LEAD',
          grantedAt: at('2026-12-01T00:00:00Z'),
          expiresAt: at('2026-12-02T00:00:00Z'),
          cooldownUntil: at('2026-12-03T00:00:00Z'),
        });
        const store = storage();
        const result = await eraseSubject({ kind: 'domain', value: 'Smile.example' }, ctx, {
          deleteStorage: store.deleteStorage,
          rejectableStatuses: ['NEEDS_APPROVAL'],
        });
        expect(await Audit.countDocuments({ _id: platformAudit._id })).toBe(0);
        expect(await OwnerRequest.countDocuments({ _id: owner.request._id })).toBe(0);
        expect(await Business.countDocuments({ _id: business._id })).toBe(1);
        expect((await Business.findById(business._id))!.optedOutAt).toEqual(
          at('2026-12-01T00:00:00Z'),
        );
        expect(await ContactRight.countDocuments({ _id: right._id })).toBe(1);
        // The lead is named by the (expired) right: it stays as a shell
        const counts = Object.fromEntries(result.counts.map((c) => [c.collection, c]));
        expect(counts['leads']).toMatchObject({ matched: 1, anonymised: 1, deleted: 0 });
        expect(counts['businesses']).toMatchObject({ matched: 1, retained: 1 });
        expect(counts['contactrights']).toMatchObject({ matched: 1, retained: 1 });
        expect(store.calls[0]).toContainEqual({
          bucket: 'assets',
          prefix: `screenshots/business-${business._id}/`,
        });
      });

      it('refuses and changes nothing while an account is blocked, and records the refusal', async () => {
        const org = await Organization.create({ name: 'Studio' });
        const owner = await User.create({
          email: 'jane@studio.example',
          passwordHash: 'scrypt$aa$bb',
        });
        const member = await User.create({
          email: 'm@studio.example',
          passwordHash: 'scrypt$aa$bb',
        });
        await Membership.create({ userId: owner._id, organizationId: org._id, role: 'owner' });
        await Membership.create({ userId: member._id, organizationId: org._id, role: 'viewer' });
        const lead = await makeLead(new Types.ObjectId(), {
          email: 'jane@studio.example',
          domain: 'studio.example',
        });
        const store = storage();

        const error = await eraseSubject({ kind: 'email', value: 'jane@studio.example' }, ctx, {
          deleteStorage: store.deleteStorage,
        }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(PrivacyEraseBlockedError);
        expect((error as PrivacyEraseBlockedError).blockers).toEqual([
          { userId: String(owner._id), reason: 'sole_owner_with_members' },
        ]);
        expect(await Lead.countDocuments({ _id: lead.lead._id })).toBe(1);
        expect((await User.findById(owner._id))!.email).toBe('jane@studio.example');
        expect(store.calls).toEqual([]);
        const record = (await PrivacyRequest.findOne({ kind: 'erase' }).lean())!;
        expect(record.error).toContain('PRIVACY_ERASE_BLOCKED');
      });

      it('never lets the admin erase their own account', async () => {
        const me = await User.create({
          email: 'admin@platform.example',
          passwordHash: 'scrypt$aa$bb',
        });
        const error = await eraseSubject(
          { kind: 'email', value: 'admin@platform.example' },
          { subjectKey: KEY, actorUserId: me._id },
          { deleteStorage: storage().deleteStorage },
        ).catch((e: unknown) => e);
        expect((error as PrivacyEraseBlockedError).blockers[0]).toMatchObject({ reason: 'self' });
        expect((await User.findById(me._id))!.email).toBe('admin@platform.example');
      });

      it('keeps a failed storage delete on the record and retries it at the next erase of the subject', async () => {
        const tenant = new Types.ObjectId();
        const lead = await makeLead(tenant, {
          email: 'jane@smile.example',
          domain: 'smile.example',
        });
        const failing = new Set([`screenshots/${lead.lead._id}/`]);
        const first = storage(failing);
        const result = await eraseSubject({ kind: 'email', value: 'jane@smile.example' }, ctx, {
          deleteStorage: first.deleteStorage,
        });
        // The database work is done even though the storage was not
        expect(await Lead.countDocuments({ _id: lead.lead._id })).toBe(0);
        expect(result.storageFailed).toEqual([
          { bucket: 'assets', prefix: `screenshots/${lead.lead._id}/` },
        ]);
        const stored = (await PrivacyRequest.findById(result.requestId).lean())!;
        expect(stored.storageFailed).toHaveLength(1);

        const second = storage();
        await eraseSubject({ kind: 'email', value: 'jane@smile.example' }, ctx, {
          deleteStorage: second.deleteStorage,
        });
        expect(second.calls[0]).toEqual([
          { bucket: 'assets', prefix: `screenshots/${lead.lead._id}/` },
        ]);
        expect((await PrivacyRequest.findById(result.requestId).lean())!.storageFailed).toEqual([]);
      });
    });

    it('the privacyrequests model refuses a subject hash that is not 64 hex characters', async () => {
      await expect(
        PrivacyRequest.create({
          kind: 'lookup',
          subjectKind: 'email',
          subjectHash: 'jane@smile.example',
          actorUserId: admin,
        }),
      ).rejects.toThrow(/subjectHash/);
    });
  });

  describe('retention sweep (REV-294)', () => {
    const NOW = at('2027-01-01T00:00:00Z');
    const cutoffs = retentionCutoffs(NOW, RETENTION_DEFAULTS);
    const day = 86_400_000;
    const storage = () => {
      const calls: StorageTarget[][] = [];
      return {
        calls,
        deleteStorage: async (targets: StorageTarget[]): Promise<StorageTarget[]> => {
          calls.push(targets);
          return [];
        },
      };
    };

    const makeLead = async (updatedAt: Date, tags: string[] = []) => {
      const tenantId = new Types.ObjectId();
      const lead = await Lead.create({
        tenantId,
        businessName: 'Smile Dental',
        originalUrl: `https://d-${new Types.ObjectId()}.example/`,
        domain: `d-${new Types.ObjectId()}.example`,
        niche: 'dental',
        contactEmail: 'jane@smile.example',
        status: 'AUDITED',
        tags,
      });
      await Lead.collection.updateOne({ _id: lead._id }, { $set: { updatedAt } });
      const audit = await Audit.create({ leadId: lead._id, status: 'COMPLETED' });
      return { lead, tenantId, audit };
    };
    const makeCampaign = async (
      lead: { _id: Types.ObjectId },
      tenantId: Types.ObjectId,
      updatedAt: Date,
    ) => {
      const campaign = await EmailCampaign.create({
        tenantId,
        leadId: lead._id,
        auditId: new Types.ObjectId(),
        status: 'NEEDS_APPROVAL',
        senderEmail: 'studio@example.com',
        recipientEmail: 'jane@smile.example',
        subject: 'Hello',
        bodyHtml: '<p>Hi</p>',
        bodyPlainText: 'Hi',
        trackingToken: `tok-${lead._id}`,
      });
      await EmailCampaign.collection.updateOne({ _id: campaign._id }, { $set: { updatedAt } });
      return campaign;
    };

    const makeRequest = async (
      over: {
        status?: string;
        expiresAt?: Date;
        consent?: { at: Date; withdrawnAt?: Date };
        rightId?: Types.ObjectId;
        erasedAt?: Date;
      } = {},
    ) => {
      const businessId = new Types.ObjectId();
      const request = await OwnerRequest.create({
        businessId,
        auditId: new Types.ObjectId(),
        domain: `o-${businessId}.example`,
        niche: 'dental',
        city: 'Vilnius',
        status: over.status ?? 'EXPIRED',
        viewTokenHash: new Types.ObjectId().toString().padEnd(64, '0'),
        requesterIpHash: 'b'.repeat(64),
        expiresAt: over.expiresAt ?? at('2026-01-01T00:00:00Z'),
        confirmation: {
          email: `o-${businessId}@o.example`,
          tokenHash: new Types.ObjectId().toString().padEnd(64, '1'),
          expiresAt: at('2026-01-01T00:00:00Z'),
          sentAt: at('2025-12-01T00:00:00Z'),
        },
        ...(over.rightId ? { rightId: over.rightId } : {}),
        ...(over.erasedAt ? { erasedAt: over.erasedAt } : {}),
        ...(over.consent
          ? {
              consent: {
                at: over.consent.at,
                ...(over.consent.withdrawnAt ? { withdrawnAt: over.consent.withdrawnAt } : {}),
                textVersion: 'v3',
                text: 'I consent',
                email: `o-${businessId}@o.example`,
                source: 'public_check',
                ipHash: 'c'.repeat(64),
                lotPrice: {
                  amountCents: 14900,
                  currency: 'EUR',
                  need: 0.6,
                  band: 'B',
                  signals: [],
                },
                placement: 'LOT_CREATED',
              },
            }
          : {}),
      });
      await PlatformEmail.create({
        kind: 'OWNER_CONFIRMATION',
        deliveryMode: 'SIMULATED',
        from: 'Revamp <no-reply@revampdemo.com>',
        to: `o-${businessId}@o.example`,
        subject: 'Confirm',
        text: 'link',
        html: '<p>link</p>',
        ownerRequestId: request._id,
      });
      return request;
    };

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-retention-test' });
      await Promise.all(
        [Lead, Audit, EmailCampaign, AnalyticsEvent, OwnerRequest, PlatformEmail, ContactRight].map(
          (model) => model.init(),
        ),
      );
    });
    beforeEach(async () => {
      await mongoose.connection.db!.dropDatabase();
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });

    it('computes each cutoff from the settings', () => {
      expect(cutoffs.unconfirmedRequest).toEqual(at('2026-12-02T00:00:00Z'));
      expect(cutoffs.consent).toEqual(at('2024-01-01T00:00:00Z'));
      expect(cutoffs.lead).toEqual(at('2025-01-01T00:00:00Z'));
      expect(RETENTION_MINIMUMS.leadInactiveMonths).toBeGreaterThanOrEqual(6);
    });

    it('unconfirmed requests: one day before 30 days after expiry stays, one day after goes, with their emails', async () => {
      const stays = await makeRequest({
        expiresAt: new Date(cutoffs.unconfirmedRequest.getTime() + day),
      });
      const goes = await makeRequest({
        expiresAt: new Date(cutoffs.unconfirmedRequest.getTime() - day),
        status: 'FAILED',
      });
      const live = await makeRequest({
        status: 'CONFIRMED',
        expiresAt: at('2027-02-01T00:00:00Z'),
      });
      expect(await findUnconfirmedExpiredRequests(NOW, RETENTION_DEFAULTS)).toEqual([goes._id]);
      const { calls, deleteStorage } = storage();
      const counts = await applyRetention(NOW, RETENTION_DEFAULTS, { deleteStorage });
      expect(counts).toMatchObject({
        unconfirmedRequests: 1,
        consentRequests: 0,
        leads: 0,
        failed: 0,
      });
      expect(await OwnerRequest.exists({ _id: goes._id })).toBeNull();
      expect(await PlatformEmail.countDocuments({ ownerRequestId: goes._id })).toBe(0);
      expect(await OwnerRequest.exists({ _id: stays._id })).not.toBeNull();
      expect(await OwnerRequest.exists({ _id: live._id })).not.toBeNull();
      expect(calls).toEqual([]);
    });

    it('consent requests: withdrawn 3 years ago goes, a day short stays; the end of the right counts for a live consent', async () => {
      const withdrawnOld = await makeRequest({
        status: 'WITHDRAWN',
        consent: {
          at: at('2023-01-01T00:00:00Z'),
          withdrawnAt: new Date(cutoffs.consent.getTime() - day),
        },
      });
      const withdrawnRecent = await makeRequest({
        status: 'WITHDRAWN',
        consent: {
          at: at('2023-01-01T00:00:00Z'),
          withdrawnAt: new Date(cutoffs.consent.getTime() + day),
        },
      });
      const rightEnded = await ContactRight.create({
        tenantId: new Types.ObjectId(),
        businessId: new Types.ObjectId(),
        leadId: new Types.ObjectId(),
        source: 'INBOUND',
        grantedAt: at('2023-01-01T00:00:00Z'),
        expiresAt: at('2023-12-01T00:00:00Z'),
        cooldownUntil: at('2024-01-01T00:00:00Z'),
      });
      const rightEndedLongAgo = await makeRequest({
        status: 'CONSENTED',
        rightId: rightEnded._id,
        consent: { at: at('2023-01-01T00:00:00Z') },
      });
      const rightStillRunning = await ContactRight.create({
        tenantId: new Types.ObjectId(),
        businessId: new Types.ObjectId(),
        leadId: new Types.ObjectId(),
        source: 'INBOUND',
        grantedAt: at('2023-01-01T00:00:00Z'),
        expiresAt: at('2025-06-01T00:00:00Z'),
        cooldownUntil: at('2025-07-01T00:00:00Z'),
      });
      const consentedRecentEnd = await makeRequest({
        status: 'CONSENTED',
        rightId: rightStillRunning._id,
        consent: { at: at('2023-01-01T00:00:00Z') },
      });
      const scrubbed = await makeRequest({
        status: 'WITHDRAWN',
        erasedAt: at('2026-06-01T00:00:00Z'),
        consent: { at: at('2022-01-01T00:00:00Z'), withdrawnAt: at('2022-06-01T00:00:00Z') },
      });
      const found = (await findExpiredConsentRequests(NOW, RETENTION_DEFAULTS)).map(String).sort();
      expect(found).toEqual([withdrawnOld._id, rightEndedLongAgo._id].map(String).sort());
      const counts = await applyRetention(NOW, RETENTION_DEFAULTS, storage());
      expect(counts.consentRequests).toBe(2);
      expect(await OwnerRequest.exists({ _id: withdrawnOld._id })).toBeNull();
      expect(await OwnerRequest.exists({ _id: rightEndedLongAgo._id })).toBeNull();
      for (const kept of [withdrawnRecent, consentedRecentEnd, scrubbed])
        expect(await OwnerRequest.exists({ _id: kept._id })).not.toBeNull();
      expect(await ContactRight.countDocuments({})).toBe(2);
    });

    it('leads: last activity is the latest of the lead, its campaign and its newest event', async () => {
      const before = new Date(cutoffs.lead.getTime() - day);
      const after = new Date(cutoffs.lead.getTime() + day);
      const idle = await makeLead(before);
      const recent = await makeLead(after);
      const campaignActive = await makeLead(before);
      await makeCampaign(campaignActive.lead, campaignActive.tenantId, after);
      const campaignIdle = await makeLead(before);
      await makeCampaign(campaignIdle.lead, campaignIdle.tenantId, before);
      const eventActive = await makeLead(before);
      await AnalyticsEvent.create({
        tenantId: eventActive.tenantId,
        leadId: eventActive.lead._id,
        eventType: 'pageview',
        timestamp: after,
      });
      const demo = await makeLead(before, ['demo-seed']);
      const shell = await makeLead(before, [LEAD_ERASED_TAG]);
      expect((await findInactiveLeads(NOW, RETENTION_DEFAULTS)).map(String).sort()).toEqual(
        [idle.lead._id, campaignIdle.lead._id].map(String).sort(),
      );
      const { calls, deleteStorage } = storage();
      const counts = await applyRetention(NOW, RETENTION_DEFAULTS, { deleteStorage });
      expect(counts).toMatchObject({ leads: 2, failed: 0, storageFailed: 0 });
      for (const gone of [idle, campaignIdle]) {
        expect(await Lead.exists({ _id: gone.lead._id })).toBeNull();
        expect(await Audit.exists({ leadId: gone.lead._id })).toBeNull();
      }
      expect(await EmailCampaign.exists({ leadId: campaignIdle.lead._id })).toBeNull();
      for (const kept of [recent, campaignActive, eventActive, demo, shell])
        expect(await Lead.exists({ _id: kept.lead._id })).not.toBeNull();
      expect(calls.flat().some((t) => t.bucket === 'assets')).toBe(true);
    });

    it('respects the batch limit and a second run is a no-op', async () => {
      const before = new Date(cutoffs.lead.getTime() - day);
      for (let i = 0; i < 3; i++) await makeLead(before);
      for (let i = 0; i < 3; i++) await makeRequest();
      const first = await applyRetention(NOW, RETENTION_DEFAULTS, { ...storage(), limit: 2 });
      expect(first).toMatchObject({ leads: 2, unconfirmedRequests: 2 });
      const second = await applyRetention(NOW, RETENTION_DEFAULTS, { ...storage(), limit: 2 });
      expect(second).toMatchObject({ leads: 1, unconfirmedRequests: 1 });
      const third = await applyRetention(NOW, RETENTION_DEFAULTS, storage());
      expect(third).toEqual({
        unconfirmedRequests: 0,
        consentRequests: 0,
        leads: 0,
        failed: 0,
        storageFailed: 0,
      });
    });

    it('a failure on one record is reported and the run continues; a failed storage delete is counted', async () => {
      const before = new Date(cutoffs.lead.getTime() - day);
      await makeLead(before);
      await makeLead(before);
      const warnings: string[] = [];
      const spy = vi.spyOn(Lead, 'findById').mockImplementationOnce(() => {
        throw new Error('boom');
      });
      const counts = await applyRetention(NOW, RETENTION_DEFAULTS, {
        deleteStorage: async (targets) => targets,
        warn: (m) => warnings.push(m),
      });
      spy.mockRestore();
      expect(counts.failed).toBe(1);
      expect(counts.leads).toBe(1);
      expect(counts.storageFailed).toBeGreaterThan(0);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).not.toMatch(/@/);
      expect(await Lead.countDocuments({})).toBe(1);
    });

    it('builds the TTL indexes with the periods of the notice', async () => {
      for (const model of [AnalyticsEvent, PlatformEmail, PrivacyRequest]) {
        await model.createCollection().catch(() => undefined);
        await model.createIndexes();
      }
      const ttl = async (
        model: {
          collection: { indexes(): Promise<{ name?: string; expireAfterSeconds?: number }[]> };
        },
        name: string,
      ) => (await model.collection.indexes()).find((i) => i.name === name)?.expireAfterSeconds;
      expect(await ttl(AnalyticsEvent, 'timestamp_1')).toBe(ANALYTICS_EVENT_TTL_SECONDS);
      expect(ANALYTICS_EVENT_TTL_SECONDS).toBe(365 * 86_400);
      expect(await ttl(PlatformEmail, 'createdAt_1')).toBe(PLATFORM_EMAIL_TTL_SECONDS);
      expect(PLATFORM_EMAIL_TTL_SECONDS).toBe(90 * 86_400);
      expect(await ttl(PrivacyRequest, 'createdAt_1')).toBe(PRIVACY_REQUEST_TTL_SECONDS);
      expect(PRIVACY_REQUEST_TTL_SECONDS).toBe(3 * 365 * 86_400);
    });

    it('2026-12-19-retention-ttl-indexes converts a plain timestamp_1 index and can run twice', async () => {
      const entry = MIGRATIONS.find((m) => m.id === '2026-12-19-retention-ttl-indexes');
      expect(entry).toBeDefined();
      await AnalyticsEvent.collection.dropIndexes();
      await AnalyticsEvent.collection.createIndex({ timestamp: 1 });
      const note = await entry!.up();
      expect(note).toContain('dropped the plain analyticsevents.timestamp_1');
      const built = (await AnalyticsEvent.collection.indexes()).find(
        (i) => i.name === 'timestamp_1',
      );
      expect(built?.expireAfterSeconds).toBe(ANALYTICS_EVENT_TTL_SECONDS);
      expect(await entry!.up()).not.toContain('dropped');
    }, 30_000);
  });

  describe('schema migrations (REV-276)', () => {
    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-migrations-test' });
      await SchemaMigration.init();
    }, 30_000);

    afterAll(async () => {
      await mongoose.disconnect();
    });

    const stamp = () => `t${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const registry = (ids: string[], ran: string[], failOn?: string): Migration[] =>
      ids.map((id) => ({
        id,
        description: id,
        up: async () => {
          if (id === failOn) throw new Error(`boom ${id}`);
          ran.push(id);
          return `ran ${id}`;
        },
      }));

    it('a dry run lists every pending id in order and writes nothing', async () => {
      const [a, b] = [stamp(), stamp()];
      const ran: string[] = [];
      const result = await runMigrations({
        apply: false,
        release: 'r1',
        migrations: registry([a, b], ran),
      });
      expect(result.pending).toEqual([a, b]);
      expect(result.applied).toEqual([]);
      expect(ran).toEqual([]);
      expect(await SchemaMigration.countDocuments({ _id: { $in: [a, b] } })).toBe(0);
    }, 30_000);

    it('apply runs in order, records release and date, and a second apply runs nothing', async () => {
      const [a, b] = [stamp(), stamp()];
      const ran: string[] = [];
      const migrations = registry([a, b], ran);
      const first = await runMigrations({ apply: true, release: 'r2', migrations });
      expect(ran).toEqual([a, b]);
      expect(first.applied.map((x) => x.id)).toEqual([a, b]);
      const rows = await SchemaMigration.find({ _id: { $in: [a, b] } }).lean();
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ release: 'r2' });
      expect(rows[0]?.appliedAt).toBeInstanceOf(Date);
      const second = await runMigrations({ apply: true, release: 'r3', migrations });
      expect(second.pending).toEqual([]);
      expect(second.applied).toEqual([]);
      expect(ran).toEqual([a, b]);
    }, 30_000);

    it('a failing up stops the run, records only the earlier ones and rethrows', async () => {
      const [a, b, c] = [stamp(), stamp(), stamp()];
      const ran: string[] = [];
      await expect(
        runMigrations({ apply: true, release: 'r4', migrations: registry([a, b, c], ran, b) }),
      ).rejects.toThrow(`boom ${b}`);
      expect(ran).toEqual([a]);
      expect(await SchemaMigration.countDocuments({ _id: a })).toBe(1);
      expect(await SchemaMigration.countDocuments({ _id: { $in: [b, c] } })).toBe(0);
    }, 30_000);

    it('skips a migration that is already recorded', async () => {
      const [a, b] = [stamp(), stamp()];
      await SchemaMigration.create({ _id: a, appliedAt: new Date(), release: 'old' });
      const ran: string[] = [];
      const result = await runMigrations({
        apply: true,
        release: 'r5',
        migrations: registry([a, b], ran),
      });
      expect(result.pending).toEqual([b]);
      expect(ran).toEqual([b]);
    }, 30_000);

    it('treats a duplicate record from a concurrent run as applied', async () => {
      const a = stamp();
      const migrations: Migration[] = [
        {
          id: a,
          description: a,
          up: async () => {
            await SchemaMigration.create({ _id: a, appliedAt: new Date(), release: 'other' });
            return 'done';
          },
        },
      ];
      const result = await runMigrations({ apply: true, release: 'r6', migrations });
      expect(result.applied.map((x) => x.id)).toEqual([a]);
      expect(await SchemaMigration.countDocuments({ _id: a })).toBe(1);
    }, 30_000);

    it('2026-12-13-create-indexes rebuilds a dropped secondary index', async () => {
      const entry = MIGRATIONS.find((m) => m.id === '2026-12-13-create-indexes');
      expect(entry).toBeDefined();
      await Lead.createIndexes();
      const has = async () =>
        (await Lead.collection.indexes()).some(
          (i) => JSON.stringify(i.key) === JSON.stringify({ tenantId: 1, status: 1 }),
        );
      expect(await has()).toBe(true);
      await Lead.collection.dropIndex('tenantId_1_status_1');
      expect(await has()).toBe(false);
      const note = await entry!.up();
      expect(note).toMatch(/indexes checked for \d+ models/);
      expect(await has()).toBe(true);
    }, 30_000);

    it('2026-12-14-platform-email-outbox-index builds the outbox sort index and can run twice', async () => {
      const entry = MIGRATIONS.find((m) => m.id === '2026-12-14-platform-email-outbox-index');
      expect(entry).toBeDefined();
      const names = async () =>
        (await PlatformEmail.collection.indexes().catch(() => [])).map((i) => i.name);
      await PlatformEmail.createCollection().catch(() => undefined);
      await PlatformEmail.collection.dropIndexes();
      expect(await names()).not.toContain('createdAt_-1__id_-1');
      await entry!.up();
      const built = (await PlatformEmail.collection.indexes()).find(
        (i) => i.name === 'createdAt_-1__id_-1',
      );
      expect(built?.key).toEqual({ createdAt: -1, _id: -1 });
      await entry!.up();
      expect(await names()).toContain('createdAt_-1__id_-1');
    }, 30_000);

    // REV-285 PR B: the 19 indexes no query reads (the previous release stopped declaring them)
    const OLD_INDEXES: [string, Record<string, 1 | -1>][] = [
      ['analyticsevents', { leadId: 1 }],
      ['analyticsevents', { campaignId: 1 }],
      ['analyticsevents', { mvpProjectId: 1 }],
      ['analyticsevents', { trackingToken: 1 }],
      ['analyticsevents', { eventType: 1 }],
      ['analyticsevents', { trackingToken: 1, eventType: 1 }],
      ['analyticsevents', { leadId: 1, timestamp: -1 }],
      ['leads', { niche: 1 }],
      ['leads', { contactEmail: 1 }],
      ['leads', { onePageBrochure: -1, createdAt: -1 }],
      ['audits', { status: 1 }],
      ['mvpprojects', { auditId: 1 }],
      ['emailcampaigns', { status: 1 }],
      ['emailcampaigns', { recipientEmail: 1 }],
      ['contactrights', { businessId: 1, expiresAt: -1 }],
      ['lots', { auditId: 1 }],
      ['ledgerentries', { tenantId: 1, createdAt: -1 }],
      ['rightrefunds', { tenantId: 1, createdAt: -1 }],
      ['platformemails', { createdAt: -1 }],
    ];
    const indexNames = async (collection: string) =>
      (await mongoose.connection.collection(collection).indexes()).map((i) => i.name);
    const dropEntry = () => {
      const entry = MIGRATIONS.find((m) => m.id === '2026-12-15-drop-unread-indexes');
      expect(entry).toBeDefined();
      return entry!;
    };
    const buildDeclared = async () => {
      for (const name of mongoose.modelNames()) {
        const model = mongoose.model(name);
        await model.createCollection().catch(() => undefined);
        await model.createIndexes();
      }
    };

    it('2026-12-15-drop-unread-indexes drops the 19 unread indexes, keeps every declared one and reports no drift', async () => {
      await buildDeclared();
      for (const [collection, key] of OLD_INDEXES) {
        await mongoose.connection.collection(collection).createIndex(key);
      }
      const old = OLD_INDEXES.map(([collection, key]) => [collection, keyName(key)] as const);
      for (const [collection, name] of old) expect(await indexNames(collection)).toContain(name);

      const note = await dropEntry().up();
      for (const [collection, name] of old)
        expect(await indexNames(collection)).not.toContain(name);
      for (const drift of await readIndexDrift()) {
        expect(drift).toEqual({ collection: drift.collection, extra: [], missing: [] });
      }
      expect(note).toContain('dropped 19');
      expect(note).toContain('indexes match the models');
      expect(note).not.toContain('\n');
      expect(note.length).toBeLessThanOrEqual(1500);
      console.info(`drop note: ${note}`);

      const again = await dropEntry().up();
      expect(again).toContain('dropped 0');
      expect(again).toContain('already absent 19');
      expect(again).toContain('indexes match the models');
    }, 60_000);

    it('the drop migration does not throw when the collections do not exist', async () => {
      const db = mongoose.connection.db!;
      for (const [collection] of OLD_INDEXES) {
        await db.dropCollection(collection).catch(() => undefined);
      }
      const note = await dropEntry().up();
      expect(note).toContain('dropped 0');
      expect(note).toContain('already absent 19');
      expect(note).toContain('missing:');
      await buildDeclared();
    }, 60_000);

    it('the drop refuses a name a model still declares and drops nothing', async () => {
      await buildDeclared();
      expect(await indexNames('leads')).toContain('tenantId_1_status_1');
      await expect(
        dropUnreadIndexes({ leads: ['niche_1', 'tenantId_1_status_1'] }),
      ).rejects.toThrow(/leads\.tenantId_1_status_1/);
      expect(await indexNames('leads')).toContain('tenantId_1_status_1');
      expect(Object.values(UNREAD_INDEXES).flat()).toHaveLength(19);
    }, 60_000);
  });
  // REV-180: every index the models declare is either the winning plan of a query the code runs, or listed with the reason it is not
  describe('index plans (REV-180)', () => {
    const DAY = 86_400_000;
    const now = Date.now();
    const at = (daysAgo: number) => new Date(now - daysAgo * DAY);
    const pick = <T>(list: readonly T[], i: number): T => list[i % list.length]!;
    const sha = (value: string) => createHash('sha256').update(value).digest('hex');
    const ids = (n: number) => Array.from({ length: n }, () => new Types.ObjectId());
    const tenants = ids(5);
    const businesses = ids(60);
    const leadIds = ids(300);
    const users = ids(12);
    const lotIds = ids(120);
    const reservationIds = ids(200);
    const rightIds = ids(150);
    const auditIds = ids(240);
    const ownerRequestIds = ids(150);
    const NICHES = ['dental', 'salon'] as const;
    const CITIES = ['berlin', 'minsk'] as const;
    const t0 = tenants[0]!;
    const b0 = businesses[0]!;
    // The studio's scope wraps every filter like this (`scopedFilter`, apps/api/src/data/tenant-scope.ts)
    const scoped = (tenant: Types.ObjectId, filter: Record<string, unknown>) => ({
      $and: [{ tenantId: tenant }, filter],
    });

    type Plan = {
      model: { collection: { collectionName: string; find: Function; aggregate?: Function } };
      filter: Record<string, unknown>;
      sort?: Record<string, 1 | -1>;
      limit?: number;
      index: string | string[];
      /** The function or route whose query this mirrors, with the file */
      source: string;
      /** The index serves the filter and the sort is finished in memory (a top-k SORT stage) */
      memorySort?: true;
      /**
       * Indexes that serve this filter at the same cost (the filter names only their shared first key), so the planner's
       * choice among them is a tie that a server version may break differently; any of them passes
       */
      tiedWith?: string[];
    };

    const seedAll = async () => {
      const leadStatuses = [
        'QUEUED',
        'QUEUED',
        'AUDITING',
        'AUDIT_FAILED',
        'GENERATING',
        'NEEDS_APPROVAL',
        'SCHEDULED',
        'SENT',
        'OPENED',
        'REJECTED',
        'UNSUBSCRIBED',
        'QUEUED',
        'AUDITING',
        'SENT',
        'QUEUED',
        'AUDIT_FAILED',
        'QUEUED',
        'SENT',
        'QUEUED',
        'AUDITED',
        'QUEUED',
        'REJECTED',
        'QUEUED',
        'AUDIT_FAILED',
        'QUEUED',
      ];
      const leads = leadIds.map((_id, i) => ({
        _id,
        businessName: `Lead ${i}`,
        originalUrl: `https://l${i}.example`,
        domain: `l${i}.example`,
        externalId: `ext-${i}`,
        phoneE164: `+4930${String(100000 + i)}`,
        contactEmail: `info@l${i}.example`,
        niche: pick(NICHES, i),
        status: pick(leadStatuses, i),
        tenantId: pick(tenants, i),
        businessId: businesses[Math.floor(i / 5)],
        onePageBrochure: i % 7 === 0,
        tags: i % 11 === 0 ? ['demo-seed'] : [],
        createdAt: at(i % 200),
        updatedAt: at(i % 90),
      }));
      const audits = auditIds.map((_id, i) => ({
        _id,
        ...(i % 4 === 3 ? {} : { leadId: leadIds[i % 300] }),
        businessId: pick(businesses, i),
        status: pick(['COMPLETED', 'QUEUED', 'PROCESSING', 'FAILED', 'COMPLETED'], i),
        createdAt: at(i % 150),
      }));
      const mvps = leadIds.slice(0, 150).map((leadId, i) => ({
        tenantId: pick(tenants, i),
        leadId,
        auditId: pick(auditIds, i),
        previewSlug: `slug-${i}`,
        createdAt: at(i),
      }));
      const campaigns = leadIds.slice(0, 150).map((leadId, i) => ({
        tenantId: pick(tenants, i),
        leadId,
        status: pick(['DRAFT', 'NEEDS_APPROVAL', 'SCHEDULED', 'SENDING', 'DELIVERED'], i),
        recipientEmail: `owner${i % 40}@example.com`,
        trackingToken: `token-${i}`,
        createdAt: at(i),
      }));
      const businessDocs = businesses.map((_id, i) => ({
        _id,
        domain: `b${i}.example`,
        originalUrl: `https://b${i}.example`,
        businessName: `Business ${i}`,
        niche: pick(NICHES, i),
        city: pick(CITIES, i),
      }));
      const rights = rightIds.map((_id, i) => ({
        _id,
        tenantId: pick(tenants, i),
        businessId: pick(businesses, i),
        leadId: pick(leadIds, i),
        source: pick(['ADD_LEAD', 'PURCHASE', 'INBOUND'], i),
        grantedAt: at(30 + (i % 60)),
        expiresAt: at((i % 60) - 20),
        ...(i % 5 === 0 ? { endedAt: at(10) } : {}),
      }));
      const lots = lotIds.map((_id, i) => ({
        _id,
        businessId: businesses[i % 60],
        // Live lots are one per business (partial unique index); the rest are history
        ...(i < 30 ? { live: true } : {}),
        auditId: pick(auditIds, i),
        niche: pick(NICHES, i),
        city: pick(CITIES, i),
        band: pick(['LOW', 'MID', 'HIGH'], i),
        status:
          i < 30 ? pick(['DRAFT', 'OPEN', 'RESERVED'], i) : pick(['SOLD', 'WITHDRAWN', 'OPEN'], i),
        releaseAt: at((i % 50) - 5),
        createdAt: at(i),
      }));
      const reservations = reservationIds.map((_id, i) => ({
        _id,
        tenantId: pick(tenants, i),
        lotId: pick(lotIds, i),
        businessId: pick(businesses, i),
        auditId: pick(auditIds, i),
        userId: pick(users, i),
        status:
          i < 4
            ? 'PENDING'
            : pick(['SUCCEEDED', 'EXPIRED', 'CANCELED', 'PAID', 'REFUNDED', 'REFUNDING'], i),
        ...(i % 3 === 0 ? { paymentIntentId: `pi_${i}` } : {}),
        ...(i % 6 === 0 ? { rightId: pick(rightIds, i) } : {}),
        amountCents: 1000,
        expiresAt: at((i % 30) - 5),
        ...(i % 2 === 0 ? { paidAt: at(i % 20) } : {}),
        createdAt: at(i % 90),
        updatedAt: at(i % 30),
      }));
      const ledger = reservationIds.map((reservationId, i) => ({
        tenantId: pick(tenants, i),
        reservationId,
        lotId: pick(lotIds, i),
        type: pick(
          ['PAYMENT_CREATED', 'PAYMENT_SUCCEEDED', 'REFUND_CREATED', 'BUSINESS_INVALID'],
          i,
        ),
        amountCents: 1000,
        currency: 'EUR',
        ...(i % 2 === 0 ? { stripeEventId: `evt_${i}` } : {}),
        createdAt: at(i % 120),
      }));
      const owners = ownerRequestIds.map((_id, i) => ({
        _id,
        businessId: pick(businesses, i),
        auditId: pick(auditIds, i),
        viewTokenHash: sha(`view-${i}`),
        status: pick(
          ['AUDITING', 'CONFIRMATION_SENT', 'CONFIRMED', 'CONSENTED', 'EXPIRED', 'WITHDRAWN'],
          i,
        ),
        expiresAt: at((i % 40) - 10),
        ...(i % 3 === 0
          ? {
              confirmation: {
                email: `o${i}@example.com`,
                tokenHash: sha(`confirm-${i}`),
                withdrawTokenHash: sha(`withdraw-${i}`),
                expiresAt: at(-1),
                sentAt: at(1),
              },
            }
          : {}),
        ...(i % 4 === 0
          ? {
              preview: {
                status: pick(['READY', 'QUEUED', 'DELETED'], i),
                readyAt: at(i % 30),
                storagePath: `owner-previews/${i}/index.html`,
              },
            }
          : {}),
        ...(i % 5 === 0
          ? { consent: { placement: pick(['PENDING_RESERVATION', 'LOT_CREATED'], i) } }
          : {}),
        createdAt: at(i % 100),
      }));
      const scans = Array.from({ length: 80 }, (_, i) => ({
        niche: pick(NICHES, i),
        city: pick(CITIES, i),
        cityKey: `${pick(CITIES, i)}-${i % 20}`,
        trigger: 'demand',
        status: i < 2 ? 'RUNNING' : pick(['DONE', 'FAILED', 'DONE'], i),
        createdAt: at(i % 60),
        updatedAt: at(i % 60),
      }));
      const refunds = rightIds.slice(0, 100).map((rightId, i) => ({
        tenantId: pick(tenants, i),
        rightId,
        reservationId: pick(reservationIds, i),
        lotId: pick(lotIds, i),
        businessId: pick(businesses, i),
        paymentIntentId: `pi_r${i}`,
        amountCents: 100,
        priceCents: 1000,
        currency: 'EUR',
        status: pick(['PENDING', 'CREATED', 'SUCCEEDED', 'FAILED', 'SUCCEEDED'], i),
        ...(i % 2 === 0 ? { refundId: `re_${i}` } : {}),
        createdAt: at(i % 80),
        updatedAt: at(i % 40),
      }));
      const interests = Array.from({ length: 100 }, (_, i) => ({
        tenantId: pick(tenants, i),
        niche: pick(NICHES, Math.floor(i / 5)),
        city: `City ${Math.floor(i / 10)}`,
        cityKey: `city ${Math.floor(i / 10)}`,
        createdBy: pick(users, i),
      }));
      const accounts = users.map((_id, i) => ({ _id, email: `u${i}@example.com`, name: `U ${i}` }));
      const memberships = users.flatMap((userId, i) =>
        [0, 1, 2].map((k) => ({
          userId,
          organizationId: tenants[(i + k) % 5],
          role: k === 0 ? 'owner' : 'operator',
          createdAt: at(i + k),
        })),
      );
      const invitations = Array.from({ length: 40 }, (_, i) => ({
        organizationId: pick(tenants, i),
        email: `inv${i}@example.com`,
        role: 'operator',
        tokenHash: sha(`inv-${i}`),
        invitedBy: pick(users, i),
        expiresAt: at(-3),
        acceptedAt: i % 3 === 0 ? at(1) : null,
        revokedAt: null,
        createdAt: at(i),
      }));
      const platformEmails = Array.from({ length: 60 }, (_, i) => ({
        kind: 'OWNER_CONFIRMATION',
        ownerRequestId: pick(ownerRequestIds, i),
        createdAt: at(i),
      }));
      const suppressed = Array.from({ length: 100 }, (_, i) => ({ hash: sha(`addr-${i}`) }));
      const events = Array.from({ length: 200 }, (_, i) => ({
        tenantId: pick(tenants, i),
        leadId: pick(leadIds, i),
        trackingToken: `token-${i % 150}`,
        eventType: pick(['EMAIL_OPEN', 'LINK_CLICK'], i),
        timestamp: at(i % 100),
      }));
      const insert = async (model: { collection: { insertMany: Function } }, docs: object[]) => {
        await model.collection.insertMany(docs);
      };
      await insert(Lead, leads);
      await insert(Audit, audits);
      await insert(MvpProject, mvps);
      await insert(EmailCampaign, campaigns);
      await insert(AnalyticsEvent, events);
      await insert(User, accounts);
      await insert(Membership, memberships);
      await insert(Invitation, invitations);
      await insert(Business, businessDocs);
      await insert(ContactRight, rights);
      await insert(SuppressedAddress, suppressed);
      await insert(Lot, lots);
      await insert(Interest, interests);
      await insert(PlatformScan, scans);
      await insert(LotReservation, reservations);
      await insert(LedgerEntry, ledger);
      await insert(OwnerRequest, owners);
      await insert(PlatformEmail, platformEmails);
      await insert(RightRefund, refunds);
    };

    const PLANS: Plan[] = [
      // leads
      {
        model: Lead,
        filter: { businessId: b0 },
        index: 'businessId_1',
        source: 'optOutInSession: Lead.find({ businessId }) (opt-out.ts)',
      },
      {
        model: Lead,
        filter: scoped(t0, {
          $or: [
            { externalId: { $in: ['ext-1', 'ext-2', 'ext-3'] } },
            { domain: { $in: ['l1.example', 'l4.example'] } },
            { phoneE164: { $in: ['+4930100001', '+4930100002'] } },
          ],
        }),
        index: ['externalId_1', 'domain_1', 'phoneE164_1'],
        source:
          'findExistingLeadIds: scope.leads.find(leadMatchFilter(...)) (discovery.service.ts)',
      },
      {
        model: Lead,
        filter: { status: 'AUDITED', tags: { $ne: 'demo-seed' } },
        index: 'status_1',
        source:
          'recoverStalledAuditedLeads: Lead.find(stalledAuditedLeadFilter()) (stalled-lead-recovery.ts)',
      },
      {
        model: Lead,
        filter: { tenantId: t0 },
        sort: { onePageBrochure: -1, createdAt: -1 },
        limit: 20,
        index: 'tenantId_1_onePageBrochure_-1_createdAt_-1',
        source: 'LeadService.getLeads: scope.leads.find({}).sort(LEAD_LIST_SORT) (lead.service.ts)',
      },
      {
        model: Lead,
        filter: scoped(t0, { status: 'QUEUED' }),
        index: 'tenantId_1_status_1',
        source: 'LeadService.getLeads: scope.leads.countDocuments({ status }) (lead.service.ts)',
      },
      // audits
      {
        model: Audit,
        filter: { leadId: leadIds[0]! },
        sort: { createdAt: -1 },
        limit: 1,
        index: 'leadId_1',
        memorySort: true,
        source:
          'findAuditForLead: Audit.findOne({ leadId }).sort({ createdAt: -1 }) (audit-for-lead.ts)',
      },
      {
        model: Audit,
        filter: { businessId: b0, status: 'COMPLETED' },
        sort: { createdAt: -1 },
        limit: 1,
        index: 'businessId_1_status_1_createdAt_-1',
        source:
          'findAuditForLead: Audit.findOne({ businessId, status: COMPLETED }).sort({ createdAt: -1 }) (audit-for-lead.ts)',
      },
      // mvpprojects
      {
        model: MvpProject,
        filter: scoped(t0, { leadId: leadIds[0]! }),
        index: 'leadId_1',
        source: 'TrackingService: scope.mvps.findOne({ leadId }) (tracking.service.ts)',
      },
      {
        model: MvpProject,
        filter: { previewSlug: 'slug-7' },
        index: 'previewSlug_1',
        source: 'bySecret.mvpBySlug: MvpProject.findOne({ previewSlug }) (tenant-scope.ts)',
      },
      {
        model: MvpProject,
        filter: { $or: [{ tenantId: { $exists: false } }, { tenantId: null }] },
        index: 'tenantId_1',
        source:
          'migrateTenants: MvpProject.countDocuments(missing) (tenant-migration.ts, run by hand)',
      },
      // emailcampaigns
      {
        model: EmailCampaign,
        filter: scoped(t0, { leadId: leadIds[0]! }),
        index: 'leadId_1',
        source: 'outreach route: req.tenant.campaigns.findOne({ leadId }) (outreach.routes.ts)',
      },
      {
        model: EmailCampaign,
        filter: { trackingToken: 'token-7' },
        index: 'trackingToken_1',
        source:
          'bySecret.campaignByToken: EmailCampaign.findOne({ trackingToken }) (tenant-scope.ts)',
      },
      {
        model: EmailCampaign,
        filter: { $or: [{ tenantId: { $exists: false } }, { tenantId: null }] },
        index: 'tenantId_1',
        source:
          'migrateTenants: EmailCampaign.countDocuments(missing) (tenant-migration.ts, run by hand)',
      },
      // analyticsevents
      {
        model: AnalyticsEvent,
        filter: { $or: [{ tenantId: { $exists: false } }, { tenantId: null }] },
        index: 'tenantId_1',
        source:
          'migrateTenants: AnalyticsEvent.countDocuments(missing) (tenant-migration.ts, run by hand)',
      },
      // accounts
      {
        model: User,
        filter: { email: 'u1@example.com' },
        index: 'email_1',
        source: 'loginUser: User.findOne({ email }) (auth.service.ts)',
      },
      {
        model: Membership,
        filter: { userId: users[0]!, organizationId: tenants[0]! },
        index: 'userId_1_organizationId_1',
        source:
          'findMembershipRole: Membership.findOne({ userId, organizationId }) (membership.service.ts)',
      },
      {
        model: Membership,
        filter: { organizationId: tenants[0]!, role: 'owner' },
        index: 'organizationId_1',
        source:
          'ownersLeftAfterLeaving: Membership.countDocuments({ organizationId, role }) (organization-members.ts)',
      },
      {
        model: Invitation,
        filter: { tokenHash: sha('inv-3') },
        index: 'tokenHash_1',
        source: 'findInvitation: Invitation.findOne({ tokenHash }) (organization-members.ts)',
      },
      {
        model: Invitation,
        filter: {
          organizationId: tenants[0]!,
          acceptedAt: null,
          revokedAt: null,
          expiresAt: { $gt: at(0) },
        },
        sort: { createdAt: -1 },
        index: 'organizationId_1_createdAt_-1',
        source:
          'listOrganizationMembers: Invitation.find({ organizationId, pending }).sort({ createdAt: -1 }) (organization-members.ts)',
      },
      // businesses and the contact registry
      {
        model: Business,
        filter: { domain: 'b3.example' },
        index: 'domain_1',
        source:
          'upsertBusinessByDomain: Business.findOneAndUpdate({ domain }) (add-lead-to-business.ts)',
      },
      {
        model: SuppressedAddress,
        filter: { hash: sha('addr-3') },
        index: 'hash_1',
        source: 'isAddressSuppressed: SuppressedAddress.exists({ hash }) (opt-out.ts)',
      },
      {
        model: ContactRight,
        filter: {
          tenantId: t0,
          businessId: b0,
          grantedAt: { $lte: at(0) },
          expiresAt: { $gt: at(0) },
          endedAt: { $exists: false },
        },
        sort: { grantedAt: -1 },
        index: 'tenantId_1_businessId_1_expiresAt_-1',
        memorySort: true,
        source: 'findActiveContactRight({ tenantId, businessId }) (contact-rights.ts)',
      },
      {
        model: ContactRight,
        filter: {
          leadId: leadIds[0]!,
          grantedAt: { $lte: at(0) },
          expiresAt: { $gt: at(0) },
          endedAt: { $exists: false },
        },
        sort: { grantedAt: -1 },
        index: 'leadId_1',
        memorySort: true,
        source: 'findActiveContactRight({ leadId }) (contact-rights.ts)',
      },
      // lots
      {
        model: Lot,
        filter: { businessId: b0, live: true },
        index: 'businessId_1',
        source: 'placeOwnerConsent: Lot.findOne({ businessId, live: true }) (owner-consent.ts)',
      },
      {
        model: Lot,
        filter: { status: 'OPEN', releaseAt: { $lte: at(0) } },
        index: 'status_1_releaseAt_-1',
        source:
          'listMaskedLots: Lot.aggregate([{ $match: { status: OPEN, releaseAt } }]) (lots.ts)',
      },
      {
        model: Lot,
        filter: { status: 'OPEN', releaseAt: { $lte: at(0) }, niche: 'dental', band: 'MID' },
        index: 'status_1_niche_1_city_1_band_1',
        source:
          'listMaskedLots: Lot.aggregate([{ $match: { status: OPEN, releaseAt, niche, band } }]) (lots.ts)',
      },
      // interests
      {
        model: Interest,
        filter: scoped(t0, { niche: 'dental', cityKey: 'city 1' }),
        index: 'tenantId_1_niche_1_cityKey_1',
        source: 'createInterest: scope.interests.findOne({ niche, cityKey }) (interest.service.ts)',
      },
      {
        model: Interest,
        filter: { niche: 'dental', cityKey: 'city 1' },
        index: 'niche_1_cityKey_1',
        source: 'demandFor: Interest.distinct(tenantId, { niche, cityKey }) (interest-demand.ts)',
      },
      // platformscans
      {
        model: PlatformScan,
        filter: {
          niche: 'dental',
          cityKey: 'berlin-0',
          status: { $in: ['QUEUED', 'RUNNING'] },
          updatedAt: { $lt: at(1) },
        },
        index: 'niche_1_cityKey_1',
        source:
          'requestScan: PlatformScan.updateMany({ niche, cityKey, status active, updatedAt }) (scans.ts)',
      },
      {
        model: PlatformScan,
        filter: {
          niche: 'dental',
          cityKey: 'berlin-0',
          status: { $ne: 'FAILED' },
          createdAt: { $gte: at(14) },
        },
        sort: { createdAt: -1 },
        index: 'niche_1_cityKey_1_createdAt_-1',
        source:
          'requestScan: PlatformScan.findOne({ niche, cityKey, status not FAILED, createdAt }).sort({ createdAt: -1 }) (scans.ts)',
      },
      {
        model: PlatformScan,
        filter: { status: 'DONE' },
        sort: { createdAt: -1, _id: -1 },
        limit: 20,
        index: 'status_1_createdAt_-1',
        memorySort: true,
        source:
          'listScans: PlatformScan.find({ status }).sort({ createdAt: -1, _id: -1 }) (scan.service.ts)',
      },
      // lotreservations
      {
        model: LotReservation,
        filter: { paymentIntentId: 'pi_3' },
        index: 'paymentIntentId_1',
        source:
          'reservationByPaymentIntent: LotReservation.findOne({ paymentIntentId }) (payment-lookup.ts)',
      },
      {
        model: LotReservation,
        filter: { tenantId: t0, status: 'PENDING' },
        index: 'tenantId_1_status_1',
        source:
          'reserveLot: LotReservation.countDocuments({ tenantId, status: PENDING }) (lot-purchase.ts)',
      },
      {
        model: LotReservation,
        filter: { status: 'PAID', paidAt: { $lte: at(1) } },
        index: 'status_1_paidAt_1',
        source:
          'sweepPaidReservations: LotReservation.find({ status: PAID, paidAt }) (lot-reservation.worker.ts)',
      },
      {
        model: LotReservation,
        filter: { status: 'PENDING' },
        index: 'status_1_expiresAt_1',
        tiedWith: ['status_1_paidAt_1'],
        source:
          'sweepLotReservations: LotReservation.find({ status: PENDING }) (lot-reservation.worker.ts)',
      },
      {
        model: LotReservation,
        filter: { rightId: rightIds[0]!, status: 'SUCCEEDED' },
        index: 'rightId_1',
        source:
          'writePendingRightRefund: LotReservation.findOne({ rightId, status: SUCCEEDED }) (right-refunds.ts)',
      },
      // ledgerentries
      {
        model: LedgerEntry,
        filter: { reservationId: reservationIds[0]!, type: 'REFUND_CREATED' },
        index: 'reservationId_1_type_1',
        source:
          'sweepStuckRefunds: LedgerEntry.countDocuments({ reservationId, type: REFUND_CREATED }) (lot-reservation.worker.ts)',
      },
      {
        model: LedgerEntry,
        filter: {
          reservationId: { $in: reservationIds.slice(0, 20) },
          type: { $in: ['REFUND_CREATED', 'REFUND_RETRY_CREATED', 'REFUND_FAILED'] },
        },
        sort: { createdAt: 1, _id: 1 },
        index: 'reservationId_1_createdAt_1',
        // The _id tie-break is not in the index: the planner merges the reservations' ranges and finishes in memory
        memorySort: true,
        source:
          'refundingWithEntries: LedgerEntry.find({ reservationId: { $in }, type: { $in } }).sort({ createdAt: 1, _id: 1 }) (refund-retries.ts)',
      },
      // platformemails
      {
        model: PlatformEmail,
        filter: {},
        sort: { createdAt: -1, _id: -1 },
        limit: 20,
        index: 'createdAt_-1__id_-1',
        source:
          'listOutbox: PlatformEmail.find({}).sort({ createdAt: -1, _id: -1 }).skip().limit() (owner-confirmation.service.ts, listPlatformEmails in owner-requests.ts)',
      },
      // ownerrequests
      {
        model: OwnerRequest,
        filter: { businessId: b0 },
        index: 'businessId_1_createdAt_-1',
        tiedWith: [
          'businessId_1_preview.status_1_preview.readyAt_-1',
          'businessId_1_status_1_consent.placement_1',
        ],
        source: 'createPlatformAudit: OwnerRequest.distinct(auditId, { businessId }) (lots.ts)',
      },
      {
        model: OwnerRequest,
        filter: { viewTokenHash: sha('view-3') },
        index: 'viewTokenHash_1',
        source:
          'findOwnerRequestByViewToken: OwnerRequest.findOne({ viewTokenHash }) (owner-requests.ts)',
      },
      {
        model: OwnerRequest,
        filter: {
          'confirmation.tokenHash': sha('confirm-3'),
          'confirmation.confirmedAt': { $exists: false },
          'confirmation.expiresAt': { $gt: at(0) },
          expiresAt: { $gt: at(0) },
          status: { $in: ['CONFIRMATION_SENT'] },
        },
        index: 'confirmation.tokenHash_1',
        source:
          'confirmOwnerAddress: OwnerRequest.findOneAndUpdate({ confirmation.tokenHash, ... }) (owner-requests.ts)',
      },
      {
        model: OwnerRequest,
        filter: { 'confirmation.withdrawTokenHash': sha('withdraw-3') },
        index: 'confirmation.withdrawTokenHash_1',
        source:
          'findOwnerRequestByWithdrawToken: OwnerRequest.findOne({ confirmation.withdrawTokenHash }) (owner-withdrawal.ts)',
      },
      {
        model: OwnerRequest,
        filter: { status: { $in: ['AUDITING', 'CONFIRMATION_SENT'] }, expiresAt: { $lte: at(0) } },
        index: 'status_1_expiresAt_1',
        source:
          'expireOwnerRequests: OwnerRequest.updateMany({ status in expirable, expiresAt }) (owner-previews.ts)',
      },
      {
        model: OwnerRequest,
        filter: {
          businessId: b0,
          _id: { $ne: ownerRequestIds[0]! },
          status: { $ne: 'EXPIRED' },
          expiresAt: { $gt: at(0) },
          'preview.status': 'READY',
          'preview.readyAt': { $gte: at(30) },
          'preview.storagePath': { $exists: true },
        },
        sort: { 'preview.readyAt': -1 },
        limit: 1,
        index: 'businessId_1_preview.status_1_preview.readyAt_-1',
        source:
          'findReusableOwnerPreview: OwnerRequest.findOne({ businessId, preview.status: READY, ... }).sort({ preview.readyAt: -1 }) (owner-previews.ts)',
      },
      {
        model: OwnerRequest,
        filter: { businessId: b0, status: 'CONSENTED', 'consent.placement': 'PENDING_RESERVATION' },
        index: 'businessId_1_status_1_consent.placement_1',
        source:
          'applyPendingOwnerConsent: OwnerRequest.find({ businessId, status: CONSENTED, consent.placement }) (owner-consent.ts)',
      },
      // rightrefunds
      {
        model: RightRefund,
        filter: { rightId: rightIds[0]! },
        index: 'rightId_1',
        source: 'writePendingRightRefund: RightRefund.exists({ rightId }) (right-refunds.ts)',
      },
      {
        model: RightRefund,
        filter: { refundId: 're_2' },
        index: 'refundId_1',
        source: 'rightRefundByRefundId: RightRefund.findOne({ refundId }) (payment-lookup.ts)',
      },
      {
        model: RightRefund,
        filter: { status: 'CREATED', updatedAt: { $lt: at(0) } },
        sort: { updatedAt: 1 },
        limit: 20,
        index: 'status_1_updatedAt_1',
        source:
          'createdRightRefundsToCheck: RightRefund.find({ status: CREATED, updatedAt }).sort({ updatedAt: 1 }) (right-refunds.ts)',
      },
    ];

    // An index no cataloged query uses: a constraint (named with the test that proves it) or a reason it is unread. `probe` is
    // the query the code does run on that collection, explained for the report with the index the planner chose instead
    const NOT_QUERIED: {
      collection: string;
      index: string;
      reason: string;
      probe?: Omit<Plan, 'index'>;
    }[] = [
      {
        collection: 'analyticsevents',
        index: 'timestamp_1',
        reason:
          'TTL index (REV-294, expireAfterSeconds 365 days): MongoDB reads it to delete expired events; the retention sweep also range-scans it once per run for the leads with a recent event; proven by "builds the TTL indexes with the periods of the notice"',
      },
      {
        collection: 'platformemails',
        index: 'createdAt_1',
        reason:
          'TTL index (REV-294, expireAfterSeconds 90 days): MongoDB reads it to delete expired messages, no query does; proven by "builds the TTL indexes with the periods of the notice"',
      },
      {
        collection: 'privacyrequests',
        index: 'createdAt_1',
        reason:
          'TTL index (REV-294, expireAfterSeconds 3 years): MongoDB reads it to delete expired records, no query does (the admin lists none); proven by "builds the TTL indexes with the periods of the notice"',
      },
      {
        collection: 'leads',
        index: 'tenantId_1_businessId_1',
        reason:
          'unique constraint, proven by "reports two leads on one business as a conflict" and the LEAD_ALREADY_EXISTS race test; its partial filter ($type objectId) is not implied by an equality, so the planner answers the lookup from businessId_1; a constraint only, by design (REV-285): revisit only if businessId_1 stops being selective',
        probe: {
          model: Lead,
          filter: { tenantId: t0, businessId: b0 },
          source:
            'addLeadToBusiness: Lead.findOne({ tenantId, businessId }) (add-lead-to-business.ts)',
        },
      },
      {
        collection: 'lotreservations',
        index: 'lotId_1',
        reason:
          'unique while PENDING, a constraint proven by "of five simultaneous reservations exactly one wins" (lot purchase, REV-234); the code never looks a reservation up by lot',
      },
      {
        collection: 'ledgerentries',
        index: 'stripeEventId_1',
        reason: 'unique constraint, proven by "writes a replayed Stripe event once"; never queried',
      },
      {
        collection: 'ledgerentries',
        index: 'partial_refund_once',
        reason:
          'unique constraint, proven by "a second PARTIAL_REFUND_CREATED / _SUCCEEDED / _FAILED of one reservation is a duplicate"; never queried',
      },
      {
        collection: 'ledgerentries',
        index: 'refund_attempt_once',
        reason:
          'unique constraint, proven by "writes each attempt once"; the retry lists read by { reservationId } and sort in memory, never by attempt',
      },
    ];

    type Row = {
      collection: string;
      index: string;
      source: string;
      nReturned: number;
      keys: number;
      docs: number;
      sort: boolean;
    };
    const rows: Row[] = [];

    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-index-plans-test' });
      await Promise.all(MODELS.map((model) => model.init()));
      await seedAll();
    }, 120_000);
    afterAll(async () => {
      const file = process.env['REVAMP_EXPLAIN_REPORT'];
      if (file) {
        const table = [
          '| Collection | Index | Query (source) | nReturned | keys examined | docs examined | SORT stage |',
          '| --- | --- | --- | --- | --- | --- | --- |',
          ...rows.map(
            (r) =>
              `| ${r.collection} | ${r.index} | ${r.source} | ${r.nReturned} | ${r.keys} | ${r.docs} | ${r.sort ? 'yes' : 'no'} |`,
          ),
        ];
        fs.writeFileSync(file, `${table.join('\n')}\n`);
      }
      await mongoose.disconnect();
    });

    it.each(
      PLANS.map(
        (plan) => [`${plan.model.collection.collectionName}: ${plan.source}`, plan] as const,
      ),
    )('%s', async (_name, plan) => {
      let cursor = plan.model.collection.find(plan.filter, {
        ...(plan.sort ? { sort: plan.sort } : {}),
        ...(plan.limit ? { limit: plan.limit } : {}),
      });
      const explained = (await cursor.explain('executionStats')) as {
        queryPlanner: { winningPlan: unknown };
        executionStats: { nReturned: number; totalKeysExamined: number; totalDocsExamined: number };
      };
      // Only the winning plan counts: the planner also lists the plans it rejected
      const winning = JSON.stringify(explained.queryPlanner.winningPlan);
      const used = [...winning.matchAll(/"indexName":"([^"]+)"/g)].map((m) => m[1]);
      if (plan.tiedWith) {
        const allowed = [plan.index].flat().concat(plan.tiedWith);
        expect(used.length, plan.source).toBeGreaterThan(0);
        expect(
          used.every((name) => allowed.includes(name!)),
          plan.source,
        ).toBe(true);
      } else {
        for (const name of [plan.index].flat()) expect(used, plan.source).toContain(name);
      }
      expect(winning).not.toContain('"stage":"COLLSCAN"');
      const sorted = winning.includes('"stage":"SORT"');
      if (plan.sort && !plan.memorySort) expect(sorted).toBe(false);
      for (const name of [plan.index].flat().filter((n) => n !== '_id_')) {
        rows.push({
          collection: plan.model.collection.collectionName,
          index: plan.tiedWith ? `${name} (tie; planner chose ${used.join(', ')})` : name,
          source: plan.source,
          nReturned: explained.executionStats.nReturned,
          keys: explained.executionStats.totalKeysExamined,
          docs: explained.executionStats.totalDocsExamined,
          sort: sorted,
        });
      }
    });

    it.each(
      NOT_QUERIED.flatMap((entry) =>
        entry.probe
          ? [[`${entry.collection} ${entry.index}: ${entry.probe.source}`, entry] as const]
          : [],
      ),
    )('%s (probe: reported, not asserted)', async (_name, entry) => {
      const probe = entry.probe!;
      const explained = (await probe.model.collection
        .find(probe.filter, {
          ...(probe.sort ? { sort: probe.sort } : {}),
          ...(probe.limit ? { limit: probe.limit } : {}),
        })
        .explain('executionStats')) as {
        queryPlanner: { winningPlan: unknown };
        executionStats: { nReturned: number; totalKeysExamined: number; totalDocsExamined: number };
      };
      const winning = JSON.stringify(explained.queryPlanner.winningPlan);
      const used = [...winning.matchAll(/"indexName":"([^"]+)"/g)].map((m) => m[1]);
      // The index is not the planner's choice: that is the finding, and the test pins it so a change shows
      expect(used).not.toContain(entry.index);
      rows.push({
        collection: entry.collection,
        index: `${entry.index} (not used; planner chose ${used.length ? used.join(', ') : 'COLLSCAN'})`,
        source: probe.source,
        nReturned: explained.executionStats.nReturned,
        keys: explained.executionStats.totalKeysExamined,
        docs: explained.executionStats.totalDocsExamined,
        sort: winning.includes('"stage":"SORT"'),
      });
    });

    it('every index of every model is a cataloged query or has a reason', async () => {
      const declared = new Set<string>();
      for (const model of MODELS) {
        for (const index of await model.collection.indexes()) {
          if (index.name && index.name !== '_id_')
            declared.add(`${model.collection.collectionName} ${index.name}`);
        }
      }
      const covered = new Set<string>([
        ...PLANS.flatMap((plan) =>
          [plan.index]
            .flat()
            .filter((name) => name !== '_id_')
            .map((name) => `${plan.model.collection.collectionName} ${name}`),
        ),
        ...NOT_QUERIED.map((entry) => `${entry.collection} ${entry.index}`),
      ]);
      expect([...declared].filter((name) => !covered.has(name))).toEqual([]);
      expect([...covered].filter((name) => !declared.has(name))).toEqual([]);
      expect(NOT_QUERIED.every((entry) => entry.reason.length > 10)).toBe(true);
    });
  });

  describe('Lead.offer (REV-124)', () => {
    beforeAll(async () => {
      await mongoose.connect(mongo.uri, { dbName: 'revamp-offer-test' });
      await Lead.init();
    });
    afterAll(async () => {
      await mongoose.disconnect();
    });
    beforeEach(async () => {
      await Lead.deleteMany({});
    });

    it('keeps the standards offer as written, and a lead without one has none', async () => {
      const offer = {
        kind: 'standards',
        reasons: ['complexity:internal_pages:32'],
        decidedAt: new Date('2026-12-20T10:00:00Z'),
        standards: {
          checks: { https: true, viewport: false },
          failed: ['viewport'],
          fixes: [
            { check: 'viewport', snippet: '<meta name="viewport" content="width=device-width">' },
          ],
          scoreBefore: 80,
          scoreAfter: 100,
        },
      };
      const base = {
        businessName: 'Clinic',
        originalUrl: 'https://c.example',
        domain: 'c.example',
      };
      const withOffer = await Lead.create({ ...base, offer });
      const plain = await Lead.create({ ...base, domain: 'd.example' });
      const read = await Lead.findById(withOffer._id).lean();
      expect(read?.offer).toEqual(offer);
      expect((await Lead.findById(plain._id).lean())?.offer).toBeUndefined();
    });
  });
});
