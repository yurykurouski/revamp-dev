import type { Server } from 'node:http';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Business, createOrganizationWithOwner } from '@revamp/db';
import { LEAD_STATUSES } from '@revamp/shared-types';
import { createApp } from '../../app.js';
import { env } from '../../config/env.js';
import { signSessionToken } from '../../services/token.js';
import { EmailCampaign } from '../../models/EmailCampaign.model.js';
import { Lead } from '../../models/Lead.model.js';
import { addEmailDispatchJob } from '../../queues/email.queue.js';
import { closeServer, listenOnLoopback } from './loopback-server.js';

// REV-196: PUT /outreach/:id/draft and GET /analytics/overview on the real app and a real MongoDB. The queues are
// mocked: nothing here reaches Redis or a worker. The viewer's 403 on every write route is checked in route-auth.spec.ts.
vi.mock('../../queues/audit.queue.js', () => ({ addAuditJob: vi.fn(), auditQueue: {} }));
vi.mock('../../queues/ai.queue.js', () => ({ addAiGenerationJob: vi.fn(), aiGenerationQueue: {} }));
vi.mock('../../queues/deploy.queue.js', () => ({ deployQueue: {} }));
vi.mock('../../queues/email.queue.js', () => ({
  addEmailDispatchJob: vi.fn(),
  calculateDispatchDelay: vi.fn().mockReturnValue(1000),
  emailQueue: {},
}));
vi.mock('../../queues/email-test.queue.js', () => ({ sendTestEmailJob: vi.fn() }));
vi.mock('../../queues/mvp-page.queue.js', () => ({
  runMvpPageJob: vi.fn(),
  MVP_PAGE_CHANGE_WAIT_MS: 420_000,
  MVP_PAGE_PUBLISH_WAIT_MS: 120_000,
}));
vi.mock('../../queues/discovery.queue.js', () => ({
  addDiscoveryJob: vi.fn(),
  getDiscoveryJob: vi.fn(),
  discoveryQueue: {},
}));
vi.mock('../../queues/connection.js', () => ({
  redisConnection: { status: 'ready', get: vi.fn(), disconnect: vi.fn() },
  redisStatus: () => 'ready',
}));

const PREFIX = env.API_PREFIX;
const GHOST = '64b000000000000000000000';

let mongo: MongoMemoryReplSet;
let server: Server;
let token: string;
let tenantId: string;
let counter = 0;

async function addLead(
  status: string,
  extra: Record<string, unknown> = {},
): Promise<{ id: string }> {
  const domain = `site-${++counter}.example`;
  const business = await Business.create({
    domain,
    originalUrl: `https://${domain}`,
    businessName: domain,
    niche: 'dental',
  });
  const lead = await Lead.create({
    tenantId,
    businessId: business._id,
    businessName: domain,
    originalUrl: `https://${domain}`,
    domain,
    niche: 'dental',
    status,
    ...extra,
  });
  return { id: String(lead._id) };
}

const addCampaign = (leadId: string, extra: Record<string, unknown> = {}) =>
  EmailCampaign.create({
    tenantId,
    leadId,
    status: 'NEEDS_APPROVAL',
    senderEmail: 'sender@revamp.test',
    recipientEmail: 'hello@site.example',
    subject: 'Hi',
    bodyHtml: '<p>Hi</p>',
    bodyPlainText: 'Hi',
    trackingToken: `token-${++counter}`,
    ...extra,
  });

const put = (url: string) =>
  request(server).put(`${PREFIX}${url}`).set('Authorization', `Bearer ${token}`);
const get = (url: string) =>
  request(server).get(`${PREFIX}${url}`).set('Authorization', `Bearer ${token}`);

beforeAll(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(mongo.getUri('revamp-draft-analytics-test'));
  await Promise.all([Lead.init(), EmailCampaign.init(), Business.init()]);
  server = await listenOnLoopback(createApp());
}, 120_000);

afterAll(async () => {
  await closeServer(server);
  await mongoose.disconnect();
  await mongo.stop();
}, 60_000);

beforeEach(async () => {
  vi.clearAllMocks();
  await mongoose.connection.dropDatabase();
  const { organization, user } = await createOrganizationWithOwner({
    email: `owner-${++counter}@draft.test`,
    passwordHash: 'x',
    organizationName: 'Draft Studio',
  });
  tenantId = String(organization._id);
  token = signSessionToken({
    userId: String(user._id),
    organizationId: tenantId,
    role: 'owner',
  });
});

describe('PUT /outreach/:id/draft (REV-196)', () => {
  const draft = {
    subject: 'A prototype for you',
    preheader: 'Take a look',
    body: 'Hello,\n\n{{demoUrl}}\n\nBest regards',
  };

  it('saves the draft as written and changes nothing else', async () => {
    const lead = await addLead('NEEDS_APPROVAL');
    await addCampaign(lead.id);
    const before = await EmailCampaign.findOne({ leadId: lead.id }).lean();

    const res = await put(`/outreach/${lead.id}/draft`).send(draft);

    expect(res.status).toBe(200);
    expect(res.body.data.leadId).toBe(lead.id);
    const saved = await Lead.findById(lead.id).lean();
    expect(saved?.outreachDraft).toMatchObject(draft);
    expect(res.body.data.savedAt).toBe(saved?.outreachDraft?.savedAt.toISOString());
    expect(saved?.status).toBe('NEEDS_APPROVAL');
    expect(await EmailCampaign.findOne({ leadId: lead.id }).lean()).toEqual(before);
    expect(addEmailDispatchJob).not.toHaveBeenCalled();
  });

  it('keeps an unfinished draft with empty strings and replaces the earlier one', async () => {
    const lead = await addLead('NEEDS_APPROVAL');
    await put(`/outreach/${lead.id}/draft`).send(draft);
    const res = await put(`/outreach/${lead.id}/draft`).send({ subject: '', body: '' });
    expect(res.status).toBe(200);
    const saved = (await Lead.findById(lead.id).lean())?.outreachDraft;
    expect(saved).toMatchObject({ subject: '', body: '' });
    expect(saved?.preheader).toBeUndefined();
  });

  it('answers 400 for a bad id and for a bad body, and writes nothing', async () => {
    const lead = await addLead('NEEDS_APPROVAL');
    expect((await put('/outreach/not-an-id/draft').send(draft)).body.error.code).toBe('INVALID_ID');
    const missingBody = await put(`/outreach/${lead.id}/draft`).send({ subject: 'x' });
    expect(missingBody.status).toBe(400);
    const tooLong = await put(`/outreach/${lead.id}/draft`).send({
      ...draft,
      subject: 'x'.repeat(301),
    });
    expect(tooLong.status).toBe(400);
    const unknownKey = await put(`/outreach/${lead.id}/draft`).send({
      ...draft,
      status: 'SCHEDULED',
    });
    expect(unknownKey.status).toBe(400);
    const saved = await Lead.findById(lead.id).lean();
    expect(saved?.outreachDraft).toBeUndefined();
    expect(saved?.status).toBe('NEEDS_APPROVAL');
  });

  it('answers 404 LEAD_NOT_FOUND for a missing lead', async () => {
    const res = await put(`/outreach/${GHOST}/draft`).send(draft);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('LEAD_NOT_FOUND');
  });

  it('answers 409 LEAD_NOT_AWAITING_APPROVAL for a lead in another status, and writes nothing', async () => {
    for (const status of ['AUDITED', 'SCHEDULED', 'REJECTED']) {
      const lead = await addLead(status);
      const res = await put(`/outreach/${lead.id}/draft`).send(draft);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('LEAD_NOT_AWAITING_APPROVAL');
      const saved = await Lead.findById(lead.id).lean();
      expect(saved?.outreachDraft).toBeUndefined();
      expect(saved?.status).toBe(status);
    }
  });

  it('shows the saved draft on the lead (GET /leads/:id)', async () => {
    const lead = await addLead('NEEDS_APPROVAL');
    await put(`/outreach/${lead.id}/draft`).send(draft);
    const res = await get(`/leads/${lead.id}`);
    expect(res.status).toBe(200);
    expect(res.body.data.lead.outreachDraft).toMatchObject(draft);
  });
});

describe('GET /analytics/overview (REV-196)', () => {
  it('answers zeros, with every status present, for a studio with no data', async () => {
    const res = await get('/analytics/overview');
    expect(res.status).toBe(200);
    const { leads, emails, score } = res.body.data;
    expect(leads.total).toBe(0);
    expect(Object.keys(leads.byStatus).sort()).toEqual([...LEAD_STATUSES].sort());
    expect(Object.values(leads.byStatus).every((n) => n === 0)).toBe(true);
    expect(emails).toEqual({ sent: 0, opened: 0, clicked: 0, openRate: 0, clickRate: 0 });
    expect(score).toEqual({ scoredLeads: 0, average: 0 });
  });

  it('counts leads by status, sends, opens, clicks and the mean score', async () => {
    const now = new Date();
    const a = await addLead('SENT', { totalScore: 70 });
    const b = await addLead('OPENED', { totalScore: 81 });
    const c = await addLead('CLICKED', { totalScore: 82 });
    await addLead('QUEUED');
    await addCampaign(a.id, { sentAt: now });
    await addCampaign(b.id, { sentAt: now, metrics: { openedAt: now } });
    await addCampaign(c.id, { sentAt: now, metrics: { openedAt: now, clickedAt: now } });
    // A campaign that was never sent counts toward nothing
    await addCampaign((await addLead('NEEDS_APPROVAL')).id);

    const res = await get('/analytics/overview');

    expect(res.status).toBe(200);
    const { leads, emails, score } = res.body.data;
    expect(leads.total).toBe(5);
    expect(leads.byStatus).toMatchObject({
      SENT: 1,
      OPENED: 1,
      CLICKED: 1,
      QUEUED: 1,
      NEEDS_APPROVAL: 1,
      AUDITED: 0,
    });
    expect(emails.sent).toBe(3);
    expect(emails.opened).toBe(2);
    expect(emails.clicked).toBe(1);
    expect(emails.openRate).toBeCloseTo(2 / 3, 10);
    expect(emails.clickRate).toBeCloseTo(1 / 3, 10);
    // (70 + 81 + 82) / 3 = 77.666..., one decimal
    expect(score).toEqual({ scoredLeads: 3, average: 77.7 });
  });

  it('writes nothing', async () => {
    const lead = await addLead('SENT', { totalScore: 50 });
    const before = await Lead.findById(lead.id).lean();
    await get('/analytics/overview');
    expect(await Lead.findById(lead.id).lean()).toEqual(before);
  });
});
