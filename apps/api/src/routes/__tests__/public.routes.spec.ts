import type { Server } from 'node:http';
import express from 'express';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Audit, Business, OwnerRequest, hashOwnerToken } from '@revamp/db';
import { errorHandler, AppError } from '../../middlewares/errorHandler.js';
import type { RateLimitStore } from '../../middlewares/rateLimit.js';
import { requestPlatformAudit } from '../../services/lot.service.js';
import { createPublicRoutes, type PublicRoutesDeps } from '../public.routes.js';
import { closeServer, listenOnLoopback } from './loopback-server.js';

vi.mock('../../queues/connection.js', () => ({ redisConnection: { status: 'ready', multi: vi.fn() } }));
vi.mock('../../services/lot.service.js', () => ({ requestPlatformAudit: vi.fn() }));

// REV-254: the public owner check against a real in-memory replica set; the audit request, the captcha and the limiter's store are test doubles
let mongo: MongoMemoryReplSet;
const servers: Server[] = [];
let n = 0;

const memoryStore = (): RateLimitStore => {
  const counts = new Map<string, number>();
  return { hit: async (key) => counts.set(key, (counts.get(key) ?? 0) + 1).get(key)! };
};

const body = (over: Record<string, unknown> = {}) => ({ url: 'https://example-clinic.test', niche: 'dental', city: 'Vilnius', captchaToken: 'tok', ...over });

async function serve(deps: PublicRoutesDeps = {}, trustProxy = 0) {
  const app = express();
  if (trustProxy) app.set('trust proxy', trustProxy);
  app.use(express.json());
  app.use('/public', createPublicRoutes({ store: memoryStore(), verifyCaptcha: async () => undefined, ...deps }));
  app.use(errorHandler);
  const server = await listenOnLoopback(app);
  servers.push(server);
  return server;
}

/** A business and an audit in the database; the mocked `requestPlatformAudit` answers with them */
async function platformAudit(over: Record<string, unknown> = {}, businessOver: Record<string, unknown> = {}) {
  const business = await Business.create({ domain: `d${++n}.test`, originalUrl: 'https://example-clinic.test', businessName: 'x', niche: 'dental', city: 'Vilnius', ...businessOver });
  const audit = await Audit.create({ businessId: business._id, status: 'QUEUED', ...over });
  vi.mocked(requestPlatformAudit).mockResolvedValue({ auditId: String(audit._id), businessId: String(business._id), status: audit.status, queued: audit.status === 'QUEUED' });
  return { business, audit };
}

beforeAll(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(mongo.getUri('revamp-public-routes-test'));
}, 120_000);

afterAll(async () => {
  await Promise.all(servers.map(closeServer));
  await mongoose.disconnect();
  await mongo.stop();
}, 60_000);

beforeEach(async () => {
  vi.mocked(requestPlatformAudit).mockReset();
  await mongoose.connection.dropDatabase();
  await Promise.all([OwnerRequest.init(), Business.init(), Audit.init()]);
});

describe('POST /public/checks (REV-254)', () => {
  it('answers 201 with a private view token and AUDITING for a queued audit', async () => {
    await platformAudit();
    const res = await request(await serve()).post('/public/checks').send(body());
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ status: 'AUDITING', domain: 'example-clinic.test', niche: 'dental', city: 'Vilnius', audit: { status: 'QUEUED', measurementErrors: [] } });
    expect(res.body.data.viewToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(res.body.data.audit.scores).toBeUndefined();
    expect(vi.mocked(requestPlatformAudit)).toHaveBeenCalledWith({ url: 'https://example-clinic.test', businessName: 'example-clinic.test', niche: 'dental', city: 'Vilnius' });
    expect(await OwnerRequest.findOne({ viewTokenHash: hashOwnerToken(res.body.data.viewToken) })).not.toBeNull();
  });

  it('answers 201 AUDITED with the scores of a reused COMPLETED audit', async () => {
    await platformAudit({ status: 'COMPLETED', scores: { total: 61, performance: 40 }, webVitals: { lcp: 4200, cls: 0.1 }, completedAt: new Date('2026-11-01T00:00:00Z') });
    const res = await request(await serve()).post('/public/checks').send(body());
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('AUDITED');
    expect(res.body.data.audit).toMatchObject({ status: 'COMPLETED', scores: { total: 61, performance: 40 }, webVitals: { lcp: 4200, cls: 0.1 }, completedAt: '2026-11-01T00:00:00.000Z' });
  });

  it('shows a FAILED audit as a failure with its message', async () => {
    await platformAudit({ status: 'FAILED', errorMessage: 'The site did not load' });
    const res = await request(await serve()).post('/public/checks').send(body());
    expect(res.body.data.status).toBe('FAILED');
    expect(res.body.data.audit).toMatchObject({ status: 'FAILED', errorMessage: 'The site did not load' });
  });

  it('answers 400 for a bad body and counts nothing against the limiter', async () => {
    const store = { hit: vi.fn() };
    const res = await request(await serve({ store })).post('/public/checks').send(body({ niche: 'plumber' }));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(store.hit).not.toHaveBeenCalled();
  });

  it.each(['http://localhost', 'http://127.0.0.1', 'http://a'])('answers 400 for %s, which has no domain, and audits nothing', async (url) => {
    const res = await request(await serve()).post('/public/checks').send(body({ url }));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(requestPlatformAudit).not.toHaveBeenCalled();
    expect(await OwnerRequest.countDocuments()).toBe(0);
  });

  it('answers 400 CAPTCHA_FAILED and 503 CAPTCHA_NOT_CONFIGURED as the captcha says, without auditing', async () => {
    const failed = await request(await serve({ verifyCaptcha: async () => { throw new AppError(400, 'CAPTCHA_FAILED', 'no'); } })).post('/public/checks').send(body());
    expect([failed.status, failed.body.error.code]).toEqual([400, 'CAPTCHA_FAILED']);
    const open = await request(await serve({ verifyCaptcha: async () => { throw new AppError(503, 'CAPTCHA_NOT_CONFIGURED', 'no'); } })).post('/public/checks').send(body());
    expect([open.status, open.body.error.code]).toEqual([503, 'CAPTCHA_NOT_CONFIGURED']);
    expect(requestPlatformAudit).not.toHaveBeenCalled();
  });

  it('checks the captcha token with the caller IP', async () => {
    await platformAudit();
    const verifyCaptcha = vi.fn().mockResolvedValue(undefined);
    await request(await serve({ verifyCaptcha })).post('/public/checks').send(body({ captchaToken: 'abc' }));
    expect(verifyCaptcha).toHaveBeenCalledWith('abc', expect.stringContaining('127.0.0.1'));
  });

  it('answers 429 with Retry-After on the 6th request from one IP, before the captcha is called', async () => {
    await platformAudit();
    const verifyCaptcha = vi.fn().mockResolvedValue(undefined);
    const server = await serve({ verifyCaptcha, domainLimit: 100 });
    for (let i = 0; i < 5; i++) expect((await request(server).post('/public/checks').send(body({ url: `https://s${i}.test` }))).status).toBe(201);
    const res = await request(server).post('/public/checks').send(body({ url: 'https://s9.test' }));
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(verifyCaptcha).toHaveBeenCalledTimes(5);
  });

  it('answers 429 on the 4th request for one domain from different IPs, and www. counts as the same domain', async () => {
    await platformAudit();
    const server = await serve({ ipLimit: 100 }, 1);
    const urls = ['https://shop.test', 'https://www.shop.test', 'http://shop.test/page', 'https://SHOP.test'];
    const statuses: number[] = [];
    for (const [i, url] of urls.entries()) {
      statuses.push((await request(server).post('/public/checks').set('X-Forwarded-For', `203.0.113.${i + 1}`).send(body({ url }))).status);
    }
    expect(statuses).toEqual([201, 201, 201, 429]);
  });

  it('answers 503 AUDIT_QUEUE_UNAVAILABLE and writes no request when the audit queue is down', async () => {
    vi.mocked(requestPlatformAudit).mockRejectedValue(new AppError(503, 'AUDIT_QUEUE_UNAVAILABLE', 'The audit could not be queued; try again'));
    const res = await request(await serve()).post('/public/checks').send(body());
    expect([res.status, res.body.error.code]).toEqual([503, 'AUDIT_QUEUE_UNAVAILABLE']);
    expect(await OwnerRequest.countDocuments()).toBe(0);
  });

  it('answers 503 CHECKS_UNAVAILABLE when the limiter store is down', async () => {
    const res = await request(await serve({ store: { hit: async () => { throw new Error('down'); } } })).post('/public/checks').send(body());
    expect([res.status, res.body.error.code]).toEqual([503, 'CHECKS_UNAVAILABLE']);
  });

  it('uses the client IP from X-Forwarded-For when the proxy is trusted (TRUST_PROXY_HOPS)', async () => {
    await platformAudit();
    const verifyCaptcha = vi.fn().mockResolvedValue(undefined);
    await request(await serve({ verifyCaptcha }, 1)).post('/public/checks').set('X-Forwarded-For', '203.0.113.9').send(body());
    expect(verifyCaptcha).toHaveBeenCalledWith('tok', '203.0.113.9');
    const hashed = (await OwnerRequest.findOne())!.requesterIpHash;
    expect(hashed).toMatch(/^[a-f0-9]{64}$/);
  });

  it('does not tell a business held by a studio from a free one: same keys, and no hold, right, lead, lot or tenant word', async () => {
    const keysOf = (value: unknown, prefix = ''): string[] =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.entries(value).flatMap(([k, v]) => [`${prefix}${k}`, ...keysOf(v, `${prefix}${k}.`)])
        : [];
    await platformAudit({ status: 'COMPLETED', scores: { total: 50 } });
    const free = await request(await serve()).post('/public/checks').send(body());
    await platformAudit(
      { status: 'COMPLETED', scores: { total: 50 } },
      { contactHold: { tenantId: new mongoose.Types.ObjectId(), rightId: new mongoose.Types.ObjectId(), expiresAt: new Date(Date.now() + 86_400_000), cooldownUntil: new Date(Date.now() + 2 * 86_400_000) } },
    );
    const held = await request(await serve()).post('/public/checks').send(body());
    expect(held.status).toBe(201);
    expect(keysOf(held.body).sort()).toEqual(keysOf(free.body).sort());
    for (const key of keysOf(held.body)) expect(key).not.toMatch(/hold|right|lead|lot|tenant/i);
  });
});

describe('GET /public/checks/:viewToken (REV-254)', () => {
  const create = async (over: Record<string, unknown> = {}) => {
    await platformAudit(over);
    const server = await serve();
    const res = await request(server).post('/public/checks').send(body());
    return { server, token: res.body.data.viewToken as string, id: String((await OwnerRequest.findOne())!._id) };
  };

  it('answers 200 with the view', async () => {
    const { server, token } = await create({ status: 'COMPLETED', scores: { total: 70 } });
    const res = await request(server).get(`/public/checks/${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'AUDITED', domain: 'example-clinic.test', audit: { status: 'COMPLETED', scores: { total: 70 } } });
    expect(res.body.data.viewToken).toBeUndefined();
  });

  it('answers 404 OWNER_REQUEST_NOT_FOUND for an unknown token and 400 for a malformed one', async () => {
    const server = await serve();
    const unknown = await request(server).get(`/public/checks/${'a'.repeat(43)}`);
    expect([unknown.status, unknown.body.error.code]).toEqual([404, 'OWNER_REQUEST_NOT_FOUND']);
    expect((await request(server).get('/public/checks/short')).status).toBe(400);
  });

  it('answers 404 for an expired request and stores EXPIRED', async () => {
    const { server, token, id } = await create();
    await OwnerRequest.updateOne({ _id: id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await request(server).get(`/public/checks/${token}`);
    expect([res.status, res.body.error.code]).toEqual([404, 'OWNER_REQUEST_NOT_FOUND']);
    expect((await OwnerRequest.findById(id))!.status).toBe('EXPIRED');
  });

  it('moves an AUDITING request to AUDITED when its audit completed since', async () => {
    const { server, token, id } = await create();
    expect((await request(server).get(`/public/checks/${token}`)).body.data.status).toBe('AUDITING');
    const { auditId } = (await OwnerRequest.findById(id))!;
    await Audit.updateOne({ _id: auditId }, { $set: { status: 'COMPLETED', scores: { total: 80 } } });
    const res = await request(server).get(`/public/checks/${token}`);
    expect(res.body.data).toMatchObject({ status: 'AUDITED', audit: { status: 'COMPLETED', scores: { total: 80 } } });
    expect((await OwnerRequest.findById(id))!.status).toBe('AUDITED');
  });

  it('moves an AUDITING request to FAILED when its audit failed since, showing the failure', async () => {
    const { server, token, id } = await create();
    const { auditId } = (await OwnerRequest.findById(id))!;
    await Audit.updateOne({ _id: auditId }, { $set: { status: 'FAILED', errorMessage: 'Timed out' } });
    const res = await request(server).get(`/public/checks/${token}`);
    expect(res.body.data).toMatchObject({ status: 'FAILED', audit: { status: 'FAILED', errorMessage: 'Timed out' } });
  });
});
