import { describe, expect, it, vi } from 'vitest';
import { QUEUE_JOB_OPTIONS, QUEUE_NAMES } from '@revamp/shared-types';

const { queues } = vi.hoisted(() => ({
  queues: [] as { name: string; opts: { defaultJobOptions?: unknown } }[],
}));
vi.mock('bullmq', () => ({
  Queue: vi.fn().mockImplementation(function (name: string, opts: { defaultJobOptions?: unknown }) {
    queues.push({ name, opts });
    return {};
  }),
  QueueEvents: vi.fn().mockImplementation(function () {
    return {};
  }),
}));
vi.mock('../connection.js', () => ({ redisConnection: {} }));

describe('queue declarations (REV-70)', () => {
  it('declares each queue with the shared default job options, and only the expected queues', async () => {
    await import('../ai.queue.js');
    await import('../audit.queue.js');
    await import('../deploy.queue.js');
    await import('../discovery.queue.js');
    await import('../email-test.queue.js');
    await import('../email.queue.js');
    await import('../lot-reservation.queue.js');
    await import('../mvp-page.queue.js');
    await import('../owner-preview.queue.js');
    expect(queues.map((q) => q.name).sort()).toEqual(
      [
        QUEUE_NAMES.AI_GENERATION,
        QUEUE_NAMES.AUDIT,
        QUEUE_NAMES.DEPLOY,
        QUEUE_NAMES.DISCOVERY,
        QUEUE_NAMES.EMAIL_TEST,
        QUEUE_NAMES.EMAIL_DISPATCH,
        QUEUE_NAMES.LOT_RESERVATION,
        QUEUE_NAMES.MVP_PAGE,
        QUEUE_NAMES.OWNER_PREVIEW,
      ].sort(),
    );
    for (const { name, opts } of queues) {
      expect(opts.defaultJobOptions).toBe(
        QUEUE_JOB_OPTIONS[name as keyof typeof QUEUE_JOB_OPTIONS],
      );
    }
  });
});
