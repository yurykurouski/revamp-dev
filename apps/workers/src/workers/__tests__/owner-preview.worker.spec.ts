import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Audit,
  Business,
  EmailCampaign,
  Lead,
  MvpProject,
  OwnerRequest,
  buildDemoDataset,
  createOwnerRequest,
  queueOwnerPreview,
  seedDemoDataset,
} from '@revamp/db';
import { OWNER_PREVIEW_MAX_ATTEMPTS } from '@revamp/shared-types';
import { OWNER_REQUEST_EXPIRABLE } from '@revamp/validation';
import { env } from '../../config/env.js';
import { nextUtcMidnight, type CapRedis } from '../../services/owner-preview-cap.js';
import {
  createOwnerPreviewWorker,
  handleOwnerPreviewJobFailed,
  processOwnerPreviewJob,
  recoverOwnerPreviews,
  sweepOwnerPreviews,
  type OwnerPreviewDeps,
} from '../owner-preview.worker.js';

vi.mock('../../queues/connection.js', () => ({ redisConnection: {} }));
vi.mock('../../queues/owner-preview.queue.js', () => ({
  addOwnerPreviewJob: vi.fn(),
  scheduleOwnerPreviewSweep: vi.fn(async () => undefined),
}));
const registered = vi.hoisted(() => ({
  processor: undefined as undefined | ((job: any, token?: string) => Promise<unknown>),
  handlers: {} as Record<string, (...args: any[]) => void>,
}));
vi.mock('bullmq', () => {
  class DelayedError extends Error {}
  class UnrecoverableError extends Error {}
  return {
    DelayedError,
    UnrecoverableError,
    Queue: vi.fn(),
    Worker: vi.fn().mockImplementation(function (_name: string, processor: any) {
      registered.processor = processor;
      return {
        on: (event: string, handler: (...args: any[]) => void) =>
          void (registered.handlers[event] = handler),
        close: vi.fn(),
      };
    }),
  };
});

// REV-256 against a real in-memory replica set; the model, the storage, the capture and Redis are doubles
let mongo: MongoMemoryReplSet;
const DAY = 24 * 60 * 60 * 1000;

const PAGE =
  '<!DOCTYPE html><html lang="en"><head><title>Biz</title></head><body><h1>Biz</h1><p>Call {{phone}}</p></body></html>';
const THEME = {
  primary: '#123456',
  accent: '#123456',
  bg: '#ffffff',
  surface: '#f5f5f5',
  text: '#111111',
  fontHeading: 'Lora, serif',
  fontBody: 'Lato, sans-serif',
};

const keyFor = (id: string) => `owner-previews/${id}/${'A'.repeat(22)}/index.html`;

const fakeRedis = (): CapRedis & { counts: Map<string, number> } => {
  const counts = new Map<string, number>();
  return {
    counts,
    incr: async (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1).get(key)!,
    decr: async (key: string) => counts.set(key, (counts.get(key) ?? 0) - 1).get(key)!,
    expireat: async () => 1,
  } as unknown as CapRedis & { counts: Map<string, number> };
};

const fakeStorage = () => ({
  uploadOwnerPreview: vi.fn(async (id: string, _html: string) => ({
    key: keyFor(id),
    url: `http://files.test/${env.S3_BUCKET_DEMOS}/${keyFor(id)}`,
  })),
  copyObject: vi.fn(async () => undefined),
  deleteObject: vi.fn(async () => undefined),
  getPublicUrl: vi.fn((bucket: string, key: string) => `http://files.test/${bucket}/${key}`),
});

const okResult = () => ({
  ok: true as const,
  page: PAGE,
  theme: THEME,
  grounding: [],
  attempts: 1,
  answers: [],
  modelUsed: 'm',
});

async function setup(
  opts: {
    businessId?: Types.ObjectId;
    auditStatus?: 'COMPLETED' | 'FAILED';
    withBusiness?: boolean;
    audit?: Record<string, unknown>;
  } = {},
) {
  const business = await Business.create({
    domain: `d${new Types.ObjectId()}.test`,
    originalUrl: 'https://biz.example',
    businessName: 'Biz',
    niche: 'dental',
    city: 'Vilnius',
    ...(opts.businessId ? { _id: opts.businessId } : {}),
  });
  const audit = await Audit.create({
    businessId: business._id,
    status: opts.auditStatus ?? 'COMPLETED',
    extractedContacts: { phone: '+370 600 00000', socialLinks: [] },
    screenshotUrls: { desktopFull: 'http://files.test/shot.png' },
    ...(opts.audit ?? {}),
  });
  return { business, audit };
}

async function confirmedRequest(over: {
  business: { _id: Types.ObjectId; domain: string };
  audit: { _id: Types.ObjectId };
  ttlDays?: number;
  now?: Date;
}) {
  const { request } = await createOwnerRequest({
    businessId: over.business._id,
    auditId: over.audit._id,
    domain: over.business.domain,
    niche: 'dental',
    city: 'Vilnius',
    auditStatus: 'COMPLETED',
    requesterIp: '203.0.113.9',
    ipHashKey: 'k',
    ttlDays: over.ttlDays ?? 30,
    ...(over.now ? { now: over.now } : {}),
  });
  await OwnerRequest.updateOne({ _id: request._id }, { $set: { status: 'CONFIRMED' } });
  await queueOwnerPreview(request._id, {
    requestStatuses: ['CONFIRMED', 'CONSENTED'],
    expirable: OWNER_REQUEST_EXPIRABLE,
    ...(over.now ? { now: over.now } : {}),
  });
  return request;
}

const jobOf = (id: unknown) => ({
  id: 'j1',
  data: { ownerRequestId: String(id) },
  moveToDelayed: vi.fn(async () => undefined),
});
const stored = async (id: unknown) =>
  (await OwnerRequest.collection.findOne({ _id: new Types.ObjectId(String(id)) })) as Record<
    string,
    any
  >;

function deps(over: Partial<OwnerPreviewDeps> = {}) {
  const storage = fakeStorage();
  const redis = fakeRedis();
  const generator = { generate: vi.fn(async () => okResult()) };
  const capture = vi.fn(async () => Buffer.from('png'));
  return {
    storage,
    redis,
    generator,
    capture,
    deps: { storage, redis, generator, capture, ...over } as OwnerPreviewDeps,
  };
}

beforeAll(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(mongo.getUri('revamp-owner-preview-worker-test'));
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
}, 60_000);

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  await Promise.all([OwnerRequest.init(), Business.init(), Audit.init()]);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('processOwnerPreviewJob (REV-256)', () => {
  it('job payload: processes { ownerRequestId } with no tenantId and writes no lead, project or campaign', async () => {
    const { business, audit } = await setup();
    const request = await confirmedRequest({ business, audit });
    const d = deps();
    const job = jobOf(request._id);
    expect(Object.keys(job.data)).toEqual(['ownerRequestId']);
    expect(await processOwnerPreviewJob(job, 'tok', d.deps)).toEqual({ outcome: 'ready' });
    expect(
      await Promise.all([
        Lead.countDocuments(),
        MvpProject.countDocuments(),
        EmailCampaign.countDocuments(),
      ]),
    ).toEqual([0, 0, 0]);
    expect(await stored(request._id)).not.toHaveProperty('tenantId');
  });

  it('generates, finishes without a tracker and publishes under owner-previews/<requestId>/', async () => {
    const { business, audit } = await setup();
    const request = await confirmedRequest({ business, audit });
    const d = deps();
    await processOwnerPreviewJob(jobOf(request._id), 'tok', d.deps);
    expect(d.storage.uploadOwnerPreview).toHaveBeenCalledTimes(1);
    const [id, html] = d.storage.uploadOwnerPreview.mock.calls[0]!;
    expect(id).toBe(String(request._id));
    expect(html).not.toContain('revamp-tracker.js');
    expect(html).toContain('+370 600 00000');
    expect(html).not.toContain('{{phone}}');
    const doc = await stored(request._id);
    expect(doc.preview.status).toBe('READY');
    expect(doc.preview.storagePath).toMatch(
      new RegExp(`^owner-previews/${String(request._id)}/[A-Za-z0-9_-]{22}/index\\.html$`),
    );
    expect(doc.preview.url).toBe(
      `http://files.test/${env.S3_BUCKET_DEMOS}/${doc.preview.storagePath}`,
    );
    expect(doc.preview.attempts).toBe(1);
  });

  it('calls generate with the brief and the desktop capture, no operatorLocale and no review', async () => {
    const { business, audit } = await setup();
    const request = await confirmedRequest({ business, audit });
    const d = deps();
    await processOwnerPreviewJob(jobOf(request._id), 'tok', d.deps);
    expect(d.capture).toHaveBeenCalledWith('http://files.test/shot.png');
    expect(d.generator.generate).toHaveBeenCalledTimes(1);
    expect(d.generator.generate).toHaveBeenCalledWith({
      brief: expect.objectContaining({
        business: expect.objectContaining({ name: 'Biz', niche: 'dental', city: 'Vilnius' }),
      }),
      screenshot: Buffer.from('png'),
    });
    const input = (d.generator.generate.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(input).not.toHaveProperty('operatorLocale');
    expect(input).not.toHaveProperty('review');
    // contact values never enter the brief
    expect(JSON.stringify(input['brief'])).not.toContain('+370 600 00000');
  });

  it('the cap: at the limit it marks WAITING, moves the job to the next UTC midnight and calls no model', async () => {
    const { business, audit } = await setup();
    const request = await confirmedRequest({ business, audit });
    const now = new Date();
    const d = deps({ now: () => now });
    // The day's slots are used up
    for (let i = 0; i < env.OWNER_PREVIEW_DAILY_LIMIT; i++)
      await (d.redis as CapRedis).incr(`owner-preview:day:${now.toISOString().slice(0, 10)}`);
    const job = jobOf(request._id);
    await expect(processOwnerPreviewJob(job, 'tok', d.deps)).rejects.toThrow();
    expect(d.generator.generate).not.toHaveBeenCalled();
    expect(d.storage.uploadOwnerPreview).not.toHaveBeenCalled();
    expect(job.moveToDelayed).toHaveBeenCalledWith(nextUtcMidnight(now).getTime(), 'tok');
    const doc = await stored(request._id);
    expect(doc.preview.status).toBe('WAITING');
    expect(doc.preview.waitingUntil.toISOString()).toBe(nextUtcMidnight(now).toISOString());
    expect(doc.preview.attempts).toBe(0);
    // and the next UTC day it runs
    const later = deps({
      now: () => new Date(nextUtcMidnight(now).getTime() + 1000),
      storage: d.storage,
      generator: d.generator,
    });
    expect(await processOwnerPreviewJob(jobOf(request._id), 'tok', later.deps)).toEqual({
      outcome: 'ready',
    });
  });

  it.each(['not_configured', 'call_failed', 'invalid_page'] as const)(
    'a model failure (%s) is stored with its reason and nothing is published',
    async (reason) => {
      const { business, audit } = await setup();
      const request = await confirmedRequest({ business, audit });
      const d = deps({
        generator: {
          generate: vi.fn(async () => ({
            ok: false as const,
            reason,
            message: `why ${reason}`,
            answers: [],
            modelUsed: 'm',
          })),
        },
      });
      expect(await processOwnerPreviewJob(jobOf(request._id), 'tok', d.deps)).toEqual({
        outcome: 'failed',
        reason,
      });
      expect(d.storage.uploadOwnerPreview).not.toHaveBeenCalled();
      const doc = await stored(request._id);
      expect([
        doc.preview.status,
        doc.preview.error.code,
        doc.preview.error.message,
        doc.preview.attempts,
      ]).toEqual(['FAILED', reason, `why ${reason}`, 1]);
      expect(doc.preview.url).toBeUndefined();
    },
  );

  it('a generator that throws is stored as call_failed, and an upload that fails as publish_failed', async () => {
    const { business, audit } = await setup();
    const a = await confirmedRequest({ business, audit });
    const thrown = deps({
      generator: {
        generate: vi.fn(async () => {
          throw new Error('boom');
        }),
      },
    });
    expect(await processOwnerPreviewJob(jobOf(a._id), 'tok', thrown.deps)).toEqual({
      outcome: 'failed',
      reason: 'call_failed',
    });
    const b = await confirmedRequest({ business, audit });
    const broken = deps();
    broken.storage.uploadOwnerPreview.mockRejectedValueOnce(new Error('S3 down'));
    expect(await processOwnerPreviewJob(jobOf(b._id), 'tok', broken.deps)).toEqual({
      outcome: 'failed',
      reason: 'publish_failed',
    });
    expect((await stored(b._id)).preview.status).toBe('FAILED');
  });

  it('fails with audit_missing when the audit is not COMPLETED', async () => {
    const { business, audit } = await setup({ auditStatus: 'FAILED' });
    const request = await confirmedRequest({ business, audit });
    const d = deps();
    expect(await processOwnerPreviewJob(jobOf(request._id), 'tok', d.deps)).toEqual({
      outcome: 'failed',
      reason: 'audit_missing',
    });
    expect(d.generator.generate).not.toHaveBeenCalled();
  });

  it('a retried request generates again and counts again', async () => {
    const { business, audit } = await setup();
    const request = await confirmedRequest({ business, audit });
    const failing = deps({
      generator: {
        generate: vi.fn(async () => ({
          ok: false as const,
          reason: 'call_failed' as const,
          message: 'x',
          answers: [],
          modelUsed: 'm',
        })),
      },
    });
    await processOwnerPreviewJob(jobOf(request._id), 'tok', failing.deps);
    // The API's retry: FAILED to QUEUED
    await OwnerRequest.updateOne(
      { _id: request._id },
      { $set: { 'preview.status': 'QUEUED' }, $unset: { 'preview.error': '' } },
    );
    const ok = deps({ redis: failing.redis });
    expect(await processOwnerPreviewJob(jobOf(request._id), 'tok', ok.deps)).toEqual({
      outcome: 'ready',
    });
    expect((await stored(request._id)).preview.attempts).toBe(2);
    expect([
      ...(failing.redis as unknown as { counts: Map<string, number> }).counts.values(),
    ]).toEqual([2]);
  });

  it('reuses a ready preview of the same business: copies it, takes no slot and calls no model', async () => {
    const { business, audit } = await setup();
    const earlier = await confirmedRequest({ business, audit });
    const first = deps();
    await processOwnerPreviewJob(jobOf(earlier._id), 'tok', first.deps);
    const sourcePath = (await stored(earlier._id)).preview.storagePath as string;

    const later = await confirmedRequest({ business, audit });
    const d = deps();
    expect(await processOwnerPreviewJob(jobOf(later._id), 'tok', d.deps)).toEqual({
      outcome: 'reused',
    });
    expect(d.generator.generate).not.toHaveBeenCalled();
    expect((d.redis as unknown as { counts: Map<string, number> }).counts.size).toBe(0);
    expect(d.storage.copyObject).toHaveBeenCalledWith(
      sourcePath,
      expect.stringMatching(
        new RegExp(`^owner-previews/${String(later._id)}/[A-Za-z0-9_-]{22}/index\\.html$`),
      ),
    );
    const doc = await stored(later._id);
    expect([
      doc.preview.status,
      String(doc.preview.reusedFromRequestId),
      doc.preview.attempts,
    ]).toEqual(['READY', String(earlier._id), 0]);
    expect(doc.preview.storagePath).not.toBe(sourcePath);
  });

  it('does not reuse a preview older than OWNER_REQUEST_REPEAT_DAYS', async () => {
    const { business, audit } = await setup();
    const earlier = await confirmedRequest({ business, audit });
    await OwnerRequest.updateOne(
      { _id: earlier._id },
      {
        $set: {
          preview: {
            status: 'READY',
            attempts: 1,
            queuedAt: new Date(),
            readyAt: new Date(Date.now() - (env.OWNER_REQUEST_REPEAT_DAYS + 1) * DAY),
            storagePath: keyFor(String(earlier._id)),
            url: 'u',
          },
        },
      },
    );
    const later = await confirmedRequest({ business, audit });
    const d = deps();
    expect(await processOwnerPreviewJob(jobOf(later._id), 'tok', d.deps)).toEqual({
      outcome: 'ready',
    });
    expect(d.generator.generate).toHaveBeenCalledTimes(1);
    expect(d.storage.copyObject).not.toHaveBeenCalled();
  });

  it('falls back to generation when the reused object is gone', async () => {
    const { business, audit } = await setup();
    const earlier = await confirmedRequest({ business, audit });
    await processOwnerPreviewJob(jobOf(earlier._id), 'tok', deps().deps);
    const later = await confirmedRequest({ business, audit });
    const d = deps();
    d.storage.copyObject.mockRejectedValueOnce(
      Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey' }),
    );
    expect(await processOwnerPreviewJob(jobOf(later._id), 'tok', d.deps)).toEqual({
      outcome: 'ready',
    });
    expect(d.generator.generate).toHaveBeenCalledTimes(1);
    const doc = await stored(later._id);
    expect([doc.preview.status, doc.preview.reusedFromRequestId]).toEqual(['READY', undefined]);
  });

  it('deletes the uploaded page when the request expired during generation', async () => {
    const { business, audit } = await setup();
    const request = await confirmedRequest({ business, audit });
    const d = deps({
      generator: {
        generate: vi.fn(async () => {
          await OwnerRequest.updateOne({ _id: request._id }, { $set: { status: 'EXPIRED' } });
          return okResult();
        }),
      },
    });
    expect(await processOwnerPreviewJob(jobOf(request._id), 'tok', d.deps)).toEqual({
      outcome: 'skipped',
      reason: 'request changed',
    });
    expect(d.storage.deleteObject).toHaveBeenCalledWith(keyFor(String(request._id)));
    expect((await stored(request._id)).preview.status).toBe('GENERATING');
    expect((await stored(request._id)).preview.url).toBeUndefined();
  });

  it('skips a repeated job whose preview is already READY, a missing request and an expired one', async () => {
    const { business, audit } = await setup();
    const request = await confirmedRequest({ business, audit });
    await processOwnerPreviewJob(jobOf(request._id), 'tok', deps().deps);
    const d = deps();
    expect((await processOwnerPreviewJob(jobOf(request._id), 'tok', d.deps)).outcome).toBe(
      'skipped',
    );
    expect((await processOwnerPreviewJob(jobOf(new Types.ObjectId()), 'tok', d.deps)).outcome).toBe(
      'skipped',
    );
    const old = await confirmedRequest({
      business,
      audit,
      now: new Date(Date.now() - 40 * DAY),
      ttlDays: 1,
    });
    expect((await processOwnerPreviewJob(jobOf(old._id), 'tok', d.deps)).outcome).toBe('skipped');
    expect(d.generator.generate).not.toHaveBeenCalled();
    expect((await stored(request._id)).preview.attempts).toBe(1);
  });

  it('REV-257: a CONSENTED request past expiresAt still gets its prototype, a CONFIRMED one does not', async () => {
    const { business, audit } = await setup();
    const consented = await confirmedRequest({
      business,
      audit,
      now: new Date(Date.now() - 40 * DAY),
      ttlDays: 1,
    });
    await OwnerRequest.updateOne({ _id: consented._id }, { $set: { status: 'CONSENTED' } });
    const d = deps();
    expect(await processOwnerPreviewJob(jobOf(consented._id), 'tok', d.deps)).toEqual({
      outcome: 'ready',
    });
    expect((await stored(consented._id)).preview.status).toBe('READY');
    const confirmed = await confirmedRequest({
      business,
      audit,
      now: new Date(Date.now() - 40 * DAY),
      ttlDays: 1,
    });
    expect((await processOwnerPreviewJob(jobOf(confirmed._id), 'tok', d.deps)).outcome).toBe(
      'skipped',
    );
  });

  it('I1: a job that runs again on a GENERATING preview fails it as stalled and it can be retried', async () => {
    const { business, audit } = await setup();
    const request = await confirmedRequest({ business, audit });
    await OwnerRequest.updateOne(
      { _id: request._id },
      { $set: { 'preview.status': 'GENERATING', 'preview.attempts': 1 } },
    );
    const d = deps();
    expect(await processOwnerPreviewJob(jobOf(request._id), 'tok', d.deps)).toEqual({
      outcome: 'failed',
      reason: 'stalled',
    });
    expect(d.generator.generate).not.toHaveBeenCalled();
    const doc = await stored(request._id);
    expect([doc.preview.status, doc.preview.error.code, doc.preview.attempts]).toEqual([
      'FAILED',
      'stalled',
      1,
    ]);
    expect(doc.preview.attempts).toBeLessThan(OWNER_PREVIEW_MAX_ATTEMPTS);
  });

  it('M1: a failure inside the run never overwrites a preview that is no longer GENERATING', async () => {
    const { business, audit } = await setup();
    const request = await confirmedRequest({ business, audit });
    const d = deps({
      generator: {
        generate: vi.fn(async () => {
          await OwnerRequest.updateOne(
            { _id: request._id },
            { $set: { 'preview.status': 'QUEUED' } },
          );
          throw new Error('boom');
        }),
      },
    });
    await processOwnerPreviewJob(jobOf(request._id), 'tok', d.deps);
    expect((await stored(request._id)).preview.status).toBe('QUEUED');
  });

  it('M2: audit_missing takes no slot', async () => {
    const { business, audit } = await setup({ auditStatus: 'FAILED' });
    const request = await confirmedRequest({ business, audit });
    const d = deps();
    expect(await processOwnerPreviewJob(jobOf(request._id), 'tok', d.deps)).toEqual({
      outcome: 'failed',
      reason: 'audit_missing',
    });
    expect(
      [...(d.redis as unknown as { counts: Map<string, number> }).counts.values()].reduce(
        (a, b) => a + b,
        0,
      ),
    ).toBe(0);
    expect((await stored(request._id)).preview.status).toBe('FAILED');
  });

  it('M2: a claim that finds the request changed gives the slot back', async () => {
    const { business, audit } = await setup();
    const request = await confirmedRequest({ business, audit });
    const d = deps();
    const redis = d.redis as unknown as {
      counts: Map<string, number>;
      incr: (key: string) => Promise<number>;
    };
    const incr = redis.incr;
    redis.incr = async (key: string) => {
      const n = await incr(key);
      await OwnerRequest.updateOne({ _id: request._id }, { $set: { status: 'EXPIRED' } });
      return n;
    };
    expect(await processOwnerPreviewJob(jobOf(request._id), 'tok', d.deps)).toEqual({
      outcome: 'skipped',
      reason: 'request changed',
    });
    expect([...redis.counts.values()]).toEqual([0]);
    expect(d.generator.generate).not.toHaveBeenCalled();
  });

  it('M4: a finish that throws after the upload deletes the uploaded page and keeps the original error', async () => {
    const { business, audit } = await setup();
    const request = await confirmedRequest({ business, audit });
    const d = deps();
    const real = OwnerRequest.findOneAndUpdate.bind(OwnerRequest);
    vi.spyOn(OwnerRequest, 'findOneAndUpdate').mockImplementation(((
      filter: any,
      update: any,
      options: any,
    ) =>
      update?.$set?.['preview.status'] === 'READY'
        ? { exec: () => Promise.reject(new Error('db down')) }
        : (real as any)(filter, update, options)) as any);
    d.storage.deleteObject.mockRejectedValueOnce(new Error('S3 down too'));
    await expect(processOwnerPreviewJob(jobOf(request._id), 'tok', d.deps)).rejects.toThrow(
      'db down',
    );
    expect(d.storage.deleteObject).toHaveBeenCalledWith(keyFor(String(request._id)));
    vi.restoreAllMocks();
  });

  it('M4: a finish that throws after a reuse copy deletes the copy', async () => {
    const { business, audit } = await setup();
    const earlier = await confirmedRequest({ business, audit });
    await processOwnerPreviewJob(jobOf(earlier._id), 'tok', deps().deps);
    const later = await confirmedRequest({ business, audit });
    const d = deps();
    const real = OwnerRequest.findOneAndUpdate.bind(OwnerRequest);
    vi.spyOn(OwnerRequest, 'findOneAndUpdate').mockImplementation(((
      filter: any,
      update: any,
      options: any,
    ) =>
      update?.$set?.['preview.status'] === 'READY'
        ? { exec: () => Promise.reject(new Error('db down')) }
        : (real as any)(filter, update, options)) as any);
    await processOwnerPreviewJob(jobOf(later._id), 'tok', d.deps).catch(() => undefined);
    expect(d.storage.deleteObject).toHaveBeenCalledWith(
      expect.stringContaining(`owner-previews/${String(later._id)}/`),
    );
    vi.restoreAllMocks();
  });

  it('the stalled handler marks the preview FAILED with stalled, only from a working status', async () => {
    const { business, audit } = await setup();
    const request = await confirmedRequest({ business, audit });
    await OwnerRequest.updateOne(
      { _id: request._id },
      { $set: { 'preview.status': 'GENERATING', 'preview.attempts': 1 } },
    );
    await handleOwnerPreviewJobFailed(
      jobOf(request._id),
      new Error('job stalled more than allowable limit'),
    );
    const doc = await stored(request._id);
    expect([doc.preview.status, doc.preview.error.code]).toEqual(['FAILED', 'stalled']);

    const ready = await confirmedRequest({ business, audit });
    await processOwnerPreviewJob(jobOf(ready._id), 'tok', deps().deps);
    await handleOwnerPreviewJobFailed(jobOf(ready._id), new Error('stalled'));
    expect((await stored(ready._id)).preview.status).toBe('READY');
    await expect(handleOwnerPreviewJobFailed(undefined, new Error('x'))).resolves.toBeUndefined();
  });
});

describe('processOwnerPreviewJob: complex sites get the standards offer (REV-302)', () => {
  const FAILING = {
    https: true,
    viewport: true,
    title: true,
    metaDescription: false,
    singleH1: false,
    favicon: true,
    structuredData: true,
    openGraph: true,
  };
  const complex = (cls = 'COMPLEX') => ({
    audit: {
      standardsChecks: FAILING,
      siteComplexity: { class: cls, reasons: ['internal_pages:32'] },
    },
  });
  const zeroCalls = (d: ReturnType<typeof deps>) => {
    expect(d.generator.generate).not.toHaveBeenCalled();
    expect(d.capture).not.toHaveBeenCalled();
    expect(d.storage.uploadOwnerPreview).not.toHaveBeenCalled();
    expect(d.storage.copyObject).not.toHaveBeenCalled();
    expect((d.redis as unknown as { counts: Map<string, number> }).counts.size).toBe(0);
  };

  it('gives a complex site the standards offer: no slot, no model call, no upload', async () => {
    const { business, audit } = await setup(complex());
    const request = await confirmedRequest({ business, audit });
    const d = deps();
    expect(await processOwnerPreviewJob(jobOf(request._id), 'tok', d.deps)).toEqual({
      outcome: 'standards',
    });
    zeroCalls(d);
    const doc = await stored(request._id);
    expect(doc.preview.status).toBe('READY');
    expect(doc.preview.kind).toBe('standards');
    expect(doc.preview.reasons).toEqual(['complexity:internal_pages:32']);
    expect(doc.preview.standards.failed).toEqual(['metaDescription', 'singleH1']);
    expect(doc.preview.url).toBeUndefined();
    expect(doc.preview.storagePath).toBeUndefined();
    expect(doc.preview.attempts).toBe(0);
  });

  it('does not copy an earlier prototype of a complex business', async () => {
    const { business, audit } = await setup(complex('ONE_PAGE_BROCHURE'));
    const earlier = await confirmedRequest({ business, audit });
    await processOwnerPreviewJob(jobOf(earlier._id), 'tok', deps().deps);
    expect((await stored(earlier._id)).preview.storagePath).toBeDefined();
    // the audit is classed COMPLEX later
    await Audit.updateOne(
      { _id: audit._id },
      { $set: { siteComplexity: { class: 'COMPLEX', reasons: ['internal_pages:32'] } } },
    );
    const later = await confirmedRequest({ business, audit });
    const d = deps();
    expect(await processOwnerPreviewJob(jobOf(later._id), 'tok', d.deps)).toEqual({
      outcome: 'standards',
    });
    zeroCalls(d);
    expect((await stored(later._id)).preview.reusedFromRequestId).toBeUndefined();
  });

  it('a retried (QUEUED again) complex request gets the offer, not a prototype', async () => {
    const { business, audit } = await setup(complex());
    const request = await confirmedRequest({ business, audit });
    await OwnerRequest.updateOne({ _id: request._id }, { $set: { 'preview.attempts': 1 } });
    const d = deps();
    expect(await processOwnerPreviewJob(jobOf(request._id), 'tok', d.deps)).toEqual({
      outcome: 'standards',
    });
    zeroCalls(d);
  });

  it('keeps the prototype for other classes', async () => {
    const { business, audit } = await setup(complex('ONE_PAGE_BROCHURE'));
    const request = await confirmedRequest({ business, audit });
    const d = deps();
    expect(await processOwnerPreviewJob(jobOf(request._id), 'tok', d.deps)).toEqual({
      outcome: 'ready',
    });
    expect(d.generator.generate).toHaveBeenCalledTimes(1);
    expect((await stored(request._id)).preview.kind).toBeUndefined();
  });

  it('writes nothing when the request changed meanwhile', async () => {
    const { business, audit } = await setup(complex());
    const request = await confirmedRequest({ business, audit });
    const original = Business.findById.bind(Business);
    // the request is withdrawn after the job loaded it and before the offer is stored
    vi.spyOn(Business, 'findById').mockImplementation(((id: unknown) => ({
      exec: async () => {
        await OwnerRequest.updateOne({ _id: request._id }, { $set: { status: 'WITHDRAWN' } });
        return original(id as never).exec();
      },
    })) as never);
    const d = deps();
    const result = await processOwnerPreviewJob(jobOf(request._id), 'tok', d.deps);
    vi.restoreAllMocks();
    expect(result).toEqual({ outcome: 'skipped', reason: 'request changed' });
    expect((await stored(request._id)).preview.status).toBe('QUEUED');
    zeroCalls(d);
  });

  it('a build that throws is stored as offer_invalid and is not retryable', async () => {
    const { business, audit } = await setup(complex());
    const request = await confirmedRequest({ business, audit });
    const standardsModule = await import('../../services/standards-offer.js');
    vi.spyOn(standardsModule, 'buildStandardsOffer').mockImplementation(() => {
      throw new Error('boom');
    });
    expect(await processOwnerPreviewJob(jobOf(request._id), 'tok', deps().deps)).toEqual({
      outcome: 'failed',
      reason: 'offer_invalid',
    });
    const doc = await stored(request._id);
    expect(doc.preview.status).toBe('FAILED');
    expect(doc.preview.error.code).toBe('offer_invalid');
    expect(doc.preview.standards).toBeUndefined();
  });

  it('refuses reasons that do not fit (more than 20, or longer than 100 characters)', async () => {
    const { business, audit } = await setup(complex());
    const request = await confirmedRequest({ business, audit });
    await Audit.updateOne(
      { _id: audit._id },
      { $set: { 'siteComplexity.reasons': ['x'.repeat(101)] } },
    );
    expect(await processOwnerPreviewJob(jobOf(request._id), 'tok', deps().deps)).toEqual({
      outcome: 'failed',
      reason: 'offer_invalid',
    });
    expect((await stored(request._id)).preview.reasons).toBeUndefined();
  });

  it('a request without its audit fails before the decision and stores no offer', async () => {
    const { business, audit } = await setup(complex());
    const request = await confirmedRequest({ business, audit });
    await Audit.deleteOne({ _id: audit._id });
    const d = deps();
    expect(await processOwnerPreviewJob(jobOf(request._id), 'tok', d.deps)).toEqual({
      outcome: 'failed',
      reason: 'audit_missing',
    });
    expect((await stored(request._id)).preview.standards).toBeUndefined();
  });
});

describe('sweepOwnerPreviews (REV-256)', () => {
  const ready = (id: unknown) => ({
    status: 'READY',
    attempts: 1,
    queuedAt: new Date(),
    readyAt: new Date(),
    storagePath: keyFor(String(id)),
    url: 'u',
  });

  it('sweep: expires a CONFIRMED request past expiresAt and deletes its preview from storage', async () => {
    const { business, audit } = await setup();
    const request = await confirmedRequest({
      business,
      audit,
      now: new Date(Date.now() - 3 * DAY),
      ttlDays: 1,
    });
    await OwnerRequest.updateOne({ _id: request._id }, { $set: { preview: ready(request._id) } });
    const storage = fakeStorage();
    expect(await sweepOwnerPreviews({ storage })).toEqual({ expired: 1, deleted: 1, failed: 0 });
    expect(storage.deleteObject).toHaveBeenCalledWith(keyFor(String(request._id)));
    const doc = await stored(request._id);
    expect([doc.status, doc.preview.status, doc.preview.url]).toEqual([
      'EXPIRED',
      'DELETED',
      undefined,
    ]);
    // nothing left to do on the next sweep
    expect(await sweepOwnerPreviews({ storage })).toEqual({ expired: 0, deleted: 0, failed: 0 });
  });

  it('sweep: leaves a CONSENTED request and its preview alone', async () => {
    const { business, audit } = await setup();
    const request = await confirmedRequest({
      business,
      audit,
      now: new Date(Date.now() - 3 * DAY),
      ttlDays: 1,
    });
    await OwnerRequest.updateOne(
      { _id: request._id },
      { $set: { status: 'CONSENTED', preview: ready(request._id) } },
    );
    const storage = fakeStorage();
    expect(await sweepOwnerPreviews({ storage })).toEqual({ expired: 0, deleted: 0, failed: 0 });
    expect(storage.deleteObject).not.toHaveBeenCalled();
    expect((await stored(request._id)).preview.status).toBe('READY');
  });

  it('sweep: deletes the preview of a WITHDRAWN request too, and keeps a CONSENTED one (REV-258)', async () => {
    const { business, audit } = await setup();
    const withdrawn = await confirmedRequest({ business, audit, now: new Date(), ttlDays: 30 });
    await OwnerRequest.updateOne(
      { _id: withdrawn._id },
      { $set: { status: 'WITHDRAWN', preview: ready(withdrawn._id) } },
    );
    const consented = await confirmedRequest({ business, audit, now: new Date(), ttlDays: 30 });
    await OwnerRequest.updateOne(
      { _id: consented._id },
      { $set: { status: 'CONSENTED', preview: ready(consented._id) } },
    );
    const storage = fakeStorage();
    expect(await sweepOwnerPreviews({ storage })).toEqual({ expired: 0, deleted: 1, failed: 0 });
    expect(storage.deleteObject).toHaveBeenCalledWith(keyFor(String(withdrawn._id)));
    expect((await stored(withdrawn._id)).preview.status).toBe('DELETED');
    expect((await stored(consented._id)).preview.status).toBe('READY');
  });

  it('sweep: a failed delete is counted and retried by the next sweep', async () => {
    const { business, audit } = await setup();
    const request = await confirmedRequest({
      business,
      audit,
      now: new Date(Date.now() - 3 * DAY),
      ttlDays: 1,
    });
    await OwnerRequest.updateOne({ _id: request._id }, { $set: { preview: ready(request._id) } });
    const storage = fakeStorage();
    storage.deleteObject.mockRejectedValueOnce(new Error('S3 down'));
    expect(await sweepOwnerPreviews({ storage })).toEqual({ expired: 1, deleted: 0, failed: 1 });
    expect((await stored(request._id)).preview.status).toBe('READY');
    expect(await sweepOwnerPreviews({ storage })).toEqual({ expired: 0, deleted: 1, failed: 0 });
    expect((await stored(request._id)).preview.status).toBe('DELETED');
  });
});

describe('recoverOwnerPreviews (REV-256)', () => {
  it('recovery: re-queues QUEUED and WAITING previews of CONFIRMED and CONSENTED requests only', async () => {
    const { business, audit } = await setup();
    const queued = await confirmedRequest({ business, audit });
    const waiting = await confirmedRequest({ business, audit });
    await OwnerRequest.updateOne({ _id: waiting._id }, { $set: { 'preview.status': 'WAITING' } });
    const generating = await confirmedRequest({ business, audit });
    await OwnerRequest.updateOne(
      { _id: generating._id },
      { $set: { 'preview.status': 'GENERATING' } },
    );
    const consented = await confirmedRequest({ business, audit });
    await OwnerRequest.updateOne({ _id: consented._id }, { $set: { status: 'CONSENTED' } });
    const enqueue = vi.fn(async () => true);
    const withdrawn = await confirmedRequest({ business, audit });
    await OwnerRequest.updateOne({ _id: withdrawn._id }, { $set: { status: 'WITHDRAWN' } });
    expect(await recoverOwnerPreviews({ enqueue })).toEqual({ queued: 3, skippedDemo: 0 });
    expect(
      enqueue.mock.calls
        .map((c) => (c as unknown[])[0])
        .sort((a, b) =>
          String((a as any).ownerRequestId).localeCompare(String((b as any).ownerRequestId)),
        ),
    ).toEqual(
      [
        { ownerRequestId: String(queued._id) },
        { ownerRequestId: String(waiting._id) },
        { ownerRequestId: String(consented._id) },
      ].sort((a, b) => a.ownerRequestId.localeCompare(b.ownerRequestId)),
    );
  });

  it('seeded demo data queues nothing (REV-204)', async () => {
    const ds = buildDemoDataset(new Date());
    await seedDemoDataset(ds, { reset: false });
    // Without an owner request the seed alone queues nothing
    const enqueue = vi.fn(async () => true);
    expect(await recoverOwnerPreviews({ enqueue })).toEqual({ queued: 0, skippedDemo: 0 });
    // A confirmed request of a seeded business is skipped; one of another business is queued
    const seededBusinessId = ds.leads[0]!.businessId;
    const seeded = await Business.findById(seededBusinessId);
    const audit = await Audit.create({ businessId: seededBusinessId, status: 'COMPLETED' });
    await confirmedRequest({ business: seeded!, audit });
    const other = await setup();
    const real = await confirmedRequest({ business: other.business, audit: other.audit });
    expect(await recoverOwnerPreviews({ enqueue })).toEqual({ queued: 1, skippedDemo: 1 });
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith({ ownerRequestId: String(real._id) });
  });
});

describe('createOwnerPreviewWorker (REV-256)', () => {
  it('runs the sweep job and the generate job by name, and stores a failed generate job (not a sweep)', async () => {
    const { Worker } = await import('bullmq');
    createOwnerPreviewWorker();
    expect(vi.mocked(Worker).mock.calls.at(-1)![0]).toBe('owner-preview-queue');
    // I1: a stall goes straight to the failed handler (no BullMQ re-run of a GENERATING preview)
    expect(vi.mocked(Worker).mock.calls.at(-1)![2]).toMatchObject({ maxStalledCount: 0 });
    // The sweep job runs the sweep (nothing to do in an empty database)
    expect(await registered.processor!({ name: 'owner-preview-sweep', data: {} })).toEqual({
      expired: 0,
      deleted: 0,
      failed: 0,
    });
    // A generate job of a request that does not exist is skipped
    expect(
      await registered.processor!(
        { name: 'owner-preview', data: { ownerRequestId: String(new Types.ObjectId()) } },
        'tok',
      ),
    ).toMatchObject({ outcome: 'skipped' });

    // A failed generate job is stored on the request
    const { business, audit } = await setup();
    const request = await confirmedRequest({ business, audit });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    registered.handlers['failed']!(
      { id: 'j', name: 'owner-preview', data: { ownerRequestId: String(request._id) } },
      new Error('stalled'),
    );
    await vi.waitFor(async () => expect((await stored(request._id)).preview.status).toBe('FAILED'));
    // the sweep job's failure touches nothing
    const other = await confirmedRequest({ business, audit });
    registered.handlers['failed']!(
      { id: 'k', name: 'owner-preview-sweep', data: {} },
      new Error('x'),
    );
    expect((await stored(other._id)).preview.status).toBe('QUEUED');
  });
});
