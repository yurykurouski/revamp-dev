/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { IDiscoveryCandidate } from '@revamp/shared-types';
import '../../i18n/index.js';
import { apiClient } from '../../api/client.js';
import { useDiscoveryStore } from '../../store/useDiscoveryStore.js';
import { useDiscoverySelection } from '../useDiscoverySelection.js';
import { renderHook } from './renderHook.js';

const candidate = (
  externalId: string,
  extra: Partial<IDiscoveryCandidate> = {},
): IDiscoveryCandidate => ({
  provider: 'osm',
  externalId,
  name: `Business ${externalId}`,
  status: 'new',
  website: `https://${externalId}.example`,
  ...extra,
});
const rated = (verdict: 'good' | 'poor') => ({ outcome: 'assessed', verdict }) as never;

describe('useDiscoverySelection (REV-247)', () => {
  let client: QueryClient;
  let hook: ReturnType<typeof mount> | undefined;
  let pathname = '';

  const Where: React.FC = () => {
    pathname = useLocation().pathname;
    return null;
  };

  const mount = (candidates: IDiscoveryCandidate[]) =>
    renderHook(useDiscoverySelection, { jobId: 'disc-1', candidates }, (child) =>
      React.createElement(
        QueryClientProvider,
        { client },
        React.createElement(MemoryRouter, null, React.createElement(Where), child),
      ),
    );

  beforeEach(() => {
    useDiscoveryStore.setState({
      isOpen: true,
      activeJobId: 'disc-1',
      importResult: null,
      assessmentFilter: 'all',
      sortByAssessment: true,
    });
    client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
  });

  afterEach(() => {
    hook?.unmount();
    hook = undefined;
    client.clear();
    vi.restoreAllMocks();
  });

  it('selects new businesses by default but not the ones rated poor', () => {
    hook = mount([
      candidate('a', { assessment: rated('good') }),
      candidate('b', { assessment: rated('poor') }),
    ]);
    expect([...hook.result.current.selected]).toEqual(['a']);
  });

  it('prunes the selection to the listed rows when the filter changes', () => {
    hook = mount([
      candidate('a', { assessment: rated('good') }),
      candidate('b', { assessment: rated('poor') }),
    ]);
    act(() => hook!.result.current.toggle('b'));
    expect([...hook!.result.current.selected].sort()).toEqual(['a', 'b']);
    act(() => useDiscoveryStore.getState().setAssessmentFilter('poor'));
    expect([...hook!.result.current.selected]).toEqual(['b']);
  });

  it('toggleAll selects and clears only the importable rows', () => {
    hook = mount([
      candidate('a'),
      candidate('b', { unavailable: { reason: 'opted_out' } }),
      candidate('c', { status: 'duplicate' }),
    ]);
    expect(hook.result.current.importable).toEqual(['a']);
    act(() => hook!.result.current.toggleAll());
    expect(hook.result.current.allSelected).toBe(false);
    expect(hook.result.current.selected.size).toBe(0);
    act(() => hook!.result.current.toggleAll());
    expect([...hook.result.current.selected]).toEqual(['a']);
    expect(hook.result.current.allSelected).toBe(true);
  });

  it('hides existing and skipped businesses until their toggles are on', () => {
    hook = mount([
      candidate('a'),
      candidate('b', { status: 'existing_lead' }),
      candidate('c', { status: 'duplicate' }),
    ]);
    expect(hook.result.current.rows.map((r) => r.externalId)).toEqual(['a']);
    act(() => hook!.result.current.setShowExisting(true));
    act(() => hook!.result.current.setShowSkipped(true));
    expect(hook.result.current.rows.map((r) => r.externalId)).toEqual(['a', 'b', 'c']);
  });

  it('imports the selected ids and stores the result', async () => {
    const result = { results: [{ externalId: 'a', outcome: 'imported' }] } as never;
    const spy = vi.spyOn(apiClient, 'importDiscoveryCandidates').mockResolvedValue(result);
    hook = mount([candidate('a'), candidate('b')]);
    act(() => hook!.result.current.toggle('b'));
    await act(async () => hook!.result.current.importSelected());
    expect(spy).toHaveBeenCalledWith('disc-1', ['a']);
    expect(useDiscoveryStore.getState().importResult).toBe(result);
    expect(hook.result.current.importError).toBeNull();
  });

  it('sets importError when the import fails and keeps the Review step', async () => {
    vi.spyOn(apiClient, 'importDiscoveryCandidates').mockRejectedValue(new Error('Import is down'));
    hook = mount([candidate('a')]);
    await act(async () => hook!.result.current.importSelected());
    expect(hook.result.current.importError).toBe('Import is down');
    expect(useDiscoveryStore.getState().importResult).toBeNull();
  });

  it('openLead closes the drawer and opens the lead', () => {
    hook = mount([candidate('a')]);
    act(() => hook!.result.current.openLead('lead-9'));
    expect(useDiscoveryStore.getState().isOpen).toBe(false);
    expect(pathname).toBe('/leads/lead-9');
  });
});
