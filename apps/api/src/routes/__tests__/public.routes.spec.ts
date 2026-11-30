import type { Server } from 'node:http';
import { createHash } from 'node:crypto';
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
vi.mock('../../services/audit-enqueue.js', () => ({ AUDIT_ENQUEUE_TIMEOUT_MS: 5000 }));

// REV-254: the public owner check against a real in-memory replica set; the audit request, the captcha and the limiter's store are test doubles
let mongo: MongoMemoryReplSet;
const servers: Server[] = [];
let n = 0;

const memoryStore = (): RateLimitStore => {
  const counts = new Map<string, number>();
  return { hit: async (key) => counts.set(key, (counts.get(key) ?? 0) + 1).get(key)! };
};

const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

const body = (over: Record<string, unknown> = {}) => ({ url: 'https://example-clinic.test', niche: 'dental', city: 'Vilnius', captchaToken: 'tok', ...over });

async function serve(deps: PublicRoutesDeps = {}, trustProxy = 0) {
  const app = express();
  if (trustProxy) app.set('trust proxy', trustProxy);
  app.use(express.json());
  app.use('/public', createPublicRoutes({ store: memoryStore(), verifyCaptcha: async () => undefined, lookup: publicLookup, ...deps }));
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
    expect(vi.mocked(requestPlatformAudit)).toHaveBeenCalledWith(
      { url: 'https://example-clinic.test/', businessName: 'example-clinic.test', niche: 'dental', city: 'Vilnius' },
      5000,
      { reuseCompleted: 'owner-checks' },
    );
    expect(await OwnerRequest.findOne({ viewTokenHash: hashOwnerToken(res.body.data.viewToken) })).not.toBeNull();
  });

  it('answers 201 AUDITED with the scores of a reused COMPLETED audit', async () => {
    await platformAudit({ status: 'COMPLETED', scores: { total: 61, performance: 40 }, webVitals: { lcp: 4200, cls: 0.1 }, completedAt: new Date('2026-11-01T00:00:00Z') });
    const res = await request(await serve()).post('/public/checks').send(body());
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('AUDITED');
    expect(res.body.data.audit).toMatchObject({ status: 'COMPLETED', scores: { total: 61, performance: 40 }, webVitals: { lcp: 4200, cls: 0.1 }, completedAt: '2026-11-01T00:00:00.000Z' });
  });

  it('shows a FAILED audit as a failure with a fixed message, never the stored error', async () => {
    await platformAudit({ status: 'FAILED', errorMessage: 'net::ERR_CONNECTION_REFUSED at 10.0.0.5:3000' });
    const res = await request(await serve()).post('/public/checks').send(body());
    expect(res.body.data.status).toBe('FAILED');
    expect(res.body.data.audit).toMatchObject({ status: 'FAILED', errorMessage: 'The audit of this site could not be completed' });
    expect(JSON.stringify(res.body)).not.toContain('ERR_CONNECTION');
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

  it('keeps the queue-down 503 free of the internal audit id', async () => {
    vi.mocked(requestPlatformAudit).mockRejectedValue(new AppError(503, 'AUDIT_QUEUE_UNAVAILABLE', 'The audit could not be queued; try again', { auditId: 'abc123' }));
    const res = await request(await serve()).post('/public/checks').send(body());
    expect([res.status, res.body.error.code]).toEqual([503, 'AUDIT_QUEUE_UNAVAILABLE']);
    expect(res.body.error.details).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('abc123');
  });

  it('stores only the origin of the URL: scheme and host, no path, query, fragment or port', async () => {
    await platformAudit();
    await request(await serve()).post('/public/checks').send(body({ url: 'http://victim.com/x?y' }));
    await request(await serve()).post('/public/checks').send(body({ url: 'https://www.shop.test:443/a#b' }));
    const urls = vi.mocked(requestPlatformAudit).mock.calls.map((call) => call[0].url);
    expect(urls).toEqual(['http://victim.com/', 'https://www.shop.test/']);
  });

  describe('refuses a site address that is not a public site (SSRF)', () => {
    const refused = async (url: string, lookup: PublicRoutesDeps['lookup'] = publicLookup) => {
      const res = await request(await serve({ lookup })).post('/public/checks').send(body({ url }));
      expect([res.status, res.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
      expect(requestPlatformAudit).not.toHaveBeenCalled();
      expect(await OwnerRequest.countDocuments()).toBe(0);
      return res;
    };

    it('when the name resolves to a loopback address (nip.io style)', async () => {
      await refused('https://127.0.0.1.nip.io', async () => [{ address: '127.0.0.1', family: 4 }]);
    });
    it('when it resolves to the cloud metadata address', async () => {
      await refused('https://metadata.example.test', async () => [{ address: '169.254.169.254', family: 4 }]);
    });
    it('when it resolves to an IPv4-mapped private address', async () => {
      await refused('https://mapped.example.test', async () => [{ address: '::ffff:10.0.0.1', family: 6 }]);
    });
    it('when ANY of its addresses is private', async () => {
      await refused('https://mixed.example.test', async () => [{ address: '93.184.216.34', family: 4 }, { address: 'fd00::1', family: 6 }]);
    });
    it('when it cannot be resolved', async () => {
      const res = await refused('https://nowhere.example.test', async () => { throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }); });
      expect(res.body.error.message).toBe('The site address could not be found');
      expect(JSON.stringify(res.body)).not.toContain('ENOTFOUND');
    });
    it('when it resolves to nothing', async () => {
      await refused('https://empty.example.test', async () => []);
    });
    it('when it names a port other than 80 or 443', async () => {
      await refused('https://example-clinic.test:8080/');
    });
    it('when it carries user info', async () => {
      await refused('https://user:pass@example-clinic.test/');
    });

    it('but accepts an explicit port 443 or 80', async () => {
      await platformAudit();
      const server = await serve();
      expect((await request(server).post('/public/checks').send(body({ url: 'https://site-a.test:443/' }))).status).toBe(201);
      expect((await request(server).post('/public/checks').send(body({ url: 'http://site-b.test:80/' }))).status).toBe(201);
    });

    it('looks the name up once per request with all addresses', async () => {
      await platformAudit();
      const lookup = vi.fn(publicLookup);
      await request(await serve({ lookup })).post('/public/checks').send(body());
      expect(lookup).toHaveBeenCalledWith('example-clinic.test');
    });
  });

  it('counts an IPv6 caller by its /64 and an IPv4-mapped one as its IPv4 address', async () => {
    await platformAudit();
    const server = await serve({ ipLimit: 1, domainLimit: 100 }, 1);
    const post = (ip: string, n: number) => request(server).post('/public/checks').set('X-Forwarded-For', ip).send(body({ url: `https://v6-${n}.test` }));
    expect((await post('2001:db8:1:2:aaaa::1', 1)).status).toBe(201);
    expect((await post('2001:db8:1:2:bbbb::9', 2)).status).toBe(429);
    expect((await post('2001:db8:1:3::1', 3)).status).toBe(201);
    expect((await post('198.51.100.7', 4)).status).toBe(201);
    expect((await post('::ffff:198.51.100.7', 5)).status).toBe(429);
  });

  it('stores the requester IP keyed by the /64 form, as an HMAC, not as a plain SHA-256', async () => {
    await platformAudit();
    await request(await serve({}, 1)).post('/public/checks').set('X-Forwarded-For', '2001:db8:1:2:aaaa::1').send(body());
    const { requesterIpHash } = (await OwnerRequest.findOne())!;
    const plain = (ip: string) => createHash('sha256').update(ip).digest('hex');
    expect(requesterIpHash).toMatch(/^[a-f0-9]{64}$/);
    expect(requesterIpHash).not.toBe(plain('2001:db8:1:2:aaaa::1'));
    expect(requesterIpHash).not.toBe(plain('2001:db8:1:2::/64'));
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
    expect(res.body.data).toMatchObject({ status: 'FAILED', audit: { status: 'FAILED', errorMessage: 'The audit of this site could not be completed' } });
  });

  it('rate limits the view per IP with the view budget and answers 429 with Retry-After', async () => {
    const server = await serve({ viewLimit: 2 });
    const url = `/public/checks/${'a'.repeat(43)}`;
    expect((await request(server).get(url)).status).toBe(404);
    expect((await request(server).get(url)).status).toBe(404);
    const res = await request(server).get(url);
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThanOrEqual(1);
  });

  it('does not use the view budget for a malformed token (400 first)', async () => {
    const store = { hit: vi.fn() };
    expect((await request(await serve({ store })).get('/public/checks/short')).status).toBe(400);
    expect(store.hit).not.toHaveBeenCalled();
  });

  it('answers 404 for an expired FAILED request too and stores EXPIRED', async () => {
    const { server, token, id } = await create({ status: 'FAILED', errorMessage: 'x' });
    await OwnerRequest.updateOne({ _id: id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await request(server).get(`/public/checks/${token}`)).status).toBe(404);
    expect((await OwnerRequest.findById(id))!.status).toBe('EXPIRED');
  });
});
