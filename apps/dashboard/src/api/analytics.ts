import type { IAnalyticsOverview, Serialized } from '@revamp/shared-types';
import { API_BASE_URL, authFetch, readDataOrThrow } from './http.js';

/** The studio's analytics (REV-196). Read only; every role may call it */
export const analyticsApi = {
  async overview(): Promise<Serialized<IAnalyticsOverview>> {
    return readDataOrThrow<Serialized<IAnalyticsOverview>>(
      await authFetch(`${API_BASE_URL}/analytics/overview`, {
        headers: { Accept: 'application/json' },
      }),
    );
  },
};
