export interface ClosableWorker {
  name: string;
  /** Stops taking new jobs and resolves when the active ones have finished (BullMQ `Worker.pause()`) */
  pause(): Promise<void>;
  /** `close(true)` drops the active jobs' locks and the connections at once instead of waiting for them */
  close(force?: boolean): Promise<void>;
}

/**
 * REV-270: lets every worker finish its active jobs, waiting at most `timeoutMs`; the ones still running after that are
 * force-closed. A forced job is not failed here: its lock is not renewed any more, so it expires and BullMQ's stalled check
 * returns the job to the queue (owner-preview fails it as `stalled`, by design).
 *
 * The graceful phase uses `pause()` and not `close()` on purpose: once `close()` has started, BullMQ answers a later
 * `close(true)` with the same pending promise, so a forced close could never overtake it.
 *
 * Resolves with the names that had to be forced (empty when all drained in time). Never rejects: a failing worker is logged
 * and counted as forced.
 */
export async function closeWorkersWithin(
  workers: ClosableWorker[],
  timeoutMs: number,
  log: Pick<Console, 'log' | 'warn'> = console,
): Promise<string[]> {
  const open = new Set(workers.map((worker) => worker.name));
  const failed = new Set<string>();

  const graceful = workers.map((worker) =>
    worker
      .pause()
      .then(() => worker.close())
      .then(
        () => {
          open.delete(worker.name);
        },
        (error: unknown) => {
          open.delete(worker.name);
          failed.add(worker.name);
          log.warn(`[Workers] Closing ${worker.name} failed:`, error);
        },
      ),
  );

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<'deadline'>((resolve) => {
    timer = setTimeout(() => resolve('deadline'), timeoutMs);
  });
  const outcome = await Promise.race([
    Promise.all(graceful).then(() => 'drained' as const),
    deadline,
  ]);
  clearTimeout(timer);

  const forced = new Set(failed);
  if (outcome === 'deadline' && open.size > 0) {
    const stillOpen = workers.filter((worker) => open.has(worker.name));
    log.warn(
      `[Workers] Drain deadline of ${timeoutMs} ms reached; force-closing: ${stillOpen.map((w) => w.name).join(', ')}. ` +
        'Their active jobs go back to the queue when their lock expires.',
    );
    await Promise.all(
      stillOpen.map((worker) =>
        worker.close(true).then(
          () => forced.add(worker.name),
          (error: unknown) => {
            forced.add(worker.name);
            log.warn(`[Workers] Force-closing ${worker.name} failed:`, error);
          },
        ),
      ),
    );
  }
  return workers.filter((worker) => forced.has(worker.name)).map((worker) => worker.name);
}
