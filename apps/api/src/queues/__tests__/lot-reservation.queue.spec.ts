import { beforeEach, describe, expect, it, vi } from 'vitest';

const queue = vi.hoisted(() => ({ add: vi.fn(), getJob: vi.fn() }));
vi.mock('bullmq', () => ({
  Queue: vi.fn().mockImplementation(function () {
    return queue;
  }),
}));
vi.mock('../connection.js', () => ({ redisConnection: {} }));

const { addLotReservationExpiryJob, addPartialRefundJob, addPurchaseVerificationJob } =
  await import('../lot-reservation.queue.js');
const job = (failed: boolean, completed: boolean) => ({
  isFailed: vi.fn().mockResolvedValue(failed),
  isCompleted: vi.fn().mockResolvedValue(completed),
  remove: vi.fn().mockResolvedValue(undefined),
});
const data = { reservationId: 'r1', tenantId: 't1' };

beforeEach(() => vi.clearAllMocks());

describe('addLotReservationExpiryJob (REV-234)', () => {
  it.each([
    [true, false],
    [false, true],
  ])(
    'removes a settled job with the same id before adding (failed=%s completed=%s)',
    async (failed, completed) => {
      const old = job(failed, completed);
      queue.getJob.mockResolvedValueOnce(old);
      await addLotReservationExpiryJob(data, 1000);
      expect(old.remove).toHaveBeenCalledTimes(1);
      expect(queue.add).toHaveBeenCalledWith('expire-reservation', data, {
        jobId: 'reservation-expiry-r1',
        delay: 1000,
      });
    },
  );
  it('adds directly when there is no job or a live one', async () => {
    queue.getJob.mockResolvedValueOnce(undefined);
    await addLotReservationExpiryJob(data, -5);
    expect(queue.add).toHaveBeenCalledWith('expire-reservation', data, {
      jobId: 'reservation-expiry-r1',
      delay: 0,
    });
    const live = job(false, false);
    queue.getJob.mockResolvedValueOnce(live);
    await addLotReservationExpiryJob(data, 1000);
    expect(live.remove).not.toHaveBeenCalled();
  });
});

describe('addPurchaseVerificationJob (REV-235)', () => {
  it("queues verify-<reservationId> with four attempts and a 60 s exponential backoff, the id the workers' sweep uses", async () => {
    queue.getJob.mockResolvedValueOnce(undefined);
    await addPurchaseVerificationJob(data);
    expect(queue.getJob).toHaveBeenCalledWith('verify-r1');
    expect(queue.add).toHaveBeenCalledWith('verify-purchase', data, {
      jobId: 'verify-r1',
      attempts: 4,
      backoff: { type: 'exponential', delay: 60_000 },
    });
  });
  it('removes a settled job first and keeps a live one', async () => {
    const old = job(true, false);
    queue.getJob.mockResolvedValueOnce(old);
    await addPurchaseVerificationJob(data);
    expect(old.remove).toHaveBeenCalledTimes(1);
    const live = job(false, false);
    queue.getJob.mockResolvedValueOnce(live);
    await addPurchaseVerificationJob(data);
    expect(live.remove).not.toHaveBeenCalled();
  });
});

describe('addPartialRefundJob (REV-258)', () => {
  const refund = { tenantId: 't1', rightRefundId: 'rr1' };
  it('queues partial-refund under the id partial-refund-<rightRefundId> with five attempts and a 30 s exponential backoff', async () => {
    queue.getJob.mockResolvedValueOnce(undefined);
    await addPartialRefundJob(refund);
    expect(queue.getJob).toHaveBeenCalledWith('partial-refund-rr1');
    expect(queue.add).toHaveBeenCalledWith('partial-refund', refund, {
      jobId: 'partial-refund-rr1',
      attempts: 5,
      backoff: { type: 'exponential', delay: 30_000 },
    });
  });
  it('removes a settled job first and keeps a live one', async () => {
    const old = job(false, true);
    queue.getJob.mockResolvedValueOnce(old);
    await addPartialRefundJob(refund);
    expect(old.remove).toHaveBeenCalledTimes(1);
    const live = job(false, false);
    queue.getJob.mockResolvedValueOnce(live);
    await addPartialRefundJob(refund);
    expect(live.remove).not.toHaveBeenCalled();
  });
});
