import { Queue, QueueEvents } from 'bullmq';
import { IMvpPageJobData, IMvpPageJobResult } from '@revamp/shared-types';
import { redisConnection } from './connection.js';
import { QUEUE_JOB_OPTIONS, QUEUE_NAMES } from './queue.constants.js';
import {
  ENQUEUE_TIMEOUT_MS,
  QueueUnavailableError,
  enqueueWithin,
  waitForJob,
} from './bounded-job.js';

/**
 * How long the API waits for a change in the operator's words (REV-139): up to two model calls (the generator keeps to
 * the job's deadline, less the time a publish needs) plus finishing, uploading and measuring the page
 */
export const MVP_PAGE_CHANGE_WAIT_MS = 420_000;

/** How long the API waits for palette and fonts or a restore: a publish, with no model call */
export const MVP_PAGE_PUBLISH_WAIT_MS = 120_000;

export const mvpPageQueue = new Queue<IMvpPageJobData, IMvpPageJobResult, string>(
  QUEUE_NAMES.MVP_PAGE,
  {
    connection: redisConnection,
    defaultJobOptions: QUEUE_JOB_OPTIONS[QUEUE_NAMES.MVP_PAGE],
  },
);

let queueEvents: QueueEvents | null = null;
const getQueueEvents = (): QueueEvents => {
  queueEvents ??= new QueueEvents(QUEUE_NAMES.MVP_PAGE, { connection: redisConnection });
  return queueEvents;
};

/** Closes the QueueEvents listener, which holds its own Redis connection, if it was ever opened */
export async function closeMvpPageEvents(): Promise<void> {
  const events = queueEvents;
  queueEvents = null;
  await events?.close();
}

export type MvpPageOutcome =
  | { status: 'done'; result: IMvpPageJobResult }
  | { status: 'failed'; reason: string }
  /** `running`: a worker had started or finished the job, or its state could not be read, so it may be published */
  | { status: 'timeout'; running: boolean }
  /** The job was not queued in time (REV-317); `maybeQueued`: it may still land */
  | { status: 'unavailable'; maybeQueued: boolean };

/**
 * Queues an operator's change to a model-designed page (REV-85, REV-139) and waits for the worker's result. The job
 * carries the moment the API stops waiting; the worker starts publishing only with time left before it, but a publish
 * that overruns its reserve may still go live, which the timeout reports as `running`.
 */
export async function runMvpPageJob(
  data: Omit<IMvpPageJobData, 'deadline'>,
  timeoutMs: number,
  enqueueTimeoutMs: number = ENQUEUE_TIMEOUT_MS,
): Promise<MvpPageOutcome> {
  const events = getQueueEvents();
  let job;
  try {
    job = await enqueueWithin(
      async (signal) => {
        // Listen before adding, so a fast job can't finish before anyone hears it
        await events.waitUntilReady();
        signal.throwIfAborted();
        return mvpPageQueue.add(data.action, { ...data, deadline: Date.now() + timeoutMs });
      },
      'MVP page queue',
      enqueueTimeoutMs,
    );
  } catch (error) {
    if (!(error instanceof QueueUnavailableError)) throw error;
    console.error(`[MvpPageQueue] Could not queue the change of MVP ${data.mvpProjectId}:`, error);
    return { status: 'unavailable', maybeQueued: error.maybeQueued };
  }

  return waitForJob(job, events, timeoutMs);
}
