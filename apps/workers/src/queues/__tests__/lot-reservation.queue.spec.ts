import { beforeEach, describe, expect, it, vi } from 'vitest';

const queue = vi.hoisted(() => ({ add: vi.fn(), getJob: vi.fn(), upsertJobScheduler: vi.fn() }));
vi.mock('bullmq', () => ({
  Queue: vi.fn().mockImplementation(function () {
    return queue;
  }),
}));
vi.mock('../connection.js', () => ({ redisConnection: {} }));

const {
  SWEEP_EVERY_MS,
  SWEEP_JOB_NAME,
  SWEEP_SCHEDULER_ID,
  VERIFY_JOB_NAME,
  addLotReservationExpiryJob,
  addPurchaseVerificationJob,
  registerSweepJob,
} = await import('../lot-reservation.queue.js');

const job = (state: 'failed' | 'completed' | 'delayed') => ({
  isFailed: vi.fn().mockResolvedValue(state === 'failed'),
  isCompleted: vi.fn().mockResolvedValue(state === 'completed'),
  remove: vi.fn().mockResolvedValue(undefined),
});
const data = { reservationId: 'r1', tenantId: 't1' };

beforeEach(() => vi.clearAllMocks());

describe('addLotReservationExpiryJob (REV-234)', () => {
  it.each(['failed', 'completed'] as const)(
    'removes a %s job with the same id first, so the new one is not ignored',
    async (state) => {
      const old = job(state);
      queue.getJob.mockResolvedValueOnce(old);
      await addLotReservationExpiryJob(data, 5000);
      expect(queue.getJob).toHaveBeenCalledWith('reservation-expiry-r1');
      expect(old.remove).toHaveBeenCalledTimes(1);
      expect(queue.add).toHaveBeenCalledWith('expire-reservation', data, {
        jobId: 'reservation-expiry-r1',
        delay: 5000,
      });
    },
  );

  it('keeps a delayed (live) job and adds without removing', async () => {
    const live = job('delayed');
    queue.getJob.mockResolvedValueOnce(live);
    await addLotReservationExpiryJob(data, 5000);
    expect(live.remove).not.toHaveBeenCalled();
    expect(queue.add).toHaveBeenCalledTimes(1);
  });
});

describe('registerSweepJob (REV-234)', () => {
  it('upserts one repeating sweep job under a stable id, so two starts do not stack repeats', async () => {
    await registerSweepJob();
    await registerSweepJob();
    expect(queue.upsertJobScheduler).toHaveBeenCalledTimes(2);
    for (const call of queue.upsertJobScheduler.mock.calls) {
      expect(call[0]).toBe(SWEEP_SCHEDULER_ID);
      expect(call[1]).toEqual({ every: 60_000 });
      expect(call[2]).toMatchObject({ name: SWEEP_JOB_NAME, data: {} });
    }
    expect(SWEEP_EVERY_MS).toBe(60_000);
    expect(SWEEP_JOB_NAME).toBe('sweep');
  });
});

describe('addPurchaseVerificationJob (REV-235)', () => {
  it('queues the check under the id verify-<reservationId> with four attempts and a 60 s exponential backoff', async () => {
    queue.getJob.mockResolvedValueOnce(undefined);
    expect(await addPurchaseVerificationJob(data)).toBe(true);
    expect(queue.getJob).toHaveBeenCalledWith('verify-r1');
    expect(queue.add).toHaveBeenCalledWith(VERIFY_JOB_NAME, data, {
      jobId: 'verify-r1',
      attempts: 4,
      backoff: { type: 'exponential', delay: 60_000 },
    });
    expect(VERIFY_JOB_NAME).toBe('verify-purchase');
  });

  it.each(['failed', 'completed'] as const)(
    'removes a %s job with the same id first, so the new one is not ignored',
    async (state) => {
      const old = job(state);
      queue.getJob.mockResolvedValueOnce(old);
      await addPurchaseVerificationJob(data);
      expect(old.remove).toHaveBeenCalledTimes(1);
      expect(queue.add).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps a live job', async () => {
    const live = job('delayed');
    queue.getJob.mockResolvedValueOnce(live);
    expect(await addPurchaseVerificationJob(data)).toBe(false);
    expect(live.remove).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });
});
