import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AuditService } from '../audit.service.js';
import { Lead } from '../../models/Lead.model.js';
import { Audit, findAuditForLead } from '../../models/Audit.model.js';
import { enqueueAuditOrFail } from '../audit-enqueue.js';
import { scopeFor } from '../../data/tenant-scope.js';

vi.mock('../../data/tenant-scope.js', async () =>
  (await import('../../__tests__/scope-passthrough.js')).tenantScopeMock(),
);
vi.mock('../../models/Lead.model.js');
vi.mock('../../models/Audit.model.js');
vi.mock('../audit-enqueue.js');

const scope = scopeFor('5eed00000000000000000001');
const LEAD_ID = '65a000000000000000000001';
const AUDIT_ID = '65a000000000000000000002';
const BUSINESS_ID = '65a000000000000000000003';

const exec = <T>(value: T) => ({ exec: () => Promise.resolve(value) });
const lead = (over: Record<string, unknown> = {}) => ({
  _id: { toString: () => LEAD_ID },
  status: 'QUEUED',
  originalUrl: 'https://a.example',
  niche: 'dentist',
  ...over,
});

describe('AuditService.triggerAudit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(Audit.create).mockResolvedValue({ _id: { toString: () => AUDIT_ID } } as never);
    vi.mocked(enqueueAuditOrFail).mockResolvedValue({ jobId: 'job-1' });
  });

  it('queues an audit for a QUEUED lead without requeueing it', async () => {
    vi.mocked(Lead.findById).mockReturnValue(exec(lead()) as never);

    const result = await AuditService.triggerAudit(scope, LEAD_ID);

    expect(Lead.findOneAndUpdate).not.toHaveBeenCalled();
    expect(Audit.create).toHaveBeenCalledWith(expect.objectContaining({ status: 'QUEUED' }));
    expect(enqueueAuditOrFail).toHaveBeenCalledWith(scope, {
      leadId: LEAD_ID,
      auditId: AUDIT_ID,
      url: 'https://a.example',
      niche: 'dentist',
    });
    expect(result).toEqual({
      leadId: LEAD_ID,
      auditId: AUDIT_ID,
      jobId: 'job-1',
      status: 'QUEUED',
    });
  });

  it('requeues an AUDIT_FAILED lead with the atomic filter and clears the error', async () => {
    vi.mocked(Lead.findById).mockReturnValue(
      exec(lead({ status: 'AUDIT_FAILED', businessId: BUSINESS_ID })) as never,
    );
    vi.mocked(Lead.findOneAndUpdate).mockReturnValue(exec({}) as never);

    await AuditService.triggerAudit(scope, LEAD_ID);

    const [filter, update] = vi.mocked(Lead.findOneAndUpdate).mock.calls[0]!;
    expect(filter).toMatchObject({ status: { $in: expect.arrayContaining(['AUDIT_FAILED']) } });
    expect(update).toEqual({ $set: { status: 'QUEUED' }, $unset: { auditError: '' } });
    expect(Audit.create).toHaveBeenCalledWith(expect.objectContaining({ businessId: BUSINESS_ID }));
  });

  it('refuses a lead that is further along with 409 LEAD_NOT_AUDITABLE', async () => {
    vi.mocked(Lead.findById).mockReturnValue(exec(lead({ status: 'SCHEDULED' })) as never);

    await expect(AuditService.triggerAudit(scope, LEAD_ID)).rejects.toMatchObject({
      statusCode: 409,
      code: 'LEAD_NOT_AUDITABLE',
      details: { status: 'SCHEDULED' },
    });
    expect(Audit.create).not.toHaveBeenCalled();
  });

  it('answers 409 when the requeue loses the race', async () => {
    vi.mocked(Lead.findById).mockReturnValue(exec(lead({ status: 'AUDIT_FAILED' })) as never);
    vi.mocked(Lead.findOneAndUpdate).mockReturnValue(exec(null) as never);

    await expect(AuditService.triggerAudit(scope, LEAD_ID)).rejects.toMatchObject({
      statusCode: 409,
      code: 'LEAD_NOT_AUDITABLE',
    });
    expect(Audit.create).not.toHaveBeenCalled();
  });

  it('answers 404 LEAD_NOT_FOUND for a missing lead', async () => {
    vi.mocked(Lead.findById).mockReturnValue(exec(null) as never);

    await expect(AuditService.triggerAudit(scope, LEAD_ID)).rejects.toMatchObject({
      statusCode: 404,
      code: 'LEAD_NOT_FOUND',
    });
  });
});

describe('AuditService.getAudit', () => {
  const findQuery = (readers: unknown[]) => ({
    limit: () => exec(readers),
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reads the audit of a lead by the lead id', async () => {
    const audit = { _id: AUDIT_ID };
    const found = lead();
    vi.mocked(Lead.findById).mockReturnValue(exec(found) as never);
    vi.mocked(findAuditForLead).mockResolvedValue(audit as never);

    await expect(AuditService.getAudit(scope, LEAD_ID)).resolves.toBe(audit);
    expect(findAuditForLead).toHaveBeenCalledWith(found);
  });

  it('reads an audit by its id when a lead of the studio reads it', async () => {
    const audit = { _id: AUDIT_ID, leadId: LEAD_ID, businessId: BUSINESS_ID };
    vi.mocked(Lead.findById).mockReturnValue(exec(null) as never);
    vi.mocked(Audit.findById).mockReturnValue(exec(audit) as never);
    vi.mocked(Lead.find).mockReturnValue(findQuery([lead()]) as never);

    await expect(AuditService.getAudit(scope, AUDIT_ID)).resolves.toBe(audit);
    expect(Lead.find).toHaveBeenCalledWith({
      $or: [{ _id: LEAD_ID }, { businessId: BUSINESS_ID }],
    });
  });

  it('answers 404 when no lead of the studio reads the audit', async () => {
    vi.mocked(Lead.findById).mockReturnValue(exec(null) as never);
    vi.mocked(Audit.findById).mockReturnValue(
      exec({ _id: AUDIT_ID, businessId: BUSINESS_ID }) as never,
    );
    vi.mocked(Lead.find).mockReturnValue(findQuery([]) as never);

    await expect(AuditService.getAudit(scope, AUDIT_ID)).rejects.toMatchObject({
      statusCode: 404,
      code: 'AUDIT_NOT_FOUND',
    });
  });

  it('never queries leads for a platform audit without leadId and businessId', async () => {
    vi.mocked(Lead.findById).mockReturnValue(exec(null) as never);
    vi.mocked(Audit.findById).mockReturnValue(exec({ _id: AUDIT_ID }) as never);

    await expect(AuditService.getAudit(scope, AUDIT_ID)).rejects.toMatchObject({
      statusCode: 404,
      code: 'AUDIT_NOT_FOUND',
    });
    expect(Lead.find).not.toHaveBeenCalled();
  });

  it('answers 404 for an invalid id without any lookup', async () => {
    await expect(AuditService.getAudit(scope, 'nope')).rejects.toMatchObject({
      statusCode: 404,
      code: 'AUDIT_NOT_FOUND',
    });
    expect(Lead.findById).not.toHaveBeenCalled();
  });
});
