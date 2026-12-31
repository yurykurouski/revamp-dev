/**
 * Time limits for the queue calls of an operator request (REV-317). The Redis connection retries forever
 * (`maxRetriesPerRequest: null`), and a frozen Redis still reports `ready`, so without a limit `add`, `waitUntilReady`,
 * `waitUntilFinished` and `getState` never settle and the request hangs.
 */
import type { Job, QueueEvents } from 'bullmq';
import { redisStatus } from './connection.js';
import { withTimeout } from '../services/with-timeout.js';

/** How long a request waits for Redis to accept a job */
export const ENQUEUE_TIMEOUT_MS = 5000;

/** How long past a job's own limit the API still waits for its result */
export const JOB_GRACE_MS = 5000;

/** How long reading or removing a job may take */
export const JOB_READ_TIMEOUT_MS = 5000;

/** `maybeQueued`: the queue call was sent but not answered, so the job may still land */
export class QueueUnavailableError extends Error {
  constructor(
    message: string,
    readonly maybeQueued: boolean,
  ) {
    super(message);
    this.name = 'QueueUnavailableError';
  }
}

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Queues a job, or throws QueueUnavailableError. `add` gets a signal that aborts at the limit */
export async function enqueueWithin<T extends { remove(): Promise<unknown> }>(
  add: (signal: AbortSignal) => Promise<T>,
  what: string,
  timeoutMs: number = ENQUEUE_TIMEOUT_MS,
): Promise<T> {
  // ioredis keeps a command sent while disconnected and runs it on reconnect; not calling it leaves no late job
  const status = redisStatus();
  if (status !== 'ready') throw new QueueUnavailableError(`${what}: Redis is ${status}`, false);

  const controller = new AbortController();
  const pending = (async () => add(controller.signal))();
  let rejected = false;
  pending.catch(() => {
    rejected = true;
  });
  try {
    return await withTimeout(pending, timeoutMs, what);
  } catch (error) {
    if (rejected) throw new QueueUnavailableError(`${what}: ${reasonOf(error)}`, false);
    controller.abort();
    // a job that still lands is removed: the caller has been told it was not queued in time
    pending.then((job) => job.remove()).catch(() => undefined);
    throw new QueueUnavailableError(reasonOf(error), true);
  }
}

/** Reads from a queue, or throws QueueUnavailableError with maybeQueued false */
export async function readWithin<T>(
  read: () => Promise<T>,
  what: string,
  timeoutMs: number = JOB_READ_TIMEOUT_MS,
): Promise<T> {
  try {
    return await withTimeout((async () => read())(), timeoutMs, what);
  } catch (error) {
    throw new QueueUnavailableError(`${what}: ${reasonOf(error)}`, false);
  }
}

export type WaitOutcome<R> =
  | { status: 'done'; result: R }
  | { status: 'failed'; reason: string }
  /** `running`: a worker had started or finished the job, or its state could not be read */
  | { status: 'timeout'; running: boolean };

/** The texts of a wait that ran out of time, ours and BullMQ's: they say nothing about why a job failed */
const WAIT_TIMEOUT =
  /^Job (wait .*timed out before finishing|(result|reason) did not answer within)/;
const NO_REASON = 'the worker reported a failure without a reason';

/**
 * The worker's reason for a failed job. When the wait ran out of time the failed event was lost, so a second wait asks
 * again: it finds the job finished and rejects with the stored reason (`job.failedReason` here is stale).
 */
async function failureReason<R>(
  job: Pick<Job<unknown, R>, 'waitUntilFinished'>,
  events: QueueEvents,
  error: unknown,
  readMs: number,
): Promise<string> {
  let reason = reasonOf(error);
  if (WAIT_TIMEOUT.test(reason)) {
    reason = await withTimeout(job.waitUntilFinished(events, readMs), readMs, 'Job reason').then(
      () => NO_REASON,
      reasonOf,
    );
  }
  return WAIT_TIMEOUT.test(reason) ? NO_REASON : reason;
}

/**
 * Waits for a job no longer than its limit plus a grace: BullMQ starts its own timer only once the queue is ready, so
 * that timer alone never fires while Redis does not answer. A job nobody picked up is removed.
 */
export async function waitForJob<R>(
  job: Pick<Job<unknown, R>, 'waitUntilFinished' | 'getState' | 'remove'>,
  events: QueueEvents,
  timeoutMs: number,
  limits: { graceMs?: number; readMs?: number } = {},
): Promise<WaitOutcome<R>> {
  const { graceMs = JOB_GRACE_MS, readMs = JOB_READ_TIMEOUT_MS } = limits;
  try {
    const result = await withTimeout(
      job.waitUntilFinished(events, timeoutMs),
      timeoutMs + graceMs,
      'Job result',
    );
    return { status: 'done', result };
  } catch (error) {
    let state: string;
    try {
      state = await readWithin(() => job.getState(), 'Job state', readMs);
    } catch {
      return { status: 'timeout', running: true };
    }
    if (state === 'failed') {
      return { status: 'failed', reason: await failureReason(job, events, error, readMs) };
    }
    // Only a job still in line was certainly not run: `completed`, `unknown` (removed once finished) and the rest may have
    const queued = state === 'waiting' || state === 'delayed' || state === 'prioritized';
    if (queued) await readWithin(() => job.remove(), 'Job removal', readMs).catch(() => undefined);
    return { status: 'timeout', running: !queued };
  }
}
