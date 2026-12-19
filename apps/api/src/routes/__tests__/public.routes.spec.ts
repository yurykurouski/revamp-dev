import type { Server } from 'node:http';
import { createHash } from 'node:crypto';
import express from 'express';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Audit,
  Business,
  Lead,
  Lot,
  LotReservation,
  OwnerRequest,
  PlatformEmail,
  RightRefund,
  SuppressedAddress,
  grantContactRight,
  hashOwnerToken,
} from '@revamp/db';
import {
  OPERATOR_LOCALES,
  OWNER_CONSENT_TEXT_VERSION,
  OWNER_PREVIEW_FAILED_MESSAGE,
  OWNER_PREVIEW_MAX_ATTEMPTS,
  OWNER_PREVIEW_WAITING_MESSAGE,
  renderOwnerConsentText,
} from '@revamp/shared-types';
import { env } from '../../config/env.js';
import { errorHandler, AppError } from '../../middlewares/errorHandler.js';
import type { RateLimitStore } from '../../middlewares/rateLimit.js';
import { requestPlatformAudit } from '../../services/lot.service.js';
import { createPublicRoutes, type PublicRoutesDeps } from '../public.routes.js';
import { closeServer, listenOnLoopback } from './loopback-server.js';

vi.mock('../../queues/connection.js', () => ({
  redisConnection: { status: 'ready', multi: vi.fn() },
}));
vi.mock('../../services/lot.service.js', () => ({ requestPlatformAudit: vi.fn() }));
vi.mock('../../queues/owner-preview.queue.js', () => ({
  addOwnerPreviewJob: vi.fn().mockResolvedValue({ id: 'job' }),
}));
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

const body = (over: Record<string, unknown> = {}) => ({
  url: 'https://example-clinic.test',
  niche: 'dental',
  city: 'Vilnius',
  captchaToken: 'tok',
  ...over,
});

async function serve(deps: PublicRoutesDeps = {}, trustProxy = 0) {
  const app = express();
  if (trustProxy) app.set('trust proxy', trustProxy);
  app.use(express.json());
  app.use(
    '/public',
    createPublicRoutes({
      store: memoryStore(),
      verifyCaptcha: async () => undefined,
      lookup: publicLookup,
      ...deps,
    }),
  );
  app.use(errorHandler);
  const server = await listenOnLoopback(app);
  servers.push(server);
  return server;
}

/** A business and an audit in the database; the mocked `requestPlatformAudit` answers with them */
async function platformAudit(
  over: Record<string, unknown> = {},
  businessOver: Record<string, unknown> = {},
) {
  const business = await Business.create({
    domain: `d${++n}.test`,
    originalUrl: 'https://example-clinic.test',
    businessName: 'x',
    niche: 'dental',
    city: 'Vilnius',
    ...businessOver,
  });
  const audit = await Audit.create({ businessId: business._id, status: 'QUEUED', ...over });
  vi.mocked(requestPlatformAudit).mockResolvedValue({
    auditId: String(audit._id),
    businessId: String(business._id),
    status: audit.status,
    queued: audit.status === 'QUEUED',
  });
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
  await Promise.all([
    OwnerRequest.init(),
    Business.init(),
    Audit.init(),
    PlatformEmail.init(),
    Lot.init(),
    Lead.init(),
    RightRefund.init(),
    LotReservation.init(),
  ]);
});

describe('POST /public/checks (REV-254)', () => {
  it('answers 201 with a private view token and AUDITING for a queued audit', async () => {
    await platformAudit();
    const res = await request(await serve())
      .post('/public/checks')
      .send(body());
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      status: 'AUDITING',
      domain: 'example-clinic.test',
      niche: 'dental',
      city: 'Vilnius',
      audit: { status: 'QUEUED', measurementErrors: [] },
    });
    expect(res.body.data.viewToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(res.body.data.audit.scores).toBeUndefined();
    expect(vi.mocked(requestPlatformAudit)).toHaveBeenCalledWith(
      {
        url: 'https://example-clinic.test/',
        businessName: 'example-clinic.test',
        niche: 'dental',
        city: 'Vilnius',
      },
      5000,
      { reuseCompleted: 'owner-checks' },
    );
    expect(
      await OwnerRequest.findOne({ viewTokenHash: hashOwnerToken(res.body.data.viewToken) }),
    ).not.toBeNull();
  });

  it('answers 201 AUDITED with the scores of a reused COMPLETED audit', async () => {
    await platformAudit({
      status: 'COMPLETED',
      scores: { total: 61, performance: 40 },
      webVitals: { lcp: 4200, cls: 0.1 },
      completedAt: new Date('2026-11-01T00:00:00Z'),
    });
    const res = await request(await serve())
      .post('/public/checks')
      .send(body());
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('AUDITED');
    expect(res.body.data.audit).toMatchObject({
      status: 'COMPLETED',
      scores: { total: 61, performance: 40 },
      webVitals: { lcp: 4200, cls: 0.1 },
      completedAt: '2026-11-01T00:00:00.000Z',
    });
  });

  it('shows a FAILED audit as a failure with a fixed message, never the stored error', async () => {
    await platformAudit({
      status: 'FAILED',
      errorMessage: 'net::ERR_CONNECTION_REFUSED at 10.0.0.5:3000',
    });
    const res = await request(await serve())
      .post('/public/checks')
      .send(body());
    expect(res.body.data.status).toBe('FAILED');
    expect(res.body.data.audit).toMatchObject({
      status: 'FAILED',
      errorMessage: 'The audit of this site could not be completed',
    });
    expect(JSON.stringify(res.body)).not.toContain('ERR_CONNECTION');
  });

  it('answers 400 for a bad body and counts nothing against the limiter', async () => {
    const store = { hit: vi.fn() };
    const res = await request(await serve({ store }))
      .post('/public/checks')
      .send(body({ niche: 'plumber' }));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(store.hit).not.toHaveBeenCalled();
  });

  it.each(['http://localhost', 'http://127.0.0.1', 'http://a'])(
    'answers 400 for %s, which has no domain, and audits nothing',
    async (url) => {
      const res = await request(await serve())
        .post('/public/checks')
        .send(body({ url }));
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(requestPlatformAudit).not.toHaveBeenCalled();
      expect(await OwnerRequest.countDocuments()).toBe(0);
    },
  );

  it('answers 400 CAPTCHA_FAILED and 503 CAPTCHA_NOT_CONFIGURED as the captcha says, without auditing', async () => {
    const failed = await request(
      await serve({
        verifyCaptcha: async () => {
          throw new AppError(400, 'CAPTCHA_FAILED', 'no');
        },
      }),
    )
      .post('/public/checks')
      .send(body());
    expect([failed.status, failed.body.error.code]).toEqual([400, 'CAPTCHA_FAILED']);
    const open = await request(
      await serve({
        verifyCaptcha: async () => {
          throw new AppError(503, 'CAPTCHA_NOT_CONFIGURED', 'no');
        },
      }),
    )
      .post('/public/checks')
      .send(body());
    expect([open.status, open.body.error.code]).toEqual([503, 'CAPTCHA_NOT_CONFIGURED']);
    expect(requestPlatformAudit).not.toHaveBeenCalled();
  });

  it('checks the captcha token with the caller IP', async () => {
    await platformAudit();
    const verifyCaptcha = vi.fn().mockResolvedValue(undefined);
    await request(await serve({ verifyCaptcha }))
      .post('/public/checks')
      .send(body({ captchaToken: 'abc' }));
    expect(verifyCaptcha).toHaveBeenCalledWith('abc', expect.stringContaining('127.0.0.1'));
  });

  it('answers 429 with Retry-After on the 6th request from one IP, before the captcha is called', async () => {
    await platformAudit();
    const verifyCaptcha = vi.fn().mockResolvedValue(undefined);
    const server = await serve({ verifyCaptcha, domainLimit: 100 });
    for (let i = 0; i < 5; i++)
      expect(
        (
          await request(server)
            .post('/public/checks')
            .send(body({ url: `https://s${i}.test` }))
        ).status,
      ).toBe(201);
    const res = await request(server)
      .post('/public/checks')
      .send(body({ url: 'https://s9.test' }));
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(verifyCaptcha).toHaveBeenCalledTimes(5);
  });

  it('answers 429 on the 4th request for one domain from different IPs, and www. counts as the same domain', async () => {
    await platformAudit();
    const server = await serve({ ipLimit: 100 }, 1);
    const urls = [
      'https://shop.test',
      'https://www.shop.test',
      'http://shop.test/page',
      'https://SHOP.test',
    ];
    const statuses: number[] = [];
    for (const [i, url] of urls.entries()) {
      statuses.push(
        (
          await request(server)
            .post('/public/checks')
            .set('X-Forwarded-For', `203.0.113.${i + 1}`)
            .send(body({ url }))
        ).status,
      );
    }
    expect(statuses).toEqual([201, 201, 201, 429]);
  });

  it('counts the registrable domain (REV-261): subdomains share one budget, another registrable domain keeps its own', async () => {
    await platformAudit();
    const verifyCaptcha = vi.fn().mockResolvedValue(undefined);
    const server = await serve({ verifyCaptcha, domainLimit: 2, ipLimit: 100 });
    const post = (url: string) => request(server).post('/public/checks').send(body({ url }));
    expect((await post('https://a.clinic-rev261.com')).status).toBe(201);
    expect((await post('https://b.clinic-rev261.com')).status).toBe(201);
    const blocked = await post('https://c.clinic-rev261.com');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    // The limiter runs after the captcha, as before
    expect(verifyCaptcha).toHaveBeenCalledTimes(3);
    expect((await post('https://other-rev261.co.uk')).status).toBe(201);
  });

  it('answers 503 AUDIT_QUEUE_UNAVAILABLE and writes no request when the audit queue is down', async () => {
    vi.mocked(requestPlatformAudit).mockRejectedValue(
      new AppError(503, 'AUDIT_QUEUE_UNAVAILABLE', 'The audit could not be queued; try again'),
    );
    const res = await request(await serve())
      .post('/public/checks')
      .send(body());
    expect([res.status, res.body.error.code]).toEqual([503, 'AUDIT_QUEUE_UNAVAILABLE']);
    expect(await OwnerRequest.countDocuments()).toBe(0);
  });

  it('answers 503 CHECKS_UNAVAILABLE when the limiter store is down', async () => {
    const res = await request(
      await serve({
        store: {
          hit: async () => {
            throw new Error('down');
          },
        },
      }),
    )
      .post('/public/checks')
      .send(body());
    expect([res.status, res.body.error.code]).toEqual([503, 'CHECKS_UNAVAILABLE']);
  });

  it('uses the client IP from X-Forwarded-For when the proxy is trusted (TRUST_PROXY_HOPS)', async () => {
    await platformAudit();
    const verifyCaptcha = vi.fn().mockResolvedValue(undefined);
    await request(await serve({ verifyCaptcha }, 1))
      .post('/public/checks')
      .set('X-Forwarded-For', '203.0.113.9')
      .send(body());
    expect(verifyCaptcha).toHaveBeenCalledWith('tok', '203.0.113.9');
    const hashed = (await OwnerRequest.findOne())!.requesterIpHash;
    expect(hashed).toMatch(/^[a-f0-9]{64}$/);
  });

  it('keeps the queue-down 503 free of the internal audit id', async () => {
    vi.mocked(requestPlatformAudit).mockRejectedValue(
      new AppError(503, 'AUDIT_QUEUE_UNAVAILABLE', 'The audit could not be queued; try again', {
        auditId: 'abc123',
      }),
    );
    const res = await request(await serve())
      .post('/public/checks')
      .send(body());
    expect([res.status, res.body.error.code]).toEqual([503, 'AUDIT_QUEUE_UNAVAILABLE']);
    expect(res.body.error.details).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('abc123');
  });

  it('stores only the origin of the URL: scheme and host, no path, query, fragment or port', async () => {
    await platformAudit();
    await request(await serve())
      .post('/public/checks')
      .send(body({ url: 'http://victim.com/x?y' }));
    await request(await serve())
      .post('/public/checks')
      .send(body({ url: 'https://www.shop.test:443/a#b' }));
    const urls = vi.mocked(requestPlatformAudit).mock.calls.map((call) => call[0].url);
    expect(urls).toEqual(['http://victim.com/', 'https://www.shop.test/']);
  });

  describe('refuses a site address that is not a public site (SSRF)', () => {
    const refused = async (url: string, lookup: PublicRoutesDeps['lookup'] = publicLookup) => {
      const res = await request(await serve({ lookup }))
        .post('/public/checks')
        .send(body({ url }));
      expect([res.status, res.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
      expect(requestPlatformAudit).not.toHaveBeenCalled();
      expect(await OwnerRequest.countDocuments()).toBe(0);
      return res;
    };

    it('when the name resolves to a loopback address (nip.io style)', async () => {
      await refused('https://127.0.0.1.nip.io', async () => [{ address: '127.0.0.1', family: 4 }]);
    });
    it('when it resolves to the cloud metadata address', async () => {
      await refused('https://metadata.example.test', async () => [
        { address: '169.254.169.254', family: 4 },
      ]);
    });
    it('when it resolves to an IPv4-mapped private address', async () => {
      await refused('https://mapped.example.test', async () => [
        { address: '::ffff:10.0.0.1', family: 6 },
      ]);
    });
    it('when ANY of its addresses is private', async () => {
      await refused('https://mixed.example.test', async () => [
        { address: '93.184.216.34', family: 4 },
        { address: 'fd00::1', family: 6 },
      ]);
    });
    it('when it cannot be resolved', async () => {
      const res = await refused('https://nowhere.example.test', async () => {
        throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
      });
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
      expect(
        (
          await request(server)
            .post('/public/checks')
            .send(body({ url: 'https://site-a.test:443/' }))
        ).status,
      ).toBe(201);
      expect(
        (
          await request(server)
            .post('/public/checks')
            .send(body({ url: 'http://site-b.test:80/' }))
        ).status,
      ).toBe(201);
    });

    it('looks the name up once per request with all addresses', async () => {
      await platformAudit();
      const lookup = vi.fn(publicLookup);
      await request(await serve({ lookup }))
        .post('/public/checks')
        .send(body());
      expect(lookup).toHaveBeenCalledWith('example-clinic.test');
    });
  });

  it('counts an IPv6 caller by its /64 and an IPv4-mapped one as its IPv4 address', async () => {
    await platformAudit();
    const server = await serve({ ipLimit: 1, domainLimit: 100 }, 1);
    const post = (ip: string, n: number) =>
      request(server)
        .post('/public/checks')
        .set('X-Forwarded-For', ip)
        .send(body({ url: `https://v6-${n}.test` }));
    expect((await post('2001:db8:1:2:aaaa::1', 1)).status).toBe(201);
    expect((await post('2001:db8:1:2:bbbb::9', 2)).status).toBe(429);
    expect((await post('2001:db8:1:3::1', 3)).status).toBe(201);
    expect((await post('198.51.100.7', 4)).status).toBe(201);
    expect((await post('::ffff:198.51.100.7', 5)).status).toBe(429);
  });

  it('stores the requester IP keyed by the /64 form, as an HMAC, not as a plain SHA-256', async () => {
    await platformAudit();
    await request(await serve({}, 1))
      .post('/public/checks')
      .set('X-Forwarded-For', '2001:db8:1:2:aaaa::1')
      .send(body());
    const { requesterIpHash } = (await OwnerRequest.findOne())!;
    const plain = (ip: string) => createHash('sha256').update(ip).digest('hex');
    expect(requesterIpHash).toMatch(/^[a-f0-9]{64}$/);
    expect(requesterIpHash).not.toBe(plain('2001:db8:1:2:aaaa::1'));
    expect(requesterIpHash).not.toBe(plain('2001:db8:1:2::/64'));
  });

  it('does not tell a business held by a studio from a free one: same keys, and no hold, right, lead, lot or tenant word', async () => {
    const keysOf = (value: unknown, prefix = ''): string[] =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.entries(value).flatMap(([k, v]) => [
            `${prefix}${k}`,
            ...keysOf(v, `${prefix}${k}.`),
          ])
        : [];
    await platformAudit({ status: 'COMPLETED', scores: { total: 50 } });
    const free = await request(await serve())
      .post('/public/checks')
      .send(body());
    await platformAudit(
      { status: 'COMPLETED', scores: { total: 50 } },
      {
        contactHold: {
          tenantId: new mongoose.Types.ObjectId(),
          rightId: new mongoose.Types.ObjectId(),
          expiresAt: new Date(Date.now() + 86_400_000),
          cooldownUntil: new Date(Date.now() + 2 * 86_400_000),
        },
      },
    );
    const held = await request(await serve())
      .post('/public/checks')
      .send(body());
    expect(held.status).toBe(201);
    expect(keysOf(held.body).sort()).toEqual(keysOf(free.body).sort());
    for (const key of keysOf(held.body)) expect(key).not.toMatch(/hold|right|lead|lot|tenant/i);
  });
});

describe('GET /public/captcha (REV-259)', () => {
  it('answers 200 { siteKey } when both keys are set', async () => {
    const res = await request(
      await serve({ captchaSiteKey: '1x00000000000000000000AA', captchaSecret: 'secret' }),
    ).get('/public/captcha');
    expect([res.status, res.body]).toEqual([
      200,
      { success: true, data: { siteKey: '1x00000000000000000000AA' } },
    ]);
  });

  it('answers 503 CAPTCHA_NOT_CONFIGURED without a site key', async () => {
    const res = await request(
      await serve({ captchaSiteKey: undefined, captchaSecret: 'secret' }),
    ).get('/public/captcha');
    expect([res.status, res.body.error.code]).toEqual([503, 'CAPTCHA_NOT_CONFIGURED']);
    expect(res.body.data).toBeUndefined();
  });

  it('answers 503 CAPTCHA_NOT_CONFIGURED without a secret', async () => {
    const res = await request(
      await serve({ captchaSiteKey: '1x00000000000000000000AA', captchaSecret: undefined }),
    ).get('/public/captcha');
    expect([res.status, res.body.error.code]).toEqual([503, 'CAPTCHA_NOT_CONFIGURED']);
  });

  it('uses the view limiter: the second call is a 429', async () => {
    const server = await serve({ viewLimit: 1, captchaSiteKey: 'k', captchaSecret: 's' });
    expect((await request(server).get('/public/captcha')).status).toBe(200);
    const second = await request(server).get('/public/captcha');
    expect([second.status, second.body.error.code]).toEqual([429, 'RATE_LIMITED']);
  });
});

describe('GET /public/checks/:viewToken (REV-254)', () => {
  const create = async (over: Record<string, unknown> = {}) => {
    await platformAudit(over);
    const server = await serve();
    const res = await request(server).post('/public/checks').send(body());
    return {
      server,
      token: res.body.data.viewToken as string,
      id: String((await OwnerRequest.findOne())!._id),
    };
  };

  it('answers 200 with the view', async () => {
    const { server, token } = await create({ status: 'COMPLETED', scores: { total: 70 } });
    const res = await request(server).get(`/public/checks/${token}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      status: 'AUDITED',
      domain: 'example-clinic.test',
      audit: { status: 'COMPLETED', scores: { total: 70 } },
    });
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

  it('GET answers 200 for a CONSENTED request past expiresAt and does not mark it EXPIRED (REV-257)', async () => {
    const { server, token, id } = await create();
    await OwnerRequest.updateOne(
      { _id: id },
      { $set: { status: 'CONSENTED', expiresAt: new Date(Date.now() - 1000) } },
    );
    const res = await request(server).get(`/public/checks/${token}`);
    expect([res.status, res.body.data.status]).toEqual([200, 'CONSENTED']);
    expect((await OwnerRequest.findById(id))!.status).toBe('CONSENTED');
  });

  it('moves an AUDITING request to AUDITED when its audit completed since', async () => {
    const { server, token, id } = await create();
    expect((await request(server).get(`/public/checks/${token}`)).body.data.status).toBe(
      'AUDITING',
    );
    const { auditId } = (await OwnerRequest.findById(id))!;
    await Audit.updateOne(
      { _id: auditId },
      { $set: { status: 'COMPLETED', scores: { total: 80 } } },
    );
    const res = await request(server).get(`/public/checks/${token}`);
    expect(res.body.data).toMatchObject({
      status: 'AUDITED',
      audit: { status: 'COMPLETED', scores: { total: 80 } },
    });
    expect((await OwnerRequest.findById(id))!.status).toBe('AUDITED');
  });

  it('moves an AUDITING request to FAILED when its audit failed since, showing the failure', async () => {
    const { server, token, id } = await create();
    const { auditId } = (await OwnerRequest.findById(id))!;
    await Audit.updateOne(
      { _id: auditId },
      { $set: { status: 'FAILED', errorMessage: 'Timed out' } },
    );
    const res = await request(server).get(`/public/checks/${token}`);
    expect(res.body.data).toMatchObject({
      status: 'FAILED',
      audit: { status: 'FAILED', errorMessage: 'The audit of this site could not be completed' },
    });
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

describe('owner address confirmation (REV-255)', () => {
  const tokenIn = (text: string): string => /#([A-Za-z0-9_-]{43})/.exec(text)![1]!;
  /** A request AUDITED on example-clinic.test, whose audit found `clinic@gmail.com` on the site */
  const audited = async (over: Record<string, unknown> = {}, deps: PublicRoutesDeps = {}) => {
    await platformAudit({
      status: 'COMPLETED',
      scores: { total: 70 },
      extractedContacts: { email: 'clinic@gmail.com', socialLinks: [] },
      ...over,
    });
    const server = await serve({ ipLimit: 1000, domainLimit: 1000, ...deps });
    const created = await request(server).post('/public/checks').send(body());
    const viewToken = created.body.data.viewToken as string;
    return {
      server,
      viewToken,
      id: String((await OwnerRequest.findOne({ viewTokenHash: hashOwnerToken(viewToken) }))!._id),
    };
  };
  const send = (server: Server, viewToken: string, email: string) =>
    request(server).post(`/public/checks/${viewToken}/confirmations`).send({ email });

  it('answers 201 for an address at the business domain and records a simulated message with the link', async () => {
    const { server, viewToken } = await audited();
    const res = await send(server, viewToken, 'Info@Sub.Example-Clinic.test');
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      status: 'CONFIRMATION_SENT',
      confirmation: { email: 'info@sub.example-clinic.test' },
    });
    expect(Date.parse(res.body.data.confirmation.expiresAt)).toBeGreaterThan(Date.now());
    expect(JSON.stringify(res.body)).not.toMatch(/delivered|inbox/i);
    const mail = (await PlatformEmail.findOne())!;
    expect(mail).toMatchObject({
      deliveryMode: 'SIMULATED',
      kind: 'OWNER_CONFIRMATION',
      to: 'info@sub.example-clinic.test',
      from: env.PLATFORM_EMAIL_FROM,
    });
    const token = tokenIn(mail.text);
    expect(mail.text).toContain(`${env.PUBLIC_APP_URL}/check/confirm#${token}`);
    expect(mail.html).toContain(`${env.PUBLIC_APP_URL}/check/confirm#${token}`);
    expect(JSON.stringify(res.body)).not.toContain(token);
  });

  it('answers 201 for the address the audit found on the site, even at another domain', async () => {
    const { server, viewToken } = await audited();
    expect((await send(server, viewToken, 'clinic@gmail.com')).status).toBe(201);
  });

  it('answers 400 OWNER_ADDRESS_NOT_ALLOWED for look-alikes and other addresses, and records nothing', async () => {
    const { server, viewToken } = await audited();
    for (const email of [
      'x@evil-example-clinic.test',
      'x@example-clinic.test.evil.net',
      'other@gmail.com',
    ]) {
      const res = await send(server, viewToken, email);
      expect([res.status, res.body.error.code], email).toEqual([400, 'OWNER_ADDRESS_NOT_ALLOWED']);
    }
    expect(await PlatformEmail.countDocuments()).toBe(0);
    expect((await request(server).get(`/public/checks/${viewToken}`)).body.data.status).toBe(
      'AUDITED',
    );
  });

  it('answers 400 VALIDATION_ERROR for a malformed address and counts nothing against the limiters', async () => {
    const inner = memoryStore();
    const store = { hit: vi.fn(inner.hit) };
    const { server, viewToken } = await audited({}, { store });
    store.hit.mockClear();
    const res = await send(server, viewToken, 'not-an-address');
    expect([res.status, res.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
    expect(store.hit).not.toHaveBeenCalled();
  });

  it('answers 404 OWNER_REQUEST_NOT_FOUND for an unknown token and 400 for a malformed one', async () => {
    const server = await serve();
    const unknown = await send(server, 'a'.repeat(43), 'info@example.com');
    expect([unknown.status, unknown.body.error.code]).toEqual([404, 'OWNER_REQUEST_NOT_FOUND']);
    expect((await send(server, 'short', 'info@example.com')).status).toBe(400);
  });

  it('answers 409 OWNER_REQUEST_WRONG_STATE with the status for a FAILED request', async () => {
    const { server, viewToken } = await audited({
      status: 'FAILED',
      errorMessage: 'x',
      scores: undefined,
    });
    const res = await send(server, viewToken, 'info@example-clinic.test');
    expect([res.status, res.body.error.code]).toEqual([409, 'OWNER_REQUEST_WRONG_STATE']);
    expect(res.body.error.details).toEqual({ status: 'FAILED' });
  });

  it('answers 409 for a CONFIRMED request', async () => {
    const { server, viewToken, id } = await audited();
    await OwnerRequest.updateOne({ _id: id }, { $set: { status: 'CONFIRMED' } });
    const res = await send(server, viewToken, 'info@example-clinic.test');
    expect([res.status, res.body.error.code, res.body.error.details]).toEqual([
      409,
      'OWNER_REQUEST_WRONG_STATE',
      { status: 'CONFIRMED' },
    ]);
  });

  it('accepts a request still AUDITING whose audit has just completed', async () => {
    await platformAudit();
    const server = await serve({ ipLimit: 1000, domainLimit: 1000 });
    const created = await request(server).post('/public/checks').send(body());
    expect(created.body.data.status).toBe('AUDITING');
    const stored = (await OwnerRequest.findOne())!;
    await Audit.updateOne(
      { _id: stored.auditId },
      { $set: { status: 'COMPLETED', scores: { total: 80 } } },
    );
    const res = await send(server, created.body.data.viewToken, 'info@example-clinic.test');
    expect(res.status).toBe(201);
    expect((await OwnerRequest.findById(stored._id))!.status).toBe('CONFIRMATION_SENT');
  });

  it('answers 409 for a request whose audit is still running', async () => {
    await platformAudit();
    const server = await serve({ ipLimit: 1000, domainLimit: 1000 });
    const created = await request(server).post('/public/checks').send(body());
    const res = await send(server, created.body.data.viewToken, 'info@example-clinic.test');
    expect([res.status, res.body.error.code, res.body.error.details]).toEqual([
      409,
      'OWNER_REQUEST_WRONG_STATE',
      { status: 'AUDITING' },
    ]);
  });

  it('limits confirmations per request: the 4th answers 429 with Retry-After', async () => {
    const { server, viewToken } = await audited();
    for (let i = 0; i < 3; i++)
      expect((await send(server, viewToken, `u${i}@example-clinic.test`)).status).toBe(201);
    const res = await send(server, viewToken, 'u9@example-clinic.test');
    expect([res.status, res.body.error.code]).toEqual([429, 'RATE_LIMITED']);
    expect(Number(res.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(await PlatformEmail.countDocuments()).toBe(3);
  });

  it('limits confirmations per address across requests, in any letter case: the 4th answers 429', async () => {
    const store = memoryStore();
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      await platformAudit({ status: 'COMPLETED', scores: { total: 70 } });
      const server = await serve({ store, ipLimit: 1000, domainLimit: 1000, viewLimit: 1000 });
      const created = await request(server).post('/public/checks').send(body());
      statuses.push(
        (
          await send(
            server,
            created.body.data.viewToken,
            i % 2 ? 'SHARED@example-clinic.test' : 'shared@example-clinic.test',
          )
        ).status,
      );
    }
    expect(statuses).toEqual([201, 201, 201, 429]);
  });

  it('limits confirmations per IP with the same budget as the check', async () => {
    const { server, viewToken } = await audited({}, { ipLimit: 3 });
    // the POST /checks of `audited` used one of the three
    expect((await send(server, viewToken, 'a@example-clinic.test')).status).toBe(201);
    expect((await send(server, viewToken, 'b@example-clinic.test')).status).toBe(201);
    expect((await send(server, viewToken, 'c@example-clinic.test')).status).toBe(429);
  });

  it.each(['owner-confirm-req', 'owner-confirm-addr'])(
    'fails closed with 503 CHECKS_UNAVAILABLE when the store fails only for %s',
    async (name) => {
      const inner = memoryStore();
      const store: RateLimitStore = {
        hit: async (key, w) =>
          key.includes(`:${name}:`) ? Promise.reject(new Error('down')) : inner.hit(key, w),
      };
      const { server, viewToken } = await audited({}, { store });
      const res = await send(server, viewToken, 'info@example-clinic.test');
      expect([res.status, res.body.error.code]).toEqual([503, 'CHECKS_UNAVAILABLE']);
      expect(await PlatformEmail.countDocuments()).toBe(0);
    },
  );

  it('does not let refused attempts burn the budget of an address or a check (no lockout)', async () => {
    const { server, viewToken } = await audited();
    for (let i = 0; i < 5; i++)
      expect((await send(server, viewToken, 'victim@evil.test')).status).toBe(400);
    expect((await send(server, viewToken, 'victim@example-clinic.test')).status).toBe(201);
    // a request in a wrong state does not count either
    const failed = await audited({ status: 'FAILED', errorMessage: 'x', scores: undefined });
    for (let i = 0; i < 5; i++)
      expect(
        (await send(failed.server, failed.viewToken, 'victim2@example-clinic.test')).status,
      ).toBe(409);
    expect((await send(server, viewToken, 'victim2@example-clinic.test')).status).toBe(201);
  });

  it.each(['CONSENTED', 'WITHDRAWN'])(
    'answers 409 OWNER_REQUEST_WRONG_STATE for a %s request',
    async (status) => {
      const { server, viewToken, id } = await audited();
      await OwnerRequest.updateOne({ _id: id }, { $set: { status } });
      const res = await send(server, viewToken, 'info@example-clinic.test');
      expect([res.status, res.body.error.code, res.body.error.details]).toEqual([
        409,
        'OWNER_REQUEST_WRONG_STATE',
        { status },
      ]);
    },
  );

  it('accepts an IDN address in its unicode or punycode form and records the ASCII one', async () => {
    await platformAudit({ status: 'COMPLETED', scores: { total: 70 } });
    const server = await serve({ ipLimit: 1000, domainLimit: 1000 });
    const created = await request(server)
      .post('/public/checks')
      .send(body({ url: 'https://xn--e1afmkfd.xn--p1ai' }));
    expect(created.status).toBe(201);
    const res = await send(server, created.body.data.viewToken, 'Info@пример.рф');
    expect([res.status, res.body.data?.confirmation?.email]).toEqual([
      201,
      'info@xn--e1afmkfd.xn--p1ai',
    ]);
  });

  it('refuses any domain address for a free-mail business domain', async () => {
    await platformAudit({
      status: 'COMPLETED',
      extractedContacts: { email: 'shop@gmail.com', socialLinks: [] },
    });
    const server = await serve({ ipLimit: 1000, domainLimit: 1000 });
    const created = await request(server)
      .post('/public/checks')
      .send(body({ url: 'https://gmail.com' }));
    const other = await send(server, created.body.data.viewToken, 'anyone@gmail.com');
    expect([other.status, other.body.error.code]).toEqual([400, 'OWNER_ADDRESS_NOT_ALLOWED']);
    expect((await send(server, created.body.data.viewToken, 'shop@gmail.com')).status).toBe(201);
  });

  it('a resend to another address stops the first link and the request stays CONFIRMATION_SENT', async () => {
    const { server, viewToken } = await audited();
    await send(server, viewToken, 'a@example-clinic.test');
    await send(server, viewToken, 'b@example-clinic.test');
    const [first, second] = await PlatformEmail.find({}).sort({ createdAt: 1 });
    const stale = await request(server)
      .post('/public/confirm')
      .send({ token: tokenIn(first!.text) });
    expect([stale.status, stale.body.error.code]).toEqual([400, 'OWNER_CONFIRMATION_INVALID']);
    expect((await request(server).get(`/public/checks/${viewToken}`)).body.data.status).toBe(
      'CONFIRMATION_SENT',
    );
    expect(
      (
        await request(server)
          .post('/public/confirm')
          .send({ token: tokenIn(second!.text) })
      ).status,
    ).toBe(200);
  });

  describe('POST /public/confirm', () => {
    it('answers 200 CONFIRMED with the token of the outbox link, then 400 OWNER_CONFIRMATION_INVALID for the same token', async () => {
      const { server, viewToken, id } = await audited();
      await send(server, viewToken, 'info@example-clinic.test');
      const token = tokenIn((await PlatformEmail.findOne())!.text);
      const ok = await request(server).post('/public/confirm').send({ token });
      expect([ok.status, ok.body.data]).toEqual([200, { status: 'CONFIRMED' }]);
      expect((await OwnerRequest.findById(id))!.status).toBe('CONFIRMED');
      const again = await request(server).post('/public/confirm').send({ token });
      expect([again.status, again.body.error.code]).toEqual([400, 'OWNER_CONFIRMATION_INVALID']);
    });

    it('answers 400 OWNER_CONFIRMATION_INVALID for an unknown, expired or wrong-state token alike', async () => {
      const { server, viewToken, id } = await audited();
      await send(server, viewToken, 'info@example-clinic.test');
      const token = tokenIn((await PlatformEmail.findOne())!.text);
      const unknown = await request(server)
        .post('/public/confirm')
        .send({ token: 'a'.repeat(43) });
      expect([unknown.status, unknown.body.error.code]).toEqual([
        400,
        'OWNER_CONFIRMATION_INVALID',
      ]);
      await OwnerRequest.updateOne(
        { _id: id },
        { $set: { 'confirmation.expiresAt': new Date(Date.now() - 1000) } },
      );
      const expired = await request(server).post('/public/confirm').send({ token });
      expect([expired.status, expired.body.error.code]).toEqual([
        400,
        'OWNER_CONFIRMATION_INVALID',
      ]);
      expect(expired.body.error.message).toBe(unknown.body.error.message);
      await OwnerRequest.updateOne(
        { _id: id },
        { $set: { 'confirmation.expiresAt': new Date(Date.now() + 60_000), status: 'EXPIRED' } },
      );
      expect((await request(server).post('/public/confirm').send({ token })).body.error.code).toBe(
        'OWNER_CONFIRMATION_INVALID',
      );
    });

    it('answers 400 VALIDATION_ERROR for a malformed token and counts nothing against the view limiter', async () => {
      const store = { hit: vi.fn() };
      const res = await request(await serve({ store }))
        .post('/public/confirm')
        .send({ token: 'short' });
      expect([res.status, res.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
      expect(store.hit).not.toHaveBeenCalled();
    });

    it('is limited per IP with the view budget: 429 with Retry-After', async () => {
      const server = await serve({ viewLimit: 2 });
      const post = () =>
        request(server)
          .post('/public/confirm')
          .send({ token: 'a'.repeat(43) });
      expect((await post()).status).toBe(400);
      expect((await post()).status).toBe(400);
      const res = await post();
      expect([res.status, res.body.error.code]).toEqual([429, 'RATE_LIMITED']);
    });
  });

  describe('the view', () => {
    it('shows contactOptions on an AUDITED request and no confirmation yet', async () => {
      const { server, viewToken } = await audited();
      const res = await request(server).get(`/public/checks/${viewToken}`);
      expect(res.body.data.contactOptions).toEqual({
        siteEmail: 'clinic@gmail.com',
        domain: 'example-clinic.test',
      });
      expect(res.body.data.confirmation).toBeUndefined();
    });

    it('shows no contactOptions while the audit runs', async () => {
      await platformAudit();
      const server = await serve({ ipLimit: 1000, domainLimit: 1000 });
      const created = await request(server).post('/public/checks').send(body());
      expect(created.body.data.contactOptions).toBeUndefined();
    });

    it('shows the confirmation after the send and after confirming, and never a token', async () => {
      const { server, viewToken } = await audited();
      await send(server, viewToken, 'info@example-clinic.test');
      const sent = await request(server).get(`/public/checks/${viewToken}`);
      expect(sent.body.data.confirmation).toMatchObject({ email: 'info@example-clinic.test' });
      expect(sent.body.data.confirmation.confirmedAt).toBeUndefined();
      const token = tokenIn((await PlatformEmail.findOne())!.text);
      await request(server).post('/public/confirm').send({ token });
      const done = await request(server).get(`/public/checks/${viewToken}`);
      expect(done.body.data.status).toBe('CONFIRMED');
      expect(done.body.data.confirmation.confirmedAt).toEqual(expect.any(String));
      expect(JSON.stringify(done.body)).not.toContain(token);
      expect(JSON.stringify(done.body)).not.toMatch(/tokenHash/);
    });
  });
});

describe('owner prototype (REV-256)', () => {
  const tokenIn = (text: string): string => /#([A-Za-z0-9_-]{43})/.exec(text)![1]!;
  /** A CONFIRMED request, confirmed through the real routes; `enqueuePreview` is the double the job goes to */
  const confirmed = async (
    enqueuePreview = vi.fn().mockResolvedValue({ id: 'job' }),
    deps: PublicRoutesDeps = {},
  ) => {
    await platformAudit({
      status: 'COMPLETED',
      scores: { total: 70 },
      extractedContacts: { email: 'clinic@gmail.com', socialLinks: [] },
    });
    const server = await serve({
      ipLimit: 1000,
      domainLimit: 1000,
      viewLimit: 1000,
      enqueuePreview,
      ...deps,
    });
    const created = await request(server).post('/public/checks').send(body());
    const viewToken = created.body.data.viewToken as string;
    const id = String(
      (await OwnerRequest.findOne({ viewTokenHash: hashOwnerToken(viewToken) }))!._id,
    );
    await request(server)
      .post(`/public/checks/${viewToken}/confirmations`)
      .send({ email: 'info@example-clinic.test' });
    const token = tokenIn((await PlatformEmail.findOne())!.text);
    const res = await request(server).post('/public/confirm').send({ token });
    return { server, viewToken, id, res, enqueuePreview };
  };
  const view = async (server: Server, viewToken: string) =>
    (await request(server).get(`/public/checks/${viewToken}`)).body.data;
  const setPreview = (id: string, preview: Record<string, unknown>) =>
    OwnerRequest.updateOne(
      { _id: id },
      { $set: { preview: { attempts: 0, queuedAt: new Date(), ...preview } } },
    );
  const retry = (server: Server, viewToken: string) =>
    request(server).post(`/public/checks/${viewToken}/preview/retry`);

  it('confirming queues one owner-preview job with no tenantId', async () => {
    const { res, id, enqueuePreview } = await confirmed();
    expect([res.status, res.body.data]).toEqual([200, { status: 'CONFIRMED' }]);
    expect(enqueuePreview).toHaveBeenCalledTimes(1);
    expect(enqueuePreview).toHaveBeenCalledWith({ ownerRequestId: id });
    const stored = await OwnerRequest.findById(id);
    expect(stored!.preview?.status).toBe('QUEUED');
    expect(stored!.toObject()).not.toHaveProperty('tenantId');
  });

  it('the queue down still confirms and records queue_unavailable', async () => {
    const { res, id, server, viewToken } = await confirmed(
      vi.fn().mockRejectedValue(new Error('redis gone')),
    );
    expect([res.status, res.body.data]).toEqual([200, { status: 'CONFIRMED' }]);
    const stored = await OwnerRequest.findById(id);
    expect([stored!.status, stored!.preview?.status, stored!.preview?.error?.code]).toEqual([
      'CONFIRMED',
      'FAILED',
      'queue_unavailable',
    ]);
    expect((await view(server, viewToken)).preview).toEqual({
      status: 'FAILED',
      attempts: 0,
      canRetry: true,
      message: OWNER_PREVIEW_FAILED_MESSAGE,
    });
  });

  it('a business with a demo-seed lead queues nothing and cannot retry', async () => {
    await platformAudit({ status: 'COMPLETED', scores: { total: 70 } }, {});
    const enqueuePreview = vi.fn();
    const server = await serve({
      ipLimit: 1000,
      domainLimit: 1000,
      viewLimit: 1000,
      enqueuePreview,
    });
    const created = await request(server).post('/public/checks').send(body());
    const viewToken = created.body.data.viewToken as string;
    const stored = (await OwnerRequest.findOne({ viewTokenHash: hashOwnerToken(viewToken) }))!;
    await Lead.create({
      tenantId: new mongoose.Types.ObjectId(),
      businessId: stored.businessId,
      businessName: 'Seed',
      originalUrl: 'https://seed.test',
      domain: 'seed.test',
      niche: 'dental',
      tags: ['demo-seed'],
    });
    await request(server)
      .post(`/public/checks/${viewToken}/confirmations`)
      .send({ email: 'info@example-clinic.test' });
    const token = tokenIn((await PlatformEmail.findOne())!.text);
    expect((await request(server).post('/public/confirm').send({ token })).status).toBe(200);
    expect(enqueuePreview).not.toHaveBeenCalled();
    expect((await OwnerRequest.findById(stored._id))!.preview?.error?.code).toBe('demo_data');
    expect((await view(server, viewToken)).preview).toMatchObject({
      status: 'FAILED',
      canRetry: false,
    });
    const again = await retry(server, viewToken);
    expect([again.status, again.body.error.code]).toEqual([409, 'OWNER_PREVIEW_NOT_RETRYABLE']);
  });

  it('GET shows no preview before confirmation', async () => {
    await platformAudit({ status: 'COMPLETED', scores: { total: 70 } });
    const server = await serve({ ipLimit: 1000, domainLimit: 1000, viewLimit: 1000 });
    const created = await request(server).post('/public/checks').send(body());
    expect(created.body.data.preview).toBeUndefined();
    const viewToken = created.body.data.viewToken as string;
    await request(server)
      .post(`/public/checks/${viewToken}/confirmations`)
      .send({ email: 'info@example-clinic.test' });
    const sent = await view(server, viewToken);
    expect([sent.status, sent.preview]).toEqual(['CONFIRMATION_SENT', undefined]);
  });

  it('GET shows the URL only when READY', async () => {
    const { server, viewToken, id } = await confirmed();
    const queued = (await view(server, viewToken)).preview;
    expect(queued).toEqual({ status: 'QUEUED', attempts: 0, canRetry: false });
    expect(queued).not.toHaveProperty('url');
    await setPreview(id, {
      status: 'READY',
      attempts: 1,
      readyAt: new Date(),
      url: 'http://files.test/demos/owner-previews/x/index.html',
      storagePath: `owner-previews/${id}/${'A'.repeat(22)}/index.html`,
    });
    const ready = (await view(server, viewToken)).preview;
    expect(ready).toEqual({
      status: 'READY',
      attempts: 1,
      canRetry: false,
      url: 'http://files.test/demos/owner-previews/x/index.html',
    });
    expect(JSON.stringify(ready)).not.toContain('storagePath');
  });

  it('GET shows WAITING with waitingUntil and the waiting message', async () => {
    const { server, viewToken, id } = await confirmed();
    await setPreview(id, { status: 'WAITING', waitingUntil: new Date('2026-12-04T00:00:00.000Z') });
    expect((await view(server, viewToken)).preview).toEqual({
      status: 'WAITING',
      waitingUntil: '2026-12-04T00:00:00.000Z',
      attempts: 0,
      canRetry: false,
      message: OWNER_PREVIEW_WAITING_MESSAGE,
    });
  });

  it('a failed preview shows the fixed message and never the stored error', async () => {
    const { server, viewToken, id } = await confirmed();
    await setPreview(id, {
      status: 'FAILED',
      attempts: 1,
      error: { code: 'call_failed', message: 'ECONNREFUSED 10.0.0.5:9000', at: new Date() },
    });
    const res = await request(server).get(`/public/checks/${viewToken}`);
    expect(JSON.stringify(res.body)).not.toContain('10.0.0.5');
    expect(res.body.data.preview).toEqual({
      status: 'FAILED',
      attempts: 1,
      canRetry: true,
      message: OWNER_PREVIEW_FAILED_MESSAGE,
    });
  });

  it('shows no preview for a withdrawn request and a DELETED one has no URL', async () => {
    const { server, viewToken, id } = await confirmed();
    await setPreview(id, { status: 'DELETED', attempts: 1, deletedAt: new Date() });
    expect((await view(server, viewToken)).preview).toEqual({
      status: 'DELETED',
      attempts: 1,
      canRetry: false,
    });
    await OwnerRequest.updateOne({ _id: id }, { $set: { status: 'WITHDRAWN' } });
    expect((await view(server, viewToken)).preview).toBeUndefined();
  });

  it('only the allow-listed preview keys are ever shown', async () => {
    const { server, viewToken, id } = await confirmed();
    await setPreview(id, {
      status: 'READY',
      attempts: 2,
      readyAt: new Date(),
      url: 'http://files.test/x',
      storagePath: `owner-previews/${id}/${'A'.repeat(22)}/index.html`,
      reusedFromRequestId: new mongoose.Types.ObjectId(),
    });
    expect(Object.keys((await view(server, viewToken)).preview).sort()).toEqual([
      'attempts',
      'canRetry',
      'status',
      'url',
    ]);
  });

  it('retry: FAILED below the limit answers 202 QUEUED and queues one job', async () => {
    const { server, viewToken, id, enqueuePreview } = await confirmed();
    await setPreview(id, {
      status: 'FAILED',
      attempts: 1,
      error: { code: 'call_failed', message: 'x', at: new Date() },
    });
    enqueuePreview.mockClear();
    const res = await retry(server, viewToken);
    expect([res.status, res.body.data]).toEqual([
      202,
      { status: 'QUEUED', attempts: 1, canRetry: false },
    ]);
    expect(enqueuePreview).toHaveBeenCalledTimes(1);
    expect(enqueuePreview).toHaveBeenCalledWith({ ownerRequestId: id });
    expect((await OwnerRequest.findById(id))!.preview?.error).toBeUndefined();
  });

  it('retry: at OWNER_PREVIEW_MAX_ATTEMPTS answers 409 OWNER_PREVIEW_RETRY_LIMIT and queues nothing', async () => {
    const { server, viewToken, id, enqueuePreview } = await confirmed();
    await setPreview(id, {
      status: 'FAILED',
      attempts: OWNER_PREVIEW_MAX_ATTEMPTS,
      error: { code: 'call_failed', message: 'x', at: new Date() },
    });
    enqueuePreview.mockClear();
    const res = await retry(server, viewToken);
    expect([res.status, res.body.error.code]).toEqual([409, 'OWNER_PREVIEW_RETRY_LIMIT']);
    expect(enqueuePreview).not.toHaveBeenCalled();
    expect((await view(server, viewToken)).preview.canRetry).toBe(false);
  });

  it('a second retry while QUEUED answers 409 OWNER_PREVIEW_NOT_RETRYABLE', async () => {
    const { server, viewToken, id, enqueuePreview } = await confirmed();
    await setPreview(id, {
      status: 'FAILED',
      attempts: 1,
      error: { code: 'call_failed', message: 'x', at: new Date() },
    });
    enqueuePreview.mockClear();
    const [a, b] = await Promise.all([retry(server, viewToken), retry(server, viewToken)]);
    expect([a.status, b.status].sort()).toEqual([202, 409]);
    const refused = a.status === 409 ? a : b;
    expect(refused.body.error.code).toBe('OWNER_PREVIEW_NOT_RETRYABLE');
    expect(refused.body.error.details).toEqual({ status: 'QUEUED' });
    expect(enqueuePreview).toHaveBeenCalledTimes(1);
  });

  it('M1: the queue_unavailable write never overwrites a preview a worker already moved on', async () => {
    const { server, viewToken, id, enqueuePreview } = await confirmed();
    await setPreview(id, {
      status: 'FAILED',
      attempts: 1,
      error: { code: 'call_failed', message: 'x', at: new Date() },
    });
    enqueuePreview.mockImplementationOnce(async () => {
      await setPreview(id, { status: 'GENERATING', attempts: 2 });
      throw new Error('redis gone');
    });
    const res = await retry(server, viewToken);
    expect(res.status).toBe(503);
    expect((await OwnerRequest.findById(id))!.preview?.status).toBe('GENERATING');
  });

  it('M8: the retry 409 of a withdrawn request does not reveal the preview status', async () => {
    const { server, viewToken, id } = await confirmed();
    await setPreview(id, { status: 'READY', attempts: 1, readyAt: new Date(), url: 'u' });
    await OwnerRequest.updateOne({ _id: id }, { $set: { status: 'WITHDRAWN' } });
    const res = await retry(server, viewToken);
    expect([res.status, res.body.error.code]).toEqual([409, 'OWNER_PREVIEW_NOT_RETRYABLE']);
    expect(JSON.stringify(res.body)).not.toContain('READY');
    expect(res.body.error.details).toBeUndefined();
  });

  it('retry: queue down answers 503 OWNER_PREVIEW_QUEUE_UNAVAILABLE and the preview stays FAILED and retryable', async () => {
    const { server, viewToken, id, enqueuePreview } = await confirmed();
    await setPreview(id, {
      status: 'FAILED',
      attempts: 1,
      error: { code: 'call_failed', message: 'x', at: new Date() },
    });
    enqueuePreview.mockRejectedValueOnce(new Error('redis gone'));
    const res = await retry(server, viewToken);
    expect([res.status, res.body.error.code]).toEqual([503, 'OWNER_PREVIEW_QUEUE_UNAVAILABLE']);
    const stored = await OwnerRequest.findById(id);
    expect([
      stored!.preview?.status,
      stored!.preview?.error?.code,
      stored!.preview?.attempts,
    ]).toEqual(['FAILED', 'queue_unavailable', 1]);
    expect((await view(server, viewToken)).preview.canRetry).toBe(true);
  });

  it('retry on an unknown or expired token answers 404, and on an AUDITED request 409 OWNER_PREVIEW_NOT_RETRYABLE', async () => {
    const { server, viewToken, id } = await confirmed();
    const unknown = await retry(server, 'a'.repeat(43));
    expect([unknown.status, unknown.body.error.code]).toEqual([404, 'OWNER_REQUEST_NOT_FOUND']);
    await OwnerRequest.updateOne(
      { _id: id },
      { $set: { status: 'AUDITED' }, $unset: { preview: '' } },
    );
    const audited = await retry(server, viewToken);
    expect([audited.status, audited.body.error.code, audited.body.error.details]).toEqual([
      409,
      'OWNER_PREVIEW_NOT_RETRYABLE',
      { status: 'AUDITED' },
    ]);
    await OwnerRequest.updateOne(
      { _id: id },
      { $set: { expiresAt: new Date(Date.now() - 1000), status: 'CONFIRMED' } },
    );
    expect((await retry(server, viewToken)).status).toBe(404);
  });

  it('a malformed token answers 400 and counts nothing against the limiter', async () => {
    const store = { hit: vi.fn() };
    const res = await request(await serve({ store })).post('/public/checks/short/preview/retry');
    expect([res.status, res.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
    expect(store.hit).not.toHaveBeenCalled();
  });

  it('retry is limited per IP with the check budget', async () => {
    const server = await serve({ ipLimit: 1 });
    const post = () => retry(server, 'a'.repeat(43));
    expect((await post()).status).toBe(404);
    const res = await post();
    expect([res.status, res.body.error.code]).toEqual([429, 'RATE_LIMITED']);
  });
});

describe('POST /public/checks/:viewToken/consent (REV-257)', () => {
  const tokenIn = (text: string): string => /#([A-Za-z0-9_-]{43})/.exec(text)![1]!;
  // An audit with measured signals, so the lot has a price band
  const PRICED = {
    status: 'COMPLETED',
    scores: { total: 70, standards: 60 },
    webVitals: { lcp: 4200, cls: 0.1 },
    extractedContacts: { email: 'clinic@gmail.com', socialLinks: [] },
  };
  const open = (over: Record<string, unknown> = {}) =>
    serve({ ipLimit: 1000, domainLimit: 1000, viewLimit: 1000, confirmLimit: 1000, ...over });

  /** One request, confirmed through the real routes (the audit mock keeps answering with the same business) */
  const confirmedOwner = async (server: Server) => {
    const created = await request(server).post('/public/checks').send(body());
    const viewToken = created.body.data.viewToken as string;
    const id = String(
      (await OwnerRequest.findOne({ viewTokenHash: hashOwnerToken(viewToken) }))!._id,
    );
    await request(server)
      .post(`/public/checks/${viewToken}/confirmations`)
      .send({ email: 'info@example-clinic.test' });
    const mail = await PlatformEmail.findOne({}).sort({ createdAt: -1 });
    await request(server)
      .post('/public/confirm')
      .send({ token: tokenIn(mail!.text) });
    return { viewToken, id };
  };
  const setup = async (audit: Record<string, unknown> = PRICED, deps: PublicRoutesDeps = {}) => {
    const made = await platformAudit(audit);
    const server = await open(deps);
    return { server, ...made, ...(await confirmedOwner(server)) };
  };
  const consent = (server: Server, token: string, over: Record<string, unknown> = {}) =>
    request(server)
      .post(`/public/checks/${token}/consent`)
      .send({ accepted: true, textVersion: OWNER_CONSENT_TEXT_VERSION, ...over });

  it.each([
    [{ accepted: undefined }],
    [{ accepted: false }],
    [{ textVersion: undefined }],
    [{ textVersion: 'v9' }],
    [{ email: 'other@example.com' }],
  ])(
    '400 on a body that is not { accepted: true, textVersion } (%j), and no budget is used',
    async (over) => {
      const store = { hit: vi.fn() };
      const server = await serve({ store });
      const res = await consent(server, 'a'.repeat(43), over);
      expect([res.status, res.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
      expect(store.hit).not.toHaveBeenCalled();
    },
  );

  it('404 OWNER_REQUEST_NOT_FOUND for an unknown or expired token', async () => {
    const { server, viewToken, id } = await setup();
    const unknown = await consent(server, 'a'.repeat(43));
    expect([unknown.status, unknown.body.error.code]).toEqual([404, 'OWNER_REQUEST_NOT_FOUND']);
    await OwnerRequest.updateOne({ _id: id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const expired = await consent(server, viewToken);
    expect([expired.status, expired.body.error.code]).toEqual([404, 'OWNER_REQUEST_NOT_FOUND']);
    expect(await Lot.countDocuments({})).toBe(0);
  });

  it('409 OWNER_CONSENT_NOT_ALLOWED with details.status for AUDITED and CONFIRMATION_SENT', async () => {
    await platformAudit(PRICED);
    const server = await open();
    const created = await request(server).post('/public/checks').send(body());
    const viewToken = created.body.data.viewToken as string;
    const audited = await consent(server, viewToken);
    expect([audited.status, audited.body.error.code, audited.body.error.details]).toEqual([
      409,
      'OWNER_CONSENT_NOT_ALLOWED',
      { status: 'AUDITED' },
    ]);
    await request(server)
      .post(`/public/checks/${viewToken}/confirmations`)
      .send({ email: 'info@example-clinic.test' });
    const sent = await consent(server, viewToken);
    expect([sent.status, sent.body.error.code, sent.body.error.details]).toEqual([
      409,
      'OWNER_CONSENT_NOT_ALLOWED',
      { status: 'CONFIRMATION_SENT' },
    ]);
    expect(await Lot.countDocuments({})).toBe(0);
    expect(await OwnerRequest.countDocuments({ consent: { $exists: true } })).toBe(0);
  });

  it('409 OWNER_CONSENT_TEXT_OUTDATED for an old version, with the current one in details', async () => {
    const { server, viewToken, id } = await setup(PRICED, {
      consentDeps: { currentTextVersion: 'v2' as never },
    });
    const res = await consent(server, viewToken, { textVersion: 'v1' });
    expect([res.status, res.body.error.code, res.body.error.details]).toEqual([
      409,
      'OWNER_CONSENT_TEXT_OUTDATED',
      { textVersion: 'v2' },
    ]);
    expect((await OwnerRequest.findById(id))!.status).toBe('CONFIRMED');
  });

  it.each(['v1', 'v2'])(
    'a %s consent POST answers 409 OWNER_CONSENT_TEXT_OUTDATED with details.textVersion v3 (REV-176)',
    async (textVersion) => {
      const { server, viewToken, id } = await setup();
      const res = await consent(server, viewToken, { textVersion });
      expect([res.status, res.body.error.code, res.body.error.details]).toEqual([
        409,
        'OWNER_CONSENT_TEXT_OUTDATED',
        { textVersion: 'v3' },
      ]);
      expect((await OwnerRequest.findById(id))!.status).toBe('CONFIRMED');
    },
  );

  it.each(OPERATOR_LOCALES)(
    'the consent text is offered and stored in %s, exactly as shown (REV-176)',
    async (language) => {
      const { server, viewToken, id } = await setup();
      const view = await request(server).get(`/public/checks/${viewToken}?lang=${language}`);
      expect(view.body.data.consentOffer).toEqual({
        textVersion: 'v3',
        language,
        text: renderOwnerConsentText('v3', 'info@example-clinic.test', language),
      });
      const res = await consent(server, viewToken, { language });
      expect(res.status).toBe(200);
      const stored = await OwnerRequest.findById(id);
      expect(stored!.consent!.language).toBe(language);
      expect(stored!.consent!.text).toBe(view.body.data.consentOffer.text);
      expect(res.body.data.consent).toMatchObject({ textVersion: 'v3', language });
      expect(res.body.data.consent.text).toBe(view.body.data.consentOffer.text);
    },
  );

  it('the language defaults to English in the view and in the stored consent (REV-176)', async () => {
    const { server, viewToken, id } = await setup();
    const view = await request(server).get(`/public/checks/${viewToken}`);
    expect(view.body.data.consentOffer.language).toBe('en');
    expect(view.body.data.consentOffer.text).toBe(
      renderOwnerConsentText('v3', 'info@example-clinic.test', 'en'),
    );
    await consent(server, viewToken);
    const stored = await OwnerRequest.findById(id);
    expect(stored!.consent!.language).toBe('en');
    expect(stored!.consent!.text).toBe(view.body.data.consentOffer.text);
  });

  it('400 on an unknown language in the query or the body, and nothing is written (REV-176)', async () => {
    const { server, viewToken, id } = await setup();
    const view = await request(server).get(`/public/checks/${viewToken}?lang=de`);
    expect([view.status, view.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
    const post = await consent(server, viewToken, { language: 'de' });
    expect([post.status, post.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
    expect((await OwnerRequest.findById(id))!.status).toBe('CONFIRMED');
  });

  it('409 OWNER_CONSENT_UNAVAILABLE when the audit has no price signal; nothing written', async () => {
    const { server, viewToken, id } = await setup({ status: 'COMPLETED', scores: { total: 70 } });
    const res = await consent(server, viewToken);
    expect([res.status, res.body.error.code]).toEqual([409, 'OWNER_CONSENT_UNAVAILABLE']);
    const stored = await OwnerRequest.findById(id);
    expect([stored!.status, stored!.consent]).toEqual(['CONFIRMED', undefined]);
    expect(await Lot.countDocuments({})).toBe(0);
  });

  it('200 with the view: status CONSENTED, consent { at, textVersion, email }, no consentOffer', async () => {
    const { server, viewToken } = await setup();
    const res = await consent(server, viewToken);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({
      status: 'CONSENTED',
      domain: 'example-clinic.test',
      consent: { textVersion: OWNER_CONSENT_TEXT_VERSION, email: 'info@example-clinic.test' },
    });
    expect(res.body.data.consent.at).toEqual(expect.any(String));
    expect(res.body.data.consentOffer).toBeUndefined();
    expect(res.body.data.canConsent).toBeFalsy();
    expect(res.body.data.viewToken).toBeUndefined();
  });

  it('the CONSENTED and WITHDRAWN views carry consent.text equal to the stored text', async () => {
    const { server, viewToken, id } = await setup();
    const res = await consent(server, viewToken);
    const stored = (await OwnerRequest.findById(id))!;
    expect(res.body.data.consent.text).toBe(stored.consent!.text);
    expect(res.body.data.consent.text).toBe(
      renderOwnerConsentText(OWNER_CONSENT_TEXT_VERSION, 'info@example-clinic.test'),
    );
    const view = await request(server).get(`/public/checks/${viewToken}`);
    expect(view.body.data.consent.text).toBe(stored.consent!.text);
    await OwnerRequest.updateOne(
      { _id: id },
      { $set: { status: 'WITHDRAWN', 'consent.withdrawnAt': new Date() } },
    );
    const withdrawn = await request(server).get(`/public/checks/${viewToken}`);
    expect(withdrawn.body.data.status).toBe('WITHDRAWN');
    expect(withdrawn.body.data.consent.text).toBe(stored.consent!.text);
  });

  it('a repeat answers the same 200 and writes nothing', async () => {
    const { server, viewToken, id } = await setup();
    const first = await consent(server, viewToken);
    const before = await OwnerRequest.collection.findOne({ _id: new mongoose.Types.ObjectId(id) });
    const again = await consent(server, viewToken);
    expect([again.status, again.body]).toEqual([200, first.body]);
    expect(await OwnerRequest.collection.findOne({ _id: new mongoose.Types.ObjectId(id) })).toEqual(
      before,
    );
    expect(await Lot.countDocuments({ origin: 'INBOUND' })).toBe(1);
  });

  it('two racing consents of one request answer 200 both and make one lot', async () => {
    const { server, viewToken } = await setup();
    const [a, b] = await Promise.all([consent(server, viewToken), consent(server, viewToken)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await Lot.countDocuments({ origin: 'INBOUND' })).toBe(1);
  });

  it('the answer has the same keys and status whether the consent made a lot, linked to a right, waits on a reservation or joined a lot', async () => {
    const shapes: unknown[] = [];
    const shapeOf = (res: request.Response) => ({
      status: res.status,
      top: Object.keys(res.body).sort(),
      data: Object.keys(res.body.data).sort(),
      consent: Object.keys(res.body.data.consent).sort(),
    });

    // 1. a lot is made
    const made = await setup();
    const lotMade = await consent(made.server, made.viewToken);
    shapes.push(shapeOf(lotMade));
    expect((await OwnerRequest.findById(made.id))!.consent?.placement).toBe('LOT_CREATED');

    // 2. the business is joined to the lot of the first request
    const joinedOwner = await confirmedOwner(made.server);
    const joined = await consent(made.server, joinedOwner.viewToken);
    shapes.push(shapeOf(joined));
    expect((await OwnerRequest.findById(joinedOwner.id))!.consent?.placement).toBe(
      'JOINED_INBOUND_LOT',
    );

    // 3. a studio holds the business
    const held = await setup();
    const heldRequest = (await OwnerRequest.findById(held.id))!;
    const lead = await Lead.create({
      tenantId: new mongoose.Types.ObjectId(),
      businessId: heldRequest.businessId,
      businessName: 'x',
      originalUrl: 'https://x.test',
      domain: 'x.test',
      niche: 'dental',
    });
    expect(
      (
        await grantContactRight({
          tenantId: lead.tenantId!,
          businessId: heldRequest.businessId,
          leadId: lead._id,
          source: 'ADD_LEAD',
          durations: { rightDays: 14, cooldownDays: 30 },
        })
      ).granted,
    ).toBe(true);
    const linked = await consent(held.server, held.viewToken);
    shapes.push(shapeOf(linked));
    expect((await OwnerRequest.findById(held.id))!.consent?.placement).toBe('LINKED_TO_RIGHT');

    // 4. a platform lot is being paid for
    const waiting = await setup();
    const waitingRequest = (await OwnerRequest.findById(waiting.id))!;
    await Lot.create({
      businessId: waitingRequest.businessId,
      auditId: waitingRequest.auditId,
      niche: 'dental',
      city: 'Vilnius',
      priceCents: 1500,
      currency: 'EUR',
      band: 'B',
      need: 0.6,
      status: 'RESERVED',
      live: true,
      releaseAt: new Date(Date.now() - 60_000),
      reservation: {
        id: new mongoose.Types.ObjectId(),
        tenantId: new mongoose.Types.ObjectId(),
        expiresAt: new Date(Date.now() + 600_000),
      },
    });
    const pending = await consent(waiting.server, waiting.viewToken);
    shapes.push(shapeOf(pending));
    expect((await OwnerRequest.findById(waiting.id))!.consent?.placement).toBe(
      'PENDING_RESERVATION',
    );

    expect(shapes[0]).toMatchObject({ status: 200 });
    for (const shape of shapes) expect(shape).toEqual(shapes[0]);
  });

  it('the stored ipHash is the HMAC of the rate-limit key, never the IP', async () => {
    const { server, viewToken, id } = await setup();
    await consent(server, viewToken);
    const stored = (await OwnerRequest.collection.findOne({
      _id: new mongoose.Types.ObjectId(id),
    })) as Record<string, any>;
    // The request was created from the same address, so its own hash is the reference
    expect(stored.consent.ipHash).toBe(stored.requesterIpHash);
    expect(stored.consent.ipHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(stored)).not.toContain('127.0.0.1');
  });

  it('GET while CONFIRMED carries consentOffer with the text rendered for the confirmed address and canConsent true; before that neither', async () => {
    await platformAudit(PRICED);
    const server = await open();
    const created = await request(server).post('/public/checks').send(body());
    const viewToken = created.body.data.viewToken as string;
    expect(created.body.data.consentOffer).toBeUndefined();
    await request(server)
      .post(`/public/checks/${viewToken}/confirmations`)
      .send({ email: 'info@example-clinic.test' });
    const mail = await PlatformEmail.findOne({});
    // REV-176: the confirmation message links the public privacy notice, in text and html
    const privacy = `${env.PUBLIC_APP_URL.replace(/\/+$/, '')}/privacy`;
    expect(mail!.text).toContain(privacy);
    expect(mail!.html).toContain(`href="${privacy}"`);
    await request(server)
      .post('/public/confirm')
      .send({ token: tokenIn(mail!.text) });
    const res = await request(server).get(`/public/checks/${viewToken}`);
    expect(res.body.data.canConsent).toBe(true);
    expect(res.body.data.consentOffer.textVersion).toBe(OWNER_CONSENT_TEXT_VERSION);
    expect(res.body.data.consentOffer.text).toBe(
      renderOwnerConsentText(OWNER_CONSENT_TEXT_VERSION, 'info@example-clinic.test'),
    );
    expect(res.body.data.consentOffer.text).not.toContain('{email}');
    expect(res.body.data.consent).toBeUndefined();
    // The stored text is exactly what was shown
    await consent(server, viewToken);
    const stored = await OwnerRequest.findOne({ viewTokenHash: hashOwnerToken(viewToken) });
    expect(stored!.consent!.text).toBe(res.body.data.consentOffer.text);
  });

  it('no /public response ever carries lotId, rightId, placement, a lot, a right or a studio', async () => {
    const { server, viewToken } = await setup();
    const post = await consent(server, viewToken);
    const get = await request(server).get(`/public/checks/${viewToken}`);
    for (const res of [post, get]) {
      const text = JSON.stringify(res.body);
      for (const word of [
        'lotId',
        'rightId',
        'placement',
        'LOT_CREATED',
        'ownerRequestId',
        'tenantId',
        'lotPrice',
        'ipHash',
        'priceCents',
      ])
        expect(text).not.toContain(word);
    }
  });

  it('logs name ids only: no address and no IP', async () => {
    const { server, viewToken } = await setup();
    const spies = (['log', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined),
    );
    try {
      await consent(server, viewToken);
      const logged = spies
        .flatMap((spy) => spy.mock.calls.map((call) => call.map(String).join(' ')))
        .join('\n');
      expect(logged).not.toContain('info@example-clinic.test');
      expect(logged).not.toContain('127.0.0.1');
      expect(logged).toMatch(/\[OwnerConsent\] request [a-f0-9]{24} consented/);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });
});

describe('owner withdrawal (REV-258)', () => {
  const tokenOf = (text: string, path: 'confirm' | 'withdraw'): string =>
    new RegExp(`/check/${path}#([A-Za-z0-9_-]{43})`).exec(text)![1]!;
  const PRICED = {
    status: 'COMPLETED',
    scores: { total: 70, standards: 60 },
    webVitals: { lcp: 4200, cls: 0.1 },
    extractedContacts: { email: 'clinic@gmail.com', socialLinks: [] },
  };
  const open = (over: Record<string, unknown> = {}) =>
    serve({ ipLimit: 1000, domainLimit: 1000, viewLimit: 1000, confirmLimit: 1000, ...over });
  const ADDRESS = 'info@example-clinic.test';

  /** A request taken through the real routes up to CONFIRMED; its withdrawal token comes from the outbox mail */
  const confirmedOwner = async (server: Server) => {
    const created = await request(server).post('/public/checks').send(body());
    const viewToken = created.body.data.viewToken as string;
    const id = String(
      (await OwnerRequest.findOne({ viewTokenHash: hashOwnerToken(viewToken) }))!._id,
    );
    await request(server)
      .post(`/public/checks/${viewToken}/confirmations`)
      .send({ email: ADDRESS });
    const mail = await PlatformEmail.findOne({}).sort({ createdAt: -1 });
    await request(server)
      .post('/public/confirm')
      .send({ token: tokenOf(mail!.text, 'confirm') });
    return { viewToken, id, withdrawToken: tokenOf(mail!.text, 'withdraw') };
  };
  const consent = (server: Server, viewToken: string) =>
    request(server)
      .post(`/public/checks/${viewToken}/consent`)
      .send({ accepted: true, textVersion: OWNER_CONSENT_TEXT_VERSION });
  const lookup = (server: Server, token: string) =>
    request(server).post('/public/withdrawals/lookup').send({ token });
  const withdraw = (server: Server, token: string) =>
    request(server).post('/public/withdrawals').send({ token });
  const setup = async (deps: PublicRoutesDeps = {}, consented = true) => {
    const made = await platformAudit(PRICED);
    const server = await open(deps);
    const owner = await confirmedOwner(server);
    if (consented) expect((await consent(server, owner.viewToken)).status).toBe(200);
    return { server, ...made, ...owner };
  };
  /** The studio's purchased right for the business of the request, with its paid reservation */
  const purchasedRight = async (requestId: string) => {
    const owner = (await OwnerRequest.findById(requestId))!;
    const tenantId = new mongoose.Types.ObjectId();
    const lead = await Lead.create({
      tenantId,
      businessId: owner.businessId,
      businessName: 'x',
      originalUrl: 'https://x.test',
      domain: 'x.test',
      niche: 'dental',
    });
    const granted = await grantContactRight({
      tenantId,
      businessId: owner.businessId,
      leadId: lead._id,
      source: 'PURCHASE',
      durations: { rightDays: 14, cooldownDays: 30 },
      now: new Date(Date.now() - 86_400_000),
    });
    if (!granted.granted) throw new Error('not granted');
    await LotReservation.create({
      tenantId,
      lotId: new mongoose.Types.ObjectId(),
      businessId: owner.businessId,
      auditId: owner.auditId,
      userId: new mongoose.Types.ObjectId(),
      amountCents: 14900,
      currency: 'EUR',
      status: 'SUCCEEDED',
      paymentIntentId: 'pi_pub_1',
      expiresAt: new Date(),
      rightId: granted.right._id,
    });
    return granted.right;
  };
  const keysOf = (value: unknown): string[] =>
    value && typeof value === 'object'
      ? Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => [k, ...keysOf(v)])
      : [];

  it('the confirmation mail carries a withdrawal link whose token differs from the confirmation token', async () => {
    await platformAudit(PRICED);
    const server = await open();
    const created = await request(server).post('/public/checks').send(body());
    await request(server)
      .post(`/public/checks/${created.body.data.viewToken}/confirmations`)
      .send({ email: ADDRESS });
    const mail = await PlatformEmail.findOne({});
    expect(tokenOf(mail!.text, 'withdraw')).not.toBe(tokenOf(mail!.text, 'confirm'));
    expect(mail!.html).toContain('/check/withdraw#');
  });

  it('lookup answers state CONSENTED with the domain and consentedAt only', async () => {
    const { server, withdrawToken } = await setup();
    const res = await lookup(server, withdrawToken);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      data: { state: 'CONSENTED', domain: 'example-clinic.test', consentedAt: expect.any(String) },
    });
  });

  it('lookup answers NOT_CONSENTED for a CONFIRMED request, and WITHDRAWN with withdrawnAt after the withdrawal', async () => {
    const before = await setup({}, false);
    expect((await lookup(before.server, before.withdrawToken)).body.data).toEqual({
      state: 'NOT_CONSENTED',
      domain: 'example-clinic.test',
    });
    await consent(before.server, before.viewToken);
    await withdraw(before.server, before.withdrawToken);
    const after = await lookup(before.server, before.withdrawToken);
    expect(after.body.data).toEqual({
      state: 'WITHDRAWN',
      domain: 'example-clinic.test',
      consentedAt: expect.any(String),
      withdrawnAt: expect.any(String),
    });
  });

  it('lookup and POST answer 400 OWNER_WITHDRAWAL_INVALID for an unknown or a replaced token', async () => {
    await platformAudit(PRICED);
    const server = await open();
    const created = await request(server).post('/public/checks').send(body());
    const viewToken = created.body.data.viewToken as string;
    await request(server)
      .post(`/public/checks/${viewToken}/confirmations`)
      .send({ email: ADDRESS });
    const first = tokenOf((await PlatformEmail.findOne({}))!.text, 'withdraw');
    await request(server)
      .post(`/public/checks/${viewToken}/confirmations`)
      .send({ email: 'clinic@gmail.com' });
    const second = tokenOf(
      (await PlatformEmail.findOne({}).sort({ createdAt: -1 }))!.text,
      'withdraw',
    );
    expect(second).not.toBe(first);
    for (const token of ['a'.repeat(43), first]) {
      for (const call of [lookup, withdraw]) {
        const res = await call(server, token);
        expect([res.status, res.body.error.code]).toEqual([400, 'OWNER_WITHDRAWAL_INVALID']);
      }
    }
    expect((await lookup(server, second)).status).toBe(200);
  });

  it.each([
    [{}],
    [{ token: 'short' }],
    [{ token: 'a'.repeat(43), extra: 1 }],
    [{ token: 'a'.repeat(42) + '!' }],
  ])('400 VALIDATION_ERROR for the body %j; no budget used', async (payload) => {
    const store = { hit: vi.fn() };
    const server = await serve({ store });
    for (const path of ['/public/withdrawals/lookup', '/public/withdrawals']) {
      const res = await request(server).post(path).send(payload);
      expect([res.status, res.body.error.code]).toEqual([400, 'VALIDATION_ERROR']);
    }
    expect(store.hit).not.toHaveBeenCalled();
  });

  it('POST /public/withdrawals withdraws and answers 200 with state WITHDRAWN; the opt-out ran', async () => {
    const { server, id, withdrawToken } = await setup();
    const res = await withdraw(server, withdrawToken);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      data: {
        state: 'WITHDRAWN',
        domain: 'example-clinic.test',
        consentedAt: expect.any(String),
        withdrawnAt: expect.any(String),
      },
    });
    const stored = (await OwnerRequest.findById(id))!;
    expect(stored.status).toBe('WITHDRAWN');
    expect(stored.consent!.withdrawnAt).toBeInstanceOf(Date);
    expect(await SuppressedAddress.countDocuments()).toBe(1);
    expect((await Business.findById(stored.businessId).lean())?.optedOutAt).toBeInstanceOf(Date);
    expect(await Lot.countDocuments({ origin: 'INBOUND', status: 'WITHDRAWN' })).toBe(1);
  });

  it('a repeat answers the same 200 and writes nothing', async () => {
    const { server, id, withdrawToken } = await setup();
    const first = await withdraw(server, withdrawToken);
    const before = await OwnerRequest.collection.findOne({ _id: new mongoose.Types.ObjectId(id) });
    const again = await withdraw(server, withdrawToken);
    expect([again.status, again.body]).toEqual([200, first.body]);
    expect(await OwnerRequest.collection.findOne({ _id: new mongoose.Types.ObjectId(id) })).toEqual(
      before,
    );
  });

  it('409 OWNER_WITHDRAWAL_NOT_ALLOWED with details.status before consent; nothing written', async () => {
    const { server, id, withdrawToken } = await setup({}, false);
    const res = await withdraw(server, withdrawToken);
    expect([res.status, res.body.error.code, res.body.error.details]).toEqual([
      409,
      'OWNER_WITHDRAWAL_NOT_ALLOWED',
      { status: 'CONFIRMED' },
    ]);
    expect((await OwnerRequest.findById(id))!.status).toBe('CONFIRMED');
    expect(await SuppressedAddress.countDocuments()).toBe(0);
  });

  it('the answer has the same keys and status whether a right ended and a refund was written, or only a lot was withdrawn', async () => {
    const lotOnly = await setup();
    const lotRes = await withdraw(lotOnly.server, lotOnly.withdrawToken);
    expect(await RightRefund.countDocuments()).toBe(0);

    const sold = await setup();
    await purchasedRight(sold.id);
    // the studio holds the business: the consent is linked to its right, so a withdrawal ends that right
    const soldRes = await withdraw(sold.server, sold.withdrawToken);
    expect(await RightRefund.countDocuments()).toBe(1);

    expect([
      soldRes.status,
      Object.keys(soldRes.body).sort(),
      Object.keys(soldRes.body.data).sort(),
    ]).toEqual([
      lotRes.status,
      Object.keys(lotRes.body).sort(),
      Object.keys(lotRes.body.data).sort(),
    ]);
    expect(lotRes.status).toBe(200);
  }, 30_000);

  it("there is no withdrawal route by the view token: the check's starter cannot run the global opt-out", async () => {
    const { server, id, viewToken } = await setup();
    for (const path of [
      `/public/checks/${viewToken}/withdrawal`,
      `/public/checks/${viewToken}/withdrawals`,
    ]) {
      expect((await request(server).post(path).send({})).status).toBe(404);
    }
    expect((await OwnerRequest.findById(id))!.status).toBe('CONSENTED');
  });

  it('the token routes have a limiter of their own: the 5-an-hour check limit does not reach them', async () => {
    const { withdrawToken } = await setup();
    const server = await serve({ ipLimit: 1, viewLimit: 1000 });
    for (let i = 0; i < 4; i++) expect((await lookup(server, withdrawToken)).status).toBe(200);
    expect((await withdraw(server, withdrawToken)).status).toBe(200);
    expect((await withdraw(server, withdrawToken)).status).toBe(200);
  });

  it('GET carries canWithdraw true while CONSENTED; after the withdrawal consent.withdrawnAt, no preview and no canWithdraw', async () => {
    const { server, id, viewToken, withdrawToken } = await setup();
    await OwnerRequest.updateOne(
      { _id: id },
      {
        $set: {
          preview: {
            status: 'READY',
            attempts: 1,
            queuedAt: new Date(),
            readyAt: new Date(),
            url: 'https://files.test/p.html',
          },
        },
      },
    );
    const before = await request(server).get(`/public/checks/${viewToken}`);
    expect(before.body.data.canWithdraw).toBe(true);
    expect(before.body.data.preview).toBeDefined();
    expect(before.body.data.consent.withdrawnAt).toBeUndefined();
    await withdraw(server, withdrawToken);
    const after = await request(server).get(`/public/checks/${viewToken}`);
    expect(after.body.data.status).toBe('WITHDRAWN');
    expect(after.body.data.canWithdraw).toBeFalsy();
    expect(after.body.data.preview).toBeUndefined();
    expect(after.body.data.consent.withdrawnAt).toEqual(expect.any(String));
  });

  it('no /public withdrawal response carries a right, studio, lot, refund or amount', async () => {
    const { server, id, viewToken, withdrawToken } = await setup();
    await purchasedRight(id);
    const responses = [
      await lookup(server, withdrawToken),
      await withdraw(server, withdrawToken),
      await withdraw(server, withdrawToken),
      await request(server).get(`/public/checks/${viewToken}`),
    ];
    for (const res of responses) {
      const keys = keysOf(res.body);
      for (const forbidden of [
        'rightId',
        'lotId',
        'tenantId',
        'reservationId',
        'amountCents',
        'priceCents',
        'refund',
        'rightRefund',
        'placement',
        'lotPrice',
      ])
        expect(keys).not.toContain(forbidden);
      expect(JSON.stringify(res.body)).not.toMatch(/refund|PURCHASE|INBOUND/i);
    }
  }, 30_000);

  it('the refund job is queued once after a withdrawal that wrote a RightRefund, and not at all otherwise', async () => {
    const enqueuePartialRefund = vi.fn().mockResolvedValue({});
    const sold = await setup({ enqueuePartialRefund });
    await purchasedRight(sold.id);
    await withdraw(sold.server, sold.withdrawToken);
    await withdraw(sold.server, sold.withdrawToken);
    const row = (await RightRefund.findOne({}).lean())!;
    expect(enqueuePartialRefund).toHaveBeenCalledTimes(1);
    expect(enqueuePartialRefund).toHaveBeenCalledWith({
      tenantId: String(row.tenantId),
      rightRefundId: String(row._id),
    });

    enqueuePartialRefund.mockClear();
    await RightRefund.deleteMany({});
    const lotOnly = await setup({ enqueuePartialRefund });
    await withdraw(lotOnly.server, lotOnly.withdrawToken);
    expect(enqueuePartialRefund).not.toHaveBeenCalled();
  });

  it('a queue that is down still answers 200: the withdrawal stands, the error is logged', async () => {
    const enqueuePartialRefund = vi.fn().mockRejectedValue(new Error('redis down'));
    const sold = await setup({ enqueuePartialRefund });
    await purchasedRight(sold.id);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const res = await withdraw(sold.server, sold.withdrawToken);
      expect(res.status).toBe(200);
      expect(res.body.data.state).toBe('WITHDRAWN');
      expect(errorSpy.mock.calls.map((c) => c.join(' ')).join('\n')).toContain(
        String((await RightRefund.findOne({}))!._id),
      );
    } finally {
      errorSpy.mockRestore();
    }
    expect((await OwnerRequest.findById(sold.id))!.status).toBe('WITHDRAWN');
    expect(await RightRefund.countDocuments({ status: 'PENDING' })).toBe(1);
  });

  it('logs name ids only: no address and no token', async () => {
    const { server, viewToken, withdrawToken } = await setup();
    const spies = (['log', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined),
    );
    try {
      await lookup(server, withdrawToken);
      await withdraw(server, withdrawToken);
      const logged = spies
        .flatMap((spy) => spy.mock.calls.map((call) => call.map(String).join(' ')))
        .join('\n');
      expect(logged).not.toContain(ADDRESS);
      expect(logged).not.toContain(withdrawToken);
      expect(logged).not.toContain(viewToken);
      expect(logged).toMatch(/\[OwnerWithdrawal\] request [a-f0-9]{24} withdrawn/);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  });
});
