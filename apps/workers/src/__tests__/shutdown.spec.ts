import { describe, it, expect, vi, afterEach } from 'vitest';
import { closeWorkersWithin, type ClosableWorker } from '../shutdown.js';

afterEach(() => vi.useRealTimers());

function fake(name: string, behavior: 'now' | 'late' | 'reject') {
  const close = vi.fn<(force?: boolean) => Promise<void>>((force) => {
    if (behavior === 'reject') return Promise.reject(new Error('boom'));
    if (behavior === 'now' || force) return Promise.resolve();
    return new Promise<void>((resolve) => setTimeout(resolve, 100_000));
  });
  return { name, close } satisfies ClosableWorker;
}

const quietLog = () => ({ log: vi.fn(), warn: vi.fn() });

describe('closeWorkersWithin (REV-270)', () => {
  it('returns no names when every worker drains before the deadline', async () => {
    const workers = [fake('a', 'now'), fake('b', 'now')];
    const log = quietLog();
    await expect(closeWorkersWithin(workers, 5_000, log)).resolves.toEqual([]);
    for (const w of workers) expect(w.close).toHaveBeenCalledWith();
    expect(workers.some((w) => w.close.mock.calls.some((c) => c[0] === true))).toBe(false);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('force-closes only the worker still open at the deadline and names it', async () => {
    vi.useFakeTimers();
    const slow = fake('mvp-page-queue', 'late');
    const fast = fake('audit-queue', 'now');
    const log = quietLog();
    const result = closeWorkersWithin([fast, slow], 5_000, log);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(result).resolves.toEqual(['mvp-page-queue']);
    expect(slow.close).toHaveBeenCalledWith(true);
    expect(fast.close).not.toHaveBeenCalledWith(true);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('mvp-page-queue'));
  });

  it('counts a rejecting close as forced and does not throw', async () => {
    const bad = fake('ai-gen-queue', 'reject');
    const log = quietLog();
    await expect(closeWorkersWithin([bad, fake('x', 'now')], 5_000, log)).resolves.toEqual(['ai-gen-queue']);
    expect(log.warn).toHaveBeenCalled();
  });
});
