import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ISimulationParams,
  IPlatformScan,
  LotStatus,
  NicheType,
  ScanStatus,
  Serialized,
} from '@revamp/shared-types';
import { adminApi, type IPaged, type PrivacySubjectBody } from '../api/client.js';
import { LOTS_QUERY_KEY } from './useMarket.js';

export const ADMIN_DEMAND_QUERY_KEY = ['admin', 'demand'] as const;
export const ADMIN_SCANS_QUERY_KEY = ['admin', 'scans'] as const;
export const ADMIN_LOTS_QUERY_KEY = ['admin', 'lots'] as const;
export const ADMIN_OUTBOX_QUERY_KEY = ['admin', 'platform-emails'] as const;

/** The scans list refreshes this often while one is queued or running (REV-238) */
export const SCAN_POLL_MS = 10_000;

export const hasActiveScan = (page: IPaged<Serialized<IPlatformScan>> | undefined): boolean =>
  !!page?.items.some((scan) => scan.status === 'QUEUED' || scan.status === 'RUNNING');

export const scansQueryOptions = (query: { status?: ScanStatus; page: number; limit: number }) =>
  queryOptions({
    queryKey: [...ADMIN_SCANS_QUERY_KEY, query],
    queryFn: () => adminApi.scans(query),
    refetchInterval: (q) => (hasActiveScan(q.state.data) ? SCAN_POLL_MS : false),
  });

export const useScans = (query: { status?: ScanStatus; page: number; limit: number }) =>
  useQuery(scansQueryOptions(query));

export const useDemand = (query: { niche?: NicheType; minStudios?: number }) =>
  useQuery({ queryKey: [...ADMIN_DEMAND_QUERY_KEY, query], queryFn: () => adminApi.demand(query) });

export const useAdminLots = (query: { status?: LotStatus; page: number; limit: number }) =>
  useQuery({ queryKey: [...ADMIN_LOTS_QUERY_KEY, query], queryFn: () => adminApi.lots(query) });

/** The simulated platform outbox (REV-255) */
export const usePlatformEmails = (query: { page: number; limit: number }) =>
  useQuery({
    queryKey: [...ADMIN_OUTBOX_QUERY_KEY, query],
    queryFn: () => adminApi.platformEmails(query),
  });

export function useStartScan() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { niche: NicheType; city: string }) => adminApi.startScan(body),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ADMIN_SCANS_QUERY_KEY }),
  });
}

/** Opening or withdrawing a lot changes what studios can list too */
function useLotMutation(mutationFn: (id: string) => Promise<unknown>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ADMIN_LOTS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: LOTS_QUERY_KEY });
    },
  });
}

export const useOpenLot = () => useLotMutation((id: string) => adminApi.openLot(id));
export const useWithdrawLot = () => useLotMutation((id: string) => adminApi.withdrawLot(id));

/** Nothing is stored: the report lives in the mutation result, so there is no cache to invalidate (REV-239) */
export const useSimulate = () =>
  useMutation({ mutationFn: (body: ISimulationParams) => adminApi.simulate(body) });

/** REV-295: data-subject requests. Nothing is cached: a lookup is a record of its own and an answer goes stale at once */
export const usePrivacyLookup = () =>
  useMutation({ mutationFn: (body: PrivacySubjectBody) => adminApi.privacyLookup(body) });
export const usePrivacyExport = () =>
  useMutation({ mutationFn: (body: PrivacySubjectBody) => adminApi.privacyExport(body) });
export const usePrivacyErase = () =>
  useMutation({
    mutationFn: (body: PrivacySubjectBody & { confirm: string }) => adminApi.privacyErase(body),
  });
