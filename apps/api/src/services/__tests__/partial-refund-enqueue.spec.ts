import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../queues/lot-reservation.queue.js', () => ({ addPartialRefundJob: vi.fn() }));

const { queuePartialRefund } = await import('../partial-refund-enqueue.js');

afterEach(() => vi.restoreAllMocks());

describe('queuePartialRefund (REV-258)', () => {
  it('does nothing without a refund', async () => {
    const enqueue = vi.fn();
    await queuePartialRefund(undefined, { enqueue });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('queues the job with the studio and the row id', async () => {
    const enqueue = vi.fn().mockResolvedValue({});
    await queuePartialRefund({ id: 'rr1', tenantId: 't1' }, { enqueue });
    expect(enqueue).toHaveBeenCalledWith({ tenantId: 't1', rightRefundId: 'rr1' });
  });

  it('logs the row id and never throws when the queue fails; the sweep is the backstop', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const enqueue = vi.fn().mockRejectedValue(new Error('redis down'));
    await expect(
      queuePartialRefund({ id: 'rr1', tenantId: 't1' }, { enqueue }),
    ).resolves.toBeUndefined();
    expect(JSON.stringify(error.mock.calls)).toContain('rr1');
  });

  it('gives up on a queue that does not answer and does not throw', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const enqueue = vi.fn().mockReturnValue(new Promise(() => undefined));
      const done = queuePartialRefund({ id: 'rr1', tenantId: 't1' }, { enqueue });
      await vi.advanceTimersByTimeAsync(5001);
      await expect(done).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
