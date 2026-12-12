import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TrackingService } from '../tracking.service.js';
import { LEAD_STATUSES } from '@revamp/shared-types';
import { recordBusinessOptOut } from '@revamp/db';
import { Lead } from '../../models/Lead.model.js';
import { EmailCampaign } from '../../models/EmailCampaign.model.js';
import { MvpProject } from '../../models/MvpProject.model.js';
import { AnalyticsEvent } from '../../models/AnalyticsEvent.model.js';
import { queuePartialRefund } from '../partial-refund-enqueue.js';

vi.mock('../../data/tenant-scope.js', async () =>
  (await import('../../__tests__/scope-passthrough.js')).tenantScopeMock(),
);
vi.mock('../../models/Lead.model.js');
vi.mock('../../models/EmailCampaign.model.js');
vi.mock('../../models/MvpProject.model.js');
vi.mock('../../models/AnalyticsEvent.model.js');
vi.mock('../partial-refund-enqueue.js', () => ({
  queuePartialRefund: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@revamp/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@revamp/db')>()),
  recordBusinessOptOut: vi.fn(),
}));

describe('TrackingService (REV-18 Telemetry & Tracking)', () => {
  let service: TrackingService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new TrackingService();
  });

  describe('hashClientIp', () => {
    it('should return empty string if IP is empty or undefined', () => {
      expect(service.hashClientIp('')).toBe('');
    });

    it('should return 32-character hex SHA-256 hash for valid IP', () => {
      const hash1 = service.hashClientIp('192.168.1.1');
      const hash2 = service.hashClientIp('192.168.1.1');
      const hash3 = service.hashClientIp('10.0.0.1');

      expect(hash1).toHaveLength(32);
      expect(hash1).toBe(hash2);
      expect(hash1).not.toBe(hash3);
    });
  });

  describe('recordEmailOpen', () => {
    it('should increment openCount, set openedAt, transition Lead to OPENED, and create AnalyticsEvent', async () => {
      const mockLead = {
        _id: 'lead-001',
        status: 'SENT',
        save: vi.fn().mockResolvedValue(true),
      };

      const mockCampaign = {
        _id: 'camp-001',
        leadId: 'lead-001',
        trackingToken: 'tok-abc',
        metrics: {
          openCount: 0,
          clickCount: 0,
          demoVisitCount: 0,
          totalDwellTimeSeconds: 0,
        },
        save: vi.fn().mockResolvedValue(true),
      };

      vi.spyOn(EmailCampaign, 'findOne').mockReturnValue({
        exec: vi.fn().mockResolvedValue(mockCampaign),
      } as any);

      vi.spyOn(Lead, 'findById').mockReturnValue({
        exec: vi.fn().mockResolvedValue(mockLead),
      } as any);

      vi.spyOn(AnalyticsEvent, 'create').mockResolvedValue({ _id: 'event-1' } as any);

      const res = await service.recordEmailOpen('tok-abc', {
        ip: '127.0.0.1',
        userAgent: 'Mozilla/5.0 ThunderBird',
      });

      expect(res.success).toBe(true);
      expect(mockCampaign.metrics.openCount).toBe(1);
      expect(mockCampaign.metrics.openedAt).toBeDefined();
      expect(mockCampaign.save).toHaveBeenCalled();
      expect(mockLead.status).toBe('OPENED');
      expect(mockLead.save).toHaveBeenCalled();
      expect(AnalyticsEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({
          trackingToken: 'tok-abc',
          eventType: 'open',
          leadId: 'lead-001',
          userAgent: 'Mozilla/5.0 ThunderBird',
        }),
      );
    });

    it('should still record AnalyticsEvent if campaign is not found', async () => {
      vi.spyOn(EmailCampaign, 'findOne').mockReturnValue({
        exec: vi.fn().mockResolvedValue(null),
      } as any);

      vi.spyOn(AnalyticsEvent, 'create').mockResolvedValue({ _id: 'event-2' } as any);

      const res = await service.recordEmailOpen('unknown-tok');
      expect(res.success).toBe(true);
      expect(AnalyticsEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({
          trackingToken: 'unknown-tok',
          eventType: 'open',
        }),
      );
    });
  });

  describe('recordClick', () => {
    it('should increment clickCount, transition Lead to CLICKED, resolve previewUrl from MvpProject, and redirect', async () => {
      const mockLead = {
        _id: 'lead-002',
        status: 'OPENED',
        save: vi.fn().mockResolvedValue(true),
      };

      const mockCampaign = {
        _id: 'camp-002',
        leadId: 'lead-002',
        mvpProjectId: 'mvp-002',
        trackingToken: 'tok-click',
        metrics: {
          openCount: 1,
          clickCount: 0,
          demoVisitCount: 0,
          totalDwellTimeSeconds: 0,
        },
        save: vi.fn().mockResolvedValue(true),
      };

      const mockMvpProject = {
        _id: 'mvp-002',
        fullPreviewUrl: 'http://localhost:9000/revamp-demos/v/dental-preview/index.html',
      };

      vi.spyOn(EmailCampaign, 'findOne').mockReturnValue({
        exec: vi.fn().mockResolvedValue(mockCampaign),
      } as any);

      vi.spyOn(Lead, 'findById').mockReturnValue({
        exec: vi.fn().mockResolvedValue(mockLead),
      } as any);

      vi.spyOn(MvpProject, 'findById').mockReturnValue({
        exec: vi.fn().mockResolvedValue(mockMvpProject),
      } as any);

      vi.spyOn(AnalyticsEvent, 'create').mockResolvedValue({ _id: 'event-3' } as any);

      const res = await service.recordClick('tok-click', {
        ip: '10.0.0.5',
        userAgent: 'Mobile Safari',
      });

      expect(res.success).toBe(true);
      expect(mockCampaign.metrics.clickCount).toBe(1);
      expect(mockLead.status).toBe('CLICKED');
      expect(res.redirectUrl).toBe(
        'http://localhost:9000/revamp-demos/v/dental-preview/index.html?token=tok-click',
      );
      expect(AnalyticsEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({
          trackingToken: 'tok-click',
          eventType: 'click',
          leadId: 'lead-002',
        }),
      );
    });
  });

  describe('recordMvpEvent', () => {
    it('should transition Lead to ENGAGED when dwellTimeSeconds >= 30', async () => {
      const mockLead = {
        _id: 'lead-003',
        status: 'CLICKED',
        tags: [],
        save: vi.fn().mockResolvedValue(true),
      };

      const mockCampaign = {
        _id: 'camp-003',
        leadId: 'lead-003',
        metrics: {
          openCount: 1,
          clickCount: 1,
          demoVisitCount: 1,
          totalDwellTimeSeconds: 15,
        },
        save: vi.fn().mockResolvedValue(true),
      };

      vi.spyOn(EmailCampaign, 'findOne').mockReturnValue({
        exec: vi.fn().mockResolvedValue(mockCampaign),
      } as any);

      vi.spyOn(Lead, 'findById').mockReturnValue({
        exec: vi.fn().mockResolvedValue(mockLead),
      } as any);

      vi.spyOn(AnalyticsEvent, 'create').mockResolvedValue({ _id: 'event-4' } as any);

      const res = await service.recordMvpEvent({
        token: 'tok-engaged',
        eventType: 'dwell_time',
        dwellTimeSeconds: 35,
        scrollDepthPercent: 85,
      });

      expect(res.success).toBe(true);
      expect(res.engaged).toBe(true);
      expect(mockCampaign.metrics.totalDwellTimeSeconds).toBe(35);
      expect(mockLead.status).toBe('ENGAGED');
      expect(mockLead.tags).toContain('engaged_visitor');
      expect(mockLead.save).toHaveBeenCalled();
    });

    it('should transition Lead to ENGAGED when eventType is cta_click or booking_intent', async () => {
      const mockLead = {
        _id: 'lead-004',
        status: 'OPENED',
        tags: [],
        save: vi.fn().mockResolvedValue(true),
      };

      vi.spyOn(EmailCampaign, 'findOne').mockReturnValue({
        exec: vi.fn().mockResolvedValue({
          _id: 'camp-004',
          leadId: 'lead-004',
          metrics: { demoVisitCount: 1 },
          save: vi.fn().mockResolvedValue(true),
        }),
      } as any);

      vi.spyOn(Lead, 'findById').mockReturnValue({
        exec: vi.fn().mockResolvedValue(mockLead),
      } as any);

      vi.spyOn(AnalyticsEvent, 'create').mockResolvedValue({ _id: 'event-5' } as any);

      const res = await service.recordMvpEvent({
        token: 'tok-cta',
        eventType: 'cta_click',
        metadata: { button: 'Book an appointment' },
      });

      expect(res.success).toBe(true);
      expect(res.engaged).toBe(true);
      expect(mockLead.status).toBe('ENGAGED');
    });

    it('should increment demoVisitCount on pageview event', async () => {
      const mockCampaign = {
        _id: 'camp-005',
        metrics: { demoVisitCount: 2 },
        save: vi.fn().mockResolvedValue(true),
      };

      vi.spyOn(EmailCampaign, 'findOne').mockReturnValue({
        exec: vi.fn().mockResolvedValue(mockCampaign),
      } as any);

      vi.spyOn(AnalyticsEvent, 'create').mockResolvedValue({ _id: 'event-6' } as any);

      const res = await service.recordMvpEvent({
        token: 'tok-pv',
        eventType: 'pageview',
      });

      expect(res.success).toBe(true);
      expect(mockCampaign.metrics.demoVisitCount).toBe(3);
    });
  });

  describe('lead transitions follow the state machine (REV-62)', () => {
    const execOf = (value: unknown) => ({ exec: vi.fn().mockResolvedValue(value) }) as any;

    const track = async (status: string) => {
      const lead = {
        _id: 'lead-1',
        status,
        tags: [] as string[],
        save: vi.fn().mockResolvedValue(true),
      };
      const campaign = { _id: 'camp-1', leadId: 'lead-1', metrics: {}, save: vi.fn() };
      vi.spyOn(EmailCampaign, 'findOne').mockReturnValue(execOf(campaign));
      vi.spyOn(Lead, 'findById').mockReturnValue(execOf(lead));
      vi.spyOn(MvpProject, 'findOne').mockReturnValue(execOf(null));
      vi.spyOn(AnalyticsEvent, 'create').mockResolvedValue({} as any);
      return lead;
    };

    it.each(['QUEUED', 'NEEDS_APPROVAL', 'SCHEDULED', 'REJECTED'])(
      'ignores opens, clicks and engagement for a %s lead whose email has not gone out',
      async (status) => {
        const lead = await track(status);
        await service.recordEmailOpen('tok-1');
        await service.recordClick('tok-1');
        await service.recordMvpEvent({ token: 'tok-1', eventType: 'cta_click' });
        expect(lead.status).toBe(status);
        expect(lead.save).not.toHaveBeenCalled();
      },
    );

    it('never moves a clicked lead back to OPENED', async () => {
      const lead = await track('CLICKED');
      await service.recordEmailOpen('tok-1');
      expect(lead.status).toBe('CLICKED');
      expect(lead.save).not.toHaveBeenCalled();
    });

    it('moves a SENT lead forward on each signal', async () => {
      const lead = await track('SENT');
      await service.recordEmailOpen('tok-1');
      expect(lead.status).toBe('OPENED');
      await service.recordClick('tok-1');
      expect(lead.status).toBe('CLICKED');
      await service.recordMvpEvent({ token: 'tok-1', eventType: 'booking_intent' });
      expect(lead.status).toBe('ENGAGED');
    });
  });

  describe('unsubscribe (REV-73)', () => {
    // An opt-out applies from every status but UNSUBSCRIBED itself (REV-62)
    const NOT_OPTED_OUT = LEAD_STATUSES.filter((status) => status !== 'UNSUBSCRIBED');
    const execOf = (value: unknown) => ({ exec: vi.fn().mockResolvedValue(value) }) as any;

    beforeEach(() => {
      vi.spyOn(Lead, 'findOneAndUpdate').mockReturnValue(execOf({}));
      vi.spyOn(Lead, 'findById').mockReturnValue(execOf({ _id: 'lead-1', businessId: 'biz-1' }));
      vi.mocked(recordBusinessOptOut).mockResolvedValue({
        newlyOptedOut: true,
        rightEnded: false,
        leadsUnsubscribed: 2,
        campaignsClosed: 1,
        addressSuppressed: true,
      });
      vi.spyOn(AnalyticsEvent, 'create').mockResolvedValue({} as any);
    });

    it('findUnsubscribeCampaign reports whether the token exists and is already unsubscribed', async () => {
      vi.spyOn(EmailCampaign, 'findOne').mockReturnValueOnce(execOf({ status: 'DELIVERED' }));
      await expect(service.findUnsubscribeCampaign('tok')).resolves.toEqual({
        found: true,
        unsubscribed: false,
      });

      vi.spyOn(EmailCampaign, 'findOne').mockReturnValueOnce(execOf({ status: 'UNSUBSCRIBED' }));
      await expect(service.findUnsubscribeCampaign('tok')).resolves.toEqual({
        found: true,
        unsubscribed: true,
      });

      vi.spyOn(EmailCampaign, 'findOne').mockReturnValueOnce(execOf(null));
      await expect(service.findUnsubscribeCampaign('tok')).resolves.toEqual({
        found: false,
        unsubscribed: false,
      });
    });

    it('marks the campaign and lead UNSUBSCRIBED and records one unsubscribe event', async () => {
      const campaign = {
        _id: 'camp-1',
        leadId: 'lead-1',
        mvpProjectId: 'mvp-1',
        status: 'UNSUBSCRIBED',
      };
      const campaignUpdate = vi
        .spyOn(EmailCampaign, 'findOneAndUpdate')
        .mockReturnValue(execOf(campaign));

      const result = await service.recordUnsubscribe('tok-1', {
        ip: '1.2.3.4',
        userAgent: 'Gmail',
      });

      expect(result).toEqual({ found: true, alreadyUnsubscribed: false, leadId: 'lead-1' });
      expect(campaignUpdate).toHaveBeenCalledWith(
        { trackingToken: 'tok-1', status: { $ne: 'UNSUBSCRIBED' } },
        { $set: { status: 'UNSUBSCRIBED', unsubscribedAt: expect.any(Date) } },
        { new: true },
      );
      expect(Lead.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'lead-1', status: { $in: NOT_OPTED_OUT } },
        { $set: { status: 'UNSUBSCRIBED' }, $addToSet: { tags: 'unsubscribed' } },
      );
      expect(AnalyticsEvent.create).toHaveBeenCalledTimes(1);
      expect(AnalyticsEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: 'unsubscribe',
          trackingToken: 'tok-1',
          leadId: 'lead-1',
          campaignId: 'camp-1',
        }),
      );
    });

    it('is idempotent: a repeat call keeps the lead opted out and records no new event', async () => {
      vi.spyOn(EmailCampaign, 'findOneAndUpdate').mockReturnValue(execOf(null));
      vi.spyOn(EmailCampaign, 'findOne').mockReturnValue(
        execOf({ _id: 'camp-1', leadId: 'lead-1', status: 'UNSUBSCRIBED' }),
      );

      const result = await service.recordUnsubscribe('tok-1');

      expect(result).toEqual({ found: true, alreadyUnsubscribed: true, leadId: 'lead-1' });
      expect(Lead.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'lead-1', status: { $in: NOT_OPTED_OUT } },
        { $set: { status: 'UNSUBSCRIBED' } },
      );
      expect(AnalyticsEvent.create).not.toHaveBeenCalled();
    });

    it('opts the business out for every studio, on the first call and on a repeat (REV-227)', async () => {
      const recipient = { recipientEmail: 'owner@example.com' };
      vi.spyOn(EmailCampaign, 'findOneAndUpdate').mockReturnValueOnce(
        execOf({ _id: 'camp-1', leadId: 'lead-1', ...recipient }),
      );
      vi.spyOn(EmailCampaign, 'findOne').mockReturnValue(
        execOf({ _id: 'camp-1', leadId: 'lead-1', status: 'UNSUBSCRIBED', ...recipient }),
      );
      // REV-232: a lot of the business that can still change is withdrawn with the opt-out
      const expected = {
        businessId: 'biz-1',
        recipientEmail: 'owner@example.com',
        unsubscribableStatuses: NOT_OPTED_OUT,
        withdrawLotStatuses: ['DRAFT', 'OPEN', 'RESERVED'],
      };

      expect(await service.recordUnsubscribe('tok-1')).toEqual({
        found: true,
        alreadyUnsubscribed: false,
        leadId: 'lead-1',
      });
      expect(recordBusinessOptOut).toHaveBeenLastCalledWith(expected);

      vi.spyOn(EmailCampaign, 'findOneAndUpdate').mockReturnValueOnce(execOf(null));
      expect(await service.recordUnsubscribe('tok-1')).toEqual({
        found: true,
        alreadyUnsubscribed: true,
        leadId: 'lead-1',
      });
      expect(recordBusinessOptOut).toHaveBeenCalledTimes(2);
      expect(recordBusinessOptOut).toHaveBeenLastCalledWith(expected);
    });

    it('an unsubscribe that ended a purchased right queues the partial refund with the studio of the row (REV-258)', async () => {
      const rightRefund = { id: 'rr1', tenantId: 'studio-1' };
      vi.mocked(recordBusinessOptOut).mockResolvedValueOnce({
        newlyOptedOut: true,
        rightEnded: true,
        leadsUnsubscribed: 1,
        campaignsClosed: 1,
        addressSuppressed: true,
        rightRefund,
      });
      vi.spyOn(EmailCampaign, 'findOneAndUpdate').mockReturnValueOnce(
        execOf({ _id: 'camp-1', leadId: 'lead-1', recipientEmail: 'owner@example.com' }),
      );
      await service.recordUnsubscribe('tok-1');
      expect(queuePartialRefund).toHaveBeenCalledWith(rightRefund);
    });

    it('an unsubscribe without a refund queues nothing (REV-258)', async () => {
      vi.spyOn(EmailCampaign, 'findOneAndUpdate').mockReturnValueOnce(
        execOf({ _id: 'camp-1', leadId: 'lead-1', recipientEmail: 'owner@example.com' }),
      );
      await service.recordUnsubscribe('tok-1');
      expect(queuePartialRefund).toHaveBeenCalledWith(undefined);
    });

    it('an unknown token opts nothing out (REV-227)', async () => {
      vi.spyOn(EmailCampaign, 'findOne').mockReturnValue(execOf(null));
      await service.recordUnsubscribe('nope');
      expect(recordBusinessOptOut).not.toHaveBeenCalled();
    });

    it.each(['unknown-token', 'test-send'])(
      'changes nothing for the unknown token %s',
      async (token) => {
        vi.spyOn(EmailCampaign, 'findOneAndUpdate').mockReturnValue(execOf(null));
        vi.spyOn(EmailCampaign, 'findOne').mockReturnValue(execOf(null));

        const result = await service.recordUnsubscribe(token);

        expect(result).toEqual({ found: false, alreadyUnsubscribed: false });
        expect(Lead.findOneAndUpdate).not.toHaveBeenCalled();
        expect(AnalyticsEvent.create).not.toHaveBeenCalled();
      },
    );

    it('leaves an unsubscribed lead alone when later opens and clicks arrive', async () => {
      const lead = { _id: 'lead-1', status: 'UNSUBSCRIBED', tags: [], save: vi.fn() };
      const campaign = { _id: 'camp-1', leadId: 'lead-1', metrics: {}, save: vi.fn() };
      vi.spyOn(EmailCampaign, 'findOne').mockReturnValue(execOf(campaign));
      vi.spyOn(Lead, 'findById').mockReturnValue(execOf(lead));
      vi.spyOn(MvpProject, 'findOne').mockReturnValue(execOf(null));

      await service.recordEmailOpen('tok-1');
      await service.recordClick('tok-1');
      await service.recordMvpEvent({ token: 'tok-1', eventType: 'cta_click' });

      expect(lead.status).toBe('UNSUBSCRIBED');
      expect(lead.save).not.toHaveBeenCalled();
    });
  });
});
