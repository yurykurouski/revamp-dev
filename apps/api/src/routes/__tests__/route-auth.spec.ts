import type { Server } from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../app.js';
import { env } from '../../config/env.js';
import { authedRequest, setMemberRole } from './authed-request.js';
import { closeServer, listenOnLoopback } from './loopback-server.js';
import { buildOpenApiDocument } from '../../openapi/index.js';
import {
  apiOperation,
  compareOperations,
  documentedOperation,
  specOperations,
} from './openapi-operations.js';
import { listApiRoutes } from './route-table.js';

// Loading the routes imports the queues; none of them may connect to Redis or Mongo here
vi.mock('../../services/membership.service.js', async () =>
  (await import('./authed-request.js')).membershipServiceMock(),
);
vi.mock('../../services/lead.service.js');
// The owner-only routes run their handlers in the role table below; none of them may reach a database
vi.mock('../../services/organization.service.js');
vi.mock('../../models/Audit.model.js');
vi.mock('../../data/tenant-scope.js', async () =>
  (await import('../../__tests__/scope-passthrough.js')).tenantScopeMock(),
);
vi.mock('../../models/Lead.model.js');
vi.mock('../../models/MvpProject.model.js');
vi.mock('../../models/EmailCampaign.model.js');
vi.mock('../../queues/audit.queue.js');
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
  MVP_PAGE_CHANGE_WAIT_MS: 420_000,
  MVP_PAGE_PUBLISH_WAIT_MS: 120_000,
}));

/**
 * REV-206: every route of the API needs a token except these. The list is written out here on purpose:
 * a new route fails the test below until someone decides whether it is public.
 */
const PUBLIC_ROUTES = [
  'GET /health',
  // REV-178: the API describes itself
  'GET /openapi.json',
  'POST /auth/register',
  'POST /auth/login',
  // The join page reads an invitation by its token (REV-207); accepting one needs a session
  'GET /invitations/:token',
  'POST /invitations/:token/join',
  // Recipients and MVP pages call these; they carry a campaign token instead of a session
  'GET /track/open/:token.gif',
  'GET /track/open/:token',
  'GET /track/click/:token',
  'POST /track/mvp-event',
  'GET /track/unsubscribe/:token',
  'POST /track/unsubscribe/:token',
  'GET /track/revamp-tracker.js',
  // Loaded in an iframe, which cannot send a header
  'GET /mvp/preview/:slug',
  // A business owner's check of their own site (REV-254): a Turnstile token and the private view token are the credentials
  'POST /public/checks',
  // REV-259: the site key of the captcha widget; public configuration, no secret
  'GET /public/captcha',
  'GET /public/checks/:viewToken',
  // REV-255: the view token and the single-use confirmation token are the credentials
  'POST /public/checks/:viewToken/confirmations',
  // REV-256: the owner's retry of the prototype; the view token is the credential, platform-owned OwnerRequest only
  'POST /public/checks/:viewToken/preview/retry',
  // REV-257: the owner's consent; the view token is the credential
  'POST /public/checks/:viewToken/consent',
  // REV-258: the owner's withdrawal; the withdrawal token of the emailed link is the credential (never the view token)
  'POST /public/withdrawals/lookup',
  'POST /public/withdrawals',
  'POST /public/confirm',
  // Stripe, signed: the signature on the raw body is the credential (REV-234)
  'POST /payments/webhook',
];

describe('every API route needs a token unless it is public (REV-206)', () => {
  let server: Server;
  let routes: string[];
  beforeAll(async () => {
    const app = createApp();
    // The API router is mounted at API_PREFIX; its routes are listed relative to it
    routes = listApiRoutes(app);
    server = await listenOnLoopback(app);
  });
  afterAll(() => closeServer(server));

  it('finds the routes it is meant to guard', () => {
    expect(routes.length).toBeGreaterThan(20);
    expect(routes).toContain('GET /leads');
    expect(routes).toContain('POST /outreach/:id/approve');
  });

  it('lists only public routes that exist', () => {
    const missing = PUBLIC_ROUTES.filter((route) => !routes.includes(route));
    expect(missing).toEqual([]);
  });

  it('lets every public route through without a token: none answers 401', async () => {
    // A public handler may answer anything (the models and queues are mocked) or still be running when the wait ends;
    // only the guard's 401 UNAUTHENTICATED is a failure
    const failures: string[] = [];
    for (const route of PUBLIC_ROUTES) {
      const [method, path] = route.split(' ') as [string, string];
      const url = `${env.API_PREFIX}${path.replace(/:\w+/g, 'x1')}`;
      const res = await (request(server) as any)
        [method.toLowerCase()](url)
        .send({})
        .timeout({ response: 1500, deadline: 1500 })
        .catch((error: { status?: number }) => ({ status: error.status ?? 0, body: {} }));
      if (res.status === 401 && res.body?.error?.code === 'UNAUTHENTICATED') failures.push(route);
    }
    expect(failures).toEqual([]);
  });

  it('answers 401 UNAUTHENTICATED to every other route without a token', async () => {
    const guarded = routes.filter((route) => !PUBLIC_ROUTES.includes(route));
    expect(guarded.length).toBeGreaterThan(15);
    const failures: string[] = [];
    for (const route of guarded) {
      const [method, path] = route.split(' ') as [string, string];
      const url = `${env.API_PREFIX}${path.replace(/:\w+/g, 'x1')}`;
      const res = await (request(server) as any)[method.toLowerCase()](url).send({});
      if (res.status !== 401 || res.body?.error?.code !== 'UNAUTHENTICATED')
        failures.push(`${route} -> ${res.status}`);
    }
    expect(failures).toEqual([]);
  });

  it('answers 401 to a forged token on a guarded route', async () => {
    const res = await request(server)
      .get(`${env.API_PREFIX}/leads`)
      .set('Authorization', 'Bearer forged.token.value');
    expect(res.status).toBe(401);
  });

  it('keeps the other methods of /mvp/preview/:slug guarded', async () => {
    const res = await request(server).delete(`${env.API_PREFIX}/mvp/preview/x1`);
    expect(res.status).toBe(401);
  });
  describe('roles (REV-207)', () => {
    const READ = new Set(['GET', 'HEAD', 'OPTIONS']);
    // /auth/me and accepting an invitation answer every signed-in role about themselves; the rest of both is public
    const own = (route: string) => /^(GET|POST) \/(auth|invitations)\//.test(route);
    const rolePath = (route: string) =>
      `${env.API_PREFIX}${route.split(' ')[1]!.replace(/:\w+/g, 'x1')}`;
    /**
     * A guard answers 403 or 401 itself, fast, before any handler: those calls wait for the answer (no timeout, so
     * load cannot turn a guard answer into a pass or a failure). A call that is expected to get through the guard may
     * run a handler that never answers (the models are mocked), so it only waits a moment.
     */
    const call = async (route: string, expectGuardAnswer = false) => {
      const method = route.split(' ')[0]!.toLowerCase() as
        'get' | 'post' | 'put' | 'patch' | 'delete';
      const pending = authedRequest(server)[method](rolePath(route)).send({});
      if (expectGuardAnswer)
        return pending.catch((error: { status?: number }) => ({
          status: error.status ?? 0,
          body: {},
        }));
      return pending
        .timeout({ response: 400, deadline: 400 })
        .catch((error: { status?: number }) => ({ status: error.status ?? 0, body: {} }));
    };
    /** Not refused by the guard: neither 401 nor 403 (a timeout, 0, means a handler is running, which is a pass) */
    const gotThrough = (status: number) => status !== 401 && status !== 403;
    // REV-232: `/admin/*` is for the platform admins list, not for a studio role: checked in its own test below
    const adminRoutes = () => routes.filter((r) => r.includes(' /admin/'));
    const roleRoutes = () =>
      routes.filter((r) => !PUBLIC_ROUTES.includes(r) && !own(r) && !r.includes(' /admin/'));
    const writeRoutes = () =>
      roleRoutes().filter((r) => !READ.has(r.split(' ')[0]!) && !r.includes(' /organization/'));
    const readRoutes = () =>
      roleRoutes().filter((r) => READ.has(r.split(' ')[0]!) && !r.includes(' /organization/'));
    const ownerRoutes = () => roleRoutes().filter((r) => r.includes(' /organization/'));

    afterAll(() => setMemberRole('owner'));

    it('finds the write routes it is meant to check', () => {
      expect(writeRoutes().length).toBeGreaterThanOrEqual(11);
      expect(writeRoutes()).toContain('POST /leads');
      expect(writeRoutes()).toContain('POST /outreach/:id/approve');
      expect(writeRoutes()).toContain('POST /outreach/:id/test');
      expect(readRoutes().length).toBeGreaterThan(5);
    });

    it('refuses every write route to a viewer with 403 FORBIDDEN', async () => {
      setMemberRole('viewer');
      const failures: string[] = [];
      for (const route of writeRoutes()) {
        const res = await call(route, true);
        if (res.status !== 403 || res.body?.error?.code !== 'FORBIDDEN')
          failures.push(`${route} -> ${res.status}`);
      }
      expect(failures).toEqual([]);
    });

    it('lets a viewer read: no read route answers 403', async () => {
      setMemberRole('viewer');
      const failures: string[] = [];
      for (const route of readRoutes()) {
        if (!gotThrough((await call(route)).status)) failures.push(route);
      }
      expect(failures).toEqual([]);
    });

    it.each(['operator', 'owner'] as const)(
      'does not refuse any write route to an %s',
      async (role) => {
        setMemberRole(role);
        const failures: string[] = [];
        for (const route of writeRoutes()) {
          if (!gotThrough((await call(route)).status)) failures.push(route);
        }
        expect(failures).toEqual([]);
      },
    );

    it('keeps the members and invitations routes to owners: 403 for an operator and a viewer on every one', async () => {
      expect(ownerRoutes().length).toBeGreaterThanOrEqual(5);
      for (const role of ['operator', 'viewer'] as const) {
        setMemberRole(role);
        const failures: string[] = [];
        for (const route of ownerRoutes()) {
          const res = await call(route, true);
          if (res.status !== 403 || res.body?.error?.code !== 'FORBIDDEN')
            failures.push(`${role} ${route} -> ${res.status}`);
        }
        expect(failures).toEqual([]);
      }
      setMemberRole('owner');
      for (const route of ownerRoutes())
        expect(gotThrough((await call(route)).status), route).toBe(true);
    });

    it('refuses every /admin route to a studio owner who is not a platform admin with 403 FORBIDDEN (REV-232)', async () => {
      expect(adminRoutes().length).toBeGreaterThanOrEqual(6);
      for (const role of ['owner', 'operator', 'viewer'] as const) {
        setMemberRole(role);
        const failures: string[] = [];
        for (const route of adminRoutes()) {
          const res = await call(route, true);
          if (res.status !== 403 || res.body?.error?.code !== 'FORBIDDEN')
            failures.push(`${role} ${route} -> ${res.status}`);
        }
        expect(failures).toEqual([]);
      }
      setMemberRole('owner');
    });

    it('answers 401 when the membership is gone, on a read and on a write route', async () => {
      setMemberRole(null);
      expect((await call('GET /leads', true)).status).toBe(401);
      expect((await call('POST /leads', true)).status).toBe(401);
    });
  });
});

/**
 * REV-178: routes whose operation is not in the registry yet. Pass 1 of the migration lists them here; the list must be
 * empty once every operation is written, and the test below fails for an entry that has been registered.
 */
const PENDING: ReadonlySet<string> = new Set<string>([
  'DELETE /interests/{id}',
  'DELETE /organization/invitations/{id}',
  'DELETE /organization/members/{userId}',
  'GET /admin/demand',
  'GET /admin/lots',
  'GET /admin/platform-audits/{id}',
  'GET /admin/platform-emails',
  'GET /admin/refunds/failed',
  'GET /admin/scans',
  'GET /audits/{id}',
  'GET /discovery/reverse-geocode',
  'GET /discovery/{jobId}',
  'GET /interests',
  'GET /invitations/{token}',
  'GET /leads',
  'GET /leads/{id}',
  'GET /lots',
  'GET /lots/releases',
  'GET /mvp/preview/{slug}',
  'GET /mvp/providers',
  'GET /mvp/{id}',
  'GET /organization/members',
  'GET /outreach/pending',
  'GET /outreach/sender',
  'GET /outreach/{id}/outbox',
  'GET /public/captcha',
  'GET /public/checks/{viewToken}',
  'GET /reservations/{id}',
  'GET /track/click/{token}',
  'GET /track/open/{token}.gif',
  'GET /track/revamp-tracker.js',
  'GET /track/unsubscribe/{token}',
  'PATCH /mvp/{id}/tokens',
  'PATCH /organization/members/{userId}',
  'POST /admin/lots',
  'POST /admin/lots/{id}/open',
  'POST /admin/lots/{id}/withdraw',
  'POST /admin/platform-audits',
  'POST /admin/scans',
  'POST /admin/simulations',
  'POST /audits/trigger',
  'POST /discovery',
  'POST /discovery/{jobId}/import',
  'POST /interests',
  'POST /invitations/{token}/accept',
  'POST /invitations/{token}/join',
  'POST /leads',
  'POST /lots/{id}/reserve',
  'POST /mvp/generate',
  'POST /mvp/{id}/edit',
  'POST /mvp/{id}/versions/{n}/restore',
  'POST /organization/invitations',
  'POST /outreach/{id}/approve',
  'POST /outreach/{id}/reject',
  'POST /outreach/{id}/test',
  'POST /payments/webhook',
  'POST /public/checks',
  'POST /public/checks/{viewToken}/confirmations',
  'POST /public/checks/{viewToken}/consent',
  'POST /public/checks/{viewToken}/preview/retry',
  'POST /public/confirm',
  'POST /public/withdrawals',
  'POST /public/withdrawals/lookup',
  'POST /reservations/{id}/cancel',
  'POST /track/mvp-event',
  'POST /track/unsubscribe/{token}',
  'PUT /organization/sender',
]);

describe('the OpenAPI document describes every API route (REV-263, REV-178)', () => {
  const doc = buildOpenApiDocument() as {
    paths: Record<string, Record<string, { security?: unknown[] }>>;
  };
  const routes = () => listApiRoutes(createApp());

  it('has exactly one operation per route and one route per operation', () => {
    const { missing, extra } = compareOperations(routes(), specOperations(doc));
    expect(missing.filter((operation) => !PENDING.has(operation))).toEqual([]);
    expect(extra).toEqual([]);
  });

  it('has no entry in PENDING that is already documented', () => {
    const { missing } = compareOperations(routes(), specOperations(doc));
    expect([...PENDING].filter((operation) => !missing.includes(operation))).toEqual([]);
  });

  it('marks as public (security: []) the routes of PUBLIC_ROUTES and no others', () => {
    const publicInDocument = Object.entries(doc.paths)
      .flatMap(([path, item]) =>
        Object.entries(item)
          .filter(
            ([, operation]) => Array.isArray(operation.security) && operation.security.length === 0,
          )
          .map(([method]) => `${method.toUpperCase()} ${path}`),
      )
      .sort();
    const expected = [
      ...new Set(PUBLIC_ROUTES.map((route) => documentedOperation(apiOperation(route)))),
    ]
      .filter((operation) => !PENDING.has(operation))
      .sort();
    expect(publicInDocument).toEqual(expected);
  });
});
