import type { Server } from 'node:http';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  Audit,
  Business,
  ContactRight,
  DEMO_OWNER_EMAIL,
  DEMO_OWNER_PASSWORD,
  DEMO_VIEWER_EMAIL,
  EmailCampaign,
  Lead,
  Lot,
  MvpProject,
  PlatformEmail,
  User,
  assertLocalSeedTarget,
  buildDemoDataset,
  seedDemoDataset,
} from '@revamp/db';

// REV-215: the contract test. The real app (`createApp()`) runs on an in-memory replica set seeded with the demo
// dataset, a signed-in user calls every operation of the registry, and every answer is checked against the OpenAPI
// document that is published (`buildOpenApiDocument()`): the status is documented, the body fits the schema of that
// status and has no property the document does not name. Only the boundaries are test doubles: Redis, the queues,
// Stripe, the captcha, the DNS lookup and the reverse-geocoding service. What they return goes through the real routes
// and services.

// Read once by the app, so set before it loads. The limits are raised: one run makes more calls than a person would.
const WEBHOOK_SECRET = 'whsec_contract_test_secret';
vi.hoisted(() => {
  Object.assign(process.env, {
    PLATFORM_ADMIN_EMAILS: 'contract-admin@platform.test',
    STRIPE_SECRET_KEY: 'sk_test_contract_dummy',
    STRIPE_PUBLISHABLE_KEY: 'pk_test_contract_dummy',
    STRIPE_WEBHOOK_SECRET: 'whsec_contract_test_secret',
    TURNSTILE_SECRET_KEY: 'turnstile-secret-contract',
    TURNSTILE_SITE_KEY: 'turnstile-site-contract',
    AUTH_LOGIN_RATE_LIMIT: '1000',
    AUTH_REGISTER_RATE_LIMIT: '1000',
    PUBLIC_CHECK_RATE_LIMIT: '1000',
    PUBLIC_CHECK_DOMAIN_RATE_LIMIT: '100',
    PUBLIC_VIEW_RATE_LIMIT: '10000',
    OWNER_CONFIRM_RATE_LIMIT: '20',
    API_RATE_LIMIT: '100000',
    LOT_LISTING_RATE_LIMIT: '1000',
    LOT_RESERVATION_MINUTES: '10',
    PUBLIC_APP_URL: 'http://dashboard.contract.test',
  });
});

import { createApp } from '../../app.js';
import { env } from '../../config/env.js';
import { buildOpenApiDocument, OPERATIONS } from '../index.js';
import { closeServer, listenOnLoopback } from '../../routes/__tests__/loopback-server.js';
import { createContractChecker, ContractError, type OperationRef } from './contract-checker.js';

// ---- the boundaries ----------------------------------------------------------------------------------------------

/** Redis: only what the API reads from it here, a counter per rate-limit key (INCR, EXPIRE) and one key lookup */
vi.mock('../../queues/connection.js', () => {
  const counts = new Map<string, number>();
  const multi = () => {
    const keys: string[] = [];
    const chain = {
      incr: (key: string) => (keys.push(key), chain),
      expire: () => chain,
      exec: async () =>
        keys.map((key): [null, number] => {
          counts.set(key, (counts.get(key) ?? 0) + 1);
          return [null, counts.get(key)!];
        }),
    };
    return chain;
  };
  return {
    redisConnection: { status: 'ready', multi, get: async () => null, disconnect: () => undefined },
    redisStatus: () => 'ready',
  };
});

const doubles = vi.hoisted(() => ({
  jobSeq: 0,
  discoveryJobs: new Map<string, Record<string, unknown>>(),
  pageJobResult: { status: 'done', result: { applied: true, version: 2 } } as unknown,
  gateway: null as null | Record<string, unknown>,
}));
const nextJob = () => ({ id: `job-${++doubles.jobSeq}` });

vi.mock('../../queues/audit.queue.js', () => ({
  addAuditJob: vi.fn(async () => nextJob()),
  addPlatformAuditJob: vi.fn(async () => nextJob()),
  auditQueue: {},
}));
vi.mock('../../queues/ai.queue.js', () => ({
  addAiGenerationJob: vi.fn(async () => nextJob()),
  aiGenerationQueue: {},
}));
vi.mock('../../queues/deploy.queue.js', () => ({ deployQueue: {} }));
vi.mock('../../queues/email.queue.js', () => ({
  addEmailDispatchJob: vi.fn(async () => nextJob()),
  calculateDispatchDelay: vi.fn(() => 15_000),
  emailQueue: {},
}));
vi.mock('../../queues/email-test.queue.js', () => ({
  sendTestEmailJob: vi.fn(async (data: { to: string; subject: string }) => ({
    status: 'done',
    result: {
      to: data.to,
      from: 'hello@demo-studio.test',
      subject: data.subject,
      simulated: true,
    },
  })),
  emailTestQueue: {},
}));
vi.mock('../../queues/mvp-page.queue.js', () => ({
  runMvpPageJob: vi.fn(async () => doubles.pageJobResult),
  MVP_PAGE_CHANGE_WAIT_MS: 1,
  MVP_PAGE_PUBLISH_WAIT_MS: 1,
}));
vi.mock('../../queues/discovery.queue.js', () => ({
  addDiscoveryJob: vi.fn(async (data: Record<string, unknown>) => {
    const job = {
      id: nextJob().id,
      data,
      timestamp: Date.now(),
      attemptsMade: 1,
      finishedOn: Date.now(),
      returnvalue: null as unknown,
      getState: async () => 'completed',
    };
    doubles.discoveryJobs.set(job.id, job);
    return job;
  }),
  getDiscoveryJob: vi.fn(async (id: string) => doubles.discoveryJobs.get(id)),
  addPlatformScanJob: vi.fn(async () => nextJob()),
  discoveryQueue: {},
}));
vi.mock('../../queues/lot-reservation.queue.js', () => ({
  addLotReservationExpiryJob: vi.fn(async () => nextJob()),
  addPurchaseVerificationJob: vi.fn(async () => nextJob()),
  addPartialRefundJob: vi.fn(async () => nextJob()),
  lotReservationQueue: {},
}));
vi.mock('../../queues/owner-preview.queue.js', () => ({
  addOwnerPreviewJob: vi.fn(async () => true),
  ownerPreviewQueue: {},
}));
vi.mock('../../services/storage.service.js', () => ({
  createStorageDeleter: () => async () => [],
}));
vi.mock('../../services/captcha.js', () => ({ verifyTurnstile: vi.fn(async () => undefined) }));
vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]),
}));
/** The Stripe test double: the gateway the API gets; the signature check of the webhook stays real */
vi.mock('../../services/payments/stripe-gateway.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/payments/stripe-gateway.js')>()),
  getPaymentGateway: () => doubles.gateway,
}));

// ---- the checker --------------------------------------------------------------------------------------------------

const document = buildOpenApiDocument() as Record<string, unknown>;
const checker = createContractChecker(document);
const PREFIX = env.API_PREFIX;
const opKey = (op: OperationRef) => `${op.method.toUpperCase()} ${op.path}`;

/** Every status each operation was seen answering, filled by `api()` */
const seen = new Map<string, Set<number>>();

/** What an operation cannot be called into a 2xx for here, and why (a new entry needs a reason) */
const NO_SUCCESS_CASE: Record<string, string> = {};

let server: Server;
let mongo: MongoMemoryReplSet;

interface Who {
  token: string;
  userId?: string;
  organizationId?: string;
}

interface CallOptions {
  as?: Who;
  body?: unknown;
  headers?: Record<string, string>;
  /** Sent as is, with this content type (the webhook reads the raw body) */
  raw?: { type: string; data: string };
}

/** Calls the API, checks the answer against the document, and returns it. Every call of this suite goes through here. */
async function api(
  method: 'get' | 'post' | 'put' | 'patch' | 'delete',
  path: string,
  status: number,
  options: CallOptions = {},
) {
  let call = request(server)[method](`${PREFIX}${path}`);
  if (options.as) call = call.set('Authorization', `Bearer ${options.as.token}`);
  for (const [name, value] of Object.entries(options.headers ?? {})) call = call.set(name, value);
  if (options.raw) call = call.set('Content-Type', options.raw.type).send(options.raw.data);
  else if (options.body !== undefined) call = call.send(options.body as object);
  const res = await call;
  const requestPath = new URL(res.request.url).pathname.slice(PREFIX.length);
  const operation = checker.findOperation(method, requestPath);
  if (!operation)
    throw new ContractError(`${method.toUpperCase()} ${requestPath}: not in the document`);
  checker.check(operation, {
    status: res.status,
    headers: res.headers as Record<string, string | undefined>,
    body: res.body,
    text: res.text ?? '',
  });
  (seen.get(opKey(operation)) ?? seen.set(opKey(operation), new Set()).get(opKey(operation))!).add(
    res.status,
  );
  expect(res.status, `${method.toUpperCase()} ${path}: ${JSON.stringify(res.body)}`).toBe(status);
  return res;
}

// ---- the data -----------------------------------------------------------------------------------------------------

let owner: Who;
let admin: Who;
let studioB: Who;
let joiner: Who;

const idOf = (value: unknown) => String(value);

async function register(email: string, password = 'contract-password-1') {
  const res = await api('post', '/auth/register', 201, {
    body: { email, password, organizationName: `Studio of ${email}`, name: 'Contract User' },
  });
  const session = res.body.data;
  return {
    token: session.token as string,
    userId: session.user.id as string,
    organizationId: session.organization.id as string,
  } satisfies Who;
}

beforeAll(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongo.waitUntilRunning();
  const uri = mongo.getUri('revamp-contract-test');
  assertLocalSeedTarget(uri, 'development');
  await mongoose.connect(uri);
  await seedDemoDataset(
    buildDemoDataset(new Date(), { s3Endpoint: 'http://127.0.0.1:9', demosBucket: 'revamp-demos' }),
    { reset: true },
  );
  await Promise.all([Business.init(), Lot.init(), Lead.init(), EmailCampaign.init()]);
  server = await listenOnLoopback(
    createApp({
      store: {
        hit: (() => {
          const counts = new Map<string, number>();
          return async (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1).get(key)!;
        })(),
      },
    }),
  );
}, 180_000);

afterAll(async () => {
  if (server) await closeServer(server);
  await mongoose.disconnect();
  await mongo?.stop();
}, 60_000);

// ---- the checks of the checker itself ----------------------------------------------------------------------------------

describe('the contract checker', () => {
  const op: OperationRef = { method: 'get', path: '/leads/stats' };
  const base = { headers: { 'content-type': 'application/json; charset=utf-8' }, text: '{}' };

  it('finds the operation of a concrete path, a static segment before a parameter', () => {
    expect(checker.findOperation('get', '/leads/stats')).toEqual(op);
    expect(checker.findOperation('get', '/leads/5eed01000000000000000001')).toEqual({
      method: 'get',
      path: '/leads/{id}',
    });
    expect(checker.findOperation('get', '/track/open/abc.gif')?.path).toBe(
      '/track/open/{token}.gif',
    );
    expect(checker.findOperation('delete', '/leads/stats')).toBeUndefined();
  });

  it('fails on a status the document does not list', () => {
    expect(() => checker.check(op, { ...base, status: 418, body: {} })).toThrow(/not documented/);
  });

  it('fails on a property the document does not name, and says which', () => {
    const ok = { success: true, data: {} };
    expect(() => checker.check(op, { ...base, status: 200, body: ok })).toThrow(ContractError);
    const failing = () =>
      checker.check(
        { method: 'get', path: '/health' },
        {
          ...base,
          status: 200,
          body: {
            status: 'ok',
            timestamp: new Date().toISOString(),
            release: 'x',
            services: { api: 'healthy', mongodb: 'connected', redis: 'connected' },
            undocumented: true,
          },
        },
      );
    expect(failing).toThrow(/undocumented/);
  });

  it('fails on a missing required property and on a wrong type', () => {
    const health = { method: 'get', path: '/health' };
    expect(() => checker.check(health, { ...base, status: 200, body: { status: 'ok' } })).toThrow(
      /required/,
    );
    expect(() => checker.check(health, { ...base, status: 200, body: { status: 5 } })).toThrow(
      /must be/,
    );
  });

  it('fails on a content type the document does not list', () => {
    expect(() =>
      checker.check(
        { method: 'get', path: '/health' },
        {
          status: 200,
          headers: { 'content-type': 'text/html' },
          body: {},
          text: '<p>',
        },
      ),
    ).toThrow(/content type/);
  });
});

// ---- the calls ----------------------------------------------------------------------------------------------------

describe('the API answers as the document says', () => {
  it('health and the document itself', async () => {
    const health = await api('get', '/health', 200);
    expect(health.body.status).toBe('ok');
    const served = await api('get', '/openapi.json', 200);
    // The document the contract checks is the one the API serves
    expect(served.body).toEqual(JSON.parse(JSON.stringify(document)));
  });

  it('auth: register, login, me', async () => {
    const login = await api('post', '/auth/login', 200, {
      body: { email: DEMO_OWNER_EMAIL, password: DEMO_OWNER_PASSWORD },
    });
    const session = login.body.data;
    owner = {
      token: session.token,
      userId: session.user.id,
      organizationId: session.organization.id,
    };
    await api('post', '/auth/login', 401, {
      body: { email: DEMO_OWNER_EMAIL, password: 'wrong-password' },
    });
    await api('post', '/auth/login', 400, { body: { email: 'not-an-email' } });

    studioB = await register('studio-b@contract.test');
    admin = await register('contract-admin@platform.test');
    joiner = await register('joiner@contract.test');
    await api('post', '/auth/register', 409, {
      body: {
        email: 'studio-b@contract.test',
        password: 'contract-password-1',
        organizationName: 'Again',
      },
    });
    await api('post', '/auth/register', 400, { body: { email: 'x' } });

    const me = await api('get', '/auth/me', 200, { as: owner });
    expect(me.body.data.platformAdmin).toBe(false);
    expect((await api('get', '/auth/me', 200, { as: admin })).body.data.platformAdmin).toBe(true);
    await api('get', '/auth/me', 401);
  });
});

// The demo studio's leads by what they are for (see the dataset): one lead per call that changes it
const demoLead = async (domain: string) => {
  const lead = await Lead.findOne({ domain }).lean().exec();
  if (!lead) throw new Error(`the demo dataset has no lead of ${domain}`);
  return lead;
};
const GHOST_ID = '5eedffffffffffffffffffff';

describe('the studio: members, invitations and sender', () => {
  it('owners read the team, set the sender and invite', async () => {
    const members = await api('get', '/organization/members', 200, { as: owner });
    expect(members.body.data.members.length).toBeGreaterThanOrEqual(3);
    // A viewer reads the leads, not the team
    const viewerLogin = await api('post', '/auth/login', 200, {
      body: { email: DEMO_VIEWER_EMAIL, password: DEMO_OWNER_PASSWORD },
    });
    await api('get', '/organization/members', 403, { as: { token: viewerLogin.body.data.token } });

    await api('put', '/organization/sender', 200, {
      as: owner,
      body: { name: 'Demo Studio', address: 'hello@demo-studio.test' },
    });
    await api('put', '/organization/sender', 400, { as: owner, body: { name: '' } });

    const invited = await api('post', '/organization/invitations', 201, {
      as: owner,
      body: { email: 'studio-b@contract.test', role: 'operator' },
    });
    await api('post', '/organization/invitations', 400, { as: owner, body: { email: 'x' } });
    await api('post', '/organization/invitations', 409, {
      as: owner,
      body: { email: DEMO_OWNER_EMAIL, role: 'viewer' },
    });

    // The invitee has an account of their own studio: the public page, then accepting it signed in
    const token = invited.body.data.token as string;
    const preview = await api('get', `/invitations/${token}`, 200);
    expect(preview.body.data.email).toBe('studio-b@contract.test');
    await api('get', '/invitations/no-such-token', 404);
    await api('post', `/invitations/${token}/accept`, 200, { as: studioB });
    await api('post', `/invitations/${token}/accept`, 401);

    // A second invitation: joined with the invitee's password, and one more that is revoked
    const second = await api('post', '/organization/invitations', 201, {
      as: owner,
      body: { email: 'joiner@contract.test', role: 'viewer' },
    });
    await api('post', `/invitations/${second.body.data.token}/join`, 401, {
      body: { password: 'wrong-password-1' },
    });
    await api('post', `/invitations/${second.body.data.token}/join`, 200, {
      body: { password: 'contract-password-1' },
    });
    const third = await api('post', '/organization/invitations', 201, {
      as: owner,
      body: { email: 'revoked@contract.test', role: 'viewer' },
    });
    await api('delete', `/organization/invitations/${third.body.data.invitation.id}`, 200, {
      as: owner,
    });
    await api('delete', `/organization/invitations/${GHOST_ID}`, 404, { as: owner });

    // Roles: the viewer of the demo studio becomes an operator and is removed again
    const viewer = await User.findOne({ email: DEMO_VIEWER_EMAIL }).lean().exec();
    await api('patch', `/organization/members/${idOf(viewer!._id)}`, 200, {
      as: owner,
      body: { role: 'operator' },
    });
    await api('patch', `/organization/members/${idOf(viewer!._id)}`, 400, {
      as: owner,
      body: { role: 'boss' },
    });
    await api('patch', `/organization/members/${GHOST_ID}`, 404, {
      as: owner,
      body: { role: 'viewer' },
    });
    await api('patch', `/organization/members/${owner.userId}`, 409, {
      as: owner,
      body: { role: 'viewer' },
    });
    await api('delete', `/organization/members/${idOf(viewer!._id)}`, 200, { as: owner });
    await api('delete', `/organization/members/${owner.userId}`, 409, { as: owner });
    await api('delete', `/organization/members/${GHOST_ID}`, 404, { as: owner });
  });
});

describe('leads and audits', () => {
  it('lists, reads and adds leads', async () => {
    const list = await api('get', '/leads?limit=100', 200, { as: owner });
    expect(list.body.data.length).toBeGreaterThanOrEqual(10);
    await api('get', '/leads?page=0', 400, { as: owner });
    await api('get', '/leads', 401);
    await api('get', '/leads/stats', 200, { as: owner });

    const law = await demoLead('law-office.test');
    await api('get', `/leads/${idOf(law._id)}`, 200, { as: owner });
    await api('get', `/leads/${GHOST_ID}`, 404, { as: owner });
    await api('get', '/leads/not-an-id', 400, { as: owner });

    const created = await api('post', '/leads', 201, {
      as: owner,
      body: {
        businessName: 'Contract Bakery',
        originalUrl: 'https://contract-bakery.example',
        niche: 'restaurant',
        city: 'Gdansk',
      },
    });
    expect(created.body.data.lead.status).toBe('QUEUED');
    await api('post', '/leads', 409, {
      as: owner,
      body: { businessName: 'Contract Bakery', originalUrl: 'https://contract-bakery.example' },
    });
    await api('post', '/leads', 400, { as: owner, body: { businessName: 'x' } });
  });

  it('triggers an audit again and reads audits', async () => {
    const failed = await demoLead('auto-repair.test');
    const trigger = await api('post', '/audits/trigger', 202, {
      as: owner,
      body: { leadId: idOf(failed._id) },
    });
    await api('post', '/audits/trigger', 404, { as: owner, body: { leadId: GHOST_ID } });
    await api('post', '/audits/trigger', 400, { as: owner, body: {} });
    const sent = await demoLead('bistro.test');
    await api('post', '/audits/trigger', 409, { as: owner, body: { leadId: idOf(sent._id) } });

    await api('get', `/audits/${trigger.body.data.auditId}`, 200, { as: owner });
    const law = await demoLead('law-office.test');
    const audit = await Audit.findOne({ leadId: law._id }).lean().exec();
    await api('get', `/audits/${idOf(audit!._id)}`, 200, { as: owner });
    await api('get', `/audits/${GHOST_ID}`, 404, { as: owner });
  });
});

describe('MVPs', () => {
  it('reads providers and projects, and the public preview redirects', async () => {
    await api('get', '/mvp/providers', 200, { as: owner });
    const fitness = await demoLead('fitness-club.test');
    const project = await MvpProject.findOne({ leadId: fitness._id }).lean().exec();
    await api('get', `/mvp/${idOf(project!._id)}`, 200, { as: owner });
    await api('get', `/mvp/${GHOST_ID}`, 404, { as: owner });
    await api('get', `/mvp/preview/${project!.previewSlug}`, 302);
    await api('get', '/mvp/preview/no-such-slug', 404);
  });

  it('changes a page: edit, tokens and restore, with the worker as a test double', async () => {
    const fitness = await demoLead('fitness-club.test');
    const project = await MvpProject.findOne({ leadId: fitness._id }).lean().exec();
    const id = idOf(project!._id);
    const edit = await api('post', `/mvp/${id}/edit`, 200, {
      as: owner,
      body: { instruction: 'Make the headline shorter' },
    });
    expect(edit.body.data.applied).toBe(true);
    await api('post', `/mvp/${id}/edit`, 400, { as: owner, body: { instruction: 'x' } });
    await api('patch', `/mvp/${id}/tokens`, 200, {
      as: owner,
      body: {
        colors: {
          primary: '#112233',
          accent: '#445566',
          bg: '#ffffff',
          surface: '#f4f4f4',
          text: '#111111',
        },
      },
    });
    await api('patch', `/mvp/${id}/tokens`, 400, {
      as: owner,
      body: { colors: { primary: 'red' } },
    });
    await api('post', `/mvp/${id}/versions/1/restore`, 200, { as: owner });
    await api('post', `/mvp/${id}/versions/99/restore`, 404, { as: owner });
    await api('post', `/mvp/${GHOST_ID}/edit`, 404, {
      as: owner,
      body: { instruction: 'Make the headline shorter' },
    });

    // The worker's answers: a refused change, a failed job and a timeout, each with the status the document lists
    doubles.pageJobResult = { status: 'failed', reason: 'the model gave no page' };
    await api('post', `/mvp/${id}/edit`, 502, {
      as: owner,
      body: { instruction: 'Make the headline shorter' },
    });
    doubles.pageJobResult = { status: 'timeout', running: false };
    await api('post', `/mvp/${id}/edit`, 504, {
      as: owner,
      body: { instruction: 'Make the headline shorter' },
    });
    doubles.pageJobResult = {
      status: 'done',
      result: {
        applied: false,
        reason: 'unusable_version',
        message: 'no longer fits',
        problems: [],
      },
    };
    await api('post', `/mvp/${id}/versions/1/restore`, 409, { as: owner });
    doubles.pageJobResult = { status: 'done', result: { applied: true, version: 2 } };
  });

  it('generates a page for an audited lead', async () => {
    const law = await demoLead('law-office.test');
    const audit = await Audit.findOne({ leadId: law._id }).lean().exec();
    const body = { auditId: idOf(audit!._id), leadId: idOf(law._id) };
    await api('post', '/mvp/generate', 400, { as: owner, body: {} });
    await api('post', '/mvp/generate', 404, { as: owner, body: { auditId: GHOST_ID } });
    await api('post', '/mvp/generate', 202, { as: owner, body });
    await api('post', '/mvp/generate', 409, { as: owner, body });
  });
});

describe('analytics', () => {
  it('reads the overview of the demo studio', async () => {
    const overview = await api('get', '/analytics/overview', 200, { as: owner });
    expect(overview.body.data.leads.total).toBeGreaterThan(0);
  });
});

describe('outreach', () => {
  it('lists the drafts, the sender and an outbox', async () => {
    await api('get', '/outreach/pending', 200, { as: owner });
    await api('get', '/outreach/sender', 200, { as: owner });
    const sent = await demoLead('bistro.test');
    await api('get', `/outreach/${idOf(sent._id)}/outbox`, 200, { as: owner });
    const dental = await demoLead('dental-studio.test');
    await api('get', `/outreach/${idOf(dental._id)}/outbox`, 404, { as: owner });
    await api('get', '/outreach/not-an-id/outbox', 400, { as: owner });
  });

  it('sends a test, approves one lead and rejects another', async () => {
    const fitness = await demoLead('fitness-club.test');
    const id = idOf(fitness._id);
    const draft = { subject: 'A new home page for you', body: 'Hello,\n\nHere is a prototype.' };
    await api('post', `/outreach/${id}/test`, 200, {
      as: owner,
      body: { ...draft, testEmail: 'me@contract.test' },
    });
    await api('post', `/outreach/${id}/test`, 400, {
      as: owner,
      body: { ...draft, testEmail: 'x' },
    });
    await api('post', `/outreach/${GHOST_ID}/test`, 404, {
      as: owner,
      body: { ...draft, testEmail: 'me@contract.test' },
    });

    // REV-196: the draft is saved while the lead awaits approval, and refused once it is approved
    const saved = await api('put', `/outreach/${id}/draft`, 200, {
      as: owner,
      body: { ...draft, preheader: 'A prototype' },
    });
    expect(saved.body.data.leadId).toBe(id);
    await api('put', `/outreach/${id}/draft`, 400, { as: owner, body: { subject: 'x' } });
    await api('put', '/outreach/not-an-id/draft', 400, { as: owner, body: draft });
    await api('put', `/outreach/${GHOST_ID}/draft`, 404, { as: owner, body: draft });

    await api('post', `/outreach/${id}/approve`, 400, { as: owner, body: {} });
    // REV-298: the demo lead is in Poland and the seed gives it an owner consent; without that consent the country's rule
    // refuses it. In Lithuania the operator's company confirmation is enough, and the campaign stores the basis
    await ContactRight.updateMany(
      { businessId: fitness.businessId },
      { $unset: { ownerRequestId: 1 } },
    );
    const refusedPl = await api('post', `/outreach/${id}/approve`, 409, { as: owner, body: draft });
    expect(refusedPl.body.error.code).toBe('MARKETING_CONSENT_REQUIRED');
    await Lead.updateOne({ _id: fitness._id }, { $set: { countryCode: 'LT' } });
    const refusedLt = await api('post', `/outreach/${id}/approve`, 409, { as: owner, body: draft });
    expect(refusedLt.body.error.code).toBe('LEGAL_PERSON_CONFIRMATION_REQUIRED');
    const approved = await api('post', `/outreach/${id}/approve`, 200, {
      as: owner,
      body: { ...draft, recipientIsLegalPerson: true },
    });
    expect(approved.body.data.status).toBe('SCHEDULED');
    const campaign = await EmailCampaign.findOne({ leadId: fitness._id }).lean().exec();
    expect(campaign?.legalBasis).toEqual({
      rule: 'LEGAL_PERSON_ONLY',
      country: 'LT',
      recipientIsLegalPerson: true,
    });
    await api('post', `/outreach/${id}/approve`, 409, { as: owner, body: draft });
    await api('put', `/outreach/${id}/draft`, 409, { as: owner, body: draft });
    await api('post', `/outreach/${GHOST_ID}/approve`, 404, { as: owner, body: draft });

    const beauty = await demoLead('beauty-salon.test');
    await api('post', `/outreach/${idOf(beauty._id)}/reject`, 400, {
      as: owner,
      body: { reason: 'x' },
    });
    await api('post', `/outreach/${idOf(beauty._id)}/reject`, 200, {
      as: owner,
      body: { reason: 'Not a fit for the studio' },
    });
    await api('post', `/outreach/${idOf(beauty._id)}/reject`, 409, {
      as: owner,
      body: { reason: 'Not a fit for the studio' },
    });
    await api('post', `/outreach/${GHOST_ID}/reject`, 404, {
      as: owner,
      body: { reason: 'Not a fit for the studio' },
    });
  });
});

describe('discovery', () => {
  it('starts a search, reads it and imports a candidate', async () => {
    const started = await api('post', '/discovery', 202, {
      as: owner,
      body: { niche: 'dental', location: 'Vilnius' },
    });
    await api('post', '/discovery', 400, { as: owner, body: { location: 'x' } });
    const jobId = started.body.data.jobId as string;
    await api('get', `/discovery/${jobId}`, 200, { as: owner });
    await api('get', '/discovery/no-such-job', 404, { as: owner });
    await api('post', `/discovery/${jobId}/import`, 400, { as: owner, body: {} });
    await api('post', '/discovery/no-such-job/import', 404, {
      as: owner,
      body: { externalIds: ['x'] },
    });

    const job = doubles.discoveryJobs.get(jobId)!;
    job['returnvalue'] = {
      found: 1,
      candidates: [
        {
          provider: 'osm',
          externalId: 'node/1',
          name: 'Contract Dental Clinic',
          status: 'new',
          website: 'https://contract-dental.example',
          domain: 'contract-dental.example',
          city: 'Vilnius',
        },
      ],
    };
    await api('get', `/discovery/${jobId}`, 200, { as: owner });
    const imported = await api('post', `/discovery/${jobId}/import`, 200, {
      as: owner,
      body: { externalIds: ['node/1', 'node/404'] },
    });
    expect(imported.body.data.imported).toBe(1);
    job['getState'] = async () => 'active';
    await api('post', `/discovery/${jobId}/import`, 409, {
      as: owner,
      body: { externalIds: ['node/1'] },
    });
  });

  it('finds the place of a point, with the geocoding service as a test double', async () => {
    const answer = (body: unknown, ok = true) =>
      vi.stubGlobal('fetch', async () => ({ ok, status: ok ? 200 : 500, json: async () => body }));
    answer({ address: { city: 'Vilnius', country: 'Lithuania' } });
    await api('get', '/discovery/reverse-geocode?lat=54.68&lng=25.27', 200, { as: owner });
    await api('get', '/discovery/reverse-geocode?lat=999&lng=25.27', 400, { as: owner });
    answer({ error: 'Unable to geocode' });
    await api('get', '/discovery/reverse-geocode?lat=0&lng=0', 404, { as: owner });
    answer({}, false);
    await api('get', '/discovery/reverse-geocode?lat=54.68&lng=25.27', 502, { as: owner });
    vi.unstubAllGlobals();
  });
});

describe('tracking links of an email', () => {
  it('records an open, a click and a page event, and serves the tracker', async () => {
    const open = await api('get', '/track/open/demo-token-bistro.gif', 200);
    expect(open.headers['content-type']).toBe('image/gif');
    await api('get', '/track/click/demo-token-builders', 302);
    await api('post', '/track/mvp-event', 200, {
      body: { token: 'demo-token-realty', eventType: 'dwell_time', dwellTimeSeconds: 45 },
    });
    await api('post', '/track/mvp-event', 400, { body: { eventType: 'nope' } });
    await api('get', '/track/revamp-tracker.js', 200);
  });

  it('shows and confirms an unsubscribe', async () => {
    await api('get', '/track/unsubscribe/demo-token-clinic', 200);
    await api('get', '/track/unsubscribe/no-such-token', 404);
    await api('post', '/track/unsubscribe/demo-token-clinic', 200);
    await api('post', '/track/unsubscribe/no-such-token', 404);
    await api('get', '/track/unsubscribe/demo-token-clinic', 200);
  });
});

// ---- the public check of a business owner -----------------------------------------------------------------------------

const ownerCheck: {
  viewToken: string;
  confirmToken: string;
  withdrawToken: string;
  domain: string;
} = {
  viewToken: '',
  confirmToken: '',
  withdrawToken: '',
  domain: 'contract-owner.com',
};
const UNKNOWN_TOKEN = 'A'.repeat(43);

/** A completed audit with measurements, as the worker would leave it; the audit run itself is not under test here */
async function completeAudit(auditId: string, email?: string) {
  await Audit.updateOne(
    { _id: auditId },
    {
      $set: {
        status: 'COMPLETED',
        completedAt: new Date(),
        scores: { total: 41, accessibility: 40, standards: 35, performance: 30, design: 40 },
        webVitals: { lcp: 5200, cls: 0.2 },
        a11ySummary: {
          violationsCount: 12,
          contrastIssuesCount: 3,
          missingAltCount: 2,
          criticalViolations: [],
        },
        ...(email ? { extractedContacts: { email, socialLinks: [] } } : {}),
      },
    },
  ).exec();
}

async function lastPlatformEmail() {
  const mail = await PlatformEmail.findOne().sort({ createdAt: -1 }).lean().exec();
  return mail!.text as string;
}

describe('the public check of a business owner', () => {
  const check = {
    url: `https://${ownerCheck.domain}`,
    niche: 'dental',
    city: 'Vilnius',
    captchaToken: 'ok',
  };

  it('starts a check and reads it', async () => {
    const captcha = await api('get', '/public/captcha', 200);
    expect(captcha.body.data.siteKey).toBe('turnstile-site-contract');
    await api('post', '/public/checks', 400, { body: { ...check, url: 'http://localhost' } });
    await api('post', '/public/checks', 400, { body: { url: 'x' } });
    const created = await api('post', '/public/checks', 201, { body: check });
    ownerCheck.viewToken = created.body.data.viewToken;
    expect(created.body.data.status).toBe('AUDITING');

    await api('get', `/public/checks/${ownerCheck.viewToken}`, 200);
    await api('get', `/public/checks/${UNKNOWN_TOKEN}`, 404);
    await api('get', '/public/checks/short', 400);
  });

  it('refuses a confirmation while the audit runs, and an address that is not the business', async () => {
    await api('post', `/public/checks/${ownerCheck.viewToken}/confirmations`, 409, {
      body: { email: `owner@${ownerCheck.domain}` },
    });
    const request = await mongoose.connection
      .collection('ownerrequests')
      .findOne({ domain: ownerCheck.domain });
    await completeAudit(idOf(request!['auditId']), `contact@${ownerCheck.domain}`);
    const view = await api('get', `/public/checks/${ownerCheck.viewToken}`, 200);
    expect(view.body.data.status).toBe('AUDITED');
    await api('post', `/public/checks/${ownerCheck.viewToken}/confirmations`, 400, {
      body: { email: 'someone@gmail.com' },
    });
    await api('post', `/public/checks/${UNKNOWN_TOKEN}/confirmations`, 404, {
      body: { email: `owner@${ownerCheck.domain}` },
    });
  });

  it('confirms the address, queues the prototype and takes the consent', async () => {
    await api('post', `/public/checks/${ownerCheck.viewToken}/confirmations`, 201, {
      body: { email: `owner@${ownerCheck.domain}` },
    });
    const mail = await lastPlatformEmail();
    ownerCheck.confirmToken = /check\/confirm#([A-Za-z0-9_-]{43})/.exec(mail)![1]!;
    ownerCheck.withdrawToken = /check\/withdraw#([A-Za-z0-9_-]{43})/.exec(mail)![1]!;

    await api('post', '/public/confirm', 400, { body: { token: UNKNOWN_TOKEN } });
    await api('post', '/public/confirm', 400, { body: { token: 'short' } });
    await api('post', '/public/confirm', 200, { body: { token: ownerCheck.confirmToken } });
    const confirmed = await api('get', `/public/checks/${ownerCheck.viewToken}`, 200);
    expect(confirmed.body.data.status).toBe('CONFIRMED');
    expect(confirmed.body.data.consentOffer).toMatchObject({ textVersion: 'v3', language: 'en' });
    // REV-176: the offer in another language, and an unknown one
    const polish = await api('get', `/public/checks/${ownerCheck.viewToken}?lang=pl`, 200);
    expect(polish.body.data.consentOffer).toMatchObject({ textVersion: 'v3', language: 'pl' });
    await api('get', `/public/checks/${ownerCheck.viewToken}?lang=de`, 400);

    // The prototype: not retryable while it is queued, retryable once it failed
    await api('post', `/public/checks/${ownerCheck.viewToken}/preview/retry`, 409);
    await mongoose.connection
      .collection('ownerrequests')
      .updateOne(
        { domain: ownerCheck.domain },
        { $set: { 'preview.status': 'FAILED', 'preview.attempts': 1 } },
      );
    await api('post', `/public/checks/${ownerCheck.viewToken}/preview/retry`, 202);
    await api('post', `/public/checks/${UNKNOWN_TOKEN}/preview/retry`, 404);

    await api('post', `/public/checks/${ownerCheck.viewToken}/consent`, 409, {
      body: { accepted: true, textVersion: 'v2' },
    });
    await api('post', `/public/checks/${ownerCheck.viewToken}/consent`, 400, {
      body: { accepted: false, textVersion: 'v3' },
    });
    await api('post', `/public/checks/${ownerCheck.viewToken}/consent`, 400, {
      body: { accepted: true, textVersion: 'v3', language: 'de' },
    });
    const consent = await api('post', `/public/checks/${ownerCheck.viewToken}/consent`, 200, {
      body: { accepted: true, textVersion: 'v3', language: 'pl' },
    });
    expect(consent.body.data.status).toBe('CONSENTED');
    expect(consent.body.data.consent).toMatchObject({ textVersion: 'v3', language: 'pl' });
    await api('post', `/public/checks/${UNKNOWN_TOKEN}/consent`, 404, {
      body: { accepted: true, textVersion: 'v3' },
    });
  });

  it('looks up and uses the withdrawal link', async () => {
    const lookup = await api('post', '/public/withdrawals/lookup', 200, {
      body: { token: ownerCheck.withdrawToken },
    });
    expect(lookup.body.data.state).toBe('CONSENTED');
    await api('post', '/public/withdrawals/lookup', 400, { body: { token: 'short' } });
    await api('post', '/public/withdrawals', 200, { body: { token: ownerCheck.withdrawToken } });
    await api('post', '/public/withdrawals', 400, { body: { token: UNKNOWN_TOKEN } });
  });
});

// ---- the market: platform audits, lots, reservations, purchases ---------------------------------------------------------

const lots: { ids: string[]; businesses: string[] } = { ids: [], businesses: [] };
const past = () => new Date(Date.now() - 60_000).toISOString();

describe('platform admin: audits, lots, scans and reports', () => {
  it('keeps the admin routes to platform admins', async () => {
    await api('get', '/admin/lots', 403, { as: owner });
    await api('get', '/admin/lots', 401);
  });

  it('audits businesses and makes lots of them', async () => {
    for (let n = 1; n <= 5; n++) {
      const audited = await api('post', '/admin/platform-audits', 201, {
        as: admin,
        body: {
          url: `https://market-business-${n}.com`,
          businessName: `Market Business ${n}`,
          niche: 'dental',
          city: 'Vilnius',
        },
      });
      const { auditId, businessId } = audited.body.data;
      await api('get', `/admin/platform-audits/${auditId}`, 200, { as: admin });
      await completeAudit(auditId);
      const lot = await api('post', '/admin/lots', 201, { as: admin, body: { businessId } });
      lots.ids.push(lot.body.data._id);
      lots.businesses.push(businessId);
      if (n === 1) await api('post', '/admin/lots', 409, { as: admin, body: { businessId } });
    }
    await api('post', '/admin/platform-audits', 400, { as: admin, body: { url: 'x' } });
    await api('post', '/admin/platform-audits', 200, {
      as: admin,
      body: {
        url: 'https://market-business-1.com',
        businessName: 'Market Business 1',
        niche: 'dental',
        city: 'Vilnius',
      },
    });
    await api('get', `/admin/platform-audits/${GHOST_ID}`, 404, { as: admin });
    await api('post', '/admin/lots', 409, { as: admin, body: { businessId: GHOST_ID } });
    await api('post', '/admin/lots', 400, { as: admin, body: { businessId: 'x' } });
  });

  it('opens and withdraws lots and lists them', async () => {
    // A lot opens at a published slot in the future; the listing shows it once the slot has come, which the test brings
    // about by moving the slot into the past
    const slot = (await api('get', '/lots/releases', 200, { as: studioB })).body.data.next[0];
    for (const id of lots.ids.slice(0, 4))
      await api('post', `/admin/lots/${id}/open`, 200, { as: admin, body: { releaseAt: slot } });
    await Lot.updateMany(
      { _id: { $in: lots.ids } },
      { $set: { releaseAt: new Date(past()) } },
    ).exec();
    await api('post', `/admin/lots/${lots.ids[0]}/open`, 409, { as: admin, body: {} });
    await api('post', `/admin/lots/${GHOST_ID}/open`, 404, { as: admin, body: {} });
    await api('post', `/admin/lots/${lots.ids[0]}/open`, 400, {
      as: admin,
      body: { releaseAt: 'soon' },
    });
    const withdrawn = await api('post', `/admin/lots/${lots.ids[4]}/withdraw`, 200, { as: admin });
    expect(withdrawn.body.data.status).toBe('WITHDRAWN');
    await api('post', `/admin/lots/${lots.ids[4]}/withdraw`, 409, { as: admin });
    await api('post', `/admin/lots/${GHOST_ID}/withdraw`, 404, { as: admin });
    const list = await api('get', '/admin/lots?status=OPEN', 200, { as: admin });
    expect(list.body.data.length).toBeGreaterThanOrEqual(4);
    await api('get', '/admin/lots?status=NOPE', 400, { as: admin });
  });

  it('reads demand, scans, the platform outbox and failed refunds, and runs a simulation', async () => {
    await api('get', '/admin/demand', 200, { as: admin });
    await api('get', '/admin/demand?minStudios=0', 400, { as: admin });
    await api('post', '/admin/scans', 201, { as: admin, body: { niche: 'dental', city: 'Riga' } });
    await api('post', '/admin/scans', 409, { as: admin, body: { niche: 'dental', city: 'Riga' } });
    await api('post', '/admin/scans', 400, { as: admin, body: { niche: 'nope' } });
    await api('get', '/admin/scans', 200, { as: admin });
    await api('get', '/admin/scans?page=0', 400, { as: admin });
    await api('get', '/admin/platform-emails', 200, { as: admin });
    await api('get', '/admin/platform-emails?limit=0', 400, { as: admin });
    await api('get', '/admin/refunds/failed', 200, { as: admin });
    await api('post', '/admin/simulations', 200, {
      as: admin,
      body: { lots: 50, studios: 2, releases: 5 },
    });
    await api('post', '/admin/simulations', 400, { as: admin, body: { lots: 1 } });
  });
});

describe('platform admin: data-subject requests (REV-295)', () => {
  it('looks up and exports on the demo data, and erases a throw-away account', async () => {
    await api('post', '/admin/privacy/lookup', 403, {
      as: owner,
      body: { domain: 'smile.example' },
    });
    await api('post', '/admin/privacy/lookup', 401, { body: { domain: 'smile.example' } });
    const demo = await api('post', '/admin/privacy/lookup', 200, {
      as: admin,
      body: { email: 'contract-admin@platform.test' },
    });
    expect(demo.body.data.matches.map((m: { collection: string }) => m.collection)).toContain(
      'users',
    );
    await api('post', '/admin/privacy/lookup', 200, {
      as: admin,
      body: { domain: 'WWW.example.com' },
    });
    await api('post', '/admin/privacy/lookup', 400, { as: admin, body: {} });
    const exported = await api('post', '/admin/privacy/export', 200, {
      as: admin,
      body: { email: 'contract-admin@platform.test' },
    });
    expect(exported.headers['content-disposition']).toMatch(
      /^attachment; filename="privacy-export-/,
    );
    await api('post', '/admin/privacy/export', 400, { as: admin, body: { email: 'nope' } });

    const throwaway = await register('erase-me@throwaway.test');
    await api('post', '/admin/privacy/erase', 400, {
      as: admin,
      body: { email: 'erase-me@throwaway.test', confirm: 'someone-else@throwaway.test' },
    });
    await api('post', '/admin/privacy/erase', 409, {
      as: admin,
      body: { email: 'contract-admin@platform.test', confirm: 'contract-admin@platform.test' },
    });
    const erased = await api('post', '/admin/privacy/erase', 200, {
      as: admin,
      body: { email: 'erase-me@throwaway.test', confirm: 'erase-me@throwaway.test' },
    });
    expect(erased.body.data.counts).toContainEqual(
      expect.objectContaining({ collection: 'users', anonymised: 1 }),
    );
    await api('get', '/leads', 401, { as: throwaway });
  });
});

describe('studios: interests, the lot listing and buying a lot', () => {
  it('records the interests of a studio', async () => {
    await api('get', '/interests', 200, { as: studioB });
    const created = await api('post', '/interests', 201, {
      as: studioB,
      body: { niche: 'dental', city: 'Kaunas' },
    });
    await api('post', '/interests', 409, {
      as: studioB,
      body: { niche: 'dental', city: 'Kaunas' },
    });
    await api('post', '/interests', 400, { as: studioB, body: { niche: 'nope' } });
    await api('delete', `/interests/${created.body.data.id}`, 200, { as: studioB });
    await api('delete', `/interests/${GHOST_ID}`, 404, { as: studioB });
    await api('get', '/interests', 401);
  });

  it('lists masked lots and the release schedule', async () => {
    const listed = await api('get', '/lots?niche=dental&city=Vilnius', 200, { as: studioB });
    expect(listed.body.data.items.length).toBeGreaterThanOrEqual(3);
    await api('get', '/lots?band=Z', 400, { as: studioB });
    await api('get', '/lots', 401);
    await api('get', '/lots/releases', 200, { as: studioB });
  });

  it('reserves a lot, reads and cancels the reservation, then pays another one', async () => {
    let n = 0;
    doubles.gateway = {
      createPaymentIntent: async () => ({
        id: `pi_contract_${++n}`,
        clientSecret: `pi_contract_${n}_secret`,
      }),
      retrieveClientSecret: async (id: string) => `${id}_secret`,
      cancelPaymentIntent: async () => 'canceled',
      refund: async () => ({ id: 're_contract', status: 'succeeded' }),
      listRefunds: async () => [],
      constructEvent: (raw: Buffer, signature: string) =>
        Stripe.webhooks.constructEvent(raw, signature, WEBHOOK_SECRET),
    };
    const first = await api('post', `/lots/${lots.ids[0]}/reserve`, 201, { as: studioB });
    const reservationId = first.body.data.reservationId ?? first.body.data.reservation?.id;
    await api('post', `/lots/${lots.ids[0]}/reserve`, 409, { as: joiner });
    await api('post', `/lots/${GHOST_ID}/reserve`, 409, { as: studioB });
    await api('post', '/lots/not-an-id/reserve', 400, { as: studioB });
    await api('get', `/reservations/${reservationId}`, 200, { as: studioB });
    await api('get', `/reservations/${GHOST_ID}`, 404, { as: studioB });
    await api('get', '/reservations/not-an-id', 400, { as: studioB });
    await api('post', `/reservations/${reservationId}/cancel`, 200, { as: studioB });
    await api('post', `/reservations/${reservationId}/cancel`, 409, { as: studioB });
    await api('post', `/reservations/${GHOST_ID}/cancel`, 404, { as: studioB });

    const second = await api('post', `/lots/${lots.ids[1]}/reserve`, 201, { as: studioB });
    const paid = second.body.data;
    const reservation = await mongoose.connection
      .collection('lotreservations')
      .findOne({ _id: new Types.ObjectId(paid.reservationId ?? paid.reservation?.id) });
    const payload = JSON.stringify({
      id: 'evt_contract_1',
      object: 'event',
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: reservation!['paymentIntentId'],
          object: 'payment_intent',
          amount: reservation!['amountCents'],
          currency: String(reservation!['currency']).toLowerCase(),
          metadata: { reservationId: idOf(reservation!['_id']) },
        },
      },
    });
    const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
    await api('post', '/payments/webhook', 200, {
      headers: { 'stripe-signature': signature },
      raw: { type: 'application/json', data: payload },
    });
    await api('post', '/payments/webhook', 400, {
      headers: { 'stripe-signature': 't=1,v1=bad' },
      raw: { type: 'application/json', data: payload },
    });

    // Without a payment provider the buy endpoint and the webhook say so
    doubles.gateway = null;
    await api('post', `/lots/${lots.ids[2]}/reserve`, 503, { as: studioB });
    await api('post', '/payments/webhook', 503, {
      headers: { 'stripe-signature': signature },
      raw: { type: 'application/json', data: payload },
    });
  });
});

// ---- what must have been called ---------------------------------------------------------------------------------------

describe('the coverage of the contract', () => {
  const operations = OPERATIONS.map((operation) => opKey(operation));

  it('calls every operation of the registry', () => {
    const missing = operations.filter((operation) => !seen.has(operation));
    expect(missing, `operations no call reached: ${missing.join(', ')}`).toEqual([]);
  });

  it('reaches a 2xx on every operation that is not in NO_SUCCESS_CASE', () => {
    const none = operations.filter(
      (operation) =>
        ![...(seen.get(operation) ?? [])].some((status) => status >= 200 && status < 400) &&
        !(operation in NO_SUCCESS_CASE),
    );
    expect(none, `no success case, and no reason in NO_SUCCESS_CASE: ${none.join(', ')}`).toEqual(
      [],
    );
  });

  it('keeps NO_SUCCESS_CASE honest: a listed operation exists and was never answered with a 2xx', () => {
    for (const operation of Object.keys(NO_SUCCESS_CASE)) {
      expect(operations, `${operation} is not an operation`).toContain(operation);
      expect(
        [...(seen.get(operation) ?? [])].some((status) => status >= 200 && status < 400),
        `${operation} has a success case now: remove it from NO_SUCCESS_CASE`,
      ).toBe(false);
      expect(NO_SUCCESS_CASE[operation]!.length).toBeGreaterThan(10);
    }
  });

  it('checked at least one 401, 400, 404 and 409', () => {
    const statuses = new Set([...seen.values()].flatMap((set) => [...set]));
    for (const status of [401, 400, 404, 409]) expect(statuses.has(status)).toBe(true);
  });
});
