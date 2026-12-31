import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Queue, type QueueEvents } from 'bullmq';
import { Redis } from 'ioredis';

const redis = vi.hoisted(() => ({ status: (): string => 'ready' }));
vi.mock('../connection.js', () => ({ redisConnection: {}, redisStatus: () => redis.status() }));

const { QueueUnavailableError, enqueueWithin, readWithin, waitForJob, ENQUEUE_TIMEOUT_MS } =
  await import('../bounded-job.js');

const never = <T>(): Promise<T> => new Promise<T>(() => {});
const events = {} as QueueEvents;
const fakeJob = () => ({
  waitUntilFinished: vi.fn(),
  getState: vi.fn(),
  remove: vi.fn().mockResolvedValue(undefined),
});

beforeEach(() => {
  redis.status = () => 'ready';
});

describe('enqueueWithin (REV-317)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('refuses at once while Redis is not ready', async () => {
    redis.status = () => 'reconnecting';
    const add = vi.fn();
    await expect(enqueueWithin(add, 'Queue')).rejects.toMatchObject({ maybeQueued: false });
    expect(add).not.toHaveBeenCalled();
  });

  it('returns the job the queue accepted', async () => {
    const job = { remove: vi.fn() };
    await expect(enqueueWithin(() => Promise.resolve(job), 'Queue')).resolves.toBe(job);
    expect(job.remove).not.toHaveBeenCalled();
  });

  it('refuses when the queue does not answer in time', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const pending = expect(
      enqueueWithin((s) => {
        signal = s;
        return never<{ remove(): Promise<unknown> }>();
      }, 'Queue'),
    ).rejects.toSatisfy((e) => e instanceof QueueUnavailableError && e.maybeQueued);
    await vi.advanceTimersByTimeAsync(ENQUEUE_TIMEOUT_MS - 1);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(signal?.aborted).toBe(true);
  });

  it('removes a job that lands after the limit', async () => {
    vi.useFakeTimers();
    const job = { remove: vi.fn().mockRejectedValue(new Error('locked')) };
    let land: (value: typeof job) => void = () => {};
    const pending = expect(
      enqueueWithin(() => new Promise<typeof job>((resolve) => (land = resolve)), 'Queue'),
    ).rejects.toMatchObject({ maybeQueued: true });
    await vi.advanceTimersByTimeAsync(ENQUEUE_TIMEOUT_MS);
    await pending;
    expect(job.remove).not.toHaveBeenCalled();

    land(job);
    await vi.advanceTimersByTimeAsync(0);
    expect(job.remove).toHaveBeenCalledTimes(1);
  });

  it('passes a queue error on as unavailable', async () => {
    await expect(
      enqueueWithin(() => Promise.reject(new Error('ECONNREFUSED')), 'Queue'),
    ).rejects.toSatisfy(
      (e) =>
        e instanceof QueueUnavailableError && !e.maybeQueued && e.message.includes('ECONNREFUSED'),
    );
  });
});

describe('readWithin (REV-317)', () => {
  it('returns what was read', async () => {
    await expect(readWithin(() => Promise.resolve('active'), 'Queue')).resolves.toBe('active');
  });

  it('refuses a read that does not answer or fails', async () => {
    await expect(readWithin(never, 'Queue', 5)).rejects.toMatchObject({ maybeQueued: false });
    await expect(
      readWithin(() => Promise.reject(new Error('closed')), 'Queue'),
    ).rejects.toBeInstanceOf(QueueUnavailableError);
  });
});

describe('waitForJob (REV-317)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns the result of a finished job', async () => {
    const job = fakeJob();
    job.waitUntilFinished.mockResolvedValue('ok');
    await expect(waitForJob(job, events, 1000)).resolves.toEqual({ status: 'done', result: 'ok' });
    expect(job.waitUntilFinished).toHaveBeenCalledWith(events, 1000);
  });

  it('ends a wait that never settles', async () => {
    const job = fakeJob();
    job.waitUntilFinished.mockReturnValue(never());
    job.getState.mockResolvedValue('active');
    let outcome: unknown;
    void waitForJob(job, events, 1000).then((o) => (outcome = o));
    await vi.advanceTimersByTimeAsync(5999);
    expect(outcome).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toEqual({ status: 'timeout', running: true });
  });

  it('does not claim an unknown state was dropped', async () => {
    const job = fakeJob();
    job.waitUntilFinished.mockReturnValue(never());
    job.getState.mockReturnValue(never());
    const pending = waitForJob(job, events, 1000);
    await vi.advanceTimersByTimeAsync(11_000);
    await expect(pending).resolves.toEqual({ status: 'timeout', running: true });
    expect(job.remove).not.toHaveBeenCalled();
  });

  it('reports a failed job with its reason', async () => {
    const job = fakeJob();
    job.waitUntilFinished.mockRejectedValue(new Error('boom'));
    job.getState.mockResolvedValue('failed');
    await expect(waitForJob(job, events, 1000)).resolves.toEqual({
      status: 'failed',
      reason: 'boom',
    });
  });

  it.each(['completed', 'unknown', 'active'])(
    'does not say a %s job was not run, and leaves it',
    async (state) => {
      const job = fakeJob();
      job.waitUntilFinished.mockRejectedValue(new Error('timed out'));
      job.getState.mockResolvedValue(state);
      await expect(waitForJob(job, events, 1000)).resolves.toEqual({
        status: 'timeout',
        running: true,
      });
      expect(job.remove).not.toHaveBeenCalled();
    },
  );

  it('reads the reason of a failed job whose event was lost, never passing on a timeout', async () => {
    const lost = new Error(
      'Job wait change timed out before finishing, no finish notification arrived after 1000ms (id=1)',
    );
    const job = fakeJob();
    job.getState.mockResolvedValue('failed');
    job.waitUntilFinished.mockRejectedValueOnce(lost).mockRejectedValueOnce(new Error('boom'));
    await expect(waitForJob(job, events, 1000)).resolves.toEqual({
      status: 'failed',
      reason: 'boom',
    });

    // neither wait is answered
    job.waitUntilFinished.mockReturnValue(never());
    const pending = waitForJob(job, events, 1000);
    await vi.advanceTimersByTimeAsync(11_000);
    await expect(pending).resolves.toEqual({
      status: 'failed',
      reason: 'the worker reported a failure without a reason',
    });
  });

  it.each(['waiting', 'delayed', 'prioritized'])('drops a %s job nobody picked up', async (s) => {
    const job = fakeJob();
    job.waitUntilFinished.mockRejectedValue(new Error('timed out'));
    job.getState.mockResolvedValue(s);
    await expect(waitForJob(job, events, 1000)).resolves.toEqual({
      status: 'timeout',
      running: false,
    });
    expect(job.remove).toHaveBeenCalledTimes(1);
  });

  it('ends even when the removal does not answer', async () => {
    const job = fakeJob();
    job.waitUntilFinished.mockRejectedValue(new Error('timed out'));
    job.getState.mockResolvedValue('waiting');
    job.remove.mockReturnValue(never());
    const pending = waitForJob(job, events, 1000);
    await vi.advanceTimersByTimeAsync(5000);
    await expect(pending).resolves.toEqual({ status: 'timeout', running: false });
  });
});

describe('the limits on a real connection (REV-317)', () => {
  let server: Server;
  let sockets: Socket[];
  let client: Redis;
  let queue: Queue;

  beforeEach(async () => {
    sockets = [];
    // answers the connection handshake, then nothing, like a frozen Redis
    let frozen = false;
    server = createServer((socket) => {
      sockets.push(socket);
      socket.on('data', (data) => {
        if (frozen) return;
        const commands = data.toString().match(/^\*\d+/gm) ?? [];
        socket.write('+OK\r\n'.repeat(commands.length));
      });
      socket.on('error', () => {});
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    client = new Redis({
      host: '127.0.0.1',
      port: (server.address() as AddressInfo).port,
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
    });
    client.on('error', () => {});
    await vi.waitFor(() => expect(client.status).toBe('ready'));
    frozen = true;
    redis.status = () => client.status;
    queue = new Queue('rev317-test', { connection: client });
    queue.on('error', () => {});
  });

  afterEach(async () => {
    client.disconnect();
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('gives up on a server that stops answering', async () => {
    const started = Date.now();
    expect(client.status).toBe('ready');
    await expect(enqueueWithin(() => queue.add('x', {}), 'Test queue', 300)).rejects.toMatchObject({
      maybeQueued: true,
    });
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('refuses at once after the server went away', async () => {
    server.close();
    for (const socket of sockets) socket.destroy();
    await vi.waitFor(() => expect(client.status).not.toBe('ready'));
    const started = Date.now();
    await expect(enqueueWithin(() => queue.add('x', {}), 'Test queue', 300)).rejects.toMatchObject({
      maybeQueued: false,
    });
    expect(Date.now() - started).toBeLessThan(100);
  });
});
