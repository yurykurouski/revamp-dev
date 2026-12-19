import type { Server } from 'node:http';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Audit,
  Lead,
  LedgerEntry,
  LotReservation,
  Membership,
  PrivacyRequest,
  SuppressedAddress,
  User,
  createOrganizationWithOwner,
  hashAddress,
} from '@revamp/db';

// REV-295: `/admin/privacy/*`. The erase and anonymise rules are tested against a real MongoDB in packages/db; here the
// routes' guard, validation, answers, the download header, the 409 and the `privacyrequests` record are checked.
vi.hoisted(() => {
  process.env['PLATFORM_ADMIN_EMAILS'] = 'admin@platform.test';
});

import { createApp } from '../../app.js';
import { env } from '../../config/env.js';
import { signSessionToken } from '../../services/token.js';
import { closeServer, listenOnLoopback } from './loopback-server.js';

const deleteStorage = vi.hoisted(() => vi.fn(async (_targets: unknown[]) => [] as unknown[]));
vi.mock('../../services/storage.service.js', () => ({
  createStorageDeleter: () => deleteStorage,
}));

vi.mock('../../queues/audit.queue.js', () => ({
  addAuditJob: vi.fn(),
  addPlatformAuditJob: vi.fn(),
  auditQueue: {},
}));
vi.mock('../../queues/ai.queue.js', () => ({ addAiGenerationJob: vi.fn(), aiGenerationQueue: {} }));
vi.mock('../../queues/deploy.queue.js', () => ({ deployQueue: {} }));
vi.mock('../../queues/email.queue.js', () => ({
  addEmailDispatchJob: vi.fn(),
  calculateDispatchDelay: vi.fn(),
  emailQueue: {},
}));
vi.mock('../../queues/email-test.queue.js', () => ({ sendTestEmailJob: vi.fn() }));
vi.mock('../../queues/mvp-page.queue.js', () => ({
  runMvpPageJob: vi.fn(),
  MVP_PAGE_CHANGE_WAIT_MS: 1,
  MVP_PAGE_PUBLISH_WAIT_MS: 1,
}));
vi.mock('../../queues/lot-reservation.queue.js', () => ({
  addLotReservationExpiryJob: vi.fn().mockResolvedValue({ id: 'job' }),
  addPurchaseVerificationJob: vi.fn().mockResolvedValue(true),
  lotReservationQueue: {},
}));
vi.mock('../../queues/discovery.queue.js', () => ({
  addDiscoveryJob: vi.fn(),
  getDiscoveryJob: vi.fn(),
  addPlatformScanJob: vi.fn(),
  discoveryQueue: {},
}));
vi.mock('../../queues/connection.js', () => ({
  redisConnection: { status: 'ready', get: vi.fn(), multi: vi.fn(), disconnect: vi.fn() },
  redisStatus: () => 'ready',
}));

const PREFIX = env.API_PREFIX;
let mongo: MongoMemoryReplSet;
let server: Server;
let n = 0;

interface Who {
  token: string;
  organizationId: string;
  userId: string;
}
let studio: Who;
let admin: Who;

async function account(email: string): Promise<Who> {
  const { organization, user } = await createOrganizationWithOwner({
    email,
    passwordHash: 'x',
    organizationName: `Studio ${++n}`,
  });
  const organizationId = String(organization._id);
  return {
    organizationId,
    userId: String(user._id),
    token: signSessionToken({ userId: String(user._id), organizationId, role: 'owner' }),
  };
}
const post = (path: string, who: Who | undefined, body: unknown) => {
  const req = request(server)
    .post(`${PREFIX}/admin/privacy/${path}`)
    .send(body as object);
  return who ? req.set('Authorization', `Bearer ${who.token}`) : req;
};

async function leadOf(email: string, domain = 'smile.example') {
  const lead = await Lead.create({
    tenantId: new Types.ObjectId(studio.organizationId),
    businessName: 'Smile Dental',
    originalUrl: `https://${domain}`,
    domain,
    niche: 'dental',
    contactEmail: email,
    status: 'NEEDS_APPROVAL',
  });
  await Audit.create({
    leadId: lead._id,
    status: 'COMPLETED',
    extractedContacts: { email, socialLinks: [] },
  });
  return lead;
}

beforeAll(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(mongo.getUri('revamp-privacy-routes-test'));
  server = await listenOnLoopback(createApp());
}, 120_000);

afterAll(async () => {
  await closeServer(server);
  await mongoose.disconnect();
  await mongo.stop();
}, 60_000);

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  await Promise.all([
    Membership.init(),
    LedgerEntry.init(),
    LotReservation.init(),
    SuppressedAddress.init(),
  ]);
  deleteStorage.mockClear();
  studio = await account(`studio-${++n}@studio.test`);
  admin = await account('admin@platform.test');
});

describe.each(['lookup', 'export', 'erase'])('POST /admin/privacy/%s guard (REV-295)', (path) => {
  const body = { email: 'jane@smile.example', confirm: 'jane@smile.example' };

  it('answers 401 without a token', async () => {
    const res = await post(path, undefined, body);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('answers 403 to a studio owner who is not a platform admin and touches nothing', async () => {
    await leadOf('jane@smile.example');
    const res = await post(path, studio, body);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    expect(await Lead.countDocuments()).toBe(1);
    expect(await PrivacyRequest.countDocuments()).toBe(0);
  });
});

describe('validation (REV-295)', () => {
  it.each([
    ['lookup', {}],
    ['lookup', { email: 'a@b.example', domain: 'b.example' }],
    ['lookup', { email: 'not-an-email' }],
    ['lookup', { domain: 'localhost' }],
    ['export', { email: 'a@b.example', extra: 1 }],
    ['erase', { email: 'a@b.example' }],
    ['erase', { email: 'a@b.example', confirm: 'other@b.example' }],
    ['erase', { domain: 'b.example', confirm: 'c.example' }],
    ['erase', { email: 'a@b.example', domain: 'b.example', confirm: 'a@b.example' }],
  ])('%s refuses %j with 400 VALIDATION_ERROR and records nothing', async (path, body) => {
    const res = await post(path, admin, body);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ success: false, error: { code: 'VALIDATION_ERROR' } });
    expect(await PrivacyRequest.countDocuments()).toBe(0);
  });
});

describe('POST /admin/privacy/lookup (REV-295)', () => {
  it('lists what holds the address and records its hash, not the address', async () => {
    const lead = await leadOf('jane@smile.example');
    await leadOf('other@else.example', 'else.example');
    const res = await post('lookup', admin, { email: ' Jane@Smile.example ' });
    expect(res.status).toBe(200);
    expect(res.body.data.subject).toEqual({ kind: 'email', value: 'jane@smile.example' });
    const leads = res.body.data.matches.find(
      (m: { collection: string }) => m.collection === 'leads',
    );
    expect(leads).toEqual({ collection: 'leads', count: 1, ids: [String(lead._id)] });
    const record = (await PrivacyRequest.findById(res.body.data.requestId).lean())!;
    expect(record).toMatchObject({ kind: 'lookup', subjectKind: 'email' });
    expect(record.subjectHash).toMatch(/^[a-f0-9]{64}$/);
    expect(String(record.actorUserId)).toBe(admin.userId);
    expect(JSON.stringify(record)).not.toMatch(/jane|smile/i);
    expect(await Lead.countDocuments()).toBe(2);
  });

  it('finds a domain whichever way it is written', async () => {
    await leadOf('jane@smile.example');
    const res = await post('lookup', admin, { domain: 'https://www.Smile.example/contact' });
    expect(res.status).toBe(200);
    expect(res.body.data.subject).toEqual({ kind: 'domain', value: 'smile.example' });
    expect(res.body.data.matches.map((m: { collection: string }) => m.collection)).toContain(
      'leads',
    );
  });
});

describe('POST /admin/privacy/export (REV-295)', () => {
  it('answers JSON as an attachment with the personal fields and no credential', async () => {
    await leadOf('jane@smile.example');
    await User.create({
      email: 'jane@smile.example',
      passwordHash: 'scrypt$SALTSALT$HASHHASH',
      name: 'Jane',
    });
    const res = await post('export', admin, { email: 'jane@smile.example' });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.headers['content-disposition']).toBe(
      `attachment; filename="privacy-export-${res.body.data.requestId}.json"`,
    );
    expect(res.body.data.collections.leads[0]).toMatchObject({
      contactEmail: 'jane@smile.example',
    });
    expect(res.body.data.collections.users[0]).toMatchObject({
      email: 'jane@smile.example',
      name: 'Jane',
    });
    expect(JSON.stringify(res.body)).not.toMatch(/SALTSALT|HASHHASH|passwordHash/);
    expect((await PrivacyRequest.findById(res.body.data.requestId).lean())!.kind).toBe('export');
  });
});

describe('POST /admin/privacy/erase (REV-295)', () => {
  it('deletes the lead, clears its storage, keeps the opt-out and answers the counts', async () => {
    const lead = await leadOf('jane@smile.example');
    await SuppressedAddress.create({ hash: hashAddress('jane@smile.example') });
    const res = await post('erase', admin, {
      email: 'JANE@smile.example',
      confirm: 'jane@smile.example',
    });
    expect(res.status).toBe(200);
    expect(res.body.data.storageFailed).toEqual([]);
    const counts = Object.fromEntries(
      res.body.data.counts.map((c: { collection: string }) => [c.collection, c]),
    );
    expect(counts.leads).toMatchObject({ matched: 1, deleted: 1 });
    expect(counts.suppressedaddresses).toMatchObject({ matched: 1, retained: 1, deleted: 0 });
    expect(await Lead.countDocuments({ _id: lead._id })).toBe(0);
    expect(await Audit.countDocuments({ leadId: lead._id })).toBe(0);
    expect(await SuppressedAddress.countDocuments()).toBe(1);
    expect(deleteStorage).toHaveBeenCalledWith(
      expect.arrayContaining([{ bucket: 'assets', prefix: `screenshots/${lead._id}/` }]),
    );
    const record = (await PrivacyRequest.findById(res.body.data.requestId).lean())!;
    expect(record).toMatchObject({ kind: 'erase' });
    expect(record.completedAt).toBeInstanceOf(Date);
    expect(JSON.stringify(record)).not.toMatch(/jane|smile/i);
  });

  it('a second call changes nothing', async () => {
    await leadOf('jane@smile.example');
    const body = { email: 'jane@smile.example', confirm: 'jane@smile.example' };
    await post('erase', admin, body);
    const again = await post('erase', admin, body);
    expect(again.status).toBe(200);
    expect(
      again.body.data.counts.filter(
        (c: { deleted: number; anonymised: number }) => c.deleted + c.anonymised > 0,
      ),
    ).toEqual([]);
  });

  it('reports the storage that could not be deleted and still completes', async () => {
    const lead = await leadOf('jane@smile.example');
    deleteStorage.mockResolvedValueOnce([{ bucket: 'assets', prefix: `screenshots/${lead._id}/` }]);
    const res = await post('erase', admin, {
      email: 'jane@smile.example',
      confirm: 'jane@smile.example',
    });
    expect(res.status).toBe(200);
    expect(res.body.data.storageFailed).toEqual([
      { bucket: 'assets', prefix: `screenshots/${lead._id}/` },
    ]);
    expect(await Lead.countDocuments({ _id: lead._id })).toBe(0);
  });

  it('answers 409 PRIVACY_ERASE_BLOCKED with the blockers and changes nothing when the admin asks to erase themself', async () => {
    const lead = await leadOf('admin@platform.test');
    const res = await post('erase', admin, {
      email: 'admin@platform.test',
      confirm: 'admin@platform.test',
    });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      success: false,
      error: {
        code: 'PRIVACY_ERASE_BLOCKED',
        details: { blockers: [{ userId: admin.userId, reason: 'self' }] },
      },
    });
    expect(await Lead.countDocuments({ _id: lead._id })).toBe(1);
    expect((await User.findById(admin.userId))!.email).toBe('admin@platform.test');
    expect(deleteStorage).not.toHaveBeenCalled();
  });

  it('anonymises another studio account: its token stops working', async () => {
    const res = await post('erase', admin, { email: 'x@y.example', confirm: 'x@y.example' });
    expect(res.status).toBe(200);
    const victim = await account('victim@studio.test');
    const erased = await post('erase', admin, {
      email: 'victim@studio.test',
      confirm: 'victim@studio.test',
    });
    expect(erased.status).toBe(200);
    const after = await request(server)
      .get(`${PREFIX}/leads`)
      .set('Authorization', `Bearer ${victim.token}`);
    expect(after.status).toBe(401);
    const login = await request(server)
      .post(`${PREFIX}/auth/login`)
      .send({ email: 'victim@studio.test', password: 'whatever-password' });
    expect(login.status).toBe(401);
  });
});
