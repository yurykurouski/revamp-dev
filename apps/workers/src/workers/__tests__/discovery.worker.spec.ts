import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UnrecoverableError } from 'bullmq';
import { createDiscoveryWorker } from '../discovery.worker.js';
import { runDiscovery } from '../../services/discovery.service.js';
import { processPlatformScan } from '../platform-scan.js';

vi.mock('../../services/discovery.service.js', () => ({
  runDiscovery: vi.fn(),
}));
vi.mock('../../queues/connection.js', () => ({
  redisConnection: {} as any,
}));
const failScan = vi.hoisted(() => vi.fn());
vi.mock('@revamp/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@revamp/db')>()),
  failScan,
}));
vi.mock('../platform-scan.js', () => ({
  processPlatformScan: vi.fn(),
}));

let capturedProcessor: ((job: any) => Promise<any>) | null = null;
let capturedOptions: any = null;

vi.mock('bullmq', () => {
  class UnrecoverableError extends Error {}
  return {
    UnrecoverableError,
    Worker: vi.fn().mockImplementation(function (queueName: string, processor: any, opts: any) {
      capturedProcessor = processor;
      capturedOptions = opts;
      return { queueName, on: vi.fn(), close: vi.fn() };
    }),
  };
});

const job = {
  id: 'discovery-1',
  data: { provider: 'osm', niche: 'dental', location: 'Vilnius', limit: 5 },
};

describe('DiscoveryWorker (@revamp/workers)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    capturedProcessor = null;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('should listen on the discovery queue with concurrency 1', () => {
    const worker = createDiscoveryWorker() as any;
    expect(worker.queueName).toBe('discovery-queue');
    expect(capturedOptions.concurrency).toBe(1);
    expect(worker.on).toHaveBeenCalledWith('failed', expect.any(Function));
  });

  describe('a platform-scan job that failed (REV-237)', () => {
    const failedHandler = () => {
      const worker = createDiscoveryWorker() as any;
      return worker.on.mock.calls.find((c: unknown[]) => c[0] === 'failed')![1] as (
        job: unknown,
        err: Error,
      ) => Promise<void>;
    };
    const scanJob = (over: Record<string, unknown> = {}) => ({
      id: 'scan-s1',
      name: 'platform-scan',
      attemptsMade: 2,
      opts: { attempts: 2 },
      data: { scanId: 's1' },
      ...over,
    });

    it('fails the scan with the sanitized error once the attempts are used up', async () => {
      await failedHandler()(scanJob(), new Error('Overpass timed out\n  at stack'));
      expect(failScan).toHaveBeenCalledWith('s1', 'Overpass timed out');
    });

    it('fails it at once on an unrecoverable error', async () => {
      await failedHandler()(
        scanJob({ attemptsMade: 1 }),
        new UnrecoverableError('Location not found'),
      );
      expect(failScan).toHaveBeenCalledWith('s1', 'Location not found');
    });

    it('leaves it for the retry while attempts remain, and ignores studio jobs', async () => {
      const handler = failedHandler();
      await handler(scanJob({ attemptsMade: 1 }), new Error('boom'));
      await handler(
        { id: 'd', name: 'discover-businesses', attemptsMade: 2, opts: { attempts: 2 }, data: {} },
        new Error('boom'),
      );
      await handler(undefined, new Error('boom'));
      expect(failScan).not.toHaveBeenCalled();
    });

    it('never throws when the scan cannot be written', async () => {
      failScan.mockRejectedValueOnce(new Error('db down'));
      await expect(failedHandler()(scanJob(), new Error('boom'))).resolves.toBeUndefined();
    });
  });

  it('hands a platform-scan job (REV-237) to the scan processor and never runs a studio discovery for it', async () => {
    vi.mocked(processPlatformScan).mockResolvedValue({ success: true, scanId: 's1' } as any);
    createDiscoveryWorker();
    const scanJob = { id: 'scan-s1', name: 'platform-scan', data: { scanId: 's1' } };
    await expect(capturedProcessor!(scanJob)).resolves.toEqual({ success: true, scanId: 's1' });
    expect(processPlatformScan).toHaveBeenCalledWith(scanJob);
    expect(runDiscovery).not.toHaveBeenCalled();
  });

  it('should run discovery and return the import summary', async () => {
    const summary = {
      found: 2,
      candidates: [
        { provider: 'osm' as const, externalId: 'node/1', name: 'A', status: 'new' as const },
        {
          provider: 'osm' as const,
          externalId: 'node/2',
          name: 'B',
          status: 'no_website' as const,
        },
      ],
      counts: { new: 1, existing_lead: 0, duplicate: 0, no_website: 1, invalid: 0 },
      requests: 2,
      exhausted: true,
    };
    vi.mocked(runDiscovery).mockResolvedValue(summary);
    createDiscoveryWorker();

    await expect(capturedProcessor!(job)).resolves.toEqual(summary);
    expect(runDiscovery).toHaveBeenCalledWith(job.data);
    expect(console.log).toHaveBeenCalledWith(
      expect.stringMatching(
        /after 2 request\(s\) \(provider exhausted\): found 2, new 1, .*no website 1/,
      ),
    );
  });

  it('should count statuses itself when a result has no counts', async () => {
    vi.mocked(runDiscovery).mockResolvedValue({
      found: 1,
      candidates: [{ provider: 'osm', externalId: 'node/1', name: 'A', status: 'existing_lead' }],
    });
    createDiscoveryWorker();

    await capturedProcessor!(job);
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('already leads 1'));
  });

  it.each([
    'GOOGLE_PLACES_API_KEY is not configured',
    'Location not found: Atlantis',
    'Google Places request failed with HTTP 403: key invalid',
  ])('should mark "%s" as unrecoverable', async (message) => {
    vi.mocked(runDiscovery).mockRejectedValue(new Error(message));
    createDiscoveryWorker();

    const error = await capturedProcessor!(job).catch((e) => e);
    expect(error).toBeInstanceOf(UnrecoverableError);
    expect(error.message).toBe(message);
  });

  it('should rethrow transient errors so BullMQ retries them', async () => {
    const transient = new Error('Overpass request failed with HTTP 504');
    vi.mocked(runDiscovery).mockRejectedValue(transient);
    createDiscoveryWorker();

    const error = await capturedProcessor!(job).catch((e) => e);
    expect(error).toBe(transient);
    expect(error).not.toBeInstanceOf(UnrecoverableError);
  });
});
