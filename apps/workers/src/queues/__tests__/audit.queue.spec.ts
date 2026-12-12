import { beforeEach, describe, expect, it, vi } from 'vitest';

const queue = vi.hoisted(() => ({ add: vi.fn() }));
vi.mock('bullmq', () => ({
  Queue: vi.fn().mockImplementation(function () {
    return queue;
  }),
}));
vi.mock('../connection.js', () => ({ redisConnection: {} }));

const { addPlatformAuditJob } = await import('../audit.queue.js');

beforeEach(() => vi.clearAllMocks());

describe('addPlatformAuditJob (REV-237)', () => {
  const base = {
    auditId: 'a1',
    businessId: 'b1',
    url: 'https://x.example',
    niche: 'dental' as const,
  };

  it('queues an audit of a scan once only: a failed one is skipped and counted, so a business costs at most one Vision call', async () => {
    await addPlatformAuditJob({ ...base, scanId: 's1' });
    expect(queue.add).toHaveBeenCalledWith(
      'platform-audit',
      { ...base, scanId: 's1' },
      { jobId: 'platform-audit-a1', attempts: 1 },
    );
  });

  it('keeps the default attempts for an audit no scan queued', async () => {
    await addPlatformAuditJob(base);
    expect(queue.add).toHaveBeenCalledWith('platform-audit', base, { jobId: 'platform-audit-a1' });
  });
});
