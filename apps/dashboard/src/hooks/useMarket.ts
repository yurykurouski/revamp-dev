import { useEffect, useRef } from 'react';
import {
  keepPreviousData,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import type { IReservationView, NicheType, Serialized } from '@revamp/shared-types';
import { marketApi, type LotListQuery } from '../api/client.js';
import { retryAfterSeconds } from '../utils/marketErrors.js';
import { CHECK_POLL_MS } from '../utils/purchaseFlow.js';
import { LEADS_QUERY_KEY } from './useLeads.js';

export const LOTS_QUERY_KEY = ['market', 'lots'] as const;
export const RELEASES_QUERY_KEY = ['market', 'releases'] as const;
export const INTERESTS_QUERY_KEY = ['market', 'interests'] as const;
export const RESERVATION_QUERY_KEY = ['market', 'reservation'] as const;

/** The reservation is read this often while the dialog waits for the check (REV-238) */
export const RESERVATION_POLL_MS = CHECK_POLL_MS;

/** A reservation in these states changes no more; the poll stops */
const SETTLED: ReadonlySet<IReservationView['status']> = new Set([
  'SUCCEEDED',
  'REFUNDING',
  'REFUNDED',
  'EXPIRED',
  'CANCELED',
]);

/** The poll of one reservation: every two seconds while enabled, until a final status. Unsubscribing (closing the dialog) stops it */
export const reservationQueryOptions = (id: string | undefined, enabled: boolean) =>
  queryOptions<Serialized<IReservationView>>({
    queryKey: [...RESERVATION_QUERY_KEY, id],
    queryFn: () => marketApi.reservation(id!),
    enabled: enabled && !!id,
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchInterval: (query) =>
      query.state.data && SETTLED.has(query.state.data.status) ? false : RESERVATION_POLL_MS,
  });

export const useReservation = (id: string | undefined, enabled: boolean) =>
  useQuery(reservationQueryOptions(id, enabled));

/**
 * One page of masked lots. The API rate-limits the listing per studio, so the page stays fresh for 30 seconds and never
 * refetches on focus; a 429 is retried once after the seconds it names (a second one waits for the operator's Retry).
 */
export function useLots(query: LotListQuery) {
  const result = useQuery({
    queryKey: [...LOTS_QUERY_KEY, query],
    queryFn: () => marketApi.listLots(query),
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    retry: false,
    placeholderData: keepPreviousData,
  });
  const { error, isSuccess, refetch } = result;
  const retriedFor = useRef<string | null>(null);
  const key = JSON.stringify(query);

  useEffect(() => {
    if (isSuccess) retriedFor.current = null;
  }, [isSuccess, result.dataUpdatedAt]);

  useEffect(() => {
    const seconds = retryAfterSeconds(error);
    if (seconds === undefined || retriedFor.current === key) return;
    const id = setTimeout(() => {
      retriedFor.current = key;
      void refetch();
    }, seconds * 1000);
    return () => clearTimeout(id);
  }, [error, key, refetch]);

  return result;
}

export const useReleases = () =>
  useQuery({
    queryKey: RELEASES_QUERY_KEY,
    queryFn: () => marketApi.releases(),
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });

export const useInterests = () =>
  useQuery({ queryKey: INTERESTS_QUERY_KEY, queryFn: () => marketApi.interests() });

/** Every change reloads the list, so the screen shows what the server has */
function useInterestMutation<TVariables, TResult>(
  mutationFn: (variables: TVariables) => Promise<TResult>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSettled: () => queryClient.invalidateQueries({ queryKey: INTERESTS_QUERY_KEY }),
  });
}

export const useAddInterest = () =>
  useInterestMutation((body: { niche: NicheType; city: string }) => marketApi.addInterest(body));
export const useDeleteInterest = () =>
  useInterestMutation((id: string) => marketApi.deleteInterest(id));

export const useReserveLot = () =>
  useMutation({ mutationFn: (lotId: string) => marketApi.reserve(lotId) });
export const useCancelReservation = () =>
  useMutation({ mutationFn: (id: string) => marketApi.cancelReservation(id) });

/** A bought lot is now the studio's lead and no longer listed */
export function invalidateAfterPurchase(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: LEADS_QUERY_KEY });
  void queryClient.invalidateQueries({ queryKey: LOTS_QUERY_KEY });
}
