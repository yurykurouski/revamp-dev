/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
  environmentManager,
} from '@tanstack/react-query';
import type { IPlatformScan, Serialized } from '@revamp/shared-types';
import { adminApi } from '../../api/client.js';
import { LOTS_QUERY_KEY } from '../useMarket.js';
import {
  ADMIN_LOTS_QUERY_KEY,
  ADMIN_SCANS_QUERY_KEY,
  SCAN_POLL_MS,
  hasActiveScan,
  scansQueryOptions,
  useOpenLot,
  useStartScan,
  useWithdrawLot,
} from '../useAdmin.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const scan = (status: IPlatformScan['status']): Serialized<IPlatformScan> => ({
  _id: 's1',
  niche: 'dental',
  city: 'Warsaw',
  trigger: 'admin',
  status,
  counts: { found: 0, eligible: 0, audited: 0, skipped: 0, lots: 0 },
  createdAt: '2026-11-29T10:00:00.000Z',
  updatedAt: '2026-11-29T10:00:00.000Z',
});
const paged = (...statuses: IPlatformScan['status'][]) => ({
  items: statuses.map(scan),
  pagination: { page: 1, limit: 20, total: statuses.length, totalPages: 1 },
});

describe('hasActiveScan (REV-238)', () => {
  it('is true only while a scan is queued or running', () => {
    expect(hasActiveScan(paged('DONE', 'QUEUED'))).toBe(true);
    expect(hasActiveScan(paged('RUNNING'))).toBe(true);
    expect(hasActiveScan(paged('DONE', 'FAILED'))).toBe(false);
    expect(hasActiveScan(paged())).toBe(false);
    expect(hasActiveScan(undefined)).toBe(false);
  });
});

describe('scans polling (REV-238)', () => {
  const wasServer = environmentManager.isServer();
  beforeAll(() => environmentManager.setIsServer(() => false));
  afterAll(() => environmentManager.setIsServer(() => wasServer));
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function pollFor(answers: ReturnType<typeof paged>[], ms: number): Promise<number> {
    vi.useFakeTimers();
    const spy = vi.spyOn(adminApi, 'scans');
    answers.forEach((a) => spy.mockResolvedValueOnce(a));
    spy.mockResolvedValue(answers[answers.length - 1]!);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const observer = new QueryObserver(client, scansQueryOptions({ page: 1, limit: 20 }));
    const unsubscribe = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(ms);
    unsubscribe();
    client.clear();
    return spy.mock.calls.length;
  }

  it('refreshes every ten seconds while a scan is active', async () => {
    expect(SCAN_POLL_MS).toBe(10_000);
    expect(await pollFor([paged('RUNNING')], SCAN_POLL_MS * 3 + 10)).toBe(4);
  });

  it('stops refreshing once no scan is active', async () => {
    expect(await pollFor([paged('QUEUED'), paged('DONE')], SCAN_POLL_MS * 6)).toBe(2);
  });

  it('does not refresh a list without an active scan', async () => {
    expect(await pollFor([paged('DONE', 'FAILED')], SCAN_POLL_MS * 6)).toBe(1);
  });
});

describe('admin mutations (REV-238)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let queryClient: QueryClient;
  let start: ReturnType<typeof useStartScan>;
  let open: ReturnType<typeof useOpenLot>;
  let withdraw: ReturnType<typeof useWithdrawLot>;

  beforeEach(() => {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  const Probe: React.FC = () => {
    start = useStartScan();
    open = useOpenLot();
    withdraw = useWithdrawLot();
    return null;
  };
  const mount = () =>
    act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(Probe),
        ),
      );
    });
  const invalidated = () => {
    const spy = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue();
    return () => spy.mock.calls.map(([filters]) => (filters as { queryKey: unknown[] }).queryKey);
  };

  it('starting a scan reloads the scans', async () => {
    vi.spyOn(adminApi, 'startScan').mockResolvedValue(scan('QUEUED'));
    const keys = invalidated();
    await mount();
    await act(async () => {
      await start.mutateAsync({ niche: 'dental', city: 'Warsaw' });
    });
    expect(keys()).toContainEqual(ADMIN_SCANS_QUERY_KEY);
  });

  it('opening or withdrawing a lot reloads the admin lots and the market listing', async () => {
    vi.spyOn(adminApi, 'openLot').mockResolvedValue({ _id: 'l1' } as never);
    vi.spyOn(adminApi, 'withdrawLot').mockResolvedValue({ _id: 'l1' } as never);
    const keys = invalidated();
    await mount();
    await act(async () => {
      await open.mutateAsync('l1');
    });
    expect(keys()).toContainEqual(ADMIN_LOTS_QUERY_KEY);
    expect(keys()).toContainEqual(LOTS_QUERY_KEY);
    await act(async () => {
      await withdraw.mutateAsync('l1');
    });
    expect(
      keys().filter((k) => JSON.stringify(k) === JSON.stringify(ADMIN_LOTS_QUERY_KEY)),
    ).toHaveLength(2);
  });
});
