import type { Server } from 'node:http';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import Stripe from 'stripe';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Audit,
  Business,
  ContactRight,
  Lead,
  LedgerEntry,
  Lot,
  LotReservation,
  Membership,
  OwnerRequest,
  RightRefund,
  completeLotPurchase,
  createOrganizationWithOwner,
  markReservationInvalid,
  recordOwnerConsent,
  type DeriveFromAudit,
} from '@revamp/db';
import { leadFieldsFromAudit } from '@revamp/validation';

// The Stripe settings are read from the environment once, so they are set before the app loads (test keys, no network)
const WHSEC = 'whsec_test_secret_for_the_purchase_specs';
vi.hoisted(() => {
  process.env['STRIPE_SECRET_KEY'] = 'sk_test_dummy';
  process.env['STRIPE_PUBLISHABLE_KEY'] = 'pk_test_dummy';
  process.env['STRIPE_WEBHOOK_SECRET'] = 'whsec_test_secret_for_the_purchase_specs';
  process.env['LOT_RESERVATION_MINUTES'] = '10';
  process.env['MAX_PURCHASED_RIGHTS_PER_STUDIO'] = '2';
});

import { createApp } from '../../app.js';
import { reserveLotForStudio } from '../../services/payments/purchase.service.js';
import { scopeFor } from '../../data/tenant-scope.js';
import { env, inboundPlacement } from '../../config/env.js';
import { signSessionToken } from '../../services/token.js';
import { addAiGenerationJob } from '../../queues/ai.queue.js';
import {
  addLotReservationExpiryJob,
  addPurchaseVerificationJob,
} from '../../queues/lot-reservation.queue.js';
import { closeServer, listenOnLoopback } from './loopback-server.js';

vi.mock('../../queues/audit.queue.js', () => ({
  addAuditJob: vi.fn(),
  addPlatformAuditJob: vi.fn(),
  auditQueue: {},
}));
vi.mock('../../queues/ai.queue.js', () => ({
  addAiGenerationJob: vi.fn().mockResolvedValue({ id: 'ai-job' }),
  aiGenerationQueue: {},
}));
vi.mock('../../queues/lot-reservation.queue.js', () => ({
  addLotReservationExpiryJob: vi.fn().mockResolvedValue({ id: 'job' }),
  addPurchaseVerificationJob: vi.fn().mockResolvedValue({ id: 'verify-job' }),
  lotReservationQueue: {},
}));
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

// The Stripe test double: the gateway the API gets. Signature verification stays real (`Stripe.webhooks.constructEvent`)
const stripe = vi.hoisted(() => ({
  gateway: null as null | Record<string, ReturnType<typeof vi.fn>>,
}));
vi.mock('../../services/payments/stripe-gateway.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/payments/stripe-gateway.js')>()),
  getPaymentGateway: () => stripe.gateway,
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
});

function makeGateway() {
  let pi = 0;
  return {
    createPaymentIntent: vi.fn(async (_input: unknown, _key: string) => ({
      id: `pi_${++pi}_${n}`,
      clientSecret: `pi_${pi}_${n}_secret_abc`,
    })),
    retrieveClientSecret: vi.fn(async (id: string) => `${id}_secret_fresh`),
    cancelPaymentIntent: vi.fn(async (_id: string) => 'canceled' as const),
    refund: vi.fn(async (_id: string, _key: string) => ({ id: 're_test_1', status: 'succeeded' })),
    listRefunds: vi.fn(async (_id: string) => [] as { id: string; status: string }[]),
    constructEvent: vi.fn((raw: Buffer, signature: string) =>
      Stripe.webhooks.constructEvent(raw, signature, WHSEC),
    ),
  };
}

/** An OPEN, released lot of a new business with a completed audit */
async function openLot(over: Record<string, unknown> = {}) {
  const business = await Business.create({
    domain: `secret-${++n}.example`,
    originalUrl: `https://secret-${n}.example`,
    businessName: `Secret Clinic ${n}`,
    niche: 'dental',
    city: 'Vilnius',
  });
  const audit = await Audit.create({
    businessId: business._id,
    status: 'COMPLETED',
    scores: { total: 61 },
  });
  const lot = await Lot.create({
    businessId: business._id,
    auditId: audit._id,
    niche: 'dental',
    city: 'Vilnius',
    priceCents: 1500,
    currency: 'EUR',
    band: 'B',
    need: 0.6,
    priceSignals: [],
    status: 'OPEN',
    live: true,
    releaseAt: new Date(Date.now() - 60_000),
    ...over,
  });
  return { business, audit, lot };
}

const sign = (payload: string) =>
  Stripe.webhooks.generateTestHeaderString({ payload, secret: WHSEC });
let evtSeq = 0;
function eventBody(
  type: string,
  pi: string,
  reservationId: string,
  over: Record<string, unknown> = {},
  eventId = `evt_${++evtSeq}`,
) {
  return JSON.stringify({
    id: eventId,
    object: 'event',
    type,
    data: {
      object: {
        id: pi,
        object: 'payment_intent',
        amount: 1500,
        currency: 'eur',
        metadata: { reservationId },
        ...over,
      },
    },
  });
}
const webhook = (payload: string, signature: string | null = sign(payload)) => {
  const req = request(server)
    .post(`${PREFIX}/payments/webhook`)
    .set('Content-Type', 'application/json');
  if (signature) req.set('Stripe-Signature', signature);
  return req.send(payload);
};

/** What the worker does after a valid site check (REV-235): the grant from PAID */
const grantFromWorker = (reservationId: string) =>
  completeLotPurchase({
    reservationId,
    durations: { rightDays: 14, cooldownDays: 30 },
    deriveFromAudit: leadFieldsFromAudit as DeriveFromAudit,
    inbound: inboundPlacement,
  });

async function reserve(who: Who, lotId: unknown) {
  return as(who)
    .post(`/lots/${String(lotId)}/reserve`)
    .send({});
}

beforeAll(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(mongo.getUri('revamp-purchase-routes-test'));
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
    Business.init(),
    Lot.init(),
    Membership.init(),
    LotReservation.init(),
    LedgerEntry.init(),
    ContactRight.init(),
    Lead.init(),
    RightRefund.init(),
  ]);
  stripe.gateway = makeGateway();
  vi.mocked(addAiGenerationJob).mockClear();
  vi.mocked(addLotReservationExpiryJob).mockClear();
  vi.mocked(addPurchaseVerificationJob).mockClear();
  A = await account(`a-${++n}@studio.test`);
  B = await account(`b-${++n}@studio.test`);
});

describe('POST /lots/:id/reserve (REV-234)', () => {
  it('answers 503 PAYMENTS_NOT_CONFIGURED without a Stripe key and writes nothing', async () => {
    stripe.gateway = null;
    const { lot } = await openLot();
    const res = await reserve(A, lot._id);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('PAYMENTS_NOT_CONFIGURED');
    expect(await LotReservation.countDocuments({})).toBe(0);
    expect((await Lot.findById(lot._id).lean())?.status).toBe('OPEN');
  });

  it('reserves, creates the PaymentIntent with the reservation id as key and returns the client secret once', async () => {
    const { lot } = await openLot();
    const res = await reserve(A, lot._id);
    expect(res.status).toBe(201);
    const data = res.body.data;
    expect(data).toMatchObject({
      amountCents: 1500,
      currency: 'EUR',
      publishableKey: 'pk_test_dummy',
    });
    expect(data.clientSecret).toMatch(/_secret_/);
    expect(new Date(data.expiresAt).getTime()).toBeGreaterThan(Date.now() + 9 * 60_000);
    const reservation = await LotReservation.findById(data.reservationId).lean();
    expect(reservation).toMatchObject({
      status: 'PENDING',
      tenantId: new Types.ObjectId(A.organizationId),
    });
    expect(reservation?.paymentIntentId).toBeTruthy();
    expect(JSON.stringify(reservation)).not.toContain('_secret_');
    const gw = stripe.gateway!;
    expect(gw['createPaymentIntent']).toHaveBeenCalledTimes(1);
    expect(gw['createPaymentIntent']!.mock.calls[0]![1]).toBe(`reserve-${data.reservationId}`);
    expect(gw['createPaymentIntent']!.mock.calls[0]![0]).toMatchObject({
      amountCents: 1500,
      currency: 'EUR',
      reservationId: data.reservationId,
      lotId: String(lot._id),
      tenantId: A.organizationId,
    });
    expect(
      await LedgerEntry.countDocuments({
        reservationId: data.reservationId,
        type: 'PAYMENT_CREATED',
      }),
    ).toBe(1);
    expect(addLotReservationExpiryJob).toHaveBeenCalledTimes(1);
    const [payload, delay] = vi.mocked(addLotReservationExpiryJob).mock.calls[0]!;
    expect(payload).toEqual({ reservationId: data.reservationId, tenantId: A.organizationId });
    expect(delay).toBeGreaterThan(9 * 60_000);
    expect(delay).toBeLessThanOrEqual(10 * 60_000);
  });

  it('lets only one of two studios reserve one lot: one 201, one 409 LOT_NOT_AVAILABLE, one PaymentIntent', async () => {
    const { lot } = await openLot();
    const [a, b] = await Promise.all([reserve(A, lot._id), reserve(B, lot._id)]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect([a, b].find((r) => r.status === 409)!.body.error.code).toBe('LOT_NOT_AVAILABLE');
    expect(stripe.gateway!['createPaymentIntent']).toHaveBeenCalledTimes(1);
    expect(await LotReservation.countDocuments({})).toBe(1);
  });

  it('answers 409 LOT_NOT_AVAILABLE for a missing, unreleased or sold lot', async () => {
    const future = await openLot({ releaseAt: new Date(Date.now() + 3_600_000) });
    const sold = await openLot({ status: 'SOLD' });
    for (const id of [new Types.ObjectId(), future.lot._id, sold.lot._id]) {
      const res = await reserve(A, id);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('LOT_NOT_AVAILABLE');
    }
  });

  it('answers 400 for a malformed lot id', async () => {
    expect((await reserve(A, 'nope')).status).toBe(400);
  });

  it('answers 409 RIGHTS_LIMIT_REACHED over the studio limit (2) and counts PENDING reservations', async () => {
    const lots = [await openLot(), await openLot(), await openLot()];
    expect((await reserve(A, lots[0]!.lot._id)).status).toBe(201);
    expect((await reserve(A, lots[1]!.lot._id)).status).toBe(201);
    const third = await reserve(A, lots[2]!.lot._id);
    expect(third.status).toBe(409);
    expect(third.body.error.code).toBe('RIGHTS_LIMIT_REACHED');
    expect((await Lot.findById(lots[2]!.lot._id).lean())?.status).toBe('OPEN');
    expect((await reserve(B, lots[2]!.lot._id)).status).toBe(201);
  });

  it('answers 502 PAYMENT_PROVIDER_ERROR when Stripe fails and reopens the lot', async () => {
    stripe.gateway!['createPaymentIntent']!.mockRejectedValueOnce(new Error('stripe down'));
    const { lot } = await openLot();
    const res = await reserve(A, lot._id);
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('PAYMENT_PROVIDER_ERROR');
    expect(JSON.stringify(res.body)).not.toContain('stripe down');
    expect((await Lot.findById(lot._id).lean())?.status).toBe('OPEN');
    expect(await LotReservation.countDocuments({ status: 'CANCELED' })).toBe(1);
    expect((await reserve(B, lot._id)).status).toBe(201);
  });

  it('still answers 201 when the expiry job cannot be queued (the startup sweep covers it)', async () => {
    vi.mocked(addLotReservationExpiryJob).mockRejectedValueOnce(new Error('redis down'));
    const { lot } = await openLot();
    expect((await reserve(A, lot._id)).status).toBe(201);
  });

  it('refuses a viewer with 403 and reserves nothing', async () => {
    await Membership.updateOne(
      { userId: A.userId, organizationId: A.organizationId },
      { role: 'viewer' },
    );
    const { lot } = await openLot();
    const res = await reserve(A, lot._id);
    expect(res.status).toBe(403);
    expect((await Lot.findById(lot._id).lean())?.status).toBe('OPEN');
  });
});

describe('GET /reservations/:id and POST /reservations/:id/cancel (REV-234)', () => {
  it('shows the studio its own reservation with a fresh client secret while PENDING', async () => {
    const { lot } = await openLot();
    const { reservationId } = (await reserve(A, lot._id)).body.data;
    const res = await as(A).get(`/reservations/${reservationId}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      id: reservationId,
      lotId: String(lot._id),
      status: 'PENDING',
      amountCents: 1500,
      currency: 'EUR',
    });
    expect(res.body.data.clientSecret).toMatch(/_secret_fresh$/);
    expect(res.body.data).not.toHaveProperty('tenantId');
  });

  it('gives a viewer the reservation without the client secret, and an operator with it', async () => {
    const { lot } = await openLot();
    const { reservationId } = (await reserve(A, lot._id)).body.data;
    await Membership.updateOne(
      { userId: A.userId, organizationId: A.organizationId },
      { role: 'viewer' },
    );
    const viewer = await as(A).get(`/reservations/${reservationId}`);
    expect(viewer.status).toBe(200);
    expect(viewer.body.data).toMatchObject({ id: reservationId, status: 'PENDING' });
    expect(viewer.body.data).not.toHaveProperty('clientSecret');
    expect(stripe.gateway!['retrieveClientSecret']).not.toHaveBeenCalled();
    await Membership.updateOne(
      { userId: A.userId, organizationId: A.organizationId },
      { role: 'operator' },
    );
    expect((await as(A).get(`/reservations/${reservationId}`)).body.data.clientSecret).toMatch(
      /_secret_fresh$/,
    );
  });

  it('answers 404 RESERVATION_NOT_FOUND to another studio and for a missing id', async () => {
    const { lot } = await openLot();
    const { reservationId } = (await reserve(A, lot._id)).body.data;
    for (const id of [reservationId, String(new Types.ObjectId())]) {
      const res = await as(B).get(`/reservations/${id}`);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('RESERVATION_NOT_FOUND');
    }
    expect((await as(B).post(`/reservations/${reservationId}/cancel`).send({})).status).toBe(404);
    expect((await LotReservation.findById(reservationId).lean())?.status).toBe('PENDING');
  });

  it('shows no client secret once the reservation ended and, after success, the lead id', async () => {
    const { lot } = await openLot();
    const { reservationId } = (await reserve(A, lot._id)).body.data;
    const pi = (await LotReservation.findById(reservationId).lean())!.paymentIntentId!;
    expect((await webhook(eventBody('payment_intent.succeeded', pi, reservationId))).status).toBe(
      200,
    );
    const paid = await as(A).get(`/reservations/${reservationId}`);
    expect(paid.body.data.status).toBe('PAID');
    expect(paid.body.data.clientSecret).toBeUndefined();
    expect(paid.body.data.leadId).toBeUndefined();
    await grantFromWorker(reservationId);
    const res = await as(A).get(`/reservations/${reservationId}`);
    expect(res.body.data.status).toBe('SUCCEEDED');
    expect(res.body.data.clientSecret).toBeUndefined();
    expect(res.body.data.leadId).toBeTruthy();
  });

  it('cancels a PENDING reservation, cancels the PaymentIntent and reopens the lot; a second cancel is 409', async () => {
    const { lot } = await openLot();
    const { reservationId } = (await reserve(A, lot._id)).body.data;
    const pi = (await LotReservation.findById(reservationId).lean())!.paymentIntentId!;
    const res = await as(A).post(`/reservations/${reservationId}/cancel`).send({});
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('CANCELED');
    expect(stripe.gateway!['cancelPaymentIntent']).toHaveBeenCalledWith(pi);
    expect((await Lot.findById(lot._id).lean())?.status).toBe('OPEN');
    const again = await as(A).post(`/reservations/${reservationId}/cancel`).send({});
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('RESERVATION_NOT_PENDING');
  });
});

describe('refunds (REV-234 review)', () => {
  async function refunding() {
    const { lot } = await openLot();
    const { reservationId } = (await reserve(A, lot._id)).body.data;
    const pi = (await LotReservation.findById(reservationId).lean())!.paymentIntentId!;
    await as(A).post(`/reservations/${reservationId}/cancel`).send({});
    return { reservationId: String(reservationId), pi };
  }
  const refundEvent = (
    type: string,
    pi: string,
    refund: Record<string, unknown>,
    eventId = `evt_${++evtSeq}`,
  ) =>
    JSON.stringify({
      id: eventId,
      object: 'event',
      type,
      data: {
        object: { object: 'refund', amount: 1500, currency: 'eur', payment_intent: pi, ...refund },
      },
    });
  const count = (reservationId: string, type: string) =>
    LedgerEntry.countDocuments({ reservationId, type });

  it('records REFUND_CREATED only while the refund is pending; refund.updated succeeded finishes it once', async () => {
    const { reservationId, pi } = await refunding();
    stripe.gateway!['refund']!.mockResolvedValueOnce({ id: 're_p', status: 'pending' });
    expect((await webhook(eventBody('payment_intent.succeeded', pi, reservationId))).status).toBe(
      200,
    );
    expect((await LotReservation.findById(reservationId).lean())?.status).toBe('REFUNDING');
    expect(await count(reservationId, 'REFUND_CREATED')).toBe(1);
    expect(await count(reservationId, 'REFUND_SUCCEEDED')).toBe(0);
    const done = refundEvent('refund.updated', pi, { id: 're_p', status: 'succeeded' }, 'evt_ru');
    expect((await webhook(done)).status).toBe(200);
    expect((await webhook(done)).status).toBe(200);
    expect((await LotReservation.findById(reservationId).lean())?.status).toBe('REFUNDED');
    expect(await LedgerEntry.find({ reservationId, type: 'REFUND_SUCCEEDED' }).lean()).toEqual([
      expect.objectContaining({ refundId: 're_p' }),
    ]);
  });

  it('marks REFUNDED at once when Stripe already reports the refund succeeded', async () => {
    const { reservationId, pi } = await refunding();
    await webhook(eventBody('payment_intent.succeeded', pi, reservationId));
    expect((await LotReservation.findById(reservationId).lean())?.status).toBe('REFUNDED');
  });

  it.each(['failed', 'canceled'])(
    'records REFUND_FAILED for a %s refund, keeps REFUNDING and logs only the reservation id',
    async (status) => {
      const { reservationId, pi } = await refunding();
      stripe.gateway!['refund']!.mockResolvedValueOnce({ id: 're_f', status: 'pending' });
      await webhook(eventBody('payment_intent.succeeded', pi, reservationId));
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const event = refundEvent('refund.updated', pi, {
        id: 're_f',
        status,
        failure_reason: 'expired_or_canceled_card',
      });
      expect((await webhook(event)).status).toBe(200);
      expect((await LotReservation.findById(reservationId).lean())?.status).toBe('REFUNDING');
      expect(await LedgerEntry.find({ reservationId, type: 'REFUND_FAILED' }).lean()).toEqual([
        expect.objectContaining({ refundId: 're_f', reason: 'expired_or_canceled_card' }),
      ]);
      expect(await count(reservationId, 'REFUND_SUCCEEDED')).toBe(0);
      const logged = errorSpy.mock.calls.map((c) => c.join(' ')).join('\n');
      expect(logged).toContain(reservationId);
      expect(logged).not.toContain('expired_or_canceled_card');
      errorSpy.mockRestore();
    },
  );

  it('ignores refund events of a PaymentIntent that is not ours and a bad refund signature', async () => {
    expect(
      (await webhook(refundEvent('refund.updated', 'pi_nope', { id: 're_x', status: 'succeeded' })))
        .status,
    ).toBe(200);
    const payload = refundEvent('refund.updated', 'pi_nope', { id: 're_x', status: 'succeeded' });
    expect((await webhook(payload, 't=1,v1=00')).status).toBe(400);
  });

  it('after charge_already_refunded takes the succeeded refund Stripe lists and finishes the reservation', async () => {
    const { reservationId, pi } = await refunding();
    stripe.gateway!['refund']!.mockRejectedValueOnce(
      Object.assign(new Error('already refunded'), { code: 'charge_already_refunded' }),
    );
    stripe.gateway!['listRefunds']!.mockResolvedValueOnce([{ id: 're_old', status: 'succeeded' }]);
    expect((await webhook(eventBody('payment_intent.succeeded', pi, reservationId))).status).toBe(
      200,
    );
    expect(stripe.gateway!['listRefunds']).toHaveBeenCalledWith(pi);
    expect(await LotReservation.findById(reservationId).lean()).toMatchObject({
      status: 'REFUNDED',
    });
    expect(await LedgerEntry.find({ reservationId, type: 'REFUND_SUCCEEDED' }).lean()).toEqual([
      expect.objectContaining({ refundId: 're_old' }),
    ]);
  });

  it('after charge_already_refunded with no succeeded refund records nothing new and answers 200', async () => {
    const { reservationId, pi } = await refunding();
    stripe.gateway!['refund']!.mockRejectedValueOnce(
      Object.assign(new Error('already refunded'), { code: 'charge_already_refunded' }),
    );
    stripe.gateway!['listRefunds']!.mockResolvedValueOnce([{ id: 're_pend', status: 'pending' }]);
    expect((await webhook(eventBody('payment_intent.succeeded', pi, reservationId))).status).toBe(
      200,
    );
    expect((await LotReservation.findById(reservationId).lean())?.status).toBe('REFUNDING');
    expect(await count(reservationId, 'REFUND_CREATED')).toBe(0);
    expect(await count(reservationId, 'REFUND_SUCCEEDED')).toBe(0);
  });

  it('still answers 500 for any other refund error', async () => {
    const { reservationId, pi } = await refunding();
    stripe.gateway!['refund']!.mockRejectedValueOnce(
      Object.assign(new Error('api down'), { code: 'api_error' }),
    );
    expect((await webhook(eventBody('payment_intent.succeeded', pi, reservationId))).status).toBe(
      500,
    );
  });
});

describe('POST /payments/webhook (REV-234)', () => {
  async function reserved(who: Who = A) {
    const { lot, business } = await openLot();
    const { reservationId } = (await reserve(who, lot._id)).body.data;
    const pi = (await LotReservation.findById(reservationId).lean())!.paymentIntentId!;
    return { lot, business, reservationId: String(reservationId), pi };
  }

  it('answers 400 INVALID_WEBHOOK_SIGNATURE for a bad, a missing or a wrong-secret signature and changes nothing', async () => {
    const { reservationId, pi, lot } = await reserved();
    const payload = eventBody('payment_intent.succeeded', pi, reservationId);
    const forged = Stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_other' });
    for (const signature of ['t=1,v1=deadbeef', forged, null]) {
      const res = await webhook(payload, signature);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_WEBHOOK_SIGNATURE');
    }
    // A body altered after signing
    const tampered = await webhook(payload.replace('1500', '1'), sign(payload));
    expect(tampered.status).toBe(400);
    expect(await ContactRight.countDocuments({})).toBe(0);
    expect((await Lot.findById(lot._id).lean())?.status).toBe('RESERVED');
  });

  it('answers 503 PAYMENTS_NOT_CONFIGURED without a gateway', async () => {
    stripe.gateway = null;
    const payload = eventBody('payment_intent.succeeded', 'pi_x', String(new Types.ObjectId()));
    const res = await webhook(payload);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('PAYMENTS_NOT_CONFIGURED');
  });

  it('moves the reservation to PAID once, queues one site check and grants nothing when the event is delivered three times and once under a new id', async () => {
    const { reservationId, pi, business, lot } = await reserved();
    const payload = eventBody('payment_intent.succeeded', pi, reservationId, {}, 'evt_same');
    const statuses = [
      (await webhook(payload)).status,
      (await webhook(payload)).status,
      (await webhook(payload)).status,
    ];
    statuses.push(
      (await webhook(eventBody('payment_intent.succeeded', pi, reservationId, {}, 'evt_new')))
        .status,
    );
    expect(statuses).toEqual([200, 200, 200, 200]);
    expect(await LotReservation.findById(reservationId).lean()).toMatchObject({ status: 'PAID' });
    expect(addPurchaseVerificationJob).toHaveBeenCalledTimes(1);
    expect(addPurchaseVerificationJob).toHaveBeenCalledWith({
      reservationId,
      tenantId: A.organizationId,
    });
    expect(await LedgerEntry.countDocuments({ reservationId, type: 'PAYMENT_SUCCEEDED' })).toBe(1);
    // No right, no lead and no generation yet: the worker grants after the site check
    expect(await ContactRight.countDocuments({ businessId: business._id })).toBe(0);
    expect(await Lead.countDocuments({ businessId: business._id })).toBe(0);
    expect(addAiGenerationJob).not.toHaveBeenCalled();
    const held = await Lot.findById(lot._id).lean();
    expect(held?.status).toBe('RESERVED');
    expect(stripe.gateway!['refund']).not.toHaveBeenCalled();
  });

  it("still answers 200 and keeps the PAID reservation when the site check cannot be queued (the workers' sweep queues it)", async () => {
    vi.mocked(addPurchaseVerificationJob).mockRejectedValueOnce(new Error('redis down'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { reservationId, pi } = await reserved();
    expect((await webhook(eventBody('payment_intent.succeeded', pi, reservationId))).status).toBe(
      200,
    );
    expect((await LotReservation.findById(reservationId).lean())?.status).toBe('PAID');
    expect(errorSpy.mock.calls.map((c) => c.join(' ')).join('\n')).toContain(reservationId);
    errorSpy.mockRestore();
  });

  it('shows PAID while the site is checked and, after an invalid verdict, the reason and the refund', async () => {
    const { reservationId, pi } = await reserved();
    await webhook(eventBody('payment_intent.succeeded', pi, reservationId));
    expect((await as(A).get(`/reservations/${reservationId}`)).body.data).toMatchObject({
      status: 'PAID',
    });
    expect(
      (await markReservationInvalid({ reservationId, reason: 'closed', inbound: inboundPlacement }))
        .moved,
    ).toBe(true);
    const view = (await as(A).get(`/reservations/${reservationId}`)).body.data;
    expect(view).toMatchObject({
      status: 'REFUNDING',
      refundReason: 'invalid_business',
      invalidReason: 'closed',
    });
    expect(view.leadId).toBeUndefined();
    // Another studio sees nothing
    expect((await as(B).get(`/reservations/${reservationId}`)).status).toBe(404);
  });

  it('Add lead of a business whose lot a PAID reservation holds answers held until a future date, never a past one', async () => {
    const { reservationId, pi, business, lot } = await reserved(B);
    await webhook(eventBody('payment_intent.succeeded', pi, reservationId));
    // The reservation window has passed while the site is checked
    await Lot.updateOne(
      { _id: lot._id },
      { $set: { 'reservation.expiresAt': new Date(Date.now() - 60_000) } },
    );
    const res = await as(A)
      .post('/leads')
      .send({ businessName: 'Alpha', originalUrl: business.originalUrl, niche: 'dental' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONTACT_RIGHT_HELD');
    expect(new Date(res.body.error.details.expiresAt).getTime()).toBeGreaterThan(
      Date.now() + 9 * 60_000,
    );
  });

  it('retries the refund of a REFUNDING reservation when the event is delivered again (same idempotency key)', async () => {
    const { reservationId, pi } = await reserved();
    await webhook(eventBody('payment_intent.succeeded', pi, reservationId));
    await markReservationInvalid({ reservationId, reason: 'closed', inbound: inboundPlacement });
    expect((await webhook(eventBody('payment_intent.succeeded', pi, reservationId))).status).toBe(
      200,
    );
    expect(stripe.gateway!['refund']).toHaveBeenCalledWith(pi, `refund-${reservationId}`);
    expect((await LotReservation.findById(reservationId).lean())?.status).toBe('REFUNDED');
    expect(await LedgerEntry.countDocuments({ reservationId, type: 'REFUND_CREATED' })).toBe(1);
  });

  it("does not call Stripe for a redelivered event once REFUND_CREATED exists: the workers' sweep owns the retries (REV-241)", async () => {
    const { reservationId, pi } = await reserved();
    await webhook(eventBody('payment_intent.succeeded', pi, reservationId));
    await markReservationInvalid({ reservationId, reason: 'closed', inbound: inboundPlacement });
    const reservation = (await LotReservation.findById(reservationId).lean())!;
    await LedgerEntry.create({
      tenantId: reservation.tenantId,
      reservationId: reservation._id,
      lotId: reservation.lotId,
      type: 'REFUND_CREATED',
      amountCents: reservation.amountCents,
      currency: reservation.currency,
      paymentIntentId: pi,
      refundId: 're_first',
    });
    await LedgerEntry.create({
      tenantId: reservation.tenantId,
      reservationId: reservation._id,
      lotId: reservation.lotId,
      type: 'REFUND_FAILED',
      amountCents: reservation.amountCents,
      currency: reservation.currency,
      stripeEventId: 'evt_failed_first',
    });
    expect((await webhook(eventBody('payment_intent.succeeded', pi, reservationId))).status).toBe(
      200,
    );
    expect(stripe.gateway!['refund']).not.toHaveBeenCalled();
    expect(stripe.gateway!['listRefunds']).not.toHaveBeenCalled();
    expect((await LotReservation.findById(reservationId).lean())?.status).toBe('REFUNDING');
    expect(await LedgerEntry.countDocuments({ reservationId, type: 'REFUND_CREATED' })).toBe(1);
  });

  it('does not touch a SUCCEEDED or REFUNDED reservation when the event is delivered again', async () => {
    const { reservationId, pi } = await reserved();
    await webhook(eventBody('payment_intent.succeeded', pi, reservationId));
    await grantFromWorker(reservationId);
    expect((await webhook(eventBody('payment_intent.succeeded', pi, reservationId))).status).toBe(
      200,
    );
    expect(stripe.gateway!['refund']).not.toHaveBeenCalled();
    expect((await LotReservation.findById(reservationId).lean())?.status).toBe('SUCCEEDED');
  });

  it('reports mvpQueued for a SUCCEEDED reservation once the worker recorded it', async () => {
    const { reservationId, pi } = await reserved();
    await webhook(eventBody('payment_intent.succeeded', pi, reservationId));
    await grantFromWorker(reservationId);
    await LotReservation.updateOne({ _id: reservationId }, { $set: { mvpQueued: true } });
    expect((await as(A).get(`/reservations/${reservationId}`)).body.data).toMatchObject({
      status: 'SUCCEEDED',
      mvpQueued: true,
    });
  });

  it('does not show mvpQueued for a reservation that is not SUCCEEDED', async () => {
    const { reservationId } = await reserved();
    expect((await as(A).get(`/reservations/${reservationId}`)).body.data).not.toHaveProperty(
      'mvpQueued',
    );
  });

  it("shows only the buyer the business: the buyer's lead carries its name, another studio sees nothing", async () => {
    const { reservationId, pi, business } = await reserved();
    await webhook(eventBody('payment_intent.succeeded', pi, reservationId));
    await grantFromWorker(reservationId);
    const own = await as(A).get('/leads');
    expect(own.body.data.map((l: { businessName: string }) => l.businessName)).toContain(
      business.businessName,
    );
    const other = await as(B).get('/leads');
    expect(JSON.stringify(other.body)).not.toContain(business.businessName);
    expect(JSON.stringify(other.body)).not.toContain(business.domain);
  });

  it('refunds a payment that arrives after the reservation expired, once, and grants nothing', async () => {
    const { reservationId, pi, lot } = await reserved();
    await LotReservation.updateOne(
      { _id: reservationId },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    const { expireLotReservation } = await import('@revamp/db');
    expect((await expireLotReservation(reservationId, { inbound: inboundPlacement })).ended).toBe(
      true,
    );
    const first = await webhook(eventBody('payment_intent.succeeded', pi, reservationId));
    expect(first.status).toBe(200);
    const again = await webhook(eventBody('payment_intent.succeeded', pi, reservationId));
    expect(again.status).toBe(200);
    expect(await ContactRight.countDocuments({})).toBe(0);
    const gw = stripe.gateway!['refund']!;
    expect(gw).toHaveBeenCalledWith(pi, `refund-${reservationId}`);
    const after = await LotReservation.findById(reservationId).lean();
    expect(after).toMatchObject({ status: 'REFUNDED', refundReason: 'expired' });
    expect(await LedgerEntry.countDocuments({ reservationId, type: 'REFUND_CREATED' })).toBe(1);
    expect(await LedgerEntry.countDocuments({ reservationId, type: 'REFUND_SUCCEEDED' })).toBe(1);
    expect(await LedgerEntry.countDocuments({ reservationId, type: 'PAYMENT_SUCCEEDED' })).toBe(1);
    expect((await Lot.findById(lot._id).lean())?.status).toBe('OPEN');
  });

  it('refunds a payment for a lot another studio re-reserved without touching that reservation', async () => {
    const first = await reserved(A);
    const { expireLotReservation } = await import('@revamp/db');
    await LotReservation.updateOne(
      { _id: first.reservationId },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    await expireLotReservation(first.reservationId, { inbound: inboundPlacement });
    const second = (await reserve(B, first.lot._id)).body.data;
    expect(
      (await webhook(eventBody('payment_intent.succeeded', first.pi, first.reservationId))).status,
    ).toBe(200);
    expect(stripe.gateway!['refund']).toHaveBeenCalledTimes(1);
    expect((await LotReservation.findById(second.reservationId).lean())?.status).toBe('PENDING');
    const lot = await Lot.findById(first.lot._id).lean();
    expect(lot?.status).toBe('RESERVED');
    expect(String(lot?.reservation?.id)).toBe(String(second.reservationId));
  });

  it('refunds a payment after an opt-out withdrew the reserved lot', async () => {
    const { reservationId, pi, business, lot } = await reserved();
    await Business.updateOne({ _id: business._id }, { optedOutAt: new Date() });
    await Lot.updateOne(
      { _id: lot._id },
      { status: 'WITHDRAWN', withdrawReason: 'opted_out', $unset: { live: '', reservation: '' } },
    );
    expect((await webhook(eventBody('payment_intent.succeeded', pi, reservationId))).status).toBe(
      200,
    );
    expect(await LotReservation.findById(reservationId).lean()).toMatchObject({
      status: 'REFUNDED',
      refundReason: 'opted_out',
    });
    expect(stripe.gateway!['refund']).toHaveBeenCalledTimes(1);
  });

  it('answers 500 when the refund fails so Stripe retries, and the retry completes the refund exactly once', async () => {
    const { reservationId, pi } = await reserved();
    await as(A).post(`/reservations/${reservationId}/cancel`).send({});
    stripe.gateway!['refund']!.mockRejectedValueOnce(new Error('refund failed'));
    const payload = eventBody('payment_intent.succeeded', pi, reservationId, {}, 'evt_r');
    expect((await webhook(payload)).status).toBe(500);
    expect((await LotReservation.findById(reservationId).lean())?.status).toBe('REFUNDING');
    expect((await webhook(payload)).status).toBe(200);
    expect(await LotReservation.findById(reservationId).lean()).toMatchObject({
      status: 'REFUNDED',
      refundReason: 'canceled',
    });
    expect(await LedgerEntry.countDocuments({ reservationId, type: 'PAYMENT_SUCCEEDED' })).toBe(1);
    expect(await LedgerEntry.countDocuments({ reservationId, type: 'REFUND_CREATED' })).toBe(1);
  });

  it('records a failed payment and keeps the reservation PENDING; a replay writes one entry', async () => {
    const { reservationId, pi } = await reserved();
    const payload = eventBody(
      'payment_intent.payment_failed',
      pi,
      reservationId,
      { last_payment_error: { message: 'Your card was declined.' } },
      'evt_f',
    );
    expect((await webhook(payload)).status).toBe(200);
    expect((await webhook(payload)).status).toBe(200);
    expect(await LedgerEntry.find({ reservationId, type: 'PAYMENT_FAILED' }).lean()).toEqual([
      expect.objectContaining({
        stripeEventId: 'evt_f',
        reason: 'Your card was declined.',
        amountCents: 1500,
        paymentIntentId: pi,
      }),
    ]);
    expect((await LotReservation.findById(reservationId).lean())?.status).toBe('PENDING');
  });

  it('records a canceled PaymentIntent', async () => {
    const { reservationId, pi } = await reserved();
    expect(
      (
        await webhook(
          eventBody('payment_intent.canceled', pi, reservationId, {
            cancellation_reason: 'abandoned',
          }),
        )
      ).status,
    ).toBe(200);
    expect(await LedgerEntry.countDocuments({ reservationId, type: 'PAYMENT_CANCELED' })).toBe(1);
  });

  it('ignores other event types, other PaymentIntents and payloads that are not ours with 200', async () => {
    const { reservationId, pi } = await reserved();
    expect((await webhook(eventBody('charge.refunded', pi, reservationId))).status).toBe(200);
    expect(
      (
        await webhook(
          eventBody('payment_intent.succeeded', 'pi_unknown', String(new Types.ObjectId())),
        )
      ).status,
    ).toBe(200);
    const noMeta = JSON.stringify({
      id: 'evt_nm',
      object: 'event',
      type: 'payment_intent.succeeded',
      data: { object: { id: pi, amount: 1500, currency: 'eur', metadata: {} } },
    });
    expect((await webhook(noMeta)).status).toBe(200);
    expect(await ContactRight.countDocuments({})).toBe(0);
    expect(await LedgerEntry.countDocuments({ type: { $ne: 'PAYMENT_CREATED' } })).toBe(0);
  });
});

describe('the reservation charges the current price (REV-242)', () => {
  const releaseAt = new Date('2026-11-29T09:00:00Z');
  const clockAt = (iso: string) => vi.setSystemTime(new Date(iso));
  const piAmounts = () =>
    stripe.gateway!['createPaymentIntent']!.mock.calls.map(
      (c) => (c[0] as { amountCents: number }).amountCents,
    );

  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
  afterEach(() => vi.useRealTimers());

  it('charges the price of the moment of reserving and keeps it across the next slot', async () => {
    const { lot } = await openLot({ priceCents: 4000, releaseAt });
    clockAt('2026-11-29T16:59:30Z');
    const res = await reserve(A, lot._id);
    expect(res.status).toBe(201);
    expect(res.body.data.amountCents).toBe(4000);
    clockAt('2026-11-29T17:00:30Z');
    const view = await as(A).get(`/reservations/${res.body.data.reservationId}`);
    expect(view.body.data.amountCents).toBe(4000);
    expect((await LotReservation.findById(res.body.data.reservationId).lean())?.amountCents).toBe(
      4000,
    );
    expect((await Lot.findById(lot._id).lean())?.priceCents).toBe(4000);
    expect(piAmounts()).toEqual([4000]);
  });

  it('a reopened lot is reserved at the lower price after the slot', async () => {
    const { lot } = await openLot({ priceCents: 4000, releaseAt });
    clockAt('2026-11-29T16:59:30Z');
    const first = await reserve(A, lot._id);
    expect(
      (await as(A).post(`/reservations/${first.body.data.reservationId}/cancel`).send({})).status,
    ).toBe(200);
    clockAt('2026-11-29T17:10:00Z');
    const second = await reserve(B, lot._id);
    expect(second.status).toBe(201);
    expect(second.body.data.amountCents).toBe(3500);
    expect(piAmounts()).toEqual([4000, 3500]);
  });

  it('charges the stored price when the decay is off', async () => {
    const { lot } = await openLot({ priceCents: 4000, releaseAt });
    clockAt('2026-11-30T17:10:00Z');
    const scope = scopeFor(new Types.ObjectId(A.organizationId));
    const res = await reserveLotForStudio(scope, A.userId, String(lot._id), { decayPercent: 0 });
    expect(res.amountCents).toBe(4000);
  });
});

describe('an owner consent waiting for a reservation, and an inbound lot (REV-257)', () => {
  /** A platform lot RESERVED by studio A through the API, and a consent of the business waiting for it */
  async function pendingConsent() {
    const { lot, business, audit } = await openLot();
    const { reservationId } = (await reserve(A, lot._id)).body.data;
    const pi = (await LotReservation.findById(reservationId).lean())!.paymentIntentId!;
    const request = await OwnerRequest.create({
      businessId: business._id,
      auditId: audit._id,
      domain: business.domain,
      niche: 'dental',
      city: 'Vilnius',
      status: 'CONFIRMED',
      viewTokenHash: 'a'.repeat(64),
      requesterIpHash: 'b'.repeat(64),
      expiresAt: new Date(Date.now() + 86_400_000),
      confirmation: {
        email: 'owner@clinic.example',
        tokenHash: 'c'.repeat(64),
        expiresAt: new Date(Date.now() + 86_400_000),
        sentAt: new Date(),
        confirmedAt: new Date(),
      },
    });
    const done = await recordOwnerConsent({
      requestId: request._id,
      into: ['CONFIRMED'],
      textVersion: 'v1',
      text: 'I agree',
      ipHash: 'd'.repeat(64),
      lotPrice: { amountCents: 14900, currency: 'EUR', need: 0.6, band: 'B', signals: [] },
      settings: inboundPlacement,
    });
    expect(done.recorded).toBe(true);
    expect((await OwnerRequest.findById(request._id))!.consent?.placement).toBe(
      'PENDING_RESERVATION',
    );
    return { lot, business, request, reservationId: String(reservationId), pi };
  }

  it('cancel passes the inbound placement settings: the waiting consent gets its inbound lot', async () => {
    const { lot, business, request, reservationId } = await pendingConsent();
    expect((await as(A).post(`/reservations/${reservationId}/cancel`).send({})).status).toBe(200);
    expect((await Lot.findById(lot._id).lean())?.withdrawReason).toBe('superseded_by_inbound');
    const inbound = await Lot.findOne({ businessId: business._id, origin: 'INBOUND' }).lean();
    expect(inbound).toMatchObject({ status: 'OPEN', priceCents: 14900 });
    expect((await OwnerRequest.findById(request._id))!.consent?.placement).toBe('LOT_CREATED');
  });

  it('the webhook paid path passes them to markReservationPaid: an amount mismatch places the waiting consent', async () => {
    const { business, request, reservationId, pi } = await pendingConsent();
    expect(
      (await webhook(eventBody('payment_intent.succeeded', pi, reservationId, { amount: 1 })))
        .status,
    ).toBe(200);
    expect(await Lot.countDocuments({ businessId: business._id, origin: 'INBOUND' })).toBe(1);
    expect((await OwnerRequest.findById(request._id))!.consent?.placement).toBe('LOT_CREATED');
  });

  it('Add lead of a business with a live inbound lot answers 409 CONTACT_RIGHT_HELD without details.expiresAt', async () => {
    const { lot, business } = await openLot();
    await Lot.updateOne(
      { _id: lot._id },
      {
        $set: {
          origin: 'INBOUND',
          ownerRequestId: new Types.ObjectId(),
          releaseAt: new Date(Date.now() + 86_400_000),
        },
      },
    );
    const res = await as(B)
      .post('/leads')
      .send({ businessName: 'Beta', originalUrl: business.originalUrl, niche: 'dental' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONTACT_RIGHT_HELD');
    expect(res.body.error.details?.expiresAt).toBeUndefined();
    expect((await Lot.findById(lot._id).lean())?.status).toBe('OPEN');
    expect(await Lead.countDocuments({ businessId: business._id })).toBe(0);
  });
});

describe('partial refunds in the webhook (REV-258)', () => {
  /** A SUCCEEDED reservation and its partial refund that Stripe has created (CREATED) */
  async function partial(refundId = `re_pr_${++n}`, status = 'CREATED') {
    const tenantId = new Types.ObjectId(A.organizationId);
    const reservation = await LotReservation.create({
      tenantId,
      lotId: new Types.ObjectId(),
      businessId: new Types.ObjectId(),
      auditId: new Types.ObjectId(),
      userId: new Types.ObjectId(A.userId),
      amountCents: 14900,
      currency: 'EUR',
      status: 'SUCCEEDED',
      paymentIntentId: `pi_pr_${n}`,
      expiresAt: new Date(),
      rightId: new Types.ObjectId(),
    });
    const row = await RightRefund.create({
      tenantId,
      rightId: reservation.rightId,
      reservationId: reservation._id,
      lotId: reservation.lotId,
      businessId: reservation.businessId,
      paymentIntentId: reservation.paymentIntentId,
      amountCents: 9933,
      priceCents: 14900,
      currency: 'EUR',
      cause: 'opt_out',
      status,
      clock: {
        grantedAt: new Date('2026-11-01T00:00:00Z'),
        expiresAt: new Date('2027-01-30T00:00:00Z'),
        endedAt: new Date('2026-12-01T00:00:00Z'),
      },
      ...(status === 'PENDING' ? {} : { refundId }),
    });
    return { reservation, row, refundId, pi: reservation.paymentIntentId! };
  }
  const refundEvent = (
    type: string,
    pi: string,
    refund: Record<string, unknown>,
    eventId = `evt_${++evtSeq}`,
  ) =>
    JSON.stringify({
      id: eventId,
      object: 'event',
      type,
      data: {
        object: { object: 'refund', amount: 9933, currency: 'eur', payment_intent: pi, ...refund },
      },
    });
  const entries = (reservationId: unknown, type: string) =>
    LedgerEntry.find({ reservationId, type }).lean();

  it('refund.updated succeeded for a known partial refund id moves it to SUCCEEDED and appends PARTIAL_REFUND_SUCCEEDED; the reservation is untouched', async () => {
    const { reservation, row, refundId, pi } = await partial();
    const res = await webhook(
      refundEvent('refund.updated', pi, { id: refundId, status: 'succeeded' }, 'evt_pr_ok'),
    );
    expect(res.status).toBe(200);
    expect(await RightRefund.findById(row._id).lean()).toMatchObject({ status: 'SUCCEEDED' });
    expect(await entries(reservation._id, 'PARTIAL_REFUND_SUCCEEDED')).toEqual([
      expect.objectContaining({ refundId, stripeEventId: 'evt_pr_ok', amountCents: 9933 }),
    ]);
    expect((await LotReservation.findById(reservation._id).lean())?.status).toBe('SUCCEEDED');
    expect(await entries(reservation._id, 'REFUND_SUCCEEDED')).toHaveLength(0);
  });

  it.each([
    ['refund.failed', 'failed'],
    ['refund.updated', 'failed'],
    ['refund.updated', 'canceled'],
  ])(
    '%s with status %s moves it to FAILED and appends PARTIAL_REFUND_FAILED with the failure reason; no REFUND_FAILED',
    async (type, status) => {
      const { reservation, row, refundId, pi } = await partial();
      const res = await webhook(
        refundEvent(type, pi, { id: refundId, status, failure_reason: 'expired_or_canceled_card' }),
      );
      expect(res.status).toBe(200);
      expect(await RightRefund.findById(row._id).lean()).toMatchObject({
        status: 'FAILED',
        failure: expect.objectContaining({
          code: `stripe_${status}`,
          message: 'expired_or_canceled_card',
        }),
      });
      expect(await entries(reservation._id, 'PARTIAL_REFUND_FAILED')).toEqual([
        expect.objectContaining({ refundId, reason: `stripe_${status}` }),
      ]);
      expect(await entries(reservation._id, 'REFUND_FAILED')).toHaveLength(0);
      expect((await LotReservation.findById(reservation._id).lean())?.status).toBe('SUCCEEDED');
    },
  );

  it('a SUCCEEDED partial refund that later fails moves to FAILED with a PARTIAL_REFUND_FAILED entry and a log (item 3)', async () => {
    const { reservation, row, refundId, pi } = await partial();
    await webhook(
      refundEvent('refund.updated', pi, { id: refundId, status: 'succeeded' }, 'evt_pr_s'),
    );
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await webhook(
      refundEvent(
        'refund.updated',
        pi,
        { id: refundId, status: 'failed', failure_reason: 'bounced' },
        'evt_pr_f',
      ),
    );
    const logged = errorSpy.mock.calls.map((c) => c.join(' ')).join('\n');
    errorSpy.mockRestore();
    expect(res.status).toBe(200);
    expect(await RightRefund.findById(row._id).lean()).toMatchObject({ status: 'FAILED' });
    expect(await entries(reservation._id, 'PARTIAL_REFUND_FAILED')).toHaveLength(1);
    expect(logged).toContain(String(row._id));
  });

  it('a replayed event writes nothing and answers 200', async () => {
    const { reservation, refundId, pi } = await partial();
    const payload = refundEvent(
      'refund.updated',
      pi,
      { id: refundId, status: 'succeeded' },
      'evt_pr_replay',
    );
    expect((await webhook(payload)).status).toBe(200);
    expect((await webhook(payload)).status).toBe(200);
    expect(await entries(reservation._id, 'PARTIAL_REFUND_SUCCEEDED')).toHaveLength(1);
  });

  it('an unknown refund id with metadata.rightRefundId answers 500 and writes nothing (the worker has not recorded it yet)', async () => {
    const { reservation, row, pi } = await partial(undefined, 'PENDING');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await webhook(
      refundEvent('refund.updated', pi, {
        id: 're_not_yet',
        status: 'succeeded',
        metadata: { rightRefundId: String(row._id), rightId: String(row.rightId) },
      }),
    );
    errorSpy.mockRestore();
    expect(res.status).toBe(500);
    expect(await RightRefund.findById(row._id).lean()).toMatchObject({ status: 'PENDING' });
    expect(await LedgerEntry.countDocuments({ reservationId: reservation._id })).toBe(0);
    expect((await LotReservation.findById(reservation._id).lean())?.status).toBe('SUCCEEDED');
  });

  it('a full refund event of a REFUNDING reservation still works as before (metadata of another kind is ignored)', async () => {
    const { lot } = await openLot();
    const { reservationId } = (await reserve(A, lot._id)).body.data;
    const pi = (await LotReservation.findById(reservationId).lean())!.paymentIntentId!;
    await as(A).post(`/reservations/${reservationId}/cancel`).send({});
    stripe.gateway!['refund']!.mockResolvedValueOnce({ id: 're_full', status: 'pending' });
    await webhook(eventBody('payment_intent.succeeded', pi, reservationId));
    expect((await LotReservation.findById(reservationId).lean())?.status).toBe('REFUNDING');
    const res = await webhook(
      refundEvent('refund.updated', pi, {
        id: 're_full',
        status: 'succeeded',
        amount: 1500,
        metadata: { note: 'x' },
      }),
    );
    expect(res.status).toBe(200);
    expect((await LotReservation.findById(reservationId).lean())?.status).toBe('REFUNDED');
  });

  it('refund.updated pending for a partial refund changes nothing', async () => {
    const { reservation, row, refundId, pi } = await partial();
    expect(
      (await webhook(refundEvent('refund.updated', pi, { id: refundId, status: 'pending' })))
        .status,
    ).toBe(200);
    expect(await RightRefund.findById(row._id).lean()).toMatchObject({ status: 'CREATED' });
    expect(await LedgerEntry.countDocuments({ reservationId: reservation._id })).toBe(0);
  });
});
