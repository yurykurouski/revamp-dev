import { useQuery } from '@tanstack/react-query';
import type { IAnalyticsOverview, Serialized } from '@revamp/shared-types';
import { analyticsApi } from '../api/analytics.js';

export const ANALYTICS_QUERY_KEY = ['analytics', 'overview'] as const;

/** The studio's analytics overview (REV-196); counted by the API from stored records, refreshed with the worker updates */
export const useAnalyticsOverviewQuery = () =>
  useQuery<Serialized<IAnalyticsOverview>>({
    queryKey: ANALYTICS_QUERY_KEY,
    queryFn: () => analyticsApi.overview(),
    refetchInterval: 30000,
  });
