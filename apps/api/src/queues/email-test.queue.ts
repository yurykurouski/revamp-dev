import { Queue, QueueEvents } from 'bullmq';
import { IEmailTestJobData, IEmailTestJobResult } from '@revamp/shared-types';
import { redisConnection } from './connection.js';
import { QUEUE_JOB_OPTIONS, QUEUE_NAMES } from './queue.constants.js';
import {
  ENQUEUE_TIMEOUT_MS,
  QueueUnavailableError,
  enqueueWithin,
  waitForJob,
} from './bounded-job.js';

/** How long the API waits for the workers to report a test send */
export const EMAIL_TEST_TIMEOUT_MS = 30_000;

export const emailTestQueue = new Queue<IEmailTestJobData, IEmailTestJobResult, string>(
  QUEUE_NAMES.EMAIL_TEST,
  {
    connection: redisConnection,
    defaultJobOptions: QUEUE_JOB_OPTIONS[QUEUE_NAMES.EMAIL_TEST],
  },
);

let queueEvents: QueueEvents | null = null;
const getQueueEvents = (): QueueEvents => {
  queueEvents ??= new QueueEvents(QUEUE_NAMES.EMAIL_TEST, { connection: redisConnection });
  return queueEvents;
};

/** Closes the QueueEvents listener, which holds its own Redis connection, if it was ever opened */
export async function closeEmailTestEvents(): Promise<void> {
  const events = queueEvents;
  queueEvents = null;
  await events?.close();
}

export type EmailTestOutcome =
  | { status: 'sent'; result: IEmailTestJobResult }
  | { status: 'failed'; reason: string }
  | { status: 'timeout' }
  /** The job was not queued in time (REV-317); `maybeQueued`: it may still land */
  | { status: 'unavailable'; maybeQueued: boolean };

/**
 * Queues a test send and waits for the worker's real result (REV-60), so the operator is told
 * "simulated" only when the worker rendered the message (REV-221: nothing is delivered).
 */
export async function sendTestEmailJob(
  data: IEmailTestJobData,
  timeoutMs = EMAIL_TEST_TIMEOUT_MS,
  enqueueTimeoutMs: number = ENQUEUE_TIMEOUT_MS,
): Promise<EmailTestOutcome> {
  const events = getQueueEvents();
  let job;
  try {
    job = await enqueueWithin(
      async (signal) => {
        // Listen before adding, so a fast job can't finish before anyone hears it
        await events.waitUntilReady();
        signal.throwIfAborted();
        return emailTestQueue.add('test-email', data);
      },
      'Test email queue',
      enqueueTimeoutMs,
    );
  } catch (error) {
    if (!(error instanceof QueueUnavailableError)) throw error;
    console.error(`[EmailTestQueue] Could not queue the test email of lead ${data.leadId}:`, error);
    return { status: 'unavailable', maybeQueued: error.maybeQueued };
  }

  // A job nobody picked up is dropped by the wait, so the email doesn't arrive long after it was reported as failed
  const outcome = await waitForJob(job, events, timeoutMs);
  if (outcome.status === 'done') return { status: 'sent', result: outcome.result };
  if (outcome.status === 'failed') return outcome;
  return { status: 'timeout' };
}
