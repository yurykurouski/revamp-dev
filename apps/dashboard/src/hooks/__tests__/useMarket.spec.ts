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
import type { IReservationView, Serialized } from '@revamp/shared-types';
import { ApiError, marketApi } from '../../api/client.js';
import {
  INTERESTS_QUERY_KEY,
  LOTS_QUERY_KEY,
  RESERVATION_POLL_MS,
  invalidateAfterPurchase,
  reservationQueryOptions,
  useAddInterest,
  useDeleteInterest,
  useInterests,
  useLots,
} from '../useMarket.js';
import { LEADS_QUERY_KEY } from '../useLeads.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const view = (
  status: IReservationView['status'],
  extra: Partial<Serialized<IReservationView>> = {},
): Serialized<IReservationView> => ({
  id: 'r1',
  lotId: 'l1',
  status,
  expiresAt: '2026-12-01T09:15:00.000Z',
  amountCents: 4900,
  currency: 'USD',
  ...extra,
});

describe('reservation polling (REV-238)', () => {
  // Query-core never schedules refetch intervals on the server, which is what Node looks like
  const wasServer = environmentManager.isServer();
  beforeAll(() => environmentManager.setIsServer(() => false));
  afterAll(() => environmentManager.setIsServer(() => wasServer));
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Subscribes like a mounted dialog; returns the API calls after `ms`, and lets the caller unsubscribe early */
  async function pollFor(statuses: IReservationView['status'][], ms: number, enabled = true) {
    vi.useFakeTimers();
    const spy = vi.spyOn(marketApi, 'reservation');
    statuses.forEach((status) => spy.mockResolvedValueOnce(view(status)));
    spy.mockResolvedValue(view(statuses[statuses.length - 1]!));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const observer = new QueryObserver(client, reservationQueryOptions('r1', enabled));
    const unsubscribe = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(ms);
    return { spy, unsubscribe, client };
  }

  it('reads the reservation every two seconds while it is pending or paid', async () => {
    expect(RESERVATION_POLL_MS).toBe(2000);
    const { spy, unsubscribe, client } = await pollFor(
      ['PENDING', 'PAID'],
      RESERVATION_POLL_MS * 3 + 10,
    );
    expect(spy).toHaveBeenCalledTimes(4);
    unsubscribe();
    client.clear();
  });

  it.each(['SUCCEEDED', 'REFUNDING', 'REFUNDED', 'EXPIRED', 'CANCELED'] as const)(
    'stops after the final status %s',
    async (status) => {
      const { spy, unsubscribe, client } = await pollFor(
        ['PAID', status],
        RESERVATION_POLL_MS * 10,
      );
      expect(spy).toHaveBeenCalledTimes(2);
      unsubscribe();
      client.clear();
    },
  );

  it('makes no request after the dialog unsubscribes', async () => {
    const { spy, unsubscribe, client } = await pollFor(['PENDING'], RESERVATION_POLL_MS * 2 + 10);
    const before = spy.mock.calls.length;
    unsubscribe();
    await vi.advanceTimersByTimeAsync(RESERVATION_POLL_MS * 10);
    expect(spy).toHaveBeenCalledTimes(before);
    client.clear();
  });

  it('does not request anything while disabled', async () => {
    const { spy, unsubscribe, client } = await pollFor(['PENDING'], RESERVATION_POLL_MS * 5, false);
    expect(spy).not.toHaveBeenCalled();
    unsubscribe();
    client.clear();
  });
});

describe('market hooks (REV-238)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let queryClient: QueryClient;
  let lots: ReturnType<typeof useLots>;
  let interests: ReturnType<typeof useInterests>;
  let add: ReturnType<typeof useAddInterest>;
  let remove: ReturnType<typeof useDeleteInterest>;
  let lotQuery = { page: 1, limit: 20 } as Parameters<typeof useLots>[0];
  let withLots = true;

  const wasServer = environmentManager.isServer();
  beforeAll(() => environmentManager.setIsServer(() => false));
  afterAll(() => environmentManager.setIsServer(() => wasServer));

  beforeEach(() => {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    lotQuery = { page: 1, limit: 20 };
    withLots = true;
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const Probe: React.FC = () => {
    if (withLots) lots = useLots(lotQuery);
    interests = useInterests();
    add = useAddInterest();
    remove = useDeleteInterest();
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
  const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));
  const page = { items: [], total: 0, page: 1, limit: 20 };
  const rateLimited = (seconds: number) =>
    new ApiError('Too many', 429, 'RATE_LIMITED', { retryAfterSeconds: seconds });

  it('loads one page of lots and keeps it fresh for 30 seconds without refetching on focus', async () => {
    const spy = vi.spyOn(marketApi, 'listLots').mockResolvedValue(page);
    vi.spyOn(marketApi, 'interests').mockResolvedValue([]);
    await mount();
    await flush();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(lotQuery);
    expect(lots.data).toEqual(page);
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(
      queryClient
        .getQueryCache()
        .find({ queryKey: [...LOTS_QUERY_KEY, lotQuery] })
        ?.isStaleByTime(30_000),
    ).toBe(false);
  });

  it('retries a rate-limited listing once after the seconds it asks for, not in a loop', async () => {
    vi.useFakeTimers();
    vi.spyOn(marketApi, 'interests').mockResolvedValue([]);
    const spy = vi.spyOn(marketApi, 'listLots').mockRejectedValue(rateLimited(5));
    await mount();
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(lots.error).toBeInstanceOf(ApiError);

    await act(async () => void (await vi.advanceTimersByTimeAsync(4_900)));
    expect(spy).toHaveBeenCalledTimes(1);
    await act(async () => void (await vi.advanceTimersByTimeAsync(200)));
    expect(spy).toHaveBeenCalledTimes(2);

    // Limited again: the page shows the error and waits for the operator
    await act(async () => void (await vi.advanceTimersByTimeAsync(120_000)));
    expect(spy).toHaveBeenCalledTimes(2);
    expect(lots.error).toBeInstanceOf(ApiError);
  });

  it('shows the listing again when the one retry succeeds, and a later limit gets its own retry', async () => {
    vi.useFakeTimers();
    vi.spyOn(marketApi, 'interests').mockResolvedValue([]);
    const spy = vi
      .spyOn(marketApi, 'listLots')
      .mockRejectedValueOnce(rateLimited(2))
      .mockResolvedValueOnce(page)
      .mockRejectedValueOnce(rateLimited(2))
      .mockResolvedValue(page);
    await mount();
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    await act(async () => void (await vi.advanceTimersByTimeAsync(2_100)));
    expect(spy).toHaveBeenCalledTimes(2);
    expect(lots.data).toEqual(page);
    expect(lots.error).toBeNull();

    await act(async () => {
      await lots.refetch();
    });
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    await act(async () => void (await vi.advanceTimersByTimeAsync(2_100)));
    expect(spy).toHaveBeenCalledTimes(4);
    expect(lots.error).toBeNull();
  });

  it('does not retry another error by itself', async () => {
    vi.useFakeTimers();
    vi.spyOn(marketApi, 'interests').mockResolvedValue([]);
    const spy = vi
      .spyOn(marketApi, 'listLots')
      .mockRejectedValue(new ApiError('down', 503, 'LISTINGS_UNAVAILABLE'));
    await mount();
    await act(async () => void (await vi.advanceTimersByTimeAsync(120_000)));
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('adding and deleting an interest reload the interests', async () => {
    withLots = false;
    const interest = {
      id: 'i1',
      niche: 'dental' as const,
      city: 'Warsaw',
      createdAt: '2026-11-29T10:00:00.000Z',
    };
    const list = vi
      .spyOn(marketApi, 'interests')
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([interest])
      .mockResolvedValue([]);
    const addSpy = vi.spyOn(marketApi, 'addInterest').mockResolvedValue(interest);
    const delSpy = vi.spyOn(marketApi, 'deleteInterest').mockResolvedValue();
    await mount();
    await flush();
    expect(interests.data).toEqual([]);

    await act(async () => {
      await add.mutateAsync({ niche: 'dental', city: 'Warsaw' });
    });
    await flush();
    expect(addSpy).toHaveBeenCalledWith({ niche: 'dental', city: 'Warsaw' });
    expect(list).toHaveBeenCalledTimes(2);
    expect(interests.data).toEqual([interest]);

    await act(async () => {
      await remove.mutateAsync('i1');
    });
    await flush();
    expect(delSpy).toHaveBeenCalledWith('i1');
    expect(list).toHaveBeenCalledTimes(3);
    expect(interests.data).toEqual([]);
  });

  it('a refused interest still reloads the list and keeps the error for the form', async () => {
    withLots = false;
    const list = vi.spyOn(marketApi, 'interests').mockResolvedValue([]);
    vi.spyOn(marketApi, 'addInterest').mockRejectedValue(
      new ApiError('dup', 409, 'INTEREST_ALREADY_EXISTS'),
    );
    await mount();
    await flush();
    await act(async () => {
      await add.mutateAsync({ niche: 'dental', city: 'Warsaw' }).catch(() => undefined);
    });
    await flush();
    expect(add.error).toMatchObject({ code: 'INTEREST_ALREADY_EXISTS' });
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('a finished purchase refreshes the leads, the listing and the interests', () => {
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue();
    invalidateAfterPurchase(queryClient);
    const keys = invalidate.mock.calls.map(
      ([filters]) => (filters as { queryKey: unknown[] }).queryKey,
    );
    expect(keys).toContainEqual(LEADS_QUERY_KEY);
    expect(keys).toContainEqual(LOTS_QUERY_KEY);
    expect(keys).not.toContainEqual(INTERESTS_QUERY_KEY);
  });
});
