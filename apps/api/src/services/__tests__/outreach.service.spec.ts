import { describe, it, expect, vi, beforeEach } from 'vitest';
import { OutreachService } from '../outreach.service.js';
import { Lead } from '../../models/Lead.model.js';
import { EmailCampaign, approveOutreachWithCampaign } from '../../models/EmailCampaign.model.js';
import { calculateDispatchDelay } from '../../queues/email.queue.js';
import { enqueueEmailOrRevert } from '../email-enqueue.js';
import { sendTestEmailJob } from '../../queues/email-test.queue.js';
import { requireSender } from '../sender.service.js';
import { activeContactRight, latestContactRight } from '../../data/contact-rights.js';
import { isAddressSuppressed, isBusinessOptedOut } from '@revamp/db';
import { scopeFor } from '../../data/tenant-scope.js';

vi.mock('../../data/tenant-scope.js', async () =>
  (await import('../../__tests__/scope-passthrough.js')).tenantScopeMock(),
);
vi.mock('../../models/Lead.model.js');
vi.mock('../../models/EmailCampaign.model.js');
vi.mock('../../queues/email.queue.js', () => ({ calculateDispatchDelay: vi.fn() }));
vi.mock('../../queues/email-test.queue.js', () => ({ sendTestEmailJob: vi.fn() }));
vi.mock('../email-enqueue.js', () => ({ enqueueEmailOrRevert: vi.fn() }));
vi.mock('../sender.service.js', () => ({ requireSender: vi.fn() }));
vi.mock('../../data/contact-rights.js', () => ({
  activeContactRight: vi.fn(),
  latestContactRight: vi.fn(),
}));
vi.mock('@revamp/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@revamp/db')>()),
  isBusinessOptedOut: vi.fn(),
  isAddressSuppressed: vi.fn(),
}));

const TENANT = '5eed00000000000000000001';
const scope = scopeFor(TENANT);
const ID = '65a000000000000000000001';
const CAMPAIGN_ID = '65a000000000000000000005';
const ORG = 'org-1';

const exec = <T>(value: T) => ({ exec: () => Promise.resolve(value) });
const draft = { subject: 'Hi', preheader: 'Pre', body: 'Hello', approvedBy: 'ann' };

describe('OutreachService.approve', () => {
  const existing = (over: Record<string, unknown> = {}) => ({
    _id: ID,
    status: 'NEEDS_APPROVAL',
    contactEmail: 'owner@a.example',
    businessId: 'biz-1',
    ...over,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(Lead.findById).mockReturnValue(exec(existing()) as never);
    vi.mocked(requireSender).mockResolvedValue({ address: 's@studio.example', name: 'Studio' });
    vi.mocked(isBusinessOptedOut).mockResolvedValue(false);
    vi.mocked(isAddressSuppressed).mockResolvedValue(false);
    vi.mocked(activeContactRight).mockResolvedValue({} as never);
    vi.mocked(calculateDispatchDelay).mockReturnValue(20_000);
    vi.mocked(enqueueEmailOrRevert).mockResolvedValue({ jobId: 'job-1' } as never);
    vi.mocked(approveOutreachWithCampaign).mockResolvedValue({
      lead: { _id: { toString: () => ID } },
      campaign: {
        _id: { toString: () => CAMPAIGN_ID },
        approvedAt: 'approved-at',
        subject: 'Stored subject',
        previewText: 'Stored pre',
      },
    } as never);
  });

  const approve = () => OutreachService.approve(scope, ORG, ID, draft);

  it('refuses an invalid id', async () => {
    await expect(OutreachService.approve(scope, ORG, 'x', draft)).rejects.toMatchObject({
      statusCode: 400,
      code: 'INVALID_ID',
    });
  });

  it('answers 404 for a missing lead', async () => {
    vi.mocked(Lead.findById).mockReturnValue(exec(null) as never);
    await expect(approve()).rejects.toMatchObject({ statusCode: 404, code: 'LEAD_NOT_FOUND' });
  });

  it('refuses a lead that is not awaiting approval', async () => {
    vi.mocked(Lead.findById).mockReturnValue(exec(existing({ status: 'AUDITED' })) as never);
    await expect(approve()).rejects.toMatchObject({
      statusCode: 409,
      code: 'LEAD_NOT_AWAITING_APPROVAL',
    });
  });

  it('refuses a lead without a contact email', async () => {
    vi.mocked(Lead.findById).mockReturnValue(exec(existing({ contactEmail: undefined })) as never);
    await expect(approve()).rejects.toMatchObject({ statusCode: 409, code: 'NO_CONTACT_EMAIL' });
    expect(requireSender).not.toHaveBeenCalled();
  });

  it('refuses an opted-out business', async () => {
    vi.mocked(isBusinessOptedOut).mockResolvedValue(true);
    await expect(approve()).rejects.toMatchObject({ statusCode: 409, code: 'BUSINESS_OPTED_OUT' });
    expect(approveOutreachWithCampaign).not.toHaveBeenCalled();
  });

  it('refuses a suppressed address', async () => {
    vi.mocked(isAddressSuppressed).mockResolvedValue(true);
    await expect(approve()).rejects.toMatchObject({ statusCode: 409, code: 'BUSINESS_OPTED_OUT' });
  });

  it('refuses without an active right and names when it ended', async () => {
    vi.mocked(activeContactRight).mockResolvedValue(null as never);
    vi.mocked(latestContactRight).mockResolvedValue({
      endedAt: new Date('2026-01-02T00:00:00Z'),
      expiresAt: new Date('2026-02-01T00:00:00Z'),
    } as never);
    await expect(approve()).rejects.toMatchObject({
      statusCode: 409,
      code: 'CONTACT_RIGHT_REQUIRED',
      details: { expiredAt: '2026-01-02T00:00:00.000Z' },
    });
    expect(enqueueEmailOrRevert).not.toHaveBeenCalled();
  });

  it('refuses without any right and without expiredAt', async () => {
    vi.mocked(activeContactRight).mockResolvedValue(null as never);
    vi.mocked(latestContactRight).mockResolvedValue(null as never);
    await expect(approve()).rejects.toMatchObject({
      statusCode: 409,
      code: 'CONTACT_RIGHT_REQUIRED',
      details: undefined,
    });
  });

  it('answers 409 when the transaction finds the lead no longer awaiting approval', async () => {
    vi.mocked(approveOutreachWithCampaign).mockResolvedValue(null as never);
    await expect(approve()).rejects.toMatchObject({
      statusCode: 409,
      code: 'LEAD_NOT_AWAITING_APPROVAL',
    });
    expect(enqueueEmailOrRevert).not.toHaveBeenCalled();
  });

  it('writes the campaign, queues the send and returns the payload', async () => {
    const result = await approve();

    expect(approveOutreachWithCampaign).toHaveBeenCalledWith(
      ID,
      expect.objectContaining({
        status: 'SCHEDULED',
        senderEmail: 's@studio.example',
        senderName: 'Studio',
        recipientEmail: 'owner@a.example',
        subject: 'Hi',
        previewText: 'Pre',
        bodyPlainText: 'Hello',
        approvedBy: 'ann',
      }),
    );
    expect(enqueueEmailOrRevert).toHaveBeenCalledWith(
      { campaignId: CAMPAIGN_ID, leadId: ID, tenantId: TENANT },
      20_000,
    );
    expect(result).toEqual({
      campaignId: CAMPAIGN_ID,
      leadId: ID,
      jobId: 'job-1',
      delayMs: 20_000,
      approvedAt: 'approved-at',
      subject: 'Stored subject',
      preheader: 'Stored pre',
    });
  });
});

describe('OutreachService.reject', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects the lead and writes the reason on its campaign', async () => {
    vi.mocked(Lead.findOneAndUpdate).mockReturnValue(exec({ _id: ID }) as never);
    vi.mocked(EmailCampaign.findOneAndUpdate).mockReturnValue(exec({}) as never);

    await OutreachService.reject(scope, ID, 'not a fit');

    expect(Lead.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: ID, status: { $in: expect.arrayContaining(['NEEDS_APPROVAL']) } },
      { $set: { status: 'REJECTED' } },
      { new: true },
    );
    expect(EmailCampaign.findOneAndUpdate).toHaveBeenCalledWith(
      { leadId: ID },
      { status: 'REJECTED', bounceReason: 'not a fit' },
    );
  });

  it('answers 409 when the lead was raced out of the rejectable statuses', async () => {
    vi.mocked(Lead.findOneAndUpdate).mockReturnValue(exec(null) as never);
    vi.mocked(Lead.findById).mockReturnValue(exec({ status: 'SCHEDULED' }) as never);

    await expect(OutreachService.reject(scope, ID, 'r')).rejects.toMatchObject({
      statusCode: 409,
      code: 'LEAD_NOT_REJECTABLE',
    });
    expect(EmailCampaign.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('answers 404 for a missing lead', async () => {
    vi.mocked(Lead.findOneAndUpdate).mockReturnValue(exec(null) as never);
    vi.mocked(Lead.findById).mockReturnValue(exec(null) as never);

    await expect(OutreachService.reject(scope, ID, 'r')).rejects.toMatchObject({
      statusCode: 404,
      code: 'LEAD_NOT_FOUND',
    });
  });

  it('answers 400 for an invalid id', async () => {
    await expect(OutreachService.reject(scope, 'x', 'r')).rejects.toMatchObject({
      statusCode: 400,
      code: 'INVALID_ID',
    });
    expect(Lead.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

describe('OutreachService.sendTest', () => {
  const body = { testEmail: 'me@x.example', subject: 'S', preheader: 'P', body: 'B' };
  const send = () => OutreachService.sendTest(scope, ORG, ID, body);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(Lead.findById).mockReturnValue(exec({ _id: ID }) as never);
    vi.mocked(requireSender).mockResolvedValue({ address: 's@studio.example', name: 'Studio' });
  });

  it('returns the worker result of a sent test', async () => {
    const result = { to: 'me@x.example', simulated: true };
    vi.mocked(sendTestEmailJob).mockResolvedValue({ status: 'sent', result } as never);

    await expect(send()).resolves.toBe(result);
    expect(sendTestEmailJob).toHaveBeenCalledWith({
      leadId: ID,
      tenantId: TENANT,
      to: 'me@x.example',
      subject: 'S',
      preheader: 'P',
      body: 'B',
    });
  });

  it('answers 504 on a timeout', async () => {
    vi.mocked(sendTestEmailJob).mockResolvedValue({ status: 'timeout' } as never);
    await expect(send()).rejects.toMatchObject({ statusCode: 504, code: 'EMAIL_TEST_TIMEOUT' });
  });

  it('answers 409 when the sender is gone by the time the job runs', async () => {
    vi.mocked(sendTestEmailJob).mockResolvedValue({
      status: 'failed',
      reason: 'SENDER_NOT_CONFIGURED: none',
    } as never);
    await expect(send()).rejects.toMatchObject({
      statusCode: 409,
      code: 'SENDER_NOT_CONFIGURED',
    });
  });

  it('answers 502 for any other failure', async () => {
    vi.mocked(sendTestEmailJob).mockResolvedValue({ status: 'failed', reason: 'boom' } as never);
    await expect(send()).rejects.toMatchObject({
      statusCode: 502,
      code: 'EMAIL_SEND_FAILED',
      message: 'The test email was not simulated: boom',
    });
  });

  it('answers 404 for a missing lead before the sender check', async () => {
    vi.mocked(Lead.findById).mockReturnValue(exec(null) as never);
    await expect(send()).rejects.toMatchObject({ statusCode: 404, code: 'LEAD_NOT_FOUND' });
    expect(requireSender).not.toHaveBeenCalled();
  });
});

describe('OutreachService.getOutbox', () => {
  const campaignQuery = (campaign: unknown) => ({ lean: () => exec(campaign) });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(Lead.findById).mockReturnValue(exec({ _id: ID }) as never);
  });

  it('answers 404 OUTBOX_NOT_FOUND without a recorded email', async () => {
    vi.mocked(EmailCampaign.findOne).mockReturnValue(campaignQuery({}) as never);
    await expect(OutreachService.getOutbox(scope, ID)).rejects.toMatchObject({
      statusCode: 404,
      code: 'OUTBOX_NOT_FOUND',
    });
  });

  it('flattens a Map of headers and defaults the delivery mode', async () => {
    vi.mocked(EmailCampaign.findOne).mockReturnValue(
      campaignQuery({
        outbox: {
          from: 'a',
          to: 'b',
          subject: 's',
          headers: new Map([['List-Unsubscribe', '<x>']]),
          html: '<p>h</p>',
          text: 'h',
        },
        sentAt: new Date('2026-03-01T00:00:00Z'),
        updatedAt: new Date('2026-04-01T00:00:00Z'),
      }) as never,
    );
    await expect(OutreachService.getOutbox(scope, ID)).resolves.toEqual({
      from: 'a',
      to: 'b',
      subject: 's',
      headers: { 'List-Unsubscribe': '<x>' },
      html: '<p>h</p>',
      text: 'h',
      deliveryMode: 'SIMULATED',
      sentAt: '2026-03-01T00:00:00.000Z',
    });
  });

  it('refuses an invalid id', async () => {
    await expect(OutreachService.getOutbox(scope, 'x')).rejects.toMatchObject({
      statusCode: 400,
      code: 'INVALID_ID',
    });
  });
});
