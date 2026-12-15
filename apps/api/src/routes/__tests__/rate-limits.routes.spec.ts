import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import request from 'supertest';
import { createRoutes, type RoutesDeps } from '../index.js';
import { errorHandler } from '../../middlewares/errorHandler.js';
import type { RateLimitStore } from '../../middlewares/rateLimit.js';
import { trackingService } from '../../services/tracking.service.js';
import { closeServer, listenOnLoopback } from './loopback-server.js';

vi.mock('../../data/tenant-scope.js', async () =>
  (await import('../../__tests__/scope-passthrough.js')).tenantScopeMock(),
);
vi.mock('../../services/tracking.service.js', () => ({
  trackingService: {
    recordEmailOpen: vi.fn().mockResolvedValue({ success: true }),
    recordClick: vi.fn().mockResolvedValue({ success: true, redirectUrl: 'http://localhost/x' }),
    recordMvpEvent: vi.fn().mockResolvedValue({ success: true, engaged: false }),
    findUnsubscribeCampaign: vi.fn().mockResolvedValue({ found: false, unsubscribed: false }),
    recordUnsubscribe: vi.fn().mockResolvedValue({ found: false }),
  },
}));

const memoryStore = (): RateLimitStore => {
  const counts = new Map<string, number>();
  return { hit: async (key) => counts.set(key, (counts.get(key) ?? 0) + 1).get(key)! };
};
const brokenStore: RateLimitStore = {
  hit: async () => {
    throw new Error('redis down');
  },
};

// Same JSON-parser skip for the Stripe webhook as app.ts; one trusted proxy hop so tests choose the client IP
const serve = (deps: RoutesDeps): Promise<Server> => {
  const app = express();
  app.set('trust proxy', 1);
  const json = express.json();
  app.use((req, res, next) =>
    req.path.endsWith('/payments/webhook') ? next() : json(req, res, next),
  );
  app.use(express.urlencoded({ extended: true }));
  app.use('/api/v1', createRoutes(deps));
  app.use(errorHandler);
  return listenOnLoopback(app);
};

const servers: Server[] = [];
const start = async (deps: RoutesDeps): Promise<Server> => {
  const server = await serve(deps);
  servers.push(server);
  return server;
};
afterAll(() => Promise.all(servers.map(closeServer)));
beforeEach(() => vi.clearAllMocks());

const ip = (n: number) => `10.0.0.${n}`;

describe('API-wide limit per IP (REV-195)', () => {
  let server: Server;
  beforeAll(async () => {
    server = await start({
      store: memoryStore(),
      apiLimit: 3,
      track: { ipLimit: 1000, tokenLimit: 1000 },
    });
  });

  it('answers normally under the limit, with the rate headers', async () => {
    const res = await request(server).get('/api/v1/auth/me').set('X-Forwarded-For', ip(1));
    expect(res.status).toBe(401);
    expect(res.headers['ratelimit-limit']).toBe('3');
    expect(res.headers['ratelimit-remaining']).toBe('2');
  });

  it('answers 429 RATE_LIMITED in the standard error format with Retry-After over the limit', async () => {
    const get = () => request(server).get('/api/v1/auth/me').set('X-Forwarded-For', ip(2));
    for (let i = 0; i < 3; i++) expect((await get()).status).toBe(401);
    const res = await get();
    expect(res.status).toBe(429);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers['retry-after'])).toBeGreaterThanOrEqual(1);
  });

  it('keeps health out of the limit, for an IP already over it', async () => {
    const hit = (path: string) => request(server).get(path).set('X-Forwarded-For', ip(3));
    for (let i = 0; i < 4; i++) await hit('/api/v1/auth/me');
    expect((await hit('/api/v1/auth/me')).status).toBe(429);
    for (let i = 0; i < 5; i++) expect((await hit('/api/v1/health')).status).not.toBe(429);
  });

  it('keeps the Stripe webhook out of the limit', async () => {
    const hit = (path: string) => request(server).get(path).set('X-Forwarded-For', ip(4));
    for (let i = 0; i < 4; i++) await hit('/api/v1/auth/me');
    for (let i = 0; i < 5; i++) {
      const res = await request(server)
        .post('/api/v1/payments/webhook')
        .set('X-Forwarded-For', ip(4))
        .set('Content-Type', 'application/json')
        .send('{}');
      expect(res.status).not.toBe(429);
    }
  });

  it('counts per IP: another IP has its own budget', async () => {
    const get = (n: number) => request(server).get('/api/v1/auth/me').set('X-Forwarded-For', ip(n));
    for (let i = 0; i < 4; i++) await get(5);
    expect((await get(5)).status).toBe(429);
    expect((await get(6)).status).toBe(401);
  });
});

describe('a failing store (REV-195)', () => {
  it('lets API and /track requests through', async () => {
    const server = await start({ store: brokenStore, apiLimit: 1, track: { tokenLimit: 1 } });
    for (let i = 0; i < 3; i++) {
      expect((await request(server).get('/api/v1/auth/me')).status).toBe(401);
      expect((await request(server).get('/api/v1/track/open/tok-a.gif')).status).toBe(200);
    }
  });
});

describe('/track limits (REV-195)', () => {
  const trackServer = (track: NonNullable<RoutesDeps['track']>) =>
    start({ store: memoryStore(), apiLimit: 100000, track });

  it('limits a campaign token on the open pixel, per token', async () => {
    const server = await trackServer({ tokenLimit: 2, ipLimit: 1000 });
    const open = (token: string) => request(server).get(`/api/v1/track/open/${token}.gif`);
    expect((await open('tok-a')).status).toBe(200);
    expect((await open('tok-a')).status).toBe(200);
    const over = await open('tok-a');
    expect(over.status).toBe(429);
    expect(over.body.error.code).toBe('RATE_LIMITED');
    expect(Number(over.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(trackingService.recordEmailOpen).toHaveBeenCalledTimes(2);
    expect((await open('tok-b')).status).toBe(200);
  });

  it('shares one token budget between open, click and unsubscribe', async () => {
    const server = await trackServer({ tokenLimit: 3, ipLimit: 1000 });
    expect((await request(server).get('/api/v1/track/open/tok-s')).status).toBe(200);
    expect((await request(server).get('/api/v1/track/click/tok-s')).status).toBe(302);
    expect((await request(server).get('/api/v1/track/unsubscribe/tok-s')).status).toBe(404);
    expect((await request(server).get('/api/v1/track/click/tok-s')).status).toBe(429);
    expect((await request(server).post('/api/v1/track/unsubscribe/tok-s')).status).toBe(429);
    expect(trackingService.recordUnsubscribe).not.toHaveBeenCalled();
  });

  it('limits the MVP event token taken from the body, and does not count an invalid body', async () => {
    const server = await trackServer({ tokenLimit: 1, ipLimit: 1000 });
    const post = (body: object) => request(server).post('/api/v1/track/mvp-event').send(body);
    expect((await post({ eventType: 'bogus' })).status).toBe(400);
    expect((await post({ eventType: 'bogus' })).status).toBe(400);
    expect((await post({ token: 'tok-m', eventType: 'cta_click' })).status).toBe(200);
    const over = await post({ token: 'tok-m', eventType: 'cta_click' });
    expect(over.status).toBe(429);
    expect(over.body.error.code).toBe('RATE_LIMITED');
    expect((await post({ token: 'tok-n', eventType: 'cta_click' })).status).toBe(200);
  });

  it('limits an IP on open, click and MVP events together, and another IP is separate', async () => {
    const server = await trackServer({ ipLimit: 3, tokenLimit: 1000 });
    const from = (n: number) => ({ 'X-Forwarded-For': ip(n) });
    expect((await request(server).get('/api/v1/track/open/t1.gif').set(from(1))).status).toBe(200);
    expect((await request(server).get('/api/v1/track/click/t2').set(from(1))).status).toBe(302);
    expect(
      (
        await request(server)
          .post('/api/v1/track/mvp-event')
          .set(from(1))
          .send({ token: 't3', eventType: 'cta_click' })
      ).status,
    ).toBe(200);
    const over = await request(server).get('/api/v1/track/open/t4.gif').set(from(1));
    expect(over.status).toBe(429);
    expect(over.body.error.code).toBe('RATE_LIMITED');
    expect((await request(server).get('/api/v1/track/open/t4.gif').set(from(2))).status).toBe(200);
  });

  it('does not apply the per-IP limit to unsubscribe, so an opt-out works behind a shared IP', async () => {
    const server = await trackServer({ ipLimit: 1, tokenLimit: 1000 });
    const from = { 'X-Forwarded-For': ip(9) };
    expect((await request(server).get('/api/v1/track/open/t1.gif').set(from)).status).toBe(200);
    expect((await request(server).get('/api/v1/track/open/t1.gif').set(from)).status).toBe(429);
    for (const token of ['u1', 'u2', 'u3']) {
      expect(
        (await request(server).get(`/api/v1/track/unsubscribe/${token}`).set(from)).status,
      ).toBe(404);
      expect(
        (await request(server).post(`/api/v1/track/unsubscribe/${token}`).set(from)).status,
      ).toBe(404);
    }
  });

  it('does not limit the tracker script', async () => {
    const server = await trackServer({ ipLimit: 1, tokenLimit: 1 });
    for (let i = 0; i < 3; i++) {
      expect((await request(server).get('/api/v1/track/revamp-tracker.js')).status).toBe(200);
    }
  });
});
