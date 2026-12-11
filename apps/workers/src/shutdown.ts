export interface ClosableWorker {
  name: string;
  close(force?: boolean): Promise<void>;
}

/**
 * REV-270: closes every worker gracefully (BullMQ waits for the active jobs), waiting at most `timeoutMs`; the ones still
 * open after that are force-closed. A forced job is not failed here: its lock expires and BullMQ's stalled check returns it
 * to the queue (or fails it as `stalled` for owner-preview, by design).
 * Resolves with the names that had to be forced (empty when all drained in time). Never rejects: a close error is logged and
 * counted as forced.
 */
export async function closeWorkersWithin(
  workers: ClosableWorker[],
  timeoutMs: number,
  log: Pick<Console, 'log' | 'warn'> = console,
): Promise<string[]> {
  const open = new Set(workers.map((worker) => worker.name));
  const forced = new Set<string>();

  const graceful = workers.map((worker) =>
    worker.close().then(
      () => {
        open.delete(worker.name);
      },
      (error: unknown) => {
        open.delete(worker.name);
        forced.add(worker.name);
        log.warn(`[Workers] Closing ${worker.name} failed:`, error);
      },
    ),
  );

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<'deadline'>((resolve) => {
    timer = setTimeout(() => resolve('deadline'), timeoutMs);
  });
  const outcome = await Promise.race([Promise.all(graceful).then(() => 'drained' as const), deadline]);
  clearTimeout(timer);

  if (outcome === 'deadline' && open.size > 0) {
    const stillOpen = workers.filter((worker) => open.has(worker.name));
    log.warn(`[Workers] Drain deadline of ${timeoutMs} ms reached; force-closing: ${stillOpen.map((w) => w.name).join(', ')}. Their active jobs go back to the queue when the lock expires.`);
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
