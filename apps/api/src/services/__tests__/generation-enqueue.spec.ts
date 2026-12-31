import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canTransition } from '@revamp/validation';
import { GENERATION_QUEUE_ERROR, enqueueGenerationOrRevert } from '../generation-enqueue.js';
import { addAiGenerationJob } from '../../queues/ai.queue.js';
import { ENQUEUE_TIMEOUT_MS } from '../../queues/bounded-job.js';
import type { TenantScope } from '../../data/tenant-scope.js';
import { AppError } from '../../middlewares/errorHandler.js';

vi.mock('../../queues/ai.queue.js', () => ({ addAiGenerationJob: vi.fn() }));
const redis = vi.hoisted(() => ({ status: 'ready' }));
vi.mock('../../queues/connection.js', () => ({
  redisConnection: {},
  redisStatus: () => redis.status,
}));

const data = {
  leadId: 'lead-1',
  tenantId: 'tenant-1',
  auditId: 'audit-1',
  forceRegenerate: false,
  previousStatus: 'AUDITED' as const,
};
const update = vi.fn();
const scope = { leads: { findOneAndUpdate: update } } as unknown as TenantScope;

const isQueueError = (e: unknown) =>
  e instanceof AppError &&
  e.statusCode === 503 &&
  e.code === 'QUEUE_UNAVAILABLE' &&
  (e.details as { leadId?: string } | undefined)?.leadId === 'lead-1';
const undone = () =>
  expect(update).toHaveBeenCalledWith(
    { _id: 'lead-1', status: 'GENERATING' },
    { $set: { status: 'AUDITED', generationError: GENERATION_QUEUE_ERROR } },
  );

describe('enqueueGenerationOrRevert (REV-317)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    redis.status = 'ready';
    vi.spyOn(console, 'error').mockImplementation(() => {});
    update.mockReturnValue({ exec: () => Promise.resolve({}) });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns the job id and writes nothing', async () => {
    vi.mocked(addAiGenerationJob).mockResolvedValue({ id: 'job-1' } as never);
    await expect(enqueueGenerationOrRevert(scope, data)).resolves.toEqual({ jobId: 'job-1' });
    expect(addAiGenerationJob).toHaveBeenCalledWith(data);
    expect(update).not.toHaveBeenCalled();
  });

  it('returns the lead and answers 503 at once while Redis is not ready', async () => {
    redis.status = 'reconnecting';
    await expect(enqueueGenerationOrRevert(scope, data)).rejects.toSatisfy(isQueueError);
    expect(addAiGenerationJob).not.toHaveBeenCalled();
    undone();
  });

  it('returns the lead when the queue rejects the job', async () => {
    vi.mocked(addAiGenerationJob).mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(enqueueGenerationOrRevert(scope, data)).rejects.toSatisfy(isQueueError);
    undone();
  });

  it('returns the lead when the queue does not answer in time', async () => {
    vi.useFakeTimers();
    vi.mocked(addAiGenerationJob).mockReturnValue(new Promise(() => {}));
    const pending = expect(enqueueGenerationOrRevert(scope, data)).rejects.toSatisfy(isQueueError);
    await vi.advanceTimersByTimeAsync(ENQUEUE_TIMEOUT_MS);
    await pending;
    undone();
  });

  it.each(['AUDITED', 'NEEDS_APPROVAL'] as const)(
    'the undo back to %s is an allowed move',
    (previousStatus) => {
      expect(canTransition('GENERATING', previousStatus)).toBe(true);
    },
  );

  it('still answers 503 when the undo itself fails', async () => {
    redis.status = 'end';
    update.mockReturnValue({ exec: () => Promise.reject(new Error('mongo down')) });
    await expect(enqueueGenerationOrRevert(scope, data)).rejects.toSatisfy(isQueueError);
  });
});
