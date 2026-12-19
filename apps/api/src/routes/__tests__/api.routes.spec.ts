import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import { listenOnLoopback, closeServer } from './loopback-server.js';
import { authedRequest as request } from './authed-request.js';
import mongoose from 'mongoose';
import { createApp } from '../../app.js';
import { LeadService } from '../../services/lead.service.js';
import { AppError } from '../../middlewares/errorHandler.js';
import { Audit, findGenerationAuditForLead } from '../../models/Audit.model.js';
import { Lead } from '../../models/Lead.model.js';
import { MvpProject } from '../../models/MvpProject.model.js';
import {
  EmailCampaign,
  approveOutreachWithCampaign,
  revertOutreachApproval,
} from '../../models/EmailCampaign.model.js';
import * as auditQueue from '../../queues/audit.queue.js';
import { addAiGenerationJob } from '../../queues/ai.queue.js';
import { addEmailDispatchJob } from '../../queues/email.queue.js';
import { sendTestEmailJob } from '../../queues/email-test.queue.js';
import { runMvpPageJob } from '../../queues/mvp-page.queue.js';
import { activeContactRight, latestContactRight } from '../../data/contact-rights.js';
import { readSender, requireSender } from '../../services/sender.service.js';
import { redisConnection } from '../../queues/connection.js';
import { LLM_CAPABILITIES_REDIS_KEY, draftToHtml } from '@revamp/shared-types';
import { isAddressSuppressed, isBusinessOptedOut } from '@revamp/db';

const redis = vi.hoisted(() => ({ status: 'ready' }));
vi.mock('../../queues/connection.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../queues/connection.js')>()),
  redisStatus: () => redis.status,
}));
vi.mock('../../services/membership.service.js', async () =>
  (await import('./authed-request.js')).membershipServiceMock(),
);
vi.mock('../../services/lead.service.js');
vi.mock('@revamp/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@revamp/db')>()),
  isAddressSuppressed: vi.fn(),
  isBusinessOptedOut: vi.fn(),
}));
vi.mock('../../data/contact-rights.js', () => ({
  activeContactRight: vi.fn(),
  latestContactRight: vi.fn(),
  ownerConsentOf: vi.fn().mockResolvedValue(null),
}));
vi.mock('../../services/sender.service.js', () => ({
  readSender: vi.fn(),
  saveSender: vi.fn(),
  requireSender: vi.fn(),
}));
vi.mock('../../models/Audit.model.js');
vi.mock('../../data/tenant-scope.js', async () =>
  (await import('../../__tests__/scope-passthrough.js')).tenantScopeMock(),
);
vi.mock('../../models/Lead.model.js');
vi.mock('../../models/MvpProject.model.js');
vi.mock('../../models/EmailCampaign.model.js');
vi.mock('../../queues/audit.queue.js');
vi.mock('../../queues/ai.queue.js', () => ({
  addAiGenerationJob: vi.fn().mockResolvedValue({ id: 'mock-ai-job-1' }),
  aiGenerationQueue: {} as any,
}));
vi.mock('../../queues/deploy.queue.js', () => ({
  deployQueue: {} as any,
}));
vi.mock('../../queues/email.queue.js', () => ({
  addEmailDispatchJob: vi.fn().mockResolvedValue({ id: 'mock-email-job-1' }),
  calculateDispatchDelay: vi.fn().mockReturnValue(25000),
  emailQueue: {} as any,
}));
vi.mock('../../queues/email-test.queue.js', () => ({
  sendTestEmailJob: vi.fn(),
}));
vi.mock('../../queues/owner-preview.queue.js', () => ({
  addOwnerPreviewJob: vi.fn(),
  ownerPreviewQueue: {} as any,
}));
vi.mock('../../queues/mvp-page.queue.js', () => ({
  runMvpPageJob: vi.fn(),
  MVP_PAGE_CHANGE_WAIT_MS: 420_000,
  MVP_PAGE_PUBLISH_WAIT_MS: 120_000,
}));

describe('API Routes Integration Tests (Supertest)', () => {
  // Bound to 127.0.0.1, where supertest sends: request(app) could reach another process (REV-74)
  let app: Server;
  beforeAll(async () => {
    app = await listenOnLoopback(createApp());
  });
  afterAll(() => closeServer(app));

  beforeEach(() => {
    vi.clearAllMocks();
    redis.status = 'ready';
  });

  describe('GET /api/v1/health', () => {
    const setDependencies = (mongoReadyState: number, redisStatus: string) => {
      vi.spyOn(mongoose.connection, 'readyState', 'get').mockReturnValue(mongoReadyState as any);
      redis.status = redisStatus;
    };

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('should return 200 and healthy status when MongoDB and Redis are connected', async () => {
      setDependencies(1, 'ready');
      const res = await request(app).get('/api/v1/health');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('status', 'ok');
      expect(res.body.services).toEqual({
        api: 'healthy',
        mongodb: 'connected',
        redis: 'connected',
      });
      expect(res.body).toHaveProperty('timestamp');
    });

    it('names the release from RELEASE, or "unknown" without it (REV-276)', async () => {
      setDependencies(1, 'ready');
      const before = process.env.RELEASE;
      try {
        process.env.RELEASE = 'abc123def456';
        expect((await request(app).get('/api/v1/health')).body.release).toBe('abc123def456');
        delete process.env.RELEASE;
        expect((await request(app).get('/api/v1/health')).body.release).toBe('unknown');
      } finally {
        if (before === undefined) delete process.env.RELEASE;
        else process.env.RELEASE = before;
      }
    });

    it('should treat an ioredis "connect" status as connected', async () => {
      setDependencies(1, 'connect');
      const res = await request(app).get('/api/v1/health');
      expect(res.status).toBe(200);
      expect(res.body.services.redis).toBe('connected');
    });

    it('should return 503 with the same body shape when MongoDB is disconnected (REV-66)', async () => {
      setDependencies(0, 'ready');
      const res = await request(app).get('/api/v1/health');
      expect(res.status).toBe(503);
      expect(res.body).toHaveProperty('status', 'degraded');
      expect(res.body).toHaveProperty('timestamp');
      expect(res.body.services).toEqual({
        api: 'healthy',
        mongodb: 'disconnected',
        redis: 'connected',
      });
    });

    it('should return 503 while MongoDB is still connecting', async () => {
      setDependencies(2, 'ready');
      const res = await request(app).get('/api/v1/health');
      expect(res.status).toBe(503);
      expect(res.body.services.mongodb).toBe('connecting');
    });

    it('should return 503 when Redis is not connected (REV-66)', async () => {
      setDependencies(1, 'reconnecting');
      const res = await request(app).get('/api/v1/health');
      expect(res.status).toBe(503);
      expect(res.body).toHaveProperty('status', 'degraded');
      expect(res.body.services).toEqual({
        api: 'healthy',
        mongodb: 'connected',
        redis: 'reconnecting',
      });
    });
  });

  describe('POST /api/v1/leads', () => {
    it('should return 400 when request body fails validation', async () => {
      const res = await request(app).post('/api/v1/leads').send({
        businessName: 'X', // too short
        originalUrl: 'not-a-url',
        contactEmail: 'not-an-email',
      });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.details.issues.length).toBeGreaterThan(0);
    });

    it('says the audit of the site was reused when the lead took one (REV-208 review)', async () => {
      const spy = vi.spyOn(LeadService, 'createLead').mockResolvedValue({
        lead: { id: 'lead-1' },
        auditId: 'shared',
        jobId: 'ai-1',
        reused: true,
      } as any);
      const res = await request(app)
        .post('/api/v1/leads')
        .send({ businessName: 'Dr. Smile Clinic', originalUrl: 'https://drsmile.com' });
      expect(res.status).toBe(201);
      expect(res.body.message).toBe(
        'Lead created with the audit of this site; MVP generation queued',
      );
      spy.mockRestore();
    });

    it("creates the lead for the caller's studio, and says 409 LEAD_ALREADY_EXISTS when the studio has one for the site (REV-208)", async () => {
      const spy = vi
        .spyOn(LeadService, 'createLead')
        .mockResolvedValue({ lead: { id: 'lead-1' }, auditId: 'a', jobId: 'j' } as any);
      const body = { businessName: 'Dr. Smile Clinic', originalUrl: 'https://drsmile.com' };
      expect((await request(app).post('/api/v1/leads').send(body)).status).toBe(201);
      // The studio is the organization of the token (see authed-request.ts)
      expect(spy.mock.calls[0]?.[1]).toEqual({ tenantId: '5eed00000000000000000002' });

      spy.mockRejectedValueOnce(
        new AppError(409, 'LEAD_ALREADY_EXISTS', 'Your studio already has a lead for this site', {
          leadId: 'old',
        }),
      );
      const again = await request(app).post('/api/v1/leads').send(body);
      expect(again.status).toBe(409);
      expect(again.body.error).toEqual({
        code: 'LEAD_ALREADY_EXISTS',
        message: 'Your studio already has a lead for this site',
        details: { leadId: 'old' },
      });
      spy.mockRestore();
    });

    it('answers 201 with the right the studio claimed (REV-225)', async () => {
      const spy = vi.spyOn(LeadService, 'createLead').mockResolvedValue({
        lead: { id: 'lead-1' },
        auditId: 'a',
        jobId: 'j',
        contactRightExpiresAt: new Date('2026-12-11T00:00:00.000Z'),
      } as any);
      const res = await request(app)
        .post('/api/v1/leads')
        .send({ businessName: 'Dr. Smile Clinic', originalUrl: 'https://drsmile.com' });
      expect(res.status).toBe(201);
      expect(res.body.data.contactRight).toEqual({ expiresAt: '2026-12-11T00:00:00.000Z' });
      spy.mockRestore();
    });

    it.each([
      ['CONTACT_RIGHT_HELD', { expiresAt: '2026-12-11T00:00:00.000Z' }],
      ['BUSINESS_IN_COOLDOWN', { availableAt: '2027-01-10T00:00:00.000Z' }],
      ['BUSINESS_OPTED_OUT', undefined],
    ])('answers 409 %s and queues no audit (REV-225)', async (code, details) => {
      const spy = vi
        .spyOn(LeadService, 'createLead')
        .mockRejectedValue(new AppError(409, code as any, 'refused', details));
      const res = await request(app)
        .post('/api/v1/leads')
        .send({ businessName: 'Dr. Smile Clinic', originalUrl: 'https://drsmile.com' });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe(code);
      expect(res.body.error.details).toEqual(details);
      expect(auditQueue.addAuditJob).not.toHaveBeenCalled();
      spy.mockRestore();
    });

    it("should pass the operator's locale to the service, and refuse an unknown one (REV-162)", async () => {
      const spy = vi
        .spyOn(LeadService, 'createLead')
        .mockResolvedValue({ lead: { id: 'lead-1' }, auditId: 'a', jobId: 'j' } as any);
      const body = { businessName: 'Dr. Smile Clinic', originalUrl: 'https://drsmile.com' };
      expect(
        (
          await request(app)
            .post('/api/v1/leads')
            .send({ ...body, operatorLocale: 'be' })
        ).status,
      ).toBe(201);
      expect(spy.mock.calls[0]?.[0]).toMatchObject({ operatorLocale: 'be' });
      const bad = await request(app)
        .post('/api/v1/leads')
        .send({ ...body, operatorLocale: 'de' });
      expect(bad.status).toBe(400);
      spy.mockRestore();
    });

    it('should return 201 and created lead when payload is valid', async () => {
      const mockResult = {
        lead: {
          id: 'lead-123',
          businessName: 'Dr. Smile Clinic',
          domain: 'drsmile.com',
          status: 'QUEUED',
        },
        auditId: 'audit-123',
        jobId: 'job-1',
      };

      vi.spyOn(LeadService, 'createLead').mockResolvedValue(mockResult as any);

      const res = await request(app).post('/api/v1/leads').send({
        businessName: 'Dr. Smile Clinic',
        originalUrl: 'https://drsmile.com',
        contactEmail: 'dr@drsmile.com',
        niche: 'dental',
      });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.id).toBe('lead-123');
      expect(res.body.data.auditId).toBe('audit-123');
    });

    it('should accept a lead without a contact email and pass none on (REV-45)', async () => {
      const create = vi
        .spyOn(LeadService, 'createLead')
        .mockResolvedValue({ lead: { id: 'lead-1' }, auditId: 'audit-1', jobId: 'job-1' } as any);

      const res = await request(app).post('/api/v1/leads').send({
        businessName: 'No Email Clinic',
        originalUrl: 'https://no-email.com',
        contactEmail: '',
      });

      expect(res.status).toBe(201);
      expect(create.mock.calls[0]![0].contactEmail).toBeUndefined();
    });
  });

  describe('GET /api/v1/leads', () => {
    it('should return 200 and list of leads with pagination', async () => {
      vi.spyOn(LeadService, 'getLeads').mockResolvedValue({
        leads: [{ id: 'lead-1', businessName: 'Auto Fix' }] as any,
        pagination: { total: 1, page: 1, limit: 20, totalPages: 1 },
      });

      const res = await request(app).get('/api/v1/leads?niche=auto');

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.pagination.total).toBe(1);
    });

    it('should pass a validated complexity filter to the service (REV-38)', async () => {
      const spy = vi.spyOn(LeadService, 'getLeads').mockResolvedValue({
        leads: [],
        pagination: { total: 0, page: 1, limit: 20, totalPages: 0 },
      });

      const res = await request(app).get(
        '/api/v1/leads?complexity=ONE_PAGE_BROCHURE&page=2&status=',
      );

      expect(res.status).toBe(200);
      expect(spy).toHaveBeenCalledWith(expect.anything(), {
        complexity: 'ONE_PAGE_BROCHURE',
        page: 2,
      });
    });

    it('should return 400 for an unknown complexity class (REV-38)', async () => {
      const spy = vi.spyOn(LeadService, 'getLeads');
      spy.mockClear();

      const res = await request(app).get('/api/v1/leads?complexity=HUGE');

      expect(res.status).toBe(400);
      expect(spy).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/v1/leads/stats (REV-43)', () => {
    it('should return 200 with pipeline-wide counts and not treat "stats" as a lead id', async () => {
      const byId = vi.spyOn(LeadService, 'getLeadById');
      byId.mockClear();
      vi.spyOn(LeadService, 'getLeadStats').mockResolvedValue({
        total: 41,
        byStatus: { QUEUED: 41 },
      });

      const res = await request(app).get('/api/v1/leads/stats');

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true, data: { total: 41, byStatus: { QUEUED: 41 } } });
      expect(byId).not.toHaveBeenCalled();
    });

    it('should return 500 when the aggregation fails', async () => {
      vi.spyOn(LeadService, 'getLeadStats').mockRejectedValue(new Error('mongo down'));

      const res = await request(app).get('/api/v1/leads/stats');

      expect(res.status).toBe(500);
      expect(res.body.success).toBe(false);
    });
  });

  describe('GET /api/v1/leads search and paging (REV-43)', () => {
    it('should pass search, page and limit to the service', async () => {
      const spy = vi.spyOn(LeadService, 'getLeads').mockResolvedValue({
        leads: [],
        pagination: { total: 0, page: 2, limit: 100, totalPages: 0 },
      });

      const res = await request(app).get('/api/v1/leads?search=dental&page=2&limit=100');

      expect(res.status).toBe(200);
      expect(spy).toHaveBeenCalledWith(expect.anything(), {
        search: 'dental',
        page: 2,
        limit: 100,
      });
    });

    it('should reject a page size above 100', async () => {
      const spy = vi.spyOn(LeadService, 'getLeads');
      spy.mockClear();

      const res = await request(app).get('/api/v1/leads?limit=101');

      expect(res.status).toBe(400);
      expect(spy).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/v1/leads/:id', () => {
    it('should return 200 and lead details when found', async () => {
      vi.spyOn(LeadService, 'getLeadById').mockResolvedValue({
        lead: { id: 'lead-1', businessName: 'Auto Fix' } as any,
        audit: { id: 'audit-1', status: 'QUEUED' } as any,
      });

      const res = await request(app).get('/api/v1/leads/lead-1');

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.lead.businessName).toBe('Auto Fix');
    });

    it('should return 404 when lead is not found', async () => {
      vi.spyOn(LeadService, 'getLeadById').mockRejectedValue(
        new AppError(404, 'LEAD_NOT_FOUND', 'Lead not found'),
      );

      const res = await request(app).get('/api/v1/leads/unknown-id');

      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.error).toEqual({ code: 'LEAD_NOT_FOUND', message: 'Lead not found' });
    });
  });

  describe('POST /api/v1/audits/trigger', () => {
    // The enqueue refuses to queue while Redis is not ready (REV-202); these tests mock the queue itself
    beforeEach(() => {
      redis.status = 'ready';
    });

    it('should return 400 when leadId is missing', async () => {
      const res = await request(app).post('/api/v1/audits/trigger').send({});
      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });

    it('should return 404 when lead does not exist', async () => {
      vi.spyOn(Lead, 'findById').mockReturnValue({
        exec: vi.fn().mockResolvedValue(null),
      } as any);

      const res = await request(app)
        .post('/api/v1/audits/trigger')
        .send({ leadId: 'lead-missing' });
      expect(res.status).toBe(404);
      expect(res.body.error).toEqual({ code: 'LEAD_NOT_FOUND', message: 'Lead not found' });
    });

    it('should return 202 and queue job when lead exists', async () => {
      const mockLead = {
        _id: new mongoose.Types.ObjectId(),
        originalUrl: 'https://example.com',
        niche: 'auto',
        status: 'QUEUED',
      };
      const mockAudit = {
        _id: new mongoose.Types.ObjectId(),
      };

      vi.spyOn(Lead, 'findById').mockReturnValue({
        exec: vi.fn().mockResolvedValue(mockLead),
      } as any);
      vi.spyOn(Audit, 'create').mockResolvedValue(mockAudit as any);
      vi.spyOn(auditQueue, 'addAuditJob').mockResolvedValue({ id: 'job-999' } as any);

      const res = await request(app)
        .post('/api/v1/audits/trigger')
        .send({ leadId: mockLead._id.toString() });

      expect(res.status).toBe(202);
      expect(res.body.success).toBe(true);
      expect(res.body.data.leadId).toBe(mockLead._id.toString());
      expect(res.body.data.auditId).toBe(mockAudit._id.toString());
      expect(res.body.data.jobId).toBe('job-999');
    });

    it('should put a failed lead back in the queue and clear its audit error on retry (REV-44)', async () => {
      const mockLead = {
        _id: new mongoose.Types.ObjectId(),
        originalUrl: 'https://ekomyj.com',
        niche: 'dental',
        status: 'AUDIT_FAILED',
        auditError: 'page.goto: net::ERR_NAME_NOT_RESOLVED at https://ekomyj.com/',
      };
      vi.spyOn(Lead, 'findById').mockReturnValue({
        exec: vi.fn().mockResolvedValue(mockLead),
      } as any);
      vi.spyOn(Lead, 'findOneAndUpdate').mockReturnValue({
        exec: vi.fn().mockResolvedValue({}),
      } as any);
      vi.spyOn(Audit, 'create').mockResolvedValue({ _id: new mongoose.Types.ObjectId() } as any);
      vi.spyOn(auditQueue, 'addAuditJob').mockResolvedValue({ id: 'job-retry' } as any);

      const res = await request(app)
        .post('/api/v1/audits/trigger')
        .send({ leadId: mockLead._id.toString() });

      expect(res.status).toBe(202);
      // Atomic: only a lead that is still AUDIT_FAILED (or already QUEUED) is put back (REV-62)
      expect(Lead.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: mockLead._id, status: { $in: ['AUDIT_FAILED', 'QUEUED'] } },
        { $set: { status: 'QUEUED' }, $unset: { auditError: '' } },
      );
      expect(auditQueue.addAuditJob).toHaveBeenCalledWith({
        leadId: mockLead._id.toString(),
        tenantId: '5eed00000000000000000002',
        url: 'https://ekomyj.com',
        niche: 'dental',
      });
    });

    it('should answer 503 AUDIT_QUEUE_UNAVAILABLE and fail the lead when the retry cannot be queued (REV-202)', async () => {
      const mockLead = {
        _id: new mongoose.Types.ObjectId(),
        originalUrl: 'https://a.example',
        niche: 'auto',
        status: 'AUDIT_FAILED',
      };
      vi.spyOn(Lead, 'findById').mockReturnValue({
        exec: vi.fn().mockResolvedValue(mockLead),
      } as any);
      vi.spyOn(Lead, 'findOneAndUpdate').mockReturnValue({
        exec: vi.fn().mockResolvedValue({}),
      } as any);
      vi.spyOn(Audit, 'create').mockResolvedValue({ _id: new mongoose.Types.ObjectId() } as any);
      vi.spyOn(Audit, 'updateOne').mockReturnValue({ exec: vi.fn().mockResolvedValue({}) } as any);
      vi.spyOn(auditQueue, 'addAuditJob').mockRejectedValue(new Error('ECONNREFUSED'));
      vi.spyOn(console, 'error').mockImplementation(() => {});

      const res = await request(app)
        .post('/api/v1/audits/trigger')
        .send({ leadId: mockLead._id.toString() });

      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('AUDIT_QUEUE_UNAVAILABLE');
      expect(Lead.findOneAndUpdate).toHaveBeenLastCalledWith(
        { _id: mockLead._id.toString(), status: 'QUEUED' },
        expect.objectContaining({ $set: expect.objectContaining({ status: 'AUDIT_FAILED' }) }),
      );
    });

    it('should re-run the audit of a queued lead without changing it', async () => {
      const mockLead = {
        _id: new mongoose.Types.ObjectId(),
        originalUrl: 'https://a.example',
        niche: 'auto',
        status: 'QUEUED',
      };
      vi.spyOn(Lead, 'findById').mockReturnValue({
        exec: vi.fn().mockResolvedValue(mockLead),
      } as any);
      const updateSpy = vi.spyOn(Lead, 'findOneAndUpdate');
      vi.spyOn(Audit, 'create').mockResolvedValue({ _id: new mongoose.Types.ObjectId() } as any);
      vi.spyOn(auditQueue, 'addAuditJob').mockResolvedValue({ id: 'job-1' } as any);

      const res = await request(app)
        .post('/api/v1/audits/trigger')
        .send({ leadId: mockLead._id.toString() });

      expect(res.status).toBe(202);
      expect(updateSpy).not.toHaveBeenCalled();
    });

    it.each([
      'AUDITING',
      'AUDITED',
      'GENERATING',
      'NEEDS_APPROVAL',
      'SCHEDULED',
      'SENT',
      'REJECTED',
      'UNSUBSCRIBED',
    ])('should refuse to audit a %s lead with 409, queueing nothing (REV-62)', async (status) => {
      const mockLead = {
        _id: new mongoose.Types.ObjectId(),
        originalUrl: 'https://a.example',
        niche: 'auto',
        status,
      };
      vi.spyOn(Lead, 'findById').mockReturnValue({
        exec: vi.fn().mockResolvedValue(mockLead),
      } as any);
      const updateSpy = vi.spyOn(Lead, 'findOneAndUpdate');
      const createSpy = vi.spyOn(Audit, 'create');
      const queueSpy = vi.spyOn(auditQueue, 'addAuditJob');

      const res = await request(app)
        .post('/api/v1/audits/trigger')
        .send({ leadId: mockLead._id.toString() });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('LEAD_NOT_AUDITABLE');
      expect(res.body.error.details).toEqual({ status });
      expect(updateSpy).not.toHaveBeenCalled();
      expect(createSpy).not.toHaveBeenCalled();
      expect(queueSpy).not.toHaveBeenCalled();
    });

    it('should return 409 when the failed lead changes before it is re-queued', async () => {
      const mockLead = {
        _id: new mongoose.Types.ObjectId(),
        originalUrl: 'https://a.example',
        niche: 'auto',
        status: 'AUDIT_FAILED',
      };
      vi.spyOn(Lead, 'findById').mockReturnValue({
        exec: vi.fn().mockResolvedValue(mockLead),
      } as any);
      vi.spyOn(Lead, 'findOneAndUpdate').mockReturnValue({
        exec: vi.fn().mockResolvedValue(null),
      } as any);
      const queueSpy = vi.spyOn(auditQueue, 'addAuditJob');

      const res = await request(app)
        .post('/api/v1/audits/trigger')
        .send({ leadId: mockLead._id.toString() });

      expect(res.status).toBe(409);
      expect(queueSpy).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/v1/audits/:id', () => {
    it('should return 200 and audit data when found', async () => {
      const auditId = new mongoose.Types.ObjectId().toString();
      const mockAudit = {
        _id: auditId,
        businessId: new mongoose.Types.ObjectId(),
        status: 'COMPLETED',
        scores: { total: 85, design: 80, performance: 90, accessibility: 85, standards: 100 },
        designCritique: { visualHierarchyRating: 80, criticalFlaws: [], quickWins: [] },
      };

      // The id is no lead of the studio; a lead of the studio reads this audit (REV-209)
      vi.spyOn(Lead, 'findById').mockReturnValue({ exec: vi.fn().mockResolvedValue(null) } as any);
      vi.spyOn(Lead, 'find').mockReturnValue({
        limit: vi.fn().mockReturnValue({ exec: vi.fn().mockResolvedValue([{ _id: 'lead-1' }]) }),
      } as any);
      vi.spyOn(Audit, 'findById').mockReturnValue({
        exec: vi.fn().mockResolvedValue(mockAudit),
      } as any);

      const res = await request(app).get(`/api/v1/audits/${auditId}`);
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.scores.total).toBe(85);
    });

    it('answers 404 without querying the leads for an audit with neither leadId nor businessId (REV-232)', async () => {
      const auditId = new mongoose.Types.ObjectId().toString();
      vi.spyOn(Lead, 'findById').mockReturnValue({ exec: vi.fn().mockResolvedValue(null) } as any);
      const find = vi.spyOn(Lead, 'find').mockClear();
      vi.spyOn(Audit, 'findById').mockReturnValue({
        exec: vi.fn().mockResolvedValue({ _id: auditId, status: 'COMPLETED' }),
      } as any);
      const res = await request(app).get(`/api/v1/audits/${auditId}`);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('AUDIT_NOT_FOUND');
      expect(find).not.toHaveBeenCalled();
    });

    it('should return 404 when audit is not found', async () => {
      const auditId = new mongoose.Types.ObjectId().toString();
      vi.spyOn(Lead, 'findById').mockReturnValue({ exec: vi.fn().mockResolvedValue(null) } as any);
      vi.spyOn(Audit, 'findById').mockReturnValue({
        exec: vi.fn().mockResolvedValue(null),
      } as any);
      vi.spyOn(Audit, 'findOne').mockReturnValue({
        sort: vi.fn().mockReturnValue({
          exec: vi.fn().mockResolvedValue(null),
        }),
      } as any);

      const res = await request(app).get(`/api/v1/audits/${auditId}`);
      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.error).toEqual({ code: 'AUDIT_NOT_FOUND', message: 'Audit not found' });
    });
  });

  describe('POST /api/v1/outreach/:id/approve (HITL Gate)', () => {
    const approvedDraft = {
      approvedBy: 'operator',
      subject: 'Approved subject',
      body: 'Approved body',
    };

    const mockFindById = (lead: Record<string, unknown> | null) =>
      vi.spyOn(Lead, 'findById').mockReturnValue({ exec: vi.fn().mockResolvedValue(lead) } as any);
    // The lead and campaign write is one transaction in @revamp/db (REV-203); here it is mocked
    const mockApproval = (
      leadId: string,
      campaign: Record<string, unknown> = { _id: new mongoose.Types.ObjectId() },
    ) =>
      vi.mocked(approveOutreachWithCampaign).mockResolvedValue({
        lead: {
          _id: leadId,
          businessName: 'Biz',
          contactEmail: 'owner@business.com',
          status: 'SCHEDULED',
        },
        campaign,
      } as any);
    const campaignWritten = () =>
      vi.mocked(approveOutreachWithCampaign).mock.calls[0]![1] as Record<string, unknown>;

    const studioSender = { name: 'Studio A', address: 'a@studio-a.test' };
    const senderMissing = () =>
      new AppError(409, 'SENDER_NOT_CONFIGURED', 'This studio has no sender yet.');

    beforeEach(() => {
      redis.status = 'ready';
      vi.mocked(requireSender).mockReset().mockResolvedValue(studioSender);
      vi.mocked(approveOutreachWithCampaign).mockReset();
      vi.mocked(revertOutreachApproval).mockReset().mockResolvedValue(true);
      vi.mocked(activeContactRight)
        .mockReset()
        .mockResolvedValue({ _id: 'right' } as any);
      vi.mocked(latestContactRight).mockReset().mockResolvedValue(null);
      vi.mocked(isBusinessOptedOut).mockReset().mockResolvedValue(false);
      vi.mocked(isAddressSuppressed).mockReset().mockResolvedValue(false);
    });

    describe('opt-outs (REV-227)', () => {
      const optedOut = async (reason: 'business' | 'address') => {
        const leadId = new mongoose.Types.ObjectId().toString();
        const businessId = new mongoose.Types.ObjectId().toString();
        mockFindById({
          _id: leadId,
          businessId,
          status: 'NEEDS_APPROVAL',
          contactEmail: ' Owner@Business.com ',
        });
        vi.mocked(
          reason === 'business' ? isBusinessOptedOut : isAddressSuppressed,
        ).mockResolvedValue(true);
        // The opt-out also ended the right: its reason is the clearer one and is answered first
        vi.mocked(activeContactRight).mockResolvedValue(null);
        const res = await request(app)
          .post(`/api/v1/outreach/${leadId}/approve`)
          .send(approvedDraft);
        return { res, businessId };
      };

      it.each(['business', 'address'] as const)(
        'returns 409 BUSINESS_OPTED_OUT and writes nothing when the %s opted out',
        async (reason) => {
          const { res, businessId } = await optedOut(reason);
          expect(res.status).toBe(409);
          expect(res.body.error.code).toBe('BUSINESS_OPTED_OUT');
          expect(isBusinessOptedOut).toHaveBeenCalledWith(businessId);
          if (reason === 'address')
            expect(isAddressSuppressed).toHaveBeenCalledWith(' Owner@Business.com ');
          expect(activeContactRight).not.toHaveBeenCalled();
          expect(approveOutreachWithCampaign).not.toHaveBeenCalled();
          expect(addEmailDispatchJob).not.toHaveBeenCalled();
        },
      );
    });

    it('returns 409 CONTACT_RIGHT_REQUIRED, writes nothing and queues no job when the right expired (REV-226)', async () => {
      const leadId = new mongoose.Types.ObjectId().toString();
      const businessId = new mongoose.Types.ObjectId().toString();
      mockFindById({
        _id: leadId,
        businessId,
        status: 'NEEDS_APPROVAL',
        contactEmail: 'owner@business.com',
      });
      vi.mocked(activeContactRight).mockResolvedValue(null);
      const expiresAt = new Date('2026-01-01T00:00:00Z');
      vi.mocked(latestContactRight).mockResolvedValue({ expiresAt } as any);

      const res = await request(app).post(`/api/v1/outreach/${leadId}/approve`).send(approvedDraft);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('CONTACT_RIGHT_REQUIRED');
      expect(res.body.error.details).toEqual({ expiredAt: expiresAt.toISOString() });
      expect(activeContactRight).toHaveBeenCalledWith(expect.anything(), businessId);
      expect(approveOutreachWithCampaign).not.toHaveBeenCalled();
      expect(addEmailDispatchJob).not.toHaveBeenCalled();
    });

    it('prefers the end date of an ended right and leaves details out when the studio never had one (REV-226)', async () => {
      const leadId = new mongoose.Types.ObjectId().toString();
      mockFindById({ _id: leadId, status: 'NEEDS_APPROVAL', contactEmail: 'owner@business.com' });
      vi.mocked(activeContactRight).mockResolvedValue(null);
      const endedAt = new Date('2026-02-02T00:00:00Z');
      vi.mocked(latestContactRight).mockResolvedValue({
        expiresAt: new Date('2026-06-01T00:00:00Z'),
        endedAt,
      } as any);
      const ended = await request(app)
        .post(`/api/v1/outreach/${leadId}/approve`)
        .send(approvedDraft);
      expect(ended.body.error.details).toEqual({ expiredAt: endedAt.toISOString() });

      vi.mocked(latestContactRight).mockResolvedValue(null);
      const none = await request(app)
        .post(`/api/v1/outreach/${leadId}/approve`)
        .send(approvedDraft);
      expect(none.status).toBe(409);
      expect(none.body.error.code).toBe('CONTACT_RIGHT_REQUIRED');
      expect(none.body.error.details).toBeUndefined();
    });

    it('approves a NEEDS_APPROVAL lead in one write, enqueues the email and returns 200', async () => {
      const leadId = new mongoose.Types.ObjectId().toString();
      const campaignId = new mongoose.Types.ObjectId().toString();
      mockFindById({ _id: leadId, status: 'NEEDS_APPROVAL', contactEmail: 'custom@business.com' });
      mockApproval(leadId, {
        _id: campaignId,
        leadId,
        status: 'SCHEDULED',
        subject: 'Custom Subject',
        previewText: 'Custom Preheader',
        approvedAt: new Date().toISOString(),
      });

      const res = await request(app).post(`/api/v1/outreach/${leadId}/approve`).send({
        approvedBy: 'operator',
        subject: 'Custom Subject',
        preheader: 'Custom Preheader',
        body: 'Hello, check your demo',
      });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.status).toBe('SCHEDULED');
      expect(res.body.data.subject).toBe('Custom Subject');
      expect(res.body.data.campaignId).toBe(campaignId);
      expect(res.body.data.jobId).toBe('mock-email-job-1');
      expect(vi.mocked(approveOutreachWithCampaign).mock.calls[0]![0]).toBe(leadId);
      expect(campaignWritten()).toMatchObject({
        status: 'SCHEDULED',
        recipientEmail: 'custom@business.com',
        requiresManualReview: false,
      });
      expect(campaignWritten()).not.toHaveProperty('leadId');
      expect(addEmailDispatchJob).toHaveBeenCalledTimes(1);
      expect(revertOutreachApproval).not.toHaveBeenCalled();
    });

    it('stores the studio sender on the campaign (REV-221)', async () => {
      const leadId = new mongoose.Types.ObjectId().toString();
      mockFindById({ _id: leadId, status: 'NEEDS_APPROVAL', contactEmail: 'owner@business.com' });
      mockApproval(leadId);

      const res = await request(app).post(`/api/v1/outreach/${leadId}/approve`).send(approvedDraft);

      expect(res.status).toBe(200);
      expect(requireSender).toHaveBeenCalledWith('5eed00000000000000000002');
      expect(campaignWritten()).toMatchObject({
        senderEmail: 'a@studio-a.test',
        senderName: 'Studio A',
      });
    });

    it('returns 409 SENDER_NOT_CONFIGURED, writes nothing and queues no job for a studio without a sender (REV-221)', async () => {
      const leadId = new mongoose.Types.ObjectId().toString();
      mockFindById({ _id: leadId, status: 'NEEDS_APPROVAL', contactEmail: 'owner@business.com' });
      vi.mocked(requireSender).mockRejectedValue(senderMissing());

      const res = await request(app).post(`/api/v1/outreach/${leadId}/approve`).send(approvedDraft);

      expect(res.status).toBe(409);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('SENDER_NOT_CONFIGURED');
      expect(approveOutreachWithCampaign).not.toHaveBeenCalled();
      expect(addEmailDispatchJob).not.toHaveBeenCalled();
      expect(Lead.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('returns 503 EMAIL_QUEUE_UNAVAILABLE and sends the lead back to review when Redis is down (REV-203)', async () => {
      const leadId = new mongoose.Types.ObjectId().toString();
      mockFindById({ _id: leadId, status: 'NEEDS_APPROVAL', contactEmail: 'owner@business.com' });
      mockApproval(leadId);
      redis.status = 'reconnecting';

      const res = await request(app).post(`/api/v1/outreach/${leadId}/approve`).send(approvedDraft);

      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('EMAIL_QUEUE_UNAVAILABLE');
      expect(res.body.error.details).toEqual({ leadId });
      expect(revertOutreachApproval).toHaveBeenCalledWith(leadId);
      expect(addEmailDispatchJob).not.toHaveBeenCalled();
    });

    it('stores the approved draft as escaped HTML with its line breaks, plus the plain text (REV-72)', async () => {
      const leadId = new mongoose.Types.ObjectId().toString();
      const body = 'Hello,\nsee <your> demo & more\n\nhttps://demo.example/x';
      mockFindById({ _id: leadId, status: 'NEEDS_APPROVAL', contactEmail: 'owner@business.com' });
      mockApproval(leadId);

      const res = await request(app)
        .post(`/api/v1/outreach/${leadId}/approve`)
        .send({ approvedBy: 'operator', subject: 'Subject', preheader: 'Pre <view>', body });

      expect(res.status).toBe(200);
      const update = campaignWritten();
      expect(update['bodyHtml']).toBe(draftToHtml(body, 'Pre <view>'));
      expect(update['bodyHtml']).toContain(
        '<p>Hello,<br>see &lt;your&gt; demo &amp; more</p>\n<p>https://demo.example/x</p>',
      );
      expect(update['bodyPlainText']).toBe(body);
    });

    it.each([
      'QUEUED',
      'AUDITING',
      'AUDIT_FAILED',
      'AUDITED',
      'GENERATING',
      'SCHEDULED',
      'SENT',
      'OPENED',
      'CLICKED',
      'ENGAGED',
      'REJECTED',
      'UNSUBSCRIBED',
    ])(
      'returns 409 LEAD_NOT_AWAITING_APPROVAL and queues nothing for a %s lead (REV-59)',
      async (status) => {
        const leadId = new mongoose.Types.ObjectId().toString();
        mockFindById({ _id: leadId, status, contactEmail: 'owner@business.com' });

        const res = await request(app)
          .post(`/api/v1/outreach/${leadId}/approve`)
          .send(approvedDraft);

        expect(res.status).toBe(409);
        expect(res.body.success).toBe(false);
        expect(res.body.error.code).toBe('LEAD_NOT_AWAITING_APPROVAL');
        expect(res.body.error.message).toContain(status);
        expect(approveOutreachWithCampaign).not.toHaveBeenCalled();
        expect(addEmailDispatchJob).not.toHaveBeenCalled();
      },
    );

    it('returns 409 and queues nothing when a concurrent approval already moved the lead on (REV-59)', async () => {
      const leadId = new mongoose.Types.ObjectId().toString();
      mockFindById({ _id: leadId, status: 'NEEDS_APPROVAL', contactEmail: 'owner@business.com' });
      // The status filter no longer matches: another request scheduled the lead in between; nothing was written
      vi.mocked(approveOutreachWithCampaign).mockResolvedValue(null);

      const res = await request(app).post(`/api/v1/outreach/${leadId}/approve`).send(approvedDraft);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('LEAD_NOT_AWAITING_APPROVAL');
      expect(addEmailDispatchJob).not.toHaveBeenCalled();
      expect(revertOutreachApproval).not.toHaveBeenCalled();
    });

    describe('the country rule for marketing email (REV-298)', () => {
      const approveIn = async (countryCode: string | undefined, body: object = {}) => {
        const leadId = new mongoose.Types.ObjectId().toString();
        mockFindById({
          _id: leadId,
          status: 'NEEDS_APPROVAL',
          contactEmail: 'owner@business.com',
          businessId: 'biz-1',
          countryCode,
        });
        mockApproval(leadId);
        return request(app)
          .post(`/api/v1/outreach/${leadId}/approve`)
          .send({ ...approvedDraft, ...body });
      };

      it('answers 409 MARKETING_CONSENT_REQUIRED for a Polish lead and writes and queues nothing', async () => {
        const res = await approveIn('PL', { recipientIsLegalPerson: true });
        expect(res.status).toBe(409);
        expect(res.body.error).toMatchObject({
          code: 'MARKETING_CONSENT_REQUIRED',
          details: { country: 'PL' },
        });
        expect(approveOutreachWithCampaign).not.toHaveBeenCalled();
        expect(addEmailDispatchJob).not.toHaveBeenCalled();
      });

      it('answers 409 LEGAL_PERSON_CONFIRMATION_REQUIRED for a Lithuanian lead without the confirmation', async () => {
        const res = await approveIn('LT');
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe('LEGAL_PERSON_CONFIRMATION_REQUIRED');
        expect(approveOutreachWithCampaign).not.toHaveBeenCalled();
      });

      it('rejects a confirmation that is not a boolean with 400', async () => {
        const res = await approveIn('LT', { recipientIsLegalPerson: 'yes' });
        expect(res.status).toBe(400);
        expect(approveOutreachWithCampaign).not.toHaveBeenCalled();
      });

      it('approves a Lithuanian lead with the confirmation, storing it on the campaign', async () => {
        const res = await approveIn('LT', { recipientIsLegalPerson: true });
        expect(res.status).toBe(200);
        expect(vi.mocked(approveOutreachWithCampaign).mock.calls[0]![1]).toMatchObject({
          legalBasis: { rule: 'LEGAL_PERSON_ONLY', country: 'LT', recipientIsLegalPerson: true },
        });
      });

      it('approves a lead of another country and one with no country', async () => {
        expect((await approveIn('DE')).status).toBe(200);
        expect((await approveIn(undefined)).status).toBe(200);
      });
    });

    it('returns 404 when the lead does not exist', async () => {
      const leadId = new mongoose.Types.ObjectId().toString();
      mockFindById(null);

      const res = await request(app).post(`/api/v1/outreach/${leadId}/approve`).send(approvedDraft);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('LEAD_NOT_FOUND');
      expect(approveOutreachWithCampaign).not.toHaveBeenCalled();
      expect(addEmailDispatchJob).not.toHaveBeenCalled();
    });

    it.each([
      ['no draft', { approvedBy: 'operator' }],
      ['no body', { approvedBy: 'operator', subject: 'Approved subject' }],
      ['an empty body', { approvedBy: 'operator', subject: 'Approved subject', body: '   ' }],
      ['no subject', { approvedBy: 'operator', body: 'Approved body' }],
    ])(
      'returns 400 and schedules nothing for an approval with %s (REV-61)',
      async (_case, payload) => {
        const leadId = new mongoose.Types.ObjectId().toString();
        const find = mockFindById({
          _id: leadId,
          status: 'NEEDS_APPROVAL',
          contactEmail: 'owner@business.com',
        });

        const res = await request(app).post(`/api/v1/outreach/${leadId}/approve`).send(payload);

        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
        expect(find).not.toHaveBeenCalled();
        expect(approveOutreachWithCampaign).not.toHaveBeenCalled();
        expect(addEmailDispatchJob).not.toHaveBeenCalled();
      },
    );

    it('stores the approved subject and body with no default copy (REV-61)', async () => {
      const leadId = new mongoose.Types.ObjectId().toString();
      mockFindById({ _id: leadId, status: 'NEEDS_APPROVAL', contactEmail: 'owner@business.com' });
      mockApproval(leadId);

      const res = await request(app).post(`/api/v1/outreach/${leadId}/approve`).send(approvedDraft);

      expect(res.status).toBe(200);
      const update = campaignWritten();
      expect(update['subject']).toBe('Approved subject');
      expect(update['bodyHtml']).toBe(draftToHtml('Approved body'));
      expect(update['bodyPlainText']).toBe('Approved body');
      expect(update).not.toHaveProperty('previewText');
    });

    it('returns 400 for an invalid lead id', async () => {
      const res = await request(app).post('/api/v1/outreach/lead-123/approve').send(approvedDraft);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_ID');
    });

    it('should return 409 and schedule nothing when the lead has no contact email (REV-45)', async () => {
      const leadId = new mongoose.Types.ObjectId().toString();
      mockFindById({ _id: leadId, status: 'NEEDS_APPROVAL', businessName: 'No Email' });

      const res = await request(app).post(`/api/v1/outreach/${leadId}/approve`).send(approvedDraft);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('NO_CONTACT_EMAIL');
      expect(approveOutreachWithCampaign).not.toHaveBeenCalled();
      expect(addEmailDispatchJob).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/v1/outreach/:id/reject', () => {
    it.each(['QUEUED', 'AUDITING', 'AUDIT_FAILED', 'AUDITED', 'GENERATING', 'NEEDS_APPROVAL'])(
      'rejects a %s lead atomically and returns 200',
      async () => {
        const leadId = new mongoose.Types.ObjectId().toString();
        vi.spyOn(Lead, 'findOneAndUpdate').mockReturnValue({
          exec: vi.fn().mockResolvedValue({ _id: leadId, status: 'REJECTED' }),
        } as any);
        vi.spyOn(EmailCampaign, 'findOneAndUpdate').mockReturnValue({
          exec: vi.fn().mockResolvedValue(null),
        } as any);

        const res = await request(app).post(`/api/v1/outreach/${leadId}/reject`).send({
          reason: 'Off-target business',
        });

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.data.status).toBe('REJECTED');
        expect(res.body.data.reason).toBe('Off-target business');
        expect(Lead.findOneAndUpdate).toHaveBeenCalledWith(
          {
            _id: leadId,
            status: {
              $in: [
                'QUEUED',
                'AUDITING',
                'AUDIT_FAILED',
                'AUDITED',
                'GENERATING',
                'NEEDS_APPROVAL',
              ],
            },
          },
          { $set: { status: 'REJECTED' } },
          { new: true },
        );
        expect(EmailCampaign.findOneAndUpdate).toHaveBeenCalledTimes(1);
      },
    );

    it.each(['SCHEDULED', 'SENT', 'OPENED', 'CLICKED', 'ENGAGED', 'REJECTED', 'UNSUBSCRIBED'])(
      'returns 409 LEAD_NOT_REJECTABLE and changes nothing for a %s lead (REV-59)',
      async (status) => {
        const leadId = new mongoose.Types.ObjectId().toString();
        vi.spyOn(Lead, 'findOneAndUpdate').mockReturnValue({
          exec: vi.fn().mockResolvedValue(null),
        } as any);
        vi.spyOn(Lead, 'findById').mockReturnValue({
          exec: vi.fn().mockResolvedValue({ _id: leadId, status }),
        } as any);
        const campaign = vi.spyOn(EmailCampaign, 'findOneAndUpdate');

        const res = await request(app)
          .post(`/api/v1/outreach/${leadId}/reject`)
          .send({ reason: 'Too late' });

        expect(res.status).toBe(409);
        expect(res.body.success).toBe(false);
        expect(res.body.error.code).toBe('LEAD_NOT_REJECTABLE');
        expect(res.body.error.message).toContain(status);
        expect(campaign).not.toHaveBeenCalled();
      },
    );

    it('returns 404 when the lead does not exist', async () => {
      const leadId = new mongoose.Types.ObjectId().toString();
      vi.spyOn(Lead, 'findOneAndUpdate').mockReturnValue({
        exec: vi.fn().mockResolvedValue(null),
      } as any);
      vi.spyOn(Lead, 'findById').mockReturnValue({ exec: vi.fn().mockResolvedValue(null) } as any);
      const campaign = vi.spyOn(EmailCampaign, 'findOneAndUpdate');

      const res = await request(app)
        .post(`/api/v1/outreach/${leadId}/reject`)
        .send({ reason: 'Gone' });

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('LEAD_NOT_FOUND');
      expect(campaign).not.toHaveBeenCalled();
    });

    it('should return 400 when rejection reason is too short', async () => {
      const res = await request(app).post('/api/v1/outreach/lead-123/reject').send({
        reason: 'No', // < 3 characters
      });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });
  });

  describe('POST /api/v1/outreach/:id/test (REV-60)', () => {
    const leadId = new mongoose.Types.ObjectId().toString();
    const draft = {
      testEmail: 'operator@revamp.io',
      subject: 'A new mobile website for Dr Smile',
      preheader: 'An interactive prototype',
      body: 'Hello,\n\nSee https://demo.example/dr-smile',
    };
    const mockLead = (lead: Record<string, unknown> | null) =>
      vi.spyOn(Lead, 'findById').mockReturnValue({ exec: vi.fn().mockResolvedValue(lead) } as any);

    const expectNothingChanged = () => {
      expect(Lead.findOneAndUpdate).not.toHaveBeenCalled();
      expect(Lead.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(EmailCampaign.findOneAndUpdate).not.toHaveBeenCalled();
      expect(addEmailDispatchJob).not.toHaveBeenCalled();
    };

    beforeEach(() => {
      vi.mocked(requireSender)
        .mockReset()
        .mockResolvedValue({ name: 'Studio A', address: 'a@studio-a.test' });
      mockLead({ _id: leadId, status: 'NEEDS_APPROVAL', contactEmail: 'owner@business.com' });
    });

    it('simulates the draft to the operator through the workers and returns 200 with simulated: true', async () => {
      const result = {
        to: 'operator@revamp.io',
        from: '"Studio A" <a@studio-a.test>',
        subject: '[Test] ' + draft.subject,
        simulated: true as const,
      };
      vi.mocked(sendTestEmailJob).mockResolvedValue({ status: 'sent', result });

      const res = await request(app).post(`/api/v1/outreach/${leadId}/test`).send(draft);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.message).toContain('operator@revamp.io');
      expect(res.body.message).toBe('Test email simulated for operator@revamp.io');
      expect(res.body.data).toEqual(result);
      expect(requireSender).toHaveBeenCalledWith('5eed00000000000000000002');
      expect(sendTestEmailJob).toHaveBeenCalledWith({
        leadId,
        tenantId: '5eed00000000000000000002',
        to: 'operator@revamp.io',
        subject: draft.subject,
        preheader: draft.preheader,
        body: draft.body,
      });
      expectNothingChanged();
    });

    it('does not need a contact right for a test send: it goes to the operator (REV-226)', async () => {
      vi.mocked(activeContactRight).mockReset().mockResolvedValue(null);
      vi.mocked(sendTestEmailJob).mockResolvedValue({
        status: 'sent',
        result: { to: 'operator@revamp.io', from: 'x', subject: 's', simulated: true as const },
      });

      const res = await request(app).post(`/api/v1/outreach/${leadId}/test`).send(draft);

      expect(res.status).toBe(200);
      expect(activeContactRight).not.toHaveBeenCalled();
    });

    it.each(['SENT', 'REJECTED', 'SCHEDULED'])(
      'does not gate a test send on the lead status (%s)',
      async (status) => {
        mockLead({ _id: leadId, status });
        vi.mocked(sendTestEmailJob).mockResolvedValue({
          status: 'sent',
          result: { to: 'operator@revamp.io', from: 'f', subject: 's', simulated: true },
        });

        const res = await request(app).post(`/api/v1/outreach/${leadId}/test`).send(draft);

        expect(res.status).toBe(200);
        expectNothingChanged();
      },
    );

    it('returns 409 SENDER_NOT_CONFIGURED and queues nothing when the studio has no sender (REV-221)', async () => {
      vi.mocked(requireSender).mockRejectedValue(
        new AppError(409, 'SENDER_NOT_CONFIGURED', 'This studio has no sender yet.'),
      );

      const res = await request(app).post(`/api/v1/outreach/${leadId}/test`).send(draft);

      expect(res.status).toBe(409);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('SENDER_NOT_CONFIGURED');
      expect(sendTestEmailJob).not.toHaveBeenCalled();
      expectNothingChanged();
    });

    it('returns 409 when the worker reports that the sender went away in the meantime', async () => {
      vi.mocked(sendTestEmailJob).mockResolvedValue({
        status: 'failed',
        reason: 'SENDER_NOT_CONFIGURED: this studio has no sender',
      });

      const res = await request(app).post(`/api/v1/outreach/${leadId}/test`).send(draft);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('SENDER_NOT_CONFIGURED');
    });

    it('returns 502 EMAIL_SEND_FAILED with the provider error when the send fails', async () => {
      vi.mocked(sendTestEmailJob).mockResolvedValue({
        status: 'failed',
        reason: 'render exploded',
      });

      const res = await request(app).post(`/api/v1/outreach/${leadId}/test`).send(draft);

      expect(res.status).toBe(502);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('EMAIL_SEND_FAILED');
      expect(res.body.error.message).toContain('render exploded');
      expectNothingChanged();
    });

    it('returns 504 EMAIL_TEST_TIMEOUT when no worker sends it in time', async () => {
      vi.mocked(sendTestEmailJob).mockResolvedValue({ status: 'timeout' });

      const res = await request(app).post(`/api/v1/outreach/${leadId}/test`).send(draft);

      expect(res.status).toBe(504);
      expect(res.body.error.code).toBe('EMAIL_TEST_TIMEOUT');
    });

    it('returns 404 for an unknown lead', async () => {
      mockLead(null);

      const res = await request(app).post(`/api/v1/outreach/${leadId}/test`).send(draft);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('LEAD_NOT_FOUND');
      expect(sendTestEmailJob).not.toHaveBeenCalled();
    });

    it('returns 400 for an invalid lead id', async () => {
      const res = await request(app).post('/api/v1/outreach/lead-123/test').send(draft);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_ID');
      expect(sendTestEmailJob).not.toHaveBeenCalled();
    });

    it('returns 400 when the test email format is invalid', async () => {
      const res = await request(app)
        .post(`/api/v1/outreach/${leadId}/test`)
        .send({ ...draft, testEmail: 'not-an-email' });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(sendTestEmailJob).not.toHaveBeenCalled();
    });

    it('returns 400 when the draft is missing', async () => {
      const res = await request(app)
        .post(`/api/v1/outreach/${leadId}/test`)
        .send({ testEmail: 'operator@revamp.io' });

      expect(res.status).toBe(400);
      expect(sendTestEmailJob).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/v1/outreach/sender and /:id/outbox (REV-221)', () => {
    const leadId = new mongoose.Types.ObjectId().toString();
    const sentAt = new Date('2026-11-25T10:00:00.000Z');
    const mockLead = (lead: Record<string, unknown> | null) =>
      vi.spyOn(Lead, 'findById').mockReturnValue({ exec: vi.fn().mockResolvedValue(lead) } as any);
    const mockCampaign = (campaign: Record<string, unknown> | null) =>
      vi
        .spyOn(EmailCampaign, 'findOne')
        .mockReturnValue({ lean: () => ({ exec: vi.fn().mockResolvedValue(campaign) }) } as any);
    const outbox = {
      from: '"Studio A" <a@studio-a.test>',
      to: 'owner@business.com',
      subject: 'Hello',
      headers: new Map([['List-Unsubscribe-Post', 'List-Unsubscribe=One-Click']]),
      html: '<p>Hi</p>',
      text: 'Hi',
    };

    it('GET /sender answers the caller studio sender', async () => {
      vi.mocked(readSender).mockResolvedValue({
        configured: true,
        name: 'Studio A',
        address: 'a@studio-a.test',
      });
      const res = await request(app).get('/api/v1/outreach/sender');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        success: true,
        data: { configured: true, name: 'Studio A', address: 'a@studio-a.test' },
      });
      expect(readSender).toHaveBeenCalledWith('5eed00000000000000000002');
    });

    it('returns the stored message, simulated, with the headers as a plain object', async () => {
      mockLead({ _id: leadId });
      mockCampaign({ leadId, outbox, deliveryMode: 'SIMULATED', sentAt, updatedAt: sentAt });
      const res = await request(app).get(`/api/v1/outreach/${leadId}/outbox`);
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({
        from: outbox.from,
        to: outbox.to,
        subject: 'Hello',
        headers: { 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
        html: '<p>Hi</p>',
        text: 'Hi',
        deliveryMode: 'SIMULATED',
        sentAt: sentAt.toISOString(),
      });
    });

    it('returns 404 OUTBOX_NOT_FOUND for a campaign without an outbox and for a lead without a campaign', async () => {
      mockLead({ _id: leadId });
      mockCampaign({ leadId, updatedAt: sentAt });
      const noOutbox = await request(app).get(`/api/v1/outreach/${leadId}/outbox`);
      expect(noOutbox.status).toBe(404);
      expect(noOutbox.body.error.code).toBe('OUTBOX_NOT_FOUND');
      mockCampaign(null);
      const noCampaign = await request(app).get(`/api/v1/outreach/${leadId}/outbox`);
      expect(noCampaign.status).toBe(404);
      expect(noCampaign.body.error.code).toBe('OUTBOX_NOT_FOUND');
    });

    it('returns 404 LEAD_NOT_FOUND for an unknown lead and 400 INVALID_ID for a bad id', async () => {
      mockLead(null);
      const missing = await request(app).get(`/api/v1/outreach/${leadId}/outbox`);
      expect(missing.status).toBe(404);
      expect(missing.body.error.code).toBe('LEAD_NOT_FOUND');
      const bad = await request(app).get('/api/v1/outreach/lead-123/outbox');
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe('INVALID_ID');
    });

    it('GET outbox writes nothing', async () => {
      mockLead({ _id: leadId });
      mockCampaign({ leadId, outbox, deliveryMode: 'SIMULATED', sentAt, updatedAt: sentAt });
      await request(app).get(`/api/v1/outreach/${leadId}/outbox`);
      expect(Lead.findOneAndUpdate).not.toHaveBeenCalled();
      expect(Lead.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(Lead.updateOne).not.toHaveBeenCalled();
      expect(EmailCampaign.findOneAndUpdate).not.toHaveBeenCalled();
      expect(EmailCampaign.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/v1/mvp/generate', () => {
    const auditId = new mongoose.Types.ObjectId().toString();
    const leadId = new mongoose.Types.ObjectId().toString();

    const mockLeadWithStatus = (status: string) => {
      vi.spyOn(Audit, 'findById').mockReturnValue({
        exec: vi.fn().mockResolvedValue({ _id: auditId, leadId, status: 'COMPLETED' }),
      } as any);
      // The shared generation-audit rule (@revamp/db, REV-68) gives a completed audit back as it is
      vi.mocked(findGenerationAuditForLead).mockResolvedValue({
        _id: auditId,
        leadId,
        status: 'COMPLETED',
      } as never);
      // The id sent is an audit id, so it is no lead (REV-208); the audit's lead is found next
      vi.spyOn(Lead, 'findById')
        .mockReset()
        .mockReturnValueOnce({ exec: vi.fn().mockResolvedValue(null) } as any)
        .mockReturnValue({
          exec: vi
            .fn()
            .mockResolvedValue({ _id: leadId, businessName: 'Dr. Smile Clinic', status }),
        } as any);
      // The studio's leads that read the audit: the audit's own lead (REV-209)
      vi.spyOn(Lead, 'find').mockReturnValue({
        limit: vi.fn().mockReturnValue({
          exec: vi
            .fn()
            .mockResolvedValue([{ _id: leadId, businessName: 'Dr. Smile Clinic', status }]),
        }),
      } as any);
      vi.spyOn(Lead, 'findOneAndUpdate').mockReturnValue({
        exec: vi.fn().mockResolvedValue({ _id: leadId, status: 'GENERATING' }),
      } as any);
    };

    beforeEach(() => {
      vi.mocked(addAiGenerationJob).mockClear();
    });

    it('should validate auditId, update Lead status to GENERATING, enqueue ai-gen job, and return 202', async () => {
      mockLeadWithStatus('AUDITED');

      const res = await request(app).post('/api/v1/mvp/generate').send({ auditId });

      expect(res.status).toBe(202);
      expect(res.body.success).toBe(true);
      expect(res.body.data.status).toBe('GENERATING');
      expect(res.body.data.leadId).toBe(leadId);
      expect(res.body.data.jobId).toBe('mock-ai-job-1');
      // Atomic: only a lead still in the status that was checked moves to GENERATING (REV-62)
      expect(Lead.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: leadId, status: 'AUDITED' },
        { $set: { status: 'GENERATING' }, $unset: { generationError: '', generationFailure: '' } },
      );
      expect(addAiGenerationJob).toHaveBeenCalledWith({
        leadId,
        tenantId: '5eed00000000000000000002',
        auditId,
        forceRegenerate: false,
        previousStatus: 'AUDITED',
      });
    });

    it.each(['NEEDS_APPROVAL'])(
      'should regenerate the MVP of a %s lead when forceRegenerate is set (REV-31)',
      async (status) => {
        mockLeadWithStatus(status);

        const res = await request(app)
          .post('/api/v1/mvp/generate')
          .send({ auditId, forceRegenerate: true });

        expect(res.status).toBe(202);
        expect(addAiGenerationJob).toHaveBeenCalledWith({
          leadId,
          tenantId: '5eed00000000000000000002',
          auditId,
          forceRegenerate: true,
          previousStatus: status,
        });
      },
    );

    it('should return 409 and enqueue nothing when the lead changes before it is claimed (REV-62)', async () => {
      mockLeadWithStatus('AUDITED');
      vi.mocked(Lead.findOneAndUpdate).mockReturnValue({
        exec: vi.fn().mockResolvedValue(null),
      } as any);

      const res = await request(app).post('/api/v1/mvp/generate').send({ auditId });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('MVP_GENERATION_NOT_ALLOWED');
      expect(addAiGenerationJob).not.toHaveBeenCalled();
    });

    it('should return 409 when the lead already has an MVP and forceRegenerate is not set', async () => {
      mockLeadWithStatus('NEEDS_APPROVAL');

      const res = await request(app).post('/api/v1/mvp/generate').send({ auditId });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('MVP_ALREADY_GENERATED');
      expect(res.body.error.details).toEqual({ status: 'NEEDS_APPROVAL' });
      expect(Lead.findOneAndUpdate).not.toHaveBeenCalled();
      expect(addAiGenerationJob).not.toHaveBeenCalled();
    });

    it.each([
      'SCHEDULED',
      'SENT',
      'OPENED',
      'CLICKED',
      'ENGAGED',
      'REJECTED',
      'UNSUBSCRIBED',
      'GENERATING',
      'AUDITING',
    ])('should return 409 for a %s lead even with forceRegenerate (REV-31)', async (status) => {
      mockLeadWithStatus(status);

      const res = await request(app)
        .post('/api/v1/mvp/generate')
        .send({ auditId, forceRegenerate: true });

      expect(res.status).toBe(409);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('MVP_GENERATION_NOT_ALLOWED');
      expect(res.body.error.details).toEqual({ status });
      expect(Lead.findOneAndUpdate).not.toHaveBeenCalled();
      expect(addAiGenerationJob).not.toHaveBeenCalled();
    });

    describe('audit resolution when the lead has several audits (REV-55)', () => {
      const newestAuditId = new mongoose.Types.ObjectId().toString();

      /** Audit.findById answers the id sent; `findGenerationAuditForLead` is the lead's own completed audit, else its business's */
      const mockAudits = (byId: unknown, newest: unknown) => {
        mockLeadWithStatus('NEEDS_APPROVAL');
        vi.spyOn(Audit, 'findById').mockReturnValue({
          exec: vi.fn().mockResolvedValue(byId),
        } as any);
        vi.mocked(findGenerationAuditForLead).mockResolvedValue(newest as never);
      };

      it("uses the lead's newest completed audit when the dashboard sends the lead id", async () => {
        // The id sent is a lead: Lead.findById answers it, so no audit is looked up by that id (REV-208)
        mockLeadWithStatus('NEEDS_APPROVAL');
        vi.spyOn(Lead, 'findById')
          .mockReset()
          .mockReturnValue({
            exec: vi.fn().mockResolvedValue({
              _id: leadId,
              businessName: 'Dr. Smile Clinic',
              status: 'NEEDS_APPROVAL',
            }),
          } as any);
        vi.mocked(findGenerationAuditForLead).mockResolvedValue({
          _id: newestAuditId,
          leadId,
          status: 'COMPLETED',
        } as never);

        const res = await request(app)
          .post('/api/v1/mvp/generate')
          .send({ auditId: leadId, forceRegenerate: true });

        expect(res.status).toBe(202);
        expect(res.body.data.auditId).toBe(newestAuditId);
        expect(findGenerationAuditForLead).toHaveBeenCalledWith(
          expect.objectContaining({ _id: leadId }),
        );
        expect(addAiGenerationJob).toHaveBeenCalledWith(
          expect.objectContaining({ leadId, auditId: newestAuditId }),
        );
      });

      it("builds a lead that took another studio's audit from that audit, for the asking lead (REV-208)", async () => {
        const askingLead = new mongoose.Types.ObjectId().toString();
        const sharedAuditId = new mongoose.Types.ObjectId().toString();
        vi.spyOn(Lead, 'findById')
          .mockReset()
          .mockReturnValue({
            exec: vi.fn().mockResolvedValue({
              _id: askingLead,
              businessName: 'Dr. Smile Clinic',
              status: 'AUDITED',
            }),
          } as any);
        vi.spyOn(Lead, 'findOneAndUpdate').mockReturnValue({
          exec: vi.fn().mockResolvedValue({ _id: askingLead, status: 'GENERATING' }),
        } as any);
        // The audit was run by another studio's lead
        vi.mocked(findGenerationAuditForLead).mockResolvedValue({
          _id: sharedAuditId,
          leadId: new mongoose.Types.ObjectId(),
          status: 'COMPLETED',
        } as never);

        const res = await request(app).post('/api/v1/mvp/generate').send({ auditId: askingLead });

        expect(res.status).toBe(202);
        expect(res.body.data.leadId).toBe(askingLead);
        expect(Lead.findOneAndUpdate).toHaveBeenCalledWith(
          { _id: askingLead, status: 'AUDITED' },
          expect.anything(),
        );
        expect(addAiGenerationJob).toHaveBeenCalledWith(
          expect.objectContaining({ leadId: askingLead, auditId: sharedAuditId }),
        );
      });

      it("generates for the lead named in the request even when the audit id is another studio's (REV-208 review)", async () => {
        const askingLead = new mongoose.Types.ObjectId().toString();
        const sharedAuditId = new mongoose.Types.ObjectId().toString();
        vi.spyOn(Lead, 'findById')
          .mockReset()
          .mockReturnValue({
            exec: vi.fn().mockResolvedValue({
              _id: askingLead,
              businessName: 'Dr. Smile Clinic',
              status: 'AUDITED',
            }),
          } as any);
        vi.spyOn(Audit, 'findById').mockReturnValue({
          exec: vi.fn().mockResolvedValue({
            _id: sharedAuditId,
            leadId: new mongoose.Types.ObjectId(),
            status: 'COMPLETED',
          }),
        } as any);
        vi.mocked(findGenerationAuditForLead).mockResolvedValue({
          _id: sharedAuditId,
          leadId: new mongoose.Types.ObjectId(),
          status: 'COMPLETED',
        } as never);
        vi.spyOn(Lead, 'findOneAndUpdate').mockReturnValue({
          exec: vi.fn().mockResolvedValue({ _id: askingLead, status: 'GENERATING' }),
        } as any);

        const res = await request(app)
          .post('/api/v1/mvp/generate')
          .send({ auditId: sharedAuditId, leadId: askingLead });

        expect(res.status).toBe(202);
        expect(res.body.data.leadId).toBe(askingLead);
        expect(Lead.findOneAndUpdate).toHaveBeenCalledWith(
          { _id: askingLead, status: 'AUDITED' },
          expect.anything(),
        );
        expect(addAiGenerationJob).toHaveBeenCalledWith(
          expect.objectContaining({ leadId: askingLead, auditId: sharedAuditId }),
        );
      });

      it('never builds from a failed audit when a newer completed one exists', async () => {
        mockAudits(
          { _id: auditId, leadId, status: 'FAILED' },
          { _id: newestAuditId, leadId, status: 'COMPLETED' },
        );

        const res = await request(app)
          .post('/api/v1/mvp/generate')
          .send({ auditId, forceRegenerate: true });

        expect(res.status).toBe(202);
        expect(addAiGenerationJob).toHaveBeenCalledWith(
          expect.objectContaining({ auditId: newestAuditId }),
        );
      });

      it('returns 404 and enqueues nothing when the lead has no completed audit', async () => {
        mockAudits({ _id: auditId, leadId, status: 'FAILED' }, null);

        const res = await request(app).post('/api/v1/mvp/generate').send({ auditId });

        expect(res.status).toBe(404);
        expect(res.body.error).toEqual({
          code: 'NO_COMPLETED_AUDIT',
          message: 'No completed audit found for this lead',
        });
        expect(addAiGenerationJob).not.toHaveBeenCalled();
      });
    });

    it('should return 400 when auditId is missing', async () => {
      const res = await request(app).post('/api/v1/mvp/generate').send({});
      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });

    it('should return 400 when forceRegenerate is not a boolean', async () => {
      const res = await request(app)
        .post('/api/v1/mvp/generate')
        .send({ auditId, forceRegenerate: 'yes' });
      expect(res.status).toBe(400);
    });

    it('should pass the chosen provider and model to the ai-gen job (REV-32)', async () => {
      mockLeadWithStatus('AUDITED');

      const res = await request(app)
        .post('/api/v1/mvp/generate')
        .send({ auditId, provider: 'claude-cli', model: 'opus' });

      expect(res.status).toBe(202);
      expect(addAiGenerationJob).toHaveBeenCalledWith({
        leadId,
        tenantId: '5eed00000000000000000002',
        auditId,
        forceRegenerate: false,
        previousStatus: 'AUDITED',
        provider: 'claude-cli',
        model: 'opus',
      });
    });

    it("should pass the operator's locale to the ai-gen job, and refuse an unknown one (REV-162)", async () => {
      mockLeadWithStatus('NEEDS_APPROVAL');
      const res = await request(app)
        .post('/api/v1/mvp/generate')
        .send({ auditId, forceRegenerate: true, operatorLocale: 'ru' });
      expect(res.status).toBe(202);
      expect(addAiGenerationJob).toHaveBeenCalledWith(
        expect.objectContaining({ operatorLocale: 'ru' }),
      );

      const bad = await request(app)
        .post('/api/v1/mvp/generate')
        .send({ auditId, forceRegenerate: true, operatorLocale: 'de' });
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('should pass a provider without a model, leaving the model to the worker (REV-32)', async () => {
      mockLeadWithStatus('NEEDS_APPROVAL');

      const res = await request(app)
        .post('/api/v1/mvp/generate')
        .send({ auditId, forceRegenerate: true, provider: 'anthropic' });

      expect(res.status).toBe(202);
      expect(addAiGenerationJob).toHaveBeenCalledWith(
        expect.objectContaining({ provider: 'anthropic', forceRegenerate: true }),
      );
      expect(vi.mocked(addAiGenerationJob).mock.calls[0]![0]).not.toHaveProperty('model');
    });

    it.each([
      [{ provider: 'llama' }],
      [{ provider: 'openai', model: 'claude-opus-5' }],
      [{ provider: 'claude-cli', model: 'gpt-4o' }],
      [{ model: 'sonnet' }],
    ])(
      'should return 400 for an unknown provider or a mismatched model: %j (REV-32)',
      async (choice) => {
        mockLeadWithStatus('AUDITED');

        const res = await request(app)
          .post('/api/v1/mvp/generate')
          .send({ auditId, ...choice });

        expect(res.status).toBe(400);
        expect(addAiGenerationJob).not.toHaveBeenCalled();
      },
    );

    it('ignores a layout an old client sends: every MVP is designed by the model (REV-141)', async () => {
      mockLeadWithStatus('AUDITED');
      const res = await request(app)
        .post('/api/v1/mvp/generate')
        .send({ auditId, layout: 'split' });
      expect(res.status).toBe(202);
      expect(vi.mocked(addAiGenerationJob).mock.calls.at(-1)![0]).not.toHaveProperty('layout');
    });

    it("GET /mvp/:id never matches an audit id: several studios' MVPs can be built from one shared audit (REV-208 review)", async () => {
      const id = new mongoose.Types.ObjectId().toString();
      const find = vi.spyOn(MvpProject, 'findOne').mockReturnValue({
        exec: vi
          .fn()
          .mockResolvedValue({ _id: id, leadId, fullPreviewUrl: 'http://s3/v/a/index.html' }),
      } as any);
      expect((await request(app).get(`/api/v1/mvp/${id}`)).status).toBe(200);
      expect(find).toHaveBeenCalledWith({ $or: [{ _id: id }, { leadId: id }] });
    });

    it("GET /mvp/:id still answers an MVP stored with the previous generator's fields (REV-141)", async () => {
      const id = new mongoose.Types.ObjectId().toString();
      vi.spyOn(MvpProject, 'findOne').mockReturnValue({
        exec: vi.fn().mockResolvedValue({
          _id: id,
          leadId,
          fullPreviewUrl: 'http://s3/v/old/index.html',
          layout: { variant: 'bento', reasons: [] },
          colorPalette: { primary: '#123456', secondary: '#ffffff', accent: '#123456' },
          rebuild: { coverage: 0.9 },
        }),
      } as any);
      const res = await request(app).get(`/api/v1/mvp/${id}`);
      expect(res.status).toBe(200);
      expect(res.body.data.leadId).toBe(leadId);
    });

    it('should reject the removed mock provider (REV-45)', async () => {
      mockLeadWithStatus('AUDITED');
      const res = await request(app)
        .post('/api/v1/mvp/generate')
        .send({ auditId, provider: 'mock' });
      expect(res.status).toBe(400);
      expect(addAiGenerationJob).not.toHaveBeenCalled();
    });

    it('should return 404 when audit is not found', async () => {
      vi.spyOn(Audit, 'findById').mockReturnValue({ exec: vi.fn().mockResolvedValue(null) } as any);
      vi.spyOn(Audit, 'findOne').mockReturnValue({
        sort: vi.fn().mockReturnValue({ exec: vi.fn().mockResolvedValue(null) }),
      } as any);

      const res = await request(app).post('/api/v1/mvp/generate').send({ auditId });
      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
    });

    it('should return 404 when the audit has no lead', async () => {
      vi.spyOn(Audit, 'findById').mockReturnValue({
        exec: vi.fn().mockResolvedValue({ _id: auditId, leadId, status: 'COMPLETED' }),
      } as any);
      vi.spyOn(Lead, 'findById').mockReturnValue({ exec: vi.fn().mockResolvedValue(null) } as any);
      // No lead of the studio reads the audit (its lead is gone or another studio's) (REV-209)
      vi.spyOn(Lead, 'find').mockReturnValue({
        limit: vi.fn().mockReturnValue({ exec: vi.fn().mockResolvedValue([]) }),
      } as any);

      const res = await request(app)
        .post('/api/v1/mvp/generate')
        .send({ auditId, forceRegenerate: true });
      expect(res.status).toBe(404);
      expect(addAiGenerationJob).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/v1/mvp/providers (REV-32)', () => {
    const capabilities = {
      checkedAt: '2026-09-26T12:00:00.000Z',
      defaultProvider: 'claude-cli',
      defaultModel: 'sonnet',
      providers: [
        { id: 'anthropic', available: false, reason: 'missing_api_key' },
        { id: 'openai', available: true },
        { id: 'gemini', available: false, reason: 'missing_api_key' },
        { id: 'claude-cli', available: true },
      ],
    };

    it('should return every provider with the worker-reported availability and default', async () => {
      const get = vi.spyOn(redisConnection, 'get').mockResolvedValue(JSON.stringify(capabilities));

      const res = await request(app).get('/api/v1/mvp/providers');

      expect(res.status).toBe(200);
      expect(get).toHaveBeenCalledWith(LLM_CAPABILITIES_REDIS_KEY);
      expect(res.body.data.workersOnline).toBe(true);
      expect(res.body.data.defaultProvider).toBe('claude-cli');
      expect(res.body.data.defaultModel).toBe('sonnet');
      const byId = Object.fromEntries(res.body.data.providers.map((p: any) => [p.id, p]));
      expect(Object.keys(byId)).toEqual(['anthropic', 'openai', 'gemini', 'claude-cli']);
      expect(byId['anthropic']).toMatchObject({ available: false, reason: 'missing_api_key' });
      expect(byId['claude-cli']).toMatchObject({ available: true, local: true });
      expect(byId['claude-cli'].models.map((m: any) => m.id)).toEqual(['sonnet', 'opus', 'haiku']);
    });

    it('should mark every provider unavailable when no worker has reported', async () => {
      vi.spyOn(redisConnection, 'get').mockResolvedValue(null);

      const res = await request(app).get('/api/v1/mvp/providers');

      expect(res.status).toBe(200);
      expect(res.body.data.workersOnline).toBe(false);
      expect(res.body.data.defaultProvider).toBeUndefined();
      expect(
        res.body.data.providers.every((p: any) => !p.available && p.reason === 'workers_offline'),
      ).toBe(true);
    });

    it('should still answer when Redis fails', async () => {
      vi.spyOn(redisConnection, 'get').mockRejectedValue(new Error('ECONNREFUSED'));

      const res = await request(app).get('/api/v1/mvp/providers');

      expect(res.status).toBe(200);
      expect(res.body.data.workersOnline).toBe(false);
    });

    it('should offer no mock provider and no default when the workers have none configured (REV-45)', async () => {
      vi.spyOn(redisConnection, 'get').mockResolvedValue(
        JSON.stringify({ checkedAt: capabilities.checkedAt, providers: capabilities.providers }),
      );

      const res = await request(app).get('/api/v1/mvp/providers');

      expect(res.body.data.workersOnline).toBe(true);
      expect(res.body.data.defaultProvider).toBeUndefined();
      expect(res.body.data.defaultModel).toBeUndefined();
      expect(res.body.data.providers.map((p: any) => p.id)).not.toContain('mock');
    });
  });

  describe('GET /api/v1/mvp/:id', () => {
    it('should return the MVP project looked up by id or lead (never by audit, REV-208)', async () => {
      const leadId = new mongoose.Types.ObjectId().toString();
      const project = { leadId, fullPreviewUrl: 'http://minio/revamp-demos/v/smile/index.html' };
      const findOne = vi
        .spyOn(MvpProject, 'findOne')
        .mockReturnValue({ exec: vi.fn().mockResolvedValue(project) } as any);

      const res = await request(app).get(`/api/v1/mvp/${leadId}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual(project);
      expect(findOne).toHaveBeenCalledWith({ $or: [{ _id: leadId }, { leadId }] });
    });

    it('should look up a slug by previewSlug', async () => {
      const findOne = vi.spyOn(MvpProject, 'findOne').mockReturnValue({
        exec: vi.fn().mockResolvedValue({ previewSlug: 'smile-1' }),
      } as any);

      const res = await request(app).get('/api/v1/mvp/smile-1');

      expect(res.status).toBe(200);
      expect(findOne).toHaveBeenCalledWith({ previewSlug: 'smile-1' });
    });

    it.each([new mongoose.Types.ObjectId().toString(), 'unknown-slug'])(
      'should return 404 instead of a made-up preview when no MVP exists (%s) (REV-45)',
      async (id) => {
        vi.spyOn(MvpProject, 'findOne').mockReturnValue({
          exec: vi.fn().mockResolvedValue(null),
        } as any);

        const res = await request(app).get(`/api/v1/mvp/${id}`);

        expect(res.status).toBe(404);
        expect(res.body.success).toBe(false);
        expect(res.body.error).toEqual({ code: 'MVP_NOT_FOUND', message: 'MVP not found' });
        expect(res.body.data).toBeUndefined();
      },
    );

    it('should return 500 when the lookup fails', async () => {
      vi.spyOn(MvpProject, 'findOne').mockReturnValue({
        exec: vi.fn().mockRejectedValue(new Error('db down')),
      } as any);
      const res = await request(app).get('/api/v1/mvp/some-slug');
      expect(res.status).toBe(500);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('INTERNAL');
    });
  });

  describe('GET /api/v1/mvp/preview/:slug', () => {
    it('should redirect to the stored preview', async () => {
      vi.spyOn(MvpProject, 'findOne').mockReturnValue({
        exec: vi
          .fn()
          .mockResolvedValue({ fullPreviewUrl: 'http://minio/revamp-demos/smile/index.html' }),
      } as any);
      const res = await request(app).get('/api/v1/mvp/preview/smile');
      expect(res.status).toBe(302);
      expect(res.headers['location']).toBe('http://minio/revamp-demos/smile/index.html');
    });

    it('should return 404 in the standard error format for an unknown slug (REV-63)', async () => {
      vi.spyOn(MvpProject, 'findOne').mockReturnValue({
        exec: vi.fn().mockResolvedValue(null),
      } as any);
      const res = await request(app).get('/api/v1/mvp/preview/missing');
      expect(res.status).toBe(404);
      expect(res.body).toEqual({
        success: false,
        error: { code: 'PREVIEW_NOT_FOUND', message: 'Preview not found' },
      });
    });
  });

  describe('changes to a model-designed MVP (REV-139)', () => {
    const projectId = new mongoose.Types.ObjectId().toString();
    const leadId = new mongoose.Types.ObjectId().toString();
    const versions = [
      {
        n: 1,
        kind: 'generate',
        storagePath: 'v/s/versions/1.html',
        createdAt: '2026-10-10T10:00:00.000Z',
      },
      {
        n: 2,
        kind: 'change',
        instruction: 'ciemniej',
        storagePath: 'v/s/versions/2.html',
        createdAt: '2026-10-10T11:00:00.000Z',
      },
    ];
    const project = { _id: projectId, leadId, page: '<!DOCTYPE html><html></html>', versions };
    const saved = { ...project, editedAt: '2026-10-10T12:00:00.000Z' };
    const colors = {
      primary: '#0a5c8a',
      accent: '#f2a900',
      bg: '#ffffff',
      surface: '#ffffff',
      text: '#222222',
    };
    const mockProject = (...docs: unknown[]) => {
      const spy = vi.spyOn(MvpProject, 'findById');
      for (const doc of docs)
        spy.mockReturnValueOnce({ exec: vi.fn().mockResolvedValue(doc) } as any);
      return spy;
    };
    const mockLead = (status: string | null) =>
      vi.spyOn(Lead, 'findById').mockReturnValue({
        exec: vi.fn().mockResolvedValue(status ? { _id: leadId, status } : null),
      } as any);
    const edit = (id = projectId) =>
      request(app).post(`/api/v1/mvp/${id}/edit`).send({ instruction: '  Krótszy nagłówek ' });
    const tokens = (body: unknown, id = projectId) =>
      request(app)
        .patch(`/api/v1/mvp/${id}/tokens`)
        .send(body as object);
    const restore = (n: string | number, id = projectId) =>
      request(app).post(`/api/v1/mvp/${id}/versions/${n}/restore`);

    beforeEach(() => {
      vi.mocked(runMvpPageJob).mockReset();
    });

    describe('POST /mvp/:id/edit', () => {
      it("passes the operator's locale to the page job, and refuses an unknown one (REV-162)", async () => {
        mockProject(project, saved);
        mockLead('NEEDS_APPROVAL');
        vi.mocked(runMvpPageJob).mockResolvedValue({
          status: 'done',
          result: { applied: true, version: 3 },
        });

        const res = await request(app)
          .post(`/api/v1/mvp/${projectId}/edit`)
          .send({ instruction: 'Krótszy nagłówek', operatorLocale: 'pl' });
        expect(res.status).toBe(200);
        expect(runMvpPageJob).toHaveBeenCalledWith(
          {
            mvpProjectId: projectId,
            tenantId: '5eed00000000000000000002',
            action: 'change',
            instruction: 'Krótszy nagłówek',
            operatorLocale: 'pl',
          },
          420_000,
        );

        const bad = await request(app)
          .post(`/api/v1/mvp/${projectId}/edit`)
          .send({ instruction: 'Krótszy nagłówek', operatorLocale: 'de' });
        expect(bad.status).toBe(400);
        expect(bad.body.error.code).toBe('VALIDATION_ERROR');
      });

      it('runs the change on the workers, waits up to 7 min and returns the result with the saved MVP', async () => {
        mockProject(project, saved);
        mockLead('NEEDS_APPROVAL');
        vi.mocked(runMvpPageJob).mockResolvedValue({
          status: 'done',
          result: { applied: true, version: 3 },
        });

        const res = await edit();

        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ applied: true, version: 3, mvp: saved });
        expect(runMvpPageJob).toHaveBeenCalledWith(
          {
            mvpProjectId: projectId,
            tenantId: '5eed00000000000000000002',
            action: 'change',
            instruction: 'Krótszy nagłówek',
          },
          420_000,
        );
        expect(addAiGenerationJob).not.toHaveBeenCalled();
        expect(Lead.findOneAndUpdate).not.toHaveBeenCalled();
      });

      it('answers 200 when nothing changed', async () => {
        mockProject(project, project);
        mockLead('NEEDS_APPROVAL');
        vi.mocked(runMvpPageJob).mockResolvedValue({
          status: 'done',
          result: { applied: false, reason: 'unchanged' },
        });
        const res = await edit();
        expect(res.status).toBe(200);
        expect(res.body.message).toBe('Nothing was changed');
        expect(res.body.data).toMatchObject({ applied: false, reason: 'unchanged' });
      });

      it('answers 502 MVP_EDIT_FAILED with the reason and the problems when the model gave no page', async () => {
        mockProject(project);
        mockLead('NEEDS_APPROVAL');
        const problems = [{ code: 'page:script', message: 'a script' }];
        vi.mocked(runMvpPageJob).mockResolvedValue({
          status: 'done',
          result: { applied: false, reason: 'invalid_page', message: 'rejected twice', problems },
        });
        const res = await edit();
        expect(res.status).toBe(502);
        expect(res.body.error).toMatchObject({
          code: 'MVP_EDIT_FAILED',
          details: { reason: 'invalid_page', problems },
        });
        expect(res.body.error.message).toContain('rejected twice');
      });

      it('answers 502 when the job failed and 504 when it timed out', async () => {
        mockProject(project);
        mockLead('NEEDS_APPROVAL');
        vi.mocked(runMvpPageJob).mockResolvedValueOnce({
          status: 'failed',
          reason: 'The MVP cannot be changed while the lead is GENERATING.',
        });
        const failed = await edit();
        expect(failed.status).toBe(502);
        expect(failed.body.error.message).toContain('GENERATING');

        mockProject(project);
        vi.mocked(runMvpPageJob).mockResolvedValueOnce({ status: 'timeout', running: false });
        const late = await edit();
        expect(late.status).toBe(504);
        expect(late.body.error.code).toBe('MVP_EDIT_TIMEOUT');
        expect(late.body.error.message).toContain('was not applied');

        // A job still publishing when the API stops waiting may yet go live: the answer must not say it was not applied
        mockProject(project);
        vi.mocked(runMvpPageJob).mockResolvedValueOnce({ status: 'timeout', running: true });
        const running = await edit();
        expect(running.status).toBe(504);
        expect(running.body.error.code).toBe('MVP_EDIT_TIMEOUT');
        expect(running.body.error.message).toContain('may still be published');
        expect(running.body.error.message).not.toContain('was not applied');
      });

      it('answers 400 for an instruction that is too short', async () => {
        const res = await request(app)
          .post(`/api/v1/mvp/${projectId}/edit`)
          .send({ instruction: 'x' });
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_ERROR');
        expect(runMvpPageJob).not.toHaveBeenCalled();
      });
    });

    describe('PATCH /mvp/:id/tokens', () => {
      it('runs the palette and fonts on the workers and returns the saved MVP', async () => {
        mockProject(project, saved);
        mockLead('NEEDS_APPROVAL');
        vi.mocked(runMvpPageJob).mockResolvedValue({ status: 'done', result: { applied: true } });

        const res = await tokens({ colors, fonts: null });

        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ applied: true, mvp: saved });
        expect(runMvpPageJob).toHaveBeenCalledWith(
          {
            mvpProjectId: projectId,
            tenantId: '5eed00000000000000000002',
            action: 'controls',
            controls: { colors, fonts: null },
          },
          120_000,
        );
        expect(MvpProject.findByIdAndUpdate).not.toHaveBeenCalled();
      });

      it('answers 400 for text below 4.5:1 on the background, naming colors.text', async () => {
        const res = await tokens({ colors: { ...colors, text: '#777777' } });
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_ERROR');
        expect(res.body.error.message).toContain('colors.text');
        expect(res.body.error.details.issues[0].path).toEqual(['colors', 'text']);
        expect(runMvpPageJob).not.toHaveBeenCalled();
      });

      it.each([
        ['an unlisted font pair', { fonts: { heading: 'Lora', body: 'Inter' } }],
        ['the old palette body', { primaryColor: '#4F46E5' }],
        ['an empty body', {}],
      ])('answers 400 for %s', async (_name, body) => {
        const res = await tokens(body);
        expect(res.status).toBe(400);
        expect(runMvpPageJob).not.toHaveBeenCalled();
      });
    });

    describe('POST /mvp/:id/versions/:n/restore', () => {
      it('runs the restore on the workers and returns the result with the saved MVP', async () => {
        mockProject(project, saved);
        mockLead('NEEDS_APPROVAL');
        vi.mocked(runMvpPageJob).mockResolvedValue({
          status: 'done',
          result: { applied: true, version: 3 },
        });
        const res = await restore(1);
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ applied: true, version: 3, mvp: saved });
        expect(runMvpPageJob).toHaveBeenCalledWith(
          {
            mvpProjectId: projectId,
            tenantId: '5eed00000000000000000002',
            action: 'restore',
            version: 1,
          },
          120_000,
        );
      });

      it.each(['0', 'x', '1.5'])('answers 400 for version %s', async (n) => {
        const res = await restore(n);
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_ERROR');
      });

      it('answers 404 MVP_VERSION_NOT_FOUND for a version that is not listed', async () => {
        mockProject(project);
        mockLead('NEEDS_APPROVAL');
        const res = await restore(9);
        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe('MVP_VERSION_NOT_FOUND');
        expect(runMvpPageJob).not.toHaveBeenCalled();
      });

      it('answers 409 MVP_VERSION_UNUSABLE with the problems when the version no longer fits the audit', async () => {
        mockProject(project);
        mockLead('NEEDS_APPROVAL');
        const problems = [{ code: 'page:placeholder', message: '{{hours}} has no verified value' }];
        vi.mocked(runMvpPageJob).mockResolvedValue({
          status: 'done',
          result: {
            applied: false,
            reason: 'unusable_version',
            message: 'Version 1 no longer fits the audit',
            problems,
          },
        });
        const res = await restore(1);
        expect(res.status).toBe(409);
        expect(res.body.error).toMatchObject({
          code: 'MVP_VERSION_UNUSABLE',
          details: { problems },
        });
      });
    });

    describe('every change', () => {
      const routes = [
        ['edit', (id?: string) => edit(id)],
        ['tokens', (id?: string) => tokens({ fonts: null }, id)],
        ['restore', (id?: string) => restore(1, id)],
      ] as const;

      it.each(routes)('%s answers 400 INVALID_ID for a malformed id', async (_name, call) => {
        const res = await call('not-an-id');
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('INVALID_ID');
      });

      it.each(routes)('%s answers 404 MVP_NOT_FOUND for an unknown MVP', async (_name, call) => {
        mockProject(null);
        const res = await call();
        expect(res.status).toBe(404);
        expect(res.body.error.code).toBe('MVP_NOT_FOUND');
        expect(runMvpPageJob).not.toHaveBeenCalled();
      });

      it.each(routes)(
        '%s answers 409 MVP_PREVIOUS_GENERATOR for an MVP made before the model designed pages',
        async (_name, call) => {
          mockProject({ _id: projectId, leadId, layout: { variant: 'bento', reasons: [] } });
          mockLead('NEEDS_APPROVAL');
          const res = await call();
          expect(res.status).toBe(409);
          expect(res.body.error.code).toBe('MVP_PREVIOUS_GENERATOR');
          expect(runMvpPageJob).not.toHaveBeenCalled();
        },
      );

      it.each(routes)(
        '%s answers 404 LEAD_NOT_FOUND when the lead is gone',
        async (_name, call) => {
          mockProject(project);
          mockLead(null);
          const res = await call();
          expect(res.status).toBe(404);
          expect(res.body.error.code).toBe('LEAD_NOT_FOUND');
        },
      );

      it.each(routes)('%s answers 409 MVP_EDIT_NOT_ALLOWED outside review', async (_name, call) => {
        mockProject(project);
        mockLead('SCHEDULED');
        const res = await call();
        expect(res.status).toBe(409);
        expect(res.body.error).toMatchObject({
          code: 'MVP_EDIT_NOT_ALLOWED',
          details: { status: 'SCHEDULED' },
        });
        expect(runMvpPageJob).not.toHaveBeenCalled();
      });
    });

    it.each([
      ['patch', 'layout', { variant: 'bento' }],
      ['delete', 'design', undefined],
    ] as const)('%s /mvp/:id/%s is gone (404)', async (method, path, body) => {
      const call = request(app)[method](`/api/v1/mvp/${projectId}/${path}`);
      const res = body ? await call.send(body) : await call;
      expect(res.status).toBe(404);
    });
  });

  describe('Unknown route handling', () => {
    it('should return 404 for non-existent endpoint', async () => {
      const res = await request(app).get('/api/v1/non-existent-route');
      expect(res.status).toBe(404);
      expect(res.body).toEqual({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Endpoint not found' },
      });
    });

    it('should return 400 INVALID_JSON for a malformed JSON body (REV-63)', async () => {
      const res = await request(app)
        .post('/api/v1/leads')
        .set('Content-Type', 'application/json')
        .send('{"businessName": ');
      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        success: false,
        error: { code: 'INVALID_JSON', message: 'The request body is not valid JSON' },
      });
    });
  });
});
