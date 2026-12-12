import { describe, it, expect, vi, afterEach } from 'vitest';
import { closeWorkersWithin, type ClosableWorker } from '../shutdown.js';

afterEach(() => vi.useRealTimers());

/** A fake BullMQ worker: `late` has an active job that ends only after 100 s, unless it is force-closed */
function fake(name: string, behavior: 'now' | 'late' | 'pauseRejects' | 'forceRejects') {
  const pause = vi.fn<() => Promise<void>>(() => {
    if (behavior === 'pauseRejects') return Promise.reject(new Error('boom'));
    if (behavior === 'now') return Promise.resolve();
    return new Promise<void>((resolve) => setTimeout(resolve, 100_000));
  });
  const close = vi.fn<(force?: boolean) => Promise<void>>((force) => {
    if (force && behavior === 'forceRejects') return Promise.reject(new Error('stuck'));
    return Promise.resolve();
  });
  return { name, pause, close } satisfies ClosableWorker;
}

const quietLog = () => ({ log: vi.fn(), warn: vi.fn() });
const forcedCalls = (w: ReturnType<typeof fake>) =>
  w.close.mock.calls.filter((call) => call[0] === true);

describe('closeWorkersWithin (REV-270)', () => {
  it('returns no names when every worker drains before the deadline, and never forces one', async () => {
    const workers = [fake('a', 'now'), fake('b', 'now')];
    const log = quietLog();
    await expect(closeWorkersWithin(workers, 5_000, log)).resolves.toEqual([]);
    for (const w of workers) {
      expect(w.pause).toHaveBeenCalledOnce();
      expect(w.close).toHaveBeenCalledWith();
      expect(forcedCalls(w)).toHaveLength(0);
    }
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('force-closes only the worker still running at the deadline and names it', async () => {
    vi.useFakeTimers();
    const slow = fake('mvp-page-queue', 'late');
    const fast = fake('audit-queue', 'now');
    const log = quietLog();
    const result = closeWorkersWithin([fast, slow], 5_000, log);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(forcedCalls(slow)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toEqual(['mvp-page-queue']);
    expect(forcedCalls(slow)).toHaveLength(1);
    expect(forcedCalls(fast)).toHaveLength(0);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('mvp-page-queue'));
  });

  it('counts a worker whose pause rejects as forced and does not throw', async () => {
    const bad = fake('ai-gen-queue', 'pauseRejects');
    const log = quietLog();
    await expect(closeWorkersWithin([bad, fake('x', 'now')], 5_000, log)).resolves.toEqual([
      'ai-gen-queue',
    ]);
    expect(log.warn).toHaveBeenCalled();
  });

  it('still reports a worker whose forced close rejects, without throwing', async () => {
    vi.useFakeTimers();
    const stuck = fake('deploy-queue', 'forceRejects');
    stuck.pause.mockImplementation(() => new Promise<void>(() => {}));
    const log = quietLog();
    const result = closeWorkersWithin([stuck], 5_000, log);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(result).resolves.toEqual(['deploy-queue']);
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining('Force-closing deploy-queue failed'),
      expect.any(Error),
    );
  });
});
