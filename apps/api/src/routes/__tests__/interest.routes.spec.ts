import type { Server } from 'node:http';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Interest, Membership, createOrganizationWithOwner } from '@revamp/db';
import { MAX_INTERESTS_PER_STUDIO } from '@revamp/shared-types';

// The admin list is read from the environment once, so it is set before the app loads
vi.hoisted(() => {
  process.env['PLATFORM_ADMIN_EMAILS'] = 'admin@platform.test';
});

import { createApp } from '../../app.js';
import { env } from '../../config/env.js';
import { signSessionToken } from '../../services/token.js';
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
vi.mock('../../queues/discovery.queue.js', () => ({
  addDiscoveryJob: vi.fn(),
  getDiscoveryJob: vi.fn(),
  discoveryQueue: {},
}));
vi.mock('../../queues/connection.js', () => ({
  redisConnection: { status: 'ready', get: vi.fn(), disconnect: vi.fn() },
}));

const PREFIX = env.API_PREFIX;
let mongo: MongoMemoryReplSet;
let server: Server;
let n = 0;

interface Who {
  token: string;
  userId: string;
  organizationId: string;
}
let A: Who;
let B: Who;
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

beforeAll(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(mongo.getUri('revamp-interest-routes-test'));
  server = await listenOnLoopback(createApp());
}, 120_000);

afterAll(async () => {
  await closeServer(server);
  await mongoose.disconnect();
  await mongo.stop();
}, 60_000);

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  await Promise.all([Interest.init(), Membership.init()]);
  A = await account(`a-${++n}@studio.test`);
  B = await account(`b-${++n}@studio.test`);
  admin = await account('admin@platform.test');
});

describe('POST /interests', () => {
  it('creates an interest and answers the API view only', async () => {
    const res = await as(A).post('/interests').send({ niche: 'dental', city: ' Vilnius ' });
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(Object.keys(res.body.data).sort()).toEqual(['city', 'createdAt', 'id', 'niche']);
    expect(res.body.data).toMatchObject({ niche: 'dental', city: 'Vilnius' });
    const stored = await Interest.findById(res.body.data.id).lean();
    expect(String(stored?.tenantId)).toBe(A.organizationId);
    expect(String(stored?.createdBy)).toBe(A.userId);
    expect(stored?.cityKey).toBe('vilnius');
  });

  it.each([
    ['an unknown niche', { niche: 'plumber', city: 'Vilnius' }],
    ['an empty city', { niche: 'dental', city: '  ' }],
    ['a 101-character city', { niche: 'dental', city: 'x'.repeat(101) }],
    ['an extra key', { niche: 'dental', city: 'Vilnius', tenantId: 'x' }],
    ['no body', {}],
  ])('answers 400 for %s', async (_name, body) => {
    const res = await as(A).post('/interests').send(body);
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(await Interest.countDocuments()).toBe(0);
  });

  it("refuses a duplicate with 409 and the studio's own id, whatever the case and spaces of the city", async () => {
    const first = await as(A).post('/interests').send({ niche: 'dental', city: 'Vilnius' });
    const second = await as(A).post('/interests').send({ niche: 'dental', city: ' VILNIUS ' });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('INTEREST_ALREADY_EXISTS');
    expect(second.body.error.details).toEqual({ interestId: first.body.data.id });
    expect(await Interest.countDocuments()).toBe(1);
  });

  it('allows the same niche and city for another studio, and another niche or city for the same one', async () => {
    expect((await as(A).post('/interests').send({ niche: 'dental', city: 'Vilnius' })).status).toBe(
      201,
    );
    expect((await as(B).post('/interests').send({ niche: 'dental', city: 'Vilnius' })).status).toBe(
      201,
    );
    expect((await as(A).post('/interests').send({ niche: 'auto', city: 'Vilnius' })).status).toBe(
      201,
    );
    expect((await as(A).post('/interests').send({ niche: 'dental', city: 'Kaunas' })).status).toBe(
      201,
    );
  });

  it('two concurrent posts of one interest give one 201 and one 409 naming the first one', async () => {
    const [x, y] = await Promise.all([
      as(A).post('/interests').send({ niche: 'dental', city: 'Vilnius' }),
      as(A).post('/interests').send({ niche: 'dental', city: 'vilnius ' }),
    ]);
    const created = [x, y].filter((r) => r.status === 201);
    const refused = [x, y].filter((r) => r.status === 409);
    expect(created).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(refused[0]!.body.error.code).toBe('INTEREST_ALREADY_EXISTS');
    expect(refused[0]!.body.error.details.interestId).toBe(created[0]!.body.data.id);
    expect(await Interest.countDocuments()).toBe(1);
  });

  it('refuses the 51st interest of a studio with 409 INTEREST_LIMIT_REACHED, and counts only its own', async () => {
    await Interest.insertMany(
      Array.from({ length: MAX_INTERESTS_PER_STUDIO }, (_, i) => ({
        tenantId: new Types.ObjectId(A.organizationId),
        niche: 'dental',
        city: `City ${i}`,
        cityKey: `city ${i}`,
        createdBy: new Types.ObjectId(A.userId),
      })),
    );
    const res = await as(A).post('/interests').send({ niche: 'auto', city: 'Over' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INTEREST_LIMIT_REACHED');
    expect(await Interest.countDocuments({ tenantId: A.organizationId })).toBe(
      MAX_INTERESTS_PER_STUDIO,
    );
    expect((await as(B).post('/interests').send({ niche: 'auto', city: 'Over' })).status).toBe(201);
  });
});

describe('GET /interests', () => {
  it("lists only the studio's own interests, newest first, with the API keys", async () => {
    const one = await as(A).post('/interests').send({ niche: 'dental', city: 'Vilnius' });
    const two = await as(A).post('/interests').send({ niche: 'auto', city: 'Kaunas' });
    await as(B).post('/interests').send({ niche: 'beauty', city: 'Riga' });
    const res = await as(A).get('/interests');
    expect(res.status).toBe(200);
    expect(res.body.data.map((i: { id: string }) => i.id)).toEqual([
      two.body.data.id,
      one.body.data.id,
    ]);
    for (const row of res.body.data)
      expect(Object.keys(row).sort()).toEqual(['city', 'createdAt', 'id', 'niche']);
    expect((await as(B).get('/interests')).body.data).toHaveLength(1);
  });

  it('answers 401 without a token', async () => {
    expect((await request(server).get(`${PREFIX}/interests`)).status).toBe(401);
  });
});

describe('DELETE /interests/:id', () => {
  it('deletes, then answers 404 INTEREST_NOT_FOUND on a repeat', async () => {
    const made = await as(A).post('/interests').send({ niche: 'dental', city: 'Vilnius' });
    const first = await as(A).delete(`/interests/${made.body.data.id}`);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ success: true });
    const again = await as(A).delete(`/interests/${made.body.data.id}`);
    expect(again.status).toBe(404);
    expect(again.body.error.code).toBe('INTEREST_NOT_FOUND');
  });

  it("answers another studio's id like a missing one and leaves it in place", async () => {
    const made = await as(A).post('/interests').send({ niche: 'dental', city: 'Vilnius' });
    const other = await as(B).delete(`/interests/${made.body.data.id}`);
    const absent = await as(B).delete(`/interests/${new Types.ObjectId()}`);
    expect(other.status).toBe(404);
    expect(other.body).toEqual(absent.body);
    expect(await Interest.countDocuments({ _id: made.body.data.id })).toBe(1);
  });

  it('answers 400 for an id that is not an ObjectId', async () => {
    expect((await as(A).delete('/interests/nope')).status).toBe(400);
  });
});

describe('roles', () => {
  it('lets a viewer read and refuses it POST and DELETE with 403', async () => {
    const made = await as(A).post('/interests').send({ niche: 'dental', city: 'Vilnius' });
    await Membership.updateOne(
      { userId: A.userId, organizationId: A.organizationId },
      { role: 'viewer' },
    );
    expect((await as(A).get('/interests')).status).toBe(200);
    expect((await as(A).post('/interests').send({ niche: 'auto', city: 'Kaunas' })).status).toBe(
      403,
    );
    expect((await as(A).delete(`/interests/${made.body.data.id}`)).status).toBe(403);
    expect(await Interest.countDocuments()).toBe(1);
  });
});

describe('GET /admin/demand', () => {
  const seed = async () => {
    await as(A).post('/interests').send({ niche: 'dental', city: 'Vilnius' });
    await as(A).post('/interests').send({ niche: 'auto', city: 'Kaunas' });
    await as(B).post('/interests').send({ niche: 'dental', city: 'VILNIUS' });
  };

  it('counts distinct studios per niche and city, most demanded first', async () => {
    await seed();
    const res = await as(admin).get('/admin/demand');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([
      { niche: 'dental', city: 'Vilnius', studios: 2 },
      { niche: 'auto', city: 'Kaunas', studios: 1 },
    ]);
  });

  it('uses the oldest spelling as the city', async () => {
    await as(B).post('/interests').send({ niche: 'beauty', city: 'RIGA' });
    await as(A).post('/interests').send({ niche: 'beauty', city: 'riga' });
    expect((await as(admin).get('/admin/demand')).body.data).toEqual([
      { niche: 'beauty', city: 'RIGA', studios: 2 },
    ]);
  });

  it('counts a studio once however many interests it has in a city', async () => {
    // Same studio, same niche and city key can only exist once; the count is by studio, so a second niche stays a second row
    await as(A).post('/interests').send({ niche: 'dental', city: 'Vilnius' });
    await as(A).post('/interests').send({ niche: 'dental', city: 'vilnius' });
    expect((await as(admin).get('/admin/demand')).body.data).toEqual([
      { niche: 'dental', city: 'Vilnius', studios: 1 },
    ]);
  });

  it('filters by niche and minStudios', async () => {
    await seed();
    expect((await as(admin).get('/admin/demand?niche=auto')).body.data).toEqual([
      { niche: 'auto', city: 'Kaunas', studios: 1 },
    ]);
    expect((await as(admin).get('/admin/demand?minStudios=2')).body.data).toEqual([
      { niche: 'dental', city: 'Vilnius', studios: 2 },
    ]);
    expect((await as(admin).get('/admin/demand?minStudios=3')).body.data).toEqual([]);
    expect((await as(admin).get('/admin/demand?minStudios=&niche=')).body.data).toHaveLength(2);
  });

  it('answers 400 for a bad query', async () => {
    expect((await as(admin).get('/admin/demand?minStudios=0')).status).toBe(400);
    expect((await as(admin).get('/admin/demand?niche=plumber')).status).toBe(400);
  });

  it('never names a studio, a user or an interest', async () => {
    await seed();
    const ids = [
      ...(await Interest.find().lean()).flatMap((i) => [
        String(i._id),
        String(i.tenantId),
        String(i.createdBy),
      ]),
      A.organizationId,
      B.organizationId,
      A.userId,
      B.userId,
    ];
    const text = JSON.stringify((await as(admin).get('/admin/demand')).body);
    for (const id of ids) expect(text).not.toContain(id);
    for (const row of (await as(admin).get('/admin/demand')).body.data)
      expect(Object.keys(row).sort()).toEqual(['city', 'niche', 'studios']);
  });

  it('answers 403 to a studio that is not a platform admin and 401 without a token', async () => {
    const res = await as(A).get('/admin/demand');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    expect((await request(server).get(`${PREFIX}/admin/demand`)).status).toBe(401);
  });
});
