import { beforeEach, describe, expect, it, vi } from 'vitest';

const queue = vi.hoisted(() => ({ add: vi.fn(), getJob: vi.fn() }));
vi.mock('bullmq', () => ({ Queue: vi.fn().mockImplementation(function () { return queue; }) }));
vi.mock('../connection.js', () => ({ redisConnection: {} }));

const { addLotReservationExpiryJob } = await import('../lot-reservation.queue.js');
const job = (failed: boolean, completed: boolean) => ({ isFailed: vi.fn().mockResolvedValue(failed), isCompleted: vi.fn().mockResolvedValue(completed), remove: vi.fn().mockResolvedValue(undefined) });
const data = { reservationId: 'r1', tenantId: 't1' };

beforeEach(() => vi.clearAllMocks());

describe('addLotReservationExpiryJob (REV-234)', () => {
  it.each([[true, false], [false, true]])('removes a settled job with the same id before adding (failed=%s completed=%s)', async (failed, completed) => {
    const old = job(failed, completed);
    queue.getJob.mockResolvedValueOnce(old);
    await addLotReservationExpiryJob(data, 1000);
    expect(old.remove).toHaveBeenCalledTimes(1);
    expect(queue.add).toHaveBeenCalledWith('expire-reservation', data, { jobId: 'reservation-expiry-r1', delay: 1000 });
  });
  it('adds directly when there is no job or a live one', async () => {
    queue.getJob.mockResolvedValueOnce(undefined);
    await addLotReservationExpiryJob(data, -5);
    expect(queue.add).toHaveBeenCalledWith('expire-reservation', data, { jobId: 'reservation-expiry-r1', delay: 0 });
    const live = job(false, false);
    queue.getJob.mockResolvedValueOnce(live);
    await addLotReservationExpiryJob(data, 1000);
    expect(live.remove).not.toHaveBeenCalled();
  });
});
