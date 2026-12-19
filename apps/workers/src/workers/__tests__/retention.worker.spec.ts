import { beforeEach, describe, expect, it, vi } from 'vitest';
import { leadStatusesInto } from '@revamp/validation';

const state = vi.hoisted(() => ({
  apply: vi.fn(),
  processor: undefined as undefined | ((job: unknown) => Promise<unknown>),
  scheduled: vi.fn(async () => undefined),
}));
vi.mock('@revamp/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@revamp/db')>()),
  applyRetention: state.apply,
}));
vi.mock('../../queues/connection.js', () => ({ redisConnection: {} }));
vi.mock('../../queues/retention.queue.js', () => ({ scheduleRetentionSweep: state.scheduled }));
vi.mock('bullmq', () => ({
  Worker: vi.fn().mockImplementation(function (_name: string, processor: never) {
    state.processor = processor;
    return { on: vi.fn(), close: vi.fn() };
  }),
}));

import { createRetentionWorker, sweepRetention } from '../retention.worker.js';

const counts = {
  unconfirmedRequests: 2,
  consentRequests: 1,
  leads: 3,
  failed: 0,
  storageFailed: 0,
};

describe('retention worker (REV-294)', () => {
  beforeEach(() => {
    state.apply.mockReset().mockResolvedValue(counts);
    state.scheduled.mockClear();
  });

  it('runs applyRetention with the settings, the state table and its own deleter, and logs counts only', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const settings = { unconfirmedRequestDays: 30, consentYears: 3, leadInactiveMonths: 24 };
    const now = new Date('2027-01-01T03:00:00Z');
    const deleteStorage = vi.fn(async () => []);
    const result = await sweepRetention({ settings, now: () => now, deleteStorage });
    expect(result).toEqual(counts);
    expect(state.apply).toHaveBeenCalledTimes(1);
    const [at, used, options] = state.apply.mock.calls[0]!;
    expect(at).toEqual(now);
    expect(used).toEqual(settings);
    expect(options.deleteStorage).toBe(deleteStorage);
    expect(options.rejectableStatuses).toEqual(leadStatusesInto('REJECTED'));
    const line = String(log.mock.calls.at(-1)?.[0]);
    expect(line).toContain('2 unconfirmed owner requests');
    expect(line).toContain('3 inactive leads');
    expect(line).not.toContain('@');
    log.mockRestore();
  });

  it('the worker registers the daily scheduler and its job runs the sweep', async () => {
    const worker = createRetentionWorker();
    expect(worker).toBeDefined();
    expect(state.scheduled).toHaveBeenCalledTimes(1);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await state.processor!({ name: 'retention-sweep', data: {} });
    expect(state.apply).toHaveBeenCalledTimes(1);
  });

  it('a failing run rejects, so BullMQ records it and the next day runs again', async () => {
    state.apply.mockRejectedValue(new Error('mongo down'));
    await expect(sweepRetention({ deleteStorage: vi.fn() })).rejects.toThrow('mongo down');
  });
});
