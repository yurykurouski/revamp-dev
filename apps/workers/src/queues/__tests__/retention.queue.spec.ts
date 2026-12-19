import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RETENTION_JOB_NAMES } from '@revamp/shared-types';

const upsert = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('bullmq', () => ({
  Queue: vi.fn().mockImplementation(function () {
    return { upsertJobScheduler: upsert };
  }),
}));
vi.mock('../connection.js', () => ({ redisConnection: {} }));

describe('retention queue (REV-294)', () => {
  beforeEach(() => upsert.mockClear());

  it('registers one daily scheduler with a stable id, at 03:00 UTC', async () => {
    const { scheduleRetentionSweep, RETENTION_SCHEDULER_ID, RETENTION_CRON } =
      await import('../retention.queue.js');
    await scheduleRetentionSweep();
    await scheduleRetentionSweep();
    expect(upsert).toHaveBeenCalledTimes(2);
    for (const call of upsert.mock.calls) {
      expect(call).toEqual([
        RETENTION_SCHEDULER_ID,
        { pattern: '0 3 * * *', tz: 'UTC' },
        { name: RETENTION_JOB_NAMES.SWEEP, data: {} },
      ]);
    }
    expect(RETENTION_CRON).toBe('0 3 * * *');
    expect(RETENTION_SCHEDULER_ID).toBe('retention-sweep');
  });
});
