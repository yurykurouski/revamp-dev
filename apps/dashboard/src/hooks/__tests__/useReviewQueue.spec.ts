/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { apiClient, type ILeadItem } from '../../api/client.js';
import { useAuthStore } from '../../store/useAuthStore.js';
import { LEADS_QUERY_KEY } from '../useLeads.js';
import { useReviewQueue } from '../useReviewQueue.js';
import { renderHook } from './renderHook.js';

const lead = (
  id: string,
  status: ILeadItem['status'],
  createdAt: string,
  businessName = `Lead ${id}`,
): ILeadItem => ({
  id,
  businessName,
  domain: `${id}.example`,
  originalUrl: `https://${id}.example`,
  niche: 'dental',
  city: 'Vilnius',
  status,
  totalScore: 42,
  createdAt,
});

// Needs you, oldest first: n1, n2 (audit failed), n3
const LEADS = [
  lead('n3', 'NEEDS_APPROVAL', '2026-09-27T09:00:00.000Z', 'Linden Physio'),
  lead('n1', 'NEEDS_APPROVAL', '2026-09-25T09:00:00.000Z', 'Harbor Dental'),
  lead('n2', 'AUDIT_FAILED', '2026-09-26T09:00:00.000Z', 'Northside Auto'),
  lead('p1', 'AUDITING', '2026-09-27T08:00:00.000Z', 'Cedar Vet'),
  lead('o1', 'SENT', '2026-09-20T09:00:00.000Z', 'Bright Smile'),
];

describe('useReviewQueue (REV-79, REV-86, REV-247)', () => {
  let client: QueryClient;
  let hook: ReturnType<typeof mount> | undefined;
  let search = '';

  const Probe: React.FC = () => {
    search = useLocation().search;
    return null;
  };
  const query = () => new URLSearchParams(search);
  const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));
  const ids = () => hook!.result.current.leads.map((l) => l.id);

  const mount = (entry = '/') =>
    renderHook(useReviewQueue, undefined, (child) =>
      React.createElement(
        QueryClientProvider,
        { client },
        React.createElement(
          MemoryRouter,
          { initialEntries: [entry] },
          React.createElement(Probe),
          child,
        ),
      ),
    );

  const start = async (entry = '/') => {
    hook = mount(entry);
    await flush();
    await flush();
  };

  const refetchWith = async (leads: ILeadItem[]) => {
    vi.mocked(apiClient.getLeads).mockResolvedValue({ leads, total: leads.length });
    await act(async () => client.invalidateQueries({ queryKey: LEADS_QUERY_KEY }));
    await flush();
    await flush();
  };

  const key = (k: string) =>
    act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }),
      );
    });

  beforeEach(() => {
    useAuthStore.setState({
      session: {
        token: 'tok',
        user: { id: 'u1', email: 'owner@studio.test' },
        organization: { id: 'o1', name: 'Pixel Studio' },
        role: 'owner',
      },
    });
    vi.spyOn(apiClient, 'getLeads').mockResolvedValue({ leads: LEADS, total: LEADS.length });
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  afterEach(() => {
    hook?.unmount();
    hook = undefined;
    client.clear();
    vi.restoreAllMocks();
  });

  it('opens Needs you, oldest first, selects the first lead and pins both in the URL', async () => {
    await start();
    expect(hook!.result.current.bucket).toBe('needs_you');
    expect(ids()).toEqual(['n1', 'n2', 'n3']);
    expect(hook!.result.current.selectedId).toBe('n1');
    expect(query().get('bucket')).toBe('needs_you');
    expect(query().get('lead')).toBe('n1');
    expect(hook!.result.current.counts).toMatchObject({
      needs_you: 3,
      in_progress: 1,
      outreach: 1,
      closed: 0,
    });
  });

  it('writes nothing to the URL once the browser has left the queue (REV-292)', async () => {
    // Default happy-dom location for these specs
    expect(window.location.pathname).toBe('/');
    let release: (value: { leads: ILeadItem[]; total: number }) => void = () => {};
    vi.mocked(apiClient.getLeads).mockReturnValue(new Promise((resolve) => (release = resolve)));
    hook = mount();
    await flush();
    try {
      // A rail click moves the browser at once; the MemoryRouter (the transition) still renders the queue
      window.history.pushState({}, '', '/analytics');
      release({ leads: LEADS, total: LEADS.length });
      await flush();
      await flush();
      expect(hook.result.current.selectedId).toBe('n1');
      expect(query().get('lead')).toBeNull();
      expect(query().get('bucket')).toBeNull();
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  it('takes the bucket from the URL', async () => {
    await start('/?bucket=outreach');
    expect(hook!.result.current.bucket).toBe('outreach');
    expect(ids()).toEqual(['o1']);
  });

  it('opens the bucket of a linked lead when the URL has no bucket', async () => {
    await start('/?lead=p1');
    expect(hook!.result.current.bucket).toBe('in_progress');
    expect(hook!.result.current.selectedId).toBe('p1');
  });

  it('moves the selection with next and previous and writes it to the URL', async () => {
    await start();
    await key('j');
    expect(hook!.result.current.selectedId).toBe('n2');
    expect(query().get('lead')).toBe('n2');
    await key('j');
    await key('j');
    expect(hook!.result.current.selectedId).toBe('n3');
    await key('k');
    expect(hook!.result.current.selectedId).toBe('n2');
  });

  it('starts a new bucket unfiltered, with no lead in the URL until one is selected', async () => {
    await start();
    act(() => hook!.result.current.updateFilters({ statuses: ['AUDIT_FAILED'] }));
    expect(ids()).toEqual(['n2']);
    expect(hook!.result.current.filtering).toBe(true);

    act(() => hook!.result.current.setBucket('outreach'));
    await flush();
    expect(hook!.result.current.filtering).toBe(false);
    expect(hook!.result.current.bucket).toBe('outreach');
    expect(ids()).toEqual(['o1']);
    expect(query().get('lead')).toBe('o1');
  });

  it('clears the filters', async () => {
    await start();
    act(() => hook!.result.current.updateFilters({ statuses: ['AUDIT_FAILED'] }));
    act(() => hook!.result.current.clearFilters());
    expect(hook!.result.current.filtering).toBe(false);
    expect(ids()).toEqual(['n1', 'n2', 'n3']);
  });

  it('keeps the selected lead selected and listed when a refetch moves it to another bucket (REV-86)', async () => {
    await start();
    expect(hook!.result.current.selectedId).toBe('n1');

    await refetchWith(
      LEADS.map((l) => (l.id === 'n1' ? { ...l, status: 'GENERATING' as const } : l)),
    );
    expect(hook!.result.current.bucket).toBe('needs_you');
    expect(hook!.result.current.selectedId).toBe('n1');
    expect(ids()).toEqual(['n1', 'n2', 'n3']);
    expect(query().get('lead')).toBe('n1');
    // The counts stay honest: the lead is counted in the bucket it is in
    expect(hook!.result.current.counts.needs_you).toBe(2);
    expect(hook!.result.current.counts.in_progress).toBe(2);

    // Once the operator moves on, the lead leaves the list
    await key('j');
    expect(hook!.result.current.selectedId).toBe('n2');
    expect(ids()).toEqual(['n2', 'n3']);
  });

  it('selects the next lead after a decision once the decided lead leaves, and names the business in the notice', async () => {
    await start();
    act(() => hook!.result.current.onDecision('approved'));
    expect(hook!.result.current.notice).toBe(
      en.queue.approved.replace('{{name}}', 'Harbor Dental'),
    );

    await refetchWith(
      LEADS.map((l) => (l.id === 'n1' ? { ...l, status: 'SCHEDULED' as const } : l)),
    );
    expect(ids()).toEqual(['n2', 'n3']);
    expect(hook!.result.current.selectedId).toBe('n2');

    act(() => hook!.result.current.clearNotice());
    expect(hook!.result.current.notice).toBeNull();
  });
});
