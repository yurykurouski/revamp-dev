import type { Server } from 'node:http';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorHandler } from '../../middlewares/errorHandler.js';
import { AppError } from '../../middlewares/errorHandler.js';
import { signSessionToken } from '../../services/token.js';
import * as authService from '../../services/auth.service.js';
import { createAuthRoutes, type AuthRoutesDeps } from '../auth.routes.js';
import type { RateLimitStore } from '../../middlewares/rateLimit.js';
import { closeServer, listenOnLoopback } from './loopback-server.js';

vi.mock('../../services/membership.service.js', async () =>
  (await import('./authed-request.js')).membershipServiceMock(),
);
vi.mock('../../services/auth.service.js');
vi.mock('../../queues/connection.js', () => ({
  redisConnection: { status: 'end', multi: vi.fn() },
}));

const claims = {
  userId: '5eed00000000000000000001',
  organizationId: '5eed00000000000000000002',
  role: 'owner' as const,
};
const session = {
  token: 'tok',
  user: { id: claims.userId, email: 'owner@studio.test' },
  organization: { id: claims.organizationId, name: 'Pixel Studio' },
  role: 'owner' as const,
};
const register = {
  email: 'Owner@Studio.Test',
  password: 'correct horse battery',
  organizationName: 'Pixel Studio',
};

const memoryStore = (): RateLimitStore => {
  const counts = new Map<string, number>();
  return { hit: async (key) => counts.set(key, (counts.get(key) ?? 0) + 1).get(key)! };
};
const brokenStore: RateLimitStore = {
  hit: async () => {
    throw new Error('redis down');
  },
};

async function serve(deps: AuthRoutesDeps): Promise<Server> {
  const app = express();
  app.use(express.json());
  app.use('/auth', createAuthRoutes(deps));
  app.use(errorHandler);
  return listenOnLoopback(app);
}

describe('auth routes (REV-206)', () => {
  let server: Server;
  beforeAll(async () => {
    server = await serve({ store: memoryStore() });
  });
  afterAll(() => closeServer(server));
  beforeEach(() => vi.clearAllMocks());

  describe('POST /auth/register', () => {
    it('201 with the session; the service gets the validated, lowercased body', async () => {
      vi.mocked(authService.registerUser).mockResolvedValue(session);
      const res = await request(server).post('/auth/register').send(register);
      expect(res.status).toBe(201);
      expect(res.body).toEqual({ success: true, data: session });
      expect(authService.registerUser).toHaveBeenCalledWith({
        email: 'owner@studio.test',
        password: 'correct horse battery',
        organizationName: 'Pixel Studio',
      });
    });

    it.each([
      ['a short password', { ...register, password: 'short' }],
      ['a malformed email', { ...register, email: 'nope' }],
      ['no organization name', { ...register, organizationName: '' }],
      ['an empty body', {}],
    ])('400 VALIDATION_ERROR for %s, without calling the service', async (_label, body) => {
      const res = await request(server).post('/auth/register').send(body);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ success: false, error: { code: 'VALIDATION_ERROR' } });
      expect(authService.registerUser).not.toHaveBeenCalled();
    });

    it('201 with an invitation token and no studio name: the service gets the token (REV-207)', async () => {
      vi.mocked(authService.registerUser).mockResolvedValue({ ...session, role: 'viewer' });
      const res = await request(server).post('/auth/register').send({
        email: 'Ann@Studio.Test',
        password: 'correct horse battery',
        invitationToken: 'abc_DEF-1',
      });
      expect(res.status).toBe(201);
      expect(res.body.data.role).toBe('viewer');
      expect(authService.registerUser).toHaveBeenCalledWith({
        email: 'ann@studio.test',
        password: 'correct horse battery',
        invitationToken: 'abc_DEF-1',
      });
    });

    it.each([
      ['neither a studio name nor a token', { email: 'a@b.co', password: 'correct horse battery' }],
      [
        'a malformed token',
        { email: 'a@b.co', password: 'correct horse battery', invitationToken: 'bad token!' },
      ],
    ])('400 VALIDATION_ERROR for %s (REV-207)', async (_label, body) => {
      const res = await request(server).post('/auth/register').send(body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(authService.registerUser).not.toHaveBeenCalled();
    });

    it('409 EMAIL_TAKEN in the standard error format', async () => {
      vi.mocked(authService.registerUser).mockRejectedValue(
        new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists'),
      );
      const res = await request(server).post('/auth/register').send(register);
      expect(res.status).toBe(409);
      expect(res.body).toEqual({
        success: false,
        error: { code: 'EMAIL_TAKEN', message: 'An account with this email already exists' },
      });
    });
  });

  describe('POST /auth/login', () => {
    it('200 with the session', async () => {
      vi.mocked(authService.loginUser).mockResolvedValue(session);
      const res = await request(server)
        .post('/auth/login')
        .send({ email: 'Owner@Studio.Test', password: 'x' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true, data: session });
      expect(authService.loginUser).toHaveBeenCalledWith({
        email: 'owner@studio.test',
        password: 'x',
      });
    });

    it.each([
      ['no password', { email: 'a@b.co' }],
      ['a malformed email', { email: 'nope', password: 'x' }],
    ])('400 VALIDATION_ERROR for %s', async (_label, body) => {
      const res = await request(server).post('/auth/login').send(body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(authService.loginUser).not.toHaveBeenCalled();
    });

    it('401 INVALID_CREDENTIALS', async () => {
      vi.mocked(authService.loginUser).mockRejectedValue(
        new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect'),
      );
      const res = await request(server)
        .post('/auth/login')
        .send({ email: 'a@b.co', password: 'bad' });
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    });
  });

  describe('GET /auth/me', () => {
    it('401 UNAUTHENTICATED without a token', async () => {
      const res = await request(server).get('/auth/me');
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({ success: false, error: { code: 'UNAUTHENTICATED' } });
      expect(authService.getAuthContext).not.toHaveBeenCalled();
    });

    it('200 with the context for the token holder', async () => {
      const context = {
        user: session.user,
        organization: session.organization,
        role: session.role,
      };
      vi.mocked(authService.getAuthContext).mockResolvedValue(context);
      const res = await request(server)
        .get('/auth/me')
        .set('Authorization', `Bearer ${signSessionToken(claims)}`);
      expect(res.status).toBe(200);
      // REV-232: not on the admin list (PLATFORM_ADMIN_EMAILS is empty in tests)
      expect(res.body).toEqual({ success: true, data: { ...context, platformAdmin: false } });
      expect(authService.getAuthContext).toHaveBeenCalledWith(claims);
    });

    it('401 when the account behind a valid token is gone', async () => {
      vi.mocked(authService.getAuthContext).mockRejectedValue(
        new AppError(401, 'UNAUTHENTICATED', 'The session is no longer valid'),
      );
      const res = await request(server)
        .get('/auth/me')
        .set('Authorization', `Bearer ${signSessionToken(claims)}`);
      expect(res.status).toBe(401);
    });
  });
});

describe('sign-up mode and per-IP limits (REV-211)', () => {
  const invited = {
    email: 'ann@studio.test',
    password: 'correct horse battery',
    invitationToken: 'abc_DEF-1',
  };
  const servers: Server[] = [];
  const start = async (deps: AuthRoutesDeps) => {
    const s = await serve(deps);
    servers.push(s);
    return s;
  };
  afterAll(() => Promise.all(servers.map(closeServer)));
  beforeEach(() => vi.clearAllMocks());

  it('invite mode: 403 REGISTRATION_CLOSED without a token, and the service is not called', async () => {
    const res = await request(await start({ store: memoryStore(), registrationMode: 'invite' }))
      .post('/auth/register')
      .send(register);
    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      success: false,
      error: { code: 'REGISTRATION_CLOSED', message: 'Sign-up is by invitation only' },
    });
    expect(authService.registerUser).not.toHaveBeenCalled();
  });

  it('invite mode: a body with an invitation token still reaches the service', async () => {
    vi.mocked(authService.registerUser).mockResolvedValue({ ...session, role: 'viewer' });
    const res = await request(await start({ store: memoryStore(), registrationMode: 'invite' }))
      .post('/auth/register')
      .send(invited);
    expect(res.status).toBe(201);
    expect(authService.registerUser).toHaveBeenCalledOnce();
  });

  it('invite mode: an invalid body is still a 400 VALIDATION_ERROR', async () => {
    const res = await request(await start({ store: memoryStore(), registrationMode: 'invite' }))
      .post('/auth/register')
      .send({});
    expect(res.status).toBe(400);
  });

  it('open mode (the default) accepts a registration without a token', async () => {
    vi.mocked(authService.registerUser).mockResolvedValue(session);
    const res = await request(await start({ store: memoryStore(), registrationMode: 'open' }))
      .post('/auth/register')
      .send(register);
    expect(res.status).toBe(201);
  });

  it('a closed attempt uses no sign-up budget', async () => {
    const s = await start({ store: memoryStore(), registrationMode: 'invite', registerLimit: 1 });
    expect((await request(s).post('/auth/register').send(register)).status).toBe(403);
    expect((await request(s).post('/auth/register').send(register)).status).toBe(403);
  });

  it('429 RATE_LIMITED with Retry-After after the sign-up limit per IP', async () => {
    vi.mocked(authService.registerUser).mockResolvedValue(session);
    const s = await start({ store: memoryStore(), registerLimit: 2 });
    expect((await request(s).post('/auth/register').send(register)).status).toBe(201);
    expect((await request(s).post('/auth/register').send(register)).status).toBe(201);
    const res = await request(s).post('/auth/register').send(register);
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
    expect(res.headers['retry-after']).toBeDefined();
    expect(authService.registerUser).toHaveBeenCalledTimes(2);
  });

  it('429 RATE_LIMITED after the sign-in limit per IP, counting wrong passwords too', async () => {
    vi.mocked(authService.loginUser).mockRejectedValue(
      new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect'),
    );
    const s = await start({ store: memoryStore(), loginLimit: 2 });
    for (let i = 0; i < 2; i++)
      expect(
        (await request(s).post('/auth/login').send({ email: 'a@b.co', password: 'bad' })).status,
      ).toBe(401);
    const res = await request(s).post('/auth/login').send({ email: 'a@b.co', password: 'bad' });
    expect(res.status).toBe(429);
    expect(authService.loginUser).toHaveBeenCalledTimes(2);
  });

  it('a 400 on the body uses no budget', async () => {
    const s = await start({ store: memoryStore(), loginLimit: 1 });
    expect((await request(s).post('/auth/login').send({})).status).toBe(400);
    vi.mocked(authService.loginUser).mockResolvedValue(session);
    expect(
      (await request(s).post('/auth/login').send({ email: 'a@b.co', password: 'x' })).status,
    ).toBe(200);
  });

  it('store down: sign-up fails closed with 503 AUTH_UNAVAILABLE (not a listings or checks code)', async () => {
    const res = await request(await start({ store: brokenStore }))
      .post('/auth/register')
      .send(register);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('AUTH_UNAVAILABLE');
    expect(authService.registerUser).not.toHaveBeenCalled();
  });

  it('store down: sign-in fails open, so an outage of Redis never locks the operators out', async () => {
    vi.mocked(authService.loginUser).mockResolvedValue(session);
    const res = await request(await start({ store: brokenStore }))
      .post('/auth/login')
      .send({ email: 'a@b.co', password: 'x' });
    expect(res.status).toBe(200);
  });
});
