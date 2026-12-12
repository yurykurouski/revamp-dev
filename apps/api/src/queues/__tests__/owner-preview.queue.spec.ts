import { beforeEach, describe, expect, it, vi } from 'vitest';

const queue = vi.hoisted(() => ({ add: vi.fn(), getJob: vi.fn() }));
const ctor = vi.hoisted(() => vi.fn());
vi.mock('bullmq', () => ({
  Queue: vi.fn().mockImplementation(function (...args: unknown[]) {
    ctor(...args);
    return queue;
  }),
}));
vi.mock('../connection.js', () => ({ redisConnection: {} }));

const { addOwnerPreviewJob } = await import('../owner-preview.queue.js');
const job = (failed: boolean, completed: boolean) => ({
  isFailed: vi.fn().mockResolvedValue(failed),
  isCompleted: vi.fn().mockResolvedValue(completed),
  remove: vi.fn().mockResolvedValue(undefined),
});
const data = { ownerRequestId: 'r1' };

beforeEach(() => vi.clearAllMocks());

describe('addOwnerPreviewJob (REV-256)', () => {
  it('queues owner-preview under the job id owner-preview-<id> with no tenantId', async () => {
    queue.getJob.mockResolvedValueOnce(undefined);
    await addOwnerPreviewJob(data);
    expect(queue.getJob).toHaveBeenCalledWith('owner-preview-r1');
    expect(queue.add).toHaveBeenCalledWith(
      'owner-preview',
      { ownerRequestId: 'r1' },
      { jobId: 'owner-preview-r1' },
    );
  });
  it.each([
    [true, false],
    [false, true],
  ])(
    'removes a settled job with the same id first (failed=%s completed=%s)',
    async (failed, completed) => {
      const old = job(failed, completed);
      queue.getJob.mockResolvedValueOnce(old);
      await addOwnerPreviewJob(data);
      expect(old.remove).toHaveBeenCalledTimes(1);
    },
  );
  it('M3: a live job with the same id is kept and reported as not added, so the caller can revert', async () => {
    const live = job(false, false);
    queue.getJob.mockResolvedValueOnce(live);
    expect(await addOwnerPreviewJob(data)).toBe(false);
    expect(live.remove).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });
  it('M3: a new or replaced job reports true', async () => {
    queue.getJob.mockResolvedValueOnce(undefined);
    expect(await addOwnerPreviewJob(data)).toBe(true);
  });
});
