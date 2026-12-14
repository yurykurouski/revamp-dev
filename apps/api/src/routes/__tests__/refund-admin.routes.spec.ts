import type { Server } from 'node:http';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LedgerEntry, LotReservation, Membership, createOrganizationWithOwner } from '@revamp/db';

// REV-241: `GET /admin/refunds/failed` lists the full refunds whose three retries are spent. The queries are tested against
// a real MongoDB in packages/db; here the route's auth, shape and the absence of card data are checked.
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
const HOUR = 3_600_000;
let mongo: MongoMemoryReplSet;
let server: Server;
let n = 0;

interface Who {
  token: string;
  organizationId: string;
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
    token: signSessionToken({ userId: String(user._id), organizationId, role: 'owner' }),
  };
}
const list = (token?: string) => {
  const req = request(server).get(`${PREFIX}/admin/refunds/failed`);
  return token ? req.set('Authorization', `Bearer ${token}`) : req;
};

/** A REFUNDING reservation with a failed first refund and `retries` spent retries, the last failure `ageMs` old */
async function refundingWith(retries: number, ageMs: number, reason = 'charge_disputed') {
  const reservation = await LotReservation.create({
    tenantId: new Types.ObjectId(studio.organizationId),
    lotId: new Types.ObjectId(),
    businessId: new Types.ObjectId(),
    auditId: new Types.ObjectId(),
    userId: new Types.ObjectId(),
    amountCents: 14900,
    currency: 'EUR',
    status: 'REFUNDING',
    refundReason: 'invalid_business',
    paymentIntentId: `pi_${new Types.ObjectId().toHexString()}`,
    expiresAt: new Date(Date.now() - 50 * HOUR),
  });
  const base = {
    tenantId: reservation.tenantId,
    reservationId: reservation._id,
    lotId: reservation.lotId,
    amountCents: 14900,
    currency: 'EUR',
    paymentIntentId: reservation.paymentIntentId,
  };
  const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * HOUR);
  const make = (type: string, createdAt: Date, extra: object = {}) =>
    LedgerEntry.create({ ...base, type, createdAt, ...extra });
  await make('REFUND_CREATED', at(40));
  await make('REFUND_FAILED', at(39), { stripeEventId: `evt_${reservation._id}` });
  for (let attempt = 1; attempt <= retries; attempt++) {
    const last = attempt === retries;
    await make('REFUND_FAILED', last ? new Date(Date.now() - ageMs) : at(40 - attempt * 5), {
      attempt,
      reason: last ? reason : 'card_declined',
    });
  }
  return reservation;
}

beforeAll(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(mongo.getUri('revamp-refund-admin-test'));
  server = await listenOnLoopback(createApp());
}, 120_000);

afterAll(async () => {
  await closeServer(server);
  await mongoose.disconnect();
  await mongo.stop();
}, 60_000);

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  await Promise.all([Membership.init(), LedgerEntry.init(), LotReservation.init()]);
  studio = await account(`studio-${++n}@studio.test`);
  admin = await account('admin@platform.test');
});

describe('GET /admin/refunds/failed (REV-241)', () => {
  it('answers 401 without a token and 403 FORBIDDEN for a studio that is not a platform admin', async () => {
    expect((await list()).status).toBe(401);
    const res = await list(studio.token);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('answers an empty list when no refund is exhausted', async () => {
    const res = await list(admin.token);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: [] });
  });

  it('lists a refund whose three retries failed, with the ids, amount, attempts, reason and no card data', async () => {
    const exhausted = await refundingWith(3, 2 * HOUR);
    await refundingWith(2, 2 * HOUR); // one retry left: not listed yet
    const res = await list(admin.token);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toEqual({
      reservationId: String(exhausted._id),
      tenantId: studio.organizationId,
      lotId: String(exhausted.lotId),
      amountCents: 14900,
      currency: 'EUR',
      attempts: 3,
      reason: 'charge_disputed',
      lastFailedAt: expect.any(String),
      paymentIntentId: exhausted.paymentIntentId,
    });
    expect(JSON.stringify(res.body)).not.toMatch(/card|client_secret|clientSecret|sk_/i);
  });

  it('sorts the newest failure first and drops a reservation that has been refunded since', async () => {
    const older = await refundingWith(3, 10 * HOUR);
    const newer = await refundingWith(3, 1 * HOUR);
    const done = await refundingWith(3, 5 * HOUR);
    await LotReservation.updateOne({ _id: done._id }, { status: 'REFUNDED' });
    const res = await list(admin.token);
    expect(res.body.data.map((r: { reservationId: string }) => r.reservationId)).toEqual([
      String(newer._id),
      String(older._id),
    ]);
  });
});
