import type { Server } from 'node:http';
import express from 'express';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Audit,
  Business,
  Interest,
  Lot,
  Membership,
  PlatformScan,
  createLot,
  createOrganizationWithOwner,
  failScan,
  finishScan,
  startScan,
  transitionLot,
} from '@revamp/db';

// REV-237: demand-triggered and admin scans, the published release times and what a studio can buy before a release
// slot. The lists and settings are read from the environment once, so they are set before the app loads.
vi.hoisted(() => {
  process.env['PLATFORM_ADMIN_EMAILS'] = 'admin@platform.test';
  process.env['SCAN_DEMAND_THRESHOLD'] = '3';
  process.env['SCAN_REPEAT_DAYS'] = '7';
  process.env['LOT_RELEASE_HOURS_UTC'] = '9,17';
  process.env['LOT_RELEASE_MIN_LEAD_MINUTES'] = '60';
  process.env['LOT_LISTING_MIN_GROUP'] = '1';
  process.env['STRIPE_SECRET_KEY'] = 'sk_test_dummy';
  process.env['STRIPE_PUBLISHABLE_KEY'] = 'pk_test_dummy';
});

import { createApp } from '../../app.js';
import { env } from '../../config/env.js';
import { errorHandler } from '../../middlewares/errorHandler.js';
import { requireAuth, requireWriter } from '../../middlewares/requireAuth.js';
import type { RateLimitStore } from '../../middlewares/rateLimit.js';
import { addPlatformScanJob } from '../../queues/discovery.queue.js';
import { settleScanTriggers } from '../../services/scan.service.js';
import { signSessionToken } from '../../services/token.js';
import { createLotRoutes } from '../lot.routes.js';
import { closeServer, listenOnLoopback } from './loopback-server.js';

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
const gateway = vi.hoisted(() => ({
  current: {
    createPaymentIntent: vi.fn(async () => ({
      id: 'pi_scan_1',
      clientSecret: 'pi_scan_1_secret_abc',
    })),
    retrieveClientSecret: vi.fn(),
    cancelPaymentIntent: vi.fn(),
    refund: vi.fn(),
    listRefunds: vi.fn(),
    constructEvent: vi.fn(),
  },
}));
vi.mock('../../services/payments/stripe-gateway.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/payments/stripe-gateway.js')>()),
  getPaymentGateway: () => gateway.current,
}));

const PREFIX = env.API_PREFIX;
const DAY = 24 * 60 * 60 * 1000;
let mongo: MongoMemoryReplSet;
let server: Server;
let n = 0;

interface Who {
  token: string;
  userId: string;
  organizationId: string;
}
let studios: Who[];
let admin: Who;

async function account(email: string): Promise<Who> {
  const { organization, user } = await createOrganizationWithOwner({
    email,
    passwordHash: 'x',
    organizationName: `Studio ${++n}`,
  });
  const userId = String(user._id);
  const organizationId = String(organization._id);
  return {
    userId,
    organizationId,
    token: signSessionToken({ userId, organizationId, role: 'owner' }),
  };
}
const as = (who: Who) => ({
  get: (url: string) =>
    request(server).get(`${PREFIX}${url}`).set('Authorization', `Bearer ${who.token}`),
  post: (url: string) =>
    request(server).post(`${PREFIX}${url}`).set('Authorization', `Bearer ${who.token}`),
  delete: (url: string) =>
    request(server).delete(`${PREFIX}${url}`).set('Authorization', `Bearer ${who.token}`),
});
const interest = async (who: Who, city = 'Vilnius', niche = 'dental') => {
  const res = await as(who).post('/interests').send({ niche, city });
  await settleScanTriggers();
  return res;
};

beforeAll(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(mongo.getUri('revamp-scan-routes-test'));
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
    Interest.init(),
    Membership.init(),
    PlatformScan.init(),
    Business.init(),
    Lot.init(),
  ]);
  vi.mocked(addPlatformScanJob)
    .mockReset()
    .mockResolvedValue({ id: 'scan-job' } as never);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  studios = [];
  for (let i = 0; i < 5; i++) studios.push(await account(`s${i}-${++n}@studio.test`));
  admin = await account('admin@platform.test');
});

describe('the demand threshold (REV-237)', () => {
  it('queues no scan for two studios, one scan for the third (any spelling of the city), none for a fourth or a fifth', async () => {
    await interest(studios[0]!);
    await interest(studios[1]!, 'Vilnius');
    expect(await PlatformScan.countDocuments({})).toBe(0);
    expect(addPlatformScanJob).not.toHaveBeenCalled();

    const third = await interest(studios[2]!, '  VILNIUS ');
    expect(third.status).toBe(201);
    const scans = await PlatformScan.find({}).lean();
    expect(scans).toHaveLength(1);
    expect(scans[0]).toMatchObject({
      niche: 'dental',
      cityKey: 'vilnius',
      trigger: 'demand',
      status: 'QUEUED',
      demandStudios: 3,
    });
    expect(addPlatformScanJob).toHaveBeenCalledTimes(1);
    expect(addPlatformScanJob).toHaveBeenCalledWith({ scanId: String(scans[0]!._id) });

    // A fourth studio while the scan is active: nothing new
    await interest(studios[3]!);
    expect(await PlatformScan.countDocuments({})).toBe(1);

    // After the scan is DONE, a fifth within the repeat window: still nothing
    await startScan(scans[0]!._id);
    await finishScan(scans[0]!._id, {});
    await interest(studios[4]!);
    expect(await PlatformScan.countDocuments({})).toBe(1);
    expect(addPlatformScanJob).toHaveBeenCalledTimes(1);
  });

  it('counts a studio once and a niche or a city separately', async () => {
    await interest(studios[0]!, 'Vilnius', 'dental');
    await interest(studios[1]!, 'Vilnius', 'auto');
    await interest(studios[2]!, 'Kaunas', 'dental');
    expect(await PlatformScan.countDocuments({})).toBe(0);
  });

  it('lets an admin scan the same area inside the repeat window once the first scan is DONE', async () => {
    for (const s of studios.slice(0, 3)) await interest(s);
    const first = (await PlatformScan.findOne({}).lean())!;
    await startScan(first._id);
    await finishScan(first._id, {});
    const res = await as(admin).post('/admin/scans').send({ niche: 'dental', city: 'Vilnius' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      niche: 'dental',
      city: 'Vilnius',
      trigger: 'admin',
      status: 'QUEUED',
    });
    expect(addPlatformScanJob).toHaveBeenCalledTimes(2);
  });

  it('a scan again after the repeat window passes the threshold again', async () => {
    for (const s of studios.slice(0, 3)) await interest(s);
    const first = (await PlatformScan.findOne({}).lean())!;
    await startScan(first._id);
    await finishScan(first._id, {});
    await PlatformScan.collection.updateOne(
      { _id: first._id },
      { $set: { createdAt: new Date(Date.now() - 8 * DAY) } },
    );
    await interest(studios[3]!);
    expect(await PlatformScan.countDocuments({})).toBe(2);
  });

  it('never fails the interest: a queue that is down marks the scan FAILED and the studio still gets its 201', async () => {
    vi.mocked(addPlatformScanJob).mockRejectedValue(new Error('redis down'));
    await interest(studios[0]!);
    await interest(studios[1]!);
    const third = await interest(studios[2]!);
    expect(third.status).toBe(201);
    expect(await Interest.countDocuments({})).toBe(3);
    expect(await PlatformScan.findOne({}).lean()).toMatchObject({
      status: 'FAILED',
      error: 'Could not queue the scan',
    });
    // a failed scan does not block the next attempt
    vi.mocked(addPlatformScanJob).mockResolvedValue({ id: 'ok' } as never);
    await interest(studios[3]!);
    expect(await PlatformScan.countDocuments({ status: 'QUEUED' })).toBe(1);
  });

  it('does not re-scan an area whose scan failed for its own reasons, however often a studio re-adds its interest (REV-237)', async () => {
    for (const s of studios.slice(0, 3)) await interest(s);
    const first = (await PlatformScan.findOne({}).lean())!;
    await startScan(first._id);
    await failScan(first._id, 'Location not found: Nowhere');
    const mine = (await as(studios[0]!).get('/interests')).body.data[0];
    await as(studios[0]!).delete(`/interests/${mine.id}`);
    await interest(studios[0]!);
    await interest(studios[3]!);
    expect(await PlatformScan.countDocuments({})).toBe(1);
    expect(addPlatformScanJob).toHaveBeenCalledTimes(1);
    // an admin may try again
    expect(
      (await as(admin).post('/admin/scans').send({ niche: 'dental', city: 'Vilnius' })).status,
    ).toBe(201);
  });

  it('gives the studio that triggers a scan the same answer as one that does not, and shows no scan anywhere', async () => {
    const plain = await interest(studios[0]!);
    await interest(studios[1]!);
    const triggering = await interest(studios[2]!);
    expect(Object.keys(triggering.body).sort()).toEqual(Object.keys(plain.body).sort());
    expect(Object.keys(triggering.body.data).sort()).toEqual(Object.keys(plain.body.data).sort());
    expect(await PlatformScan.countDocuments({})).toBe(1);
    const scanId = String((await PlatformScan.findOne({}).lean())!._id);
    const mine = await as(studios[2]!).get('/interests');
    expect(JSON.stringify([triggering.body, mine.body])).not.toContain(scanId);
    expect(JSON.stringify(triggering.body)).not.toMatch(/scan/i);
    expect((await as(studios[2]!).get('/admin/scans')).status).toBe(403);
  });
});

describe('admin scans (REV-237)', () => {
  it('creates a scan, queues the job and lists it newest first with a status filter', async () => {
    const res = await as(admin).post('/admin/scans').send({ niche: 'auto', city: ' Kaunas ' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      niche: 'auto',
      city: 'Kaunas',
      trigger: 'admin',
      status: 'QUEUED',
      counts: { found: 0, eligible: 0, audited: 0, skipped: 0, lots: 0 },
    });
    expect(addPlatformScanJob).toHaveBeenCalledWith({ scanId: res.body.data._id });
    await as(admin).post('/admin/scans').send({ niche: 'dental', city: 'Riga' });

    const list = await as(admin).get('/admin/scans');
    expect(list.status).toBe(200);
    expect(list.body.data.map((s: { city: string }) => s.city)).toEqual(['Riga', 'Kaunas']);
    expect(list.body.pagination).toMatchObject({ page: 1, limit: 20, total: 2 });
    const queued = await as(admin).get('/admin/scans?status=QUEUED&limit=1');
    expect(queued.body.data).toHaveLength(1);
    expect(queued.body.pagination.totalPages).toBe(2);
    expect((await as(admin).get('/admin/scans?status=DONE')).body.data).toEqual([]);
  });

  it('sends no Mongoose version key: not from the created scan, not from the lean list (REV-287)', async () => {
    const created = await as(admin).post('/admin/scans').send({ niche: 'auto', city: 'Kaunas' });
    expect(created.status).toBe(201);
    expect(created.text).not.toContain('"__v"');
    const list = await as(admin).get('/admin/scans');
    expect(list.body.data).toHaveLength(1);
    expect(list.text).not.toContain('"__v"');
  });

  it('answers 409 SCAN_ALREADY_ACTIVE for an area that is being scanned, whatever the spelling', async () => {
    await as(admin).post('/admin/scans').send({ niche: 'dental', city: 'Vilnius' });
    const again = await as(admin).post('/admin/scans').send({ niche: 'dental', city: ' vilnius' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('SCAN_ALREADY_ACTIVE');
    expect(await PlatformScan.countDocuments({})).toBe(1);
  });

  it('answers 503 and fails the scan when the job cannot be queued', async () => {
    vi.mocked(addPlatformScanJob).mockRejectedValue(new Error('redis down'));
    const res = await as(admin).post('/admin/scans').send({ niche: 'dental', city: 'Vilnius' });
    expect(res.status).toBe(503);
    expect(await PlatformScan.findOne({}).lean()).toMatchObject({
      status: 'FAILED',
      error: 'Could not queue the scan',
    });
  });

  it.each([
    ['an unknown niche', { niche: 'plumber', city: 'Vilnius' }],
    ['an empty city', { niche: 'dental', city: ' ' }],
    ['an extra key', { niche: 'dental', city: 'Vilnius', provider: 'google' }],
  ])('answers 400 for %s', async (_name, body) => {
    const res = await as(admin).post('/admin/scans').send(body);
    expect(res.status).toBe(400);
    expect(await PlatformScan.countDocuments({})).toBe(0);
  });

  it('answers 403 to a studio and 401 without a token', async () => {
    expect(
      (await as(studios[0]!).post('/admin/scans').send({ niche: 'dental', city: 'Vilnius' }))
        .status,
    ).toBe(403);
    expect((await as(studios[0]!).get('/admin/scans')).status).toBe(403);
    expect((await request(server).get(`${PREFIX}/admin/scans`)).status).toBe(401);
  });
});

describe('admin open follows the release slots (REV-237)', () => {
  const draftLot = async (domain: string) => {
    const business = await Business.create({
      domain,
      originalUrl: `https://${domain}`,
      businessName: 'Slot Co',
      niche: 'dental',
      city: 'Vilnius',
    });
    const audit = await Audit.create({ businessId: business._id, status: 'COMPLETED' });
    return createLot({
      businessId: business._id,
      auditId: audit._id,
      price: { amountCents: 2000, currency: 'EUR', need: 0.6, band: 'B', signals: [] },
    });
  };

  it('opens at a given slot, at the next slot when none is given, and refuses anything else with 400 RELEASE_TIME_NOT_ALLOWED', async () => {
    const lot = await draftLot('slot1.example');
    for (const releaseAt of [
      '2099-01-01T10:00:00.000Z',
      '2099-01-01T09:00:01.000Z',
      '2099-01-01T09:30:00.000Z',
      '2020-01-01T09:00:00.000Z',
    ]) {
      const refused = await as(admin).post(`/admin/lots/${lot._id}/open`).send({ releaseAt });
      expect(refused.status, releaseAt).toBe(400);
      expect(refused.body.error.code).toBe('RELEASE_TIME_NOT_ALLOWED');
    }
    expect((await Lot.findById(lot._id).lean())?.status).toBe('DRAFT');

    const at = await as(admin)
      .post(`/admin/lots/${lot._id}/open`)
      .send({ releaseAt: '2099-01-01T17:00:00.000Z' });
    expect(at.status).toBe(200);
    expect(at.body.data).toMatchObject({ status: 'OPEN', releaseAt: '2099-01-01T17:00:00.000Z' });

    const next = await draftLot('slot2.example');
    const before = Date.now();
    const open = await as(admin).post(`/admin/lots/${next._id}/open`).send({});
    const releaseAt = new Date(open.body.data.releaseAt);
    expect([9, 17]).toContain(releaseAt.getUTCHours());
    expect(releaseAt.getUTCMinutes()).toBe(0);
    expect(releaseAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(releaseAt.getTime()).toBeLessThan(before + DAY);
  });
});

describe('GET /lots/releases (REV-237)', () => {
  const servers: Server[] = [];
  const memoryStore = (): RateLimitStore => {
    const counts = new Map<string, number>();
    return { hit: async (key) => counts.set(key, (counts.get(key) ?? 0) + 1).get(key)! };
  };
  afterAll(async () => {
    await Promise.all(servers.map(closeServer));
  });

  it('publishes the hours and the next six slots to every studio member, viewers included', async () => {
    const res = await as(studios[0]!).get('/lots/releases');
    expect(res.status).toBe(200);
    expect(res.body.data.hoursUtc).toEqual([9, 17]);
    expect(res.body.data.next).toHaveLength(6);
    const times = res.body.data.next.map((s: string) => new Date(s).getTime());
    expect(times).toEqual([...times].sort((a: number, b: number) => a - b));
    for (const t of times) {
      expect(t).toBeGreaterThanOrEqual(Date.now() - 1000);
      expect([9, 17]).toContain(new Date(t).getUTCHours());
    }
    await Membership.updateOne(
      { userId: studios[0]!.userId, organizationId: studios[0]!.organizationId },
      { role: 'viewer' },
    );
    expect((await as(studios[0]!).get('/lots/releases')).status).toBe(200);
    expect((await request(server).get(`${PREFIX}/lots/releases`)).status).toBe(401);
  });

  it('counts from the clock it is given, on the minute', async () => {
    const app = express();
    app.use(
      '/lots',
      requireAuth,
      requireWriter,
      createLotRoutes({ store: memoryStore(), now: () => Date.parse('2026-11-29T08:59:30Z') }),
    );
    app.use(errorHandler);
    const small = await listenOnLoopback(app);
    servers.push(small);
    const res = await request(small)
      .get('/lots/releases')
      .set('Authorization', `Bearer ${studios[1]!.token}`);
    expect(res.body.data.next.slice(0, 3)).toEqual([
      '2026-11-29T09:00:00.000Z',
      '2026-11-29T17:00:00.000Z',
      '2026-11-30T09:00:00.000Z',
    ]);
  });
});

describe('a lot before its release slot (REV-237)', () => {
  const servers: Server[] = [];
  let small: Server;
  const memoryStore = (): RateLimitStore => {
    const counts = new Map<string, number>();
    return { hit: async (key) => counts.set(key, (counts.get(key) ?? 0) + 1).get(key)! };
  };
  const scanLot = async (domain: string, releaseAt: Date) => {
    const business = await Business.create({
      domain,
      originalUrl: `https://${domain}`,
      businessName: 'Secret Dental',
      niche: 'dental',
      city: 'Vilnius',
    });
    const audit = await Audit.create({ businessId: business._id, status: 'COMPLETED' });
    const lot = await createLot({
      businessId: business._id,
      auditId: audit._id,
      price: { amountCents: 2000, currency: 'EUR', need: 0.6, band: 'B', signals: [] },
    });
    await transitionLot(lot._id, 'OPEN', { allowedFrom: ['DRAFT'], set: { releaseAt } });
    return lot;
  };
  const list = (who: Who) =>
    request(small).get('/lots').set('Authorization', `Bearer ${who.token}`);
  const reserve = (who: Who, id: unknown) =>
    request(small)
      .post(`/lots/${String(id)}/reserve`)
      .set('Authorization', `Bearer ${who.token}`)
      .send({});

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/lots', requireAuth, requireWriter, createLotRoutes({ store: memoryStore() }));
    app.use(errorHandler);
    small = await listenOnLoopback(app);
    servers.push(small);
  });
  afterAll(async () => {
    await Promise.all(servers.map(closeServer));
  });

  it('is absent from the listing and cannot be reserved by any studio; from its slot it is listed and reservable by all', async () => {
    const waiting = await scanLot('later.example', new Date(Date.now() + 60 * 60 * 1000));
    const [a, b] = [studios[0]!, studios[1]!];

    for (const who of [a, b]) {
      expect((await list(who)).body.data.items).toEqual([]);
      const refused = await reserve(who, waiting._id);
      expect(refused.status).toBe(409);
      expect(refused.body.error.code).toBe('LOT_NOT_AVAILABLE');
    }
    expect((await Lot.findById(waiting._id).lean())?.status).toBe('OPEN');

    // The slot arrives
    await Lot.updateOne({ _id: waiting._id }, { $set: { releaseAt: new Date(Date.now() - 1000) } });
    for (const who of [a, b]) expect((await list(who)).body.data.items).toHaveLength(1);
    const bought = await reserve(a, waiting._id);
    expect(bought.status).toBe(201);
    // Another studio saw it at the same moment; the first reservation holds the lot
    const late = await reserve(b, waiting._id);
    expect(late.status).toBe(409);
  });

  it('opens two lots of one scan at the same instant for every studio', async () => {
    const slot = new Date(Date.now() - 1000);
    await scanLot('one.example', slot);
    await scanLot('two.example', slot);
    const seen = await Promise.all(
      studios.map(async (who) => (await list(who)).body.data.items.length),
    );
    expect(seen).toEqual([2, 2, 2, 2, 2]);
  });
});
