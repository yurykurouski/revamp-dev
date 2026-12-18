/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as client from '../client.js';
import { useMvpQuery } from '../../hooks/useLeads.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** REV-246: the 84 importers of `api/client.js` rely on exactly these names; splitting the file must not add or drop one */
describe('api/client.js surface (REV-246)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('exports exactly these runtime names', () => {
    expect(Object.keys(client).sort()).toEqual([
      'ApiError',
      'LEADS_PAGE_SIZE',
      'adminApi',
      'apiClient',
      'authApi',
      'authFetch',
      'fetchAllLeadPages',
      'fetchLeadStats',
      'invitationApi',
      'loggedFetch',
      'mapServerAudit',
      'mapServerLead',
      'marketApi',
      'organizationApi',
      'refreshSessionContext',
      'senderApi',
    ]);
  });

  it('keeps the apiClient methods', () => {
    expect(Object.keys(client.apiClient).sort()).toEqual([
      'approveOutreach',
      'createLead',
      'editMvp',
      'generateMvp',
      'getAudit',
      'getDiscoveryStatus',
      'getLeadStats',
      'getLeads',
      'getLlmProviders',
      'getMvp',
      'getOutbox',
      'importDiscoveryCandidates',
      'rejectLead',
      'restoreMvpVersion',
      'retryAudit',
      'reverseGeocode',
      'saveOutreachDraft',
      'sendTestEmail',
      'startDiscovery',
      'updateMvpTokens',
    ]);
  });

  it('a spy on apiClient still reaches the hooks that call it', async () => {
    vi.spyOn(client.apiClient, 'getMvp').mockResolvedValue(null);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const container = document.createElement('div');
    const root = createRoot(container);
    let seen: ReturnType<typeof useMvpQuery> | undefined;
    const Probe: React.FC = () => {
      seen = useMvpQuery('lead-1');
      return null;
    };
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(Probe),
        ),
      );
    });
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(client.apiClient.getMvp).toHaveBeenCalledWith('lead-1');
    expect(seen?.isSuccess).toBe(true);
    expect(seen?.data).toBeNull();
    act(() => root.unmount());
  });
});
