/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { apiClient, ApiError, type ILeadItem } from '../../api/client.js';
import { useAuthStore } from '../../store/useAuthStore.js';
import { DRAFT_AUTOSAVE_MS, useDraftAutosave } from '../useDraftAutosave.js';
import { useEmailDraft } from '../useEmailDraft.js';
import { renderHook } from './renderHook.js';

const lead: ILeadItem = {
  id: 'lead-1',
  businessName: 'Barber Warszawa',
  domain: 'barber.example.pl',
  originalUrl: 'https://barber.example.pl',
  niche: 'BARBERSHOP' as ILeadItem['niche'],
  status: 'NEEDS_APPROVAL' as ILeadItem['status'],
  previewUrl: 'https://demos.example/v/barber/index.html',
  createdAt: '2026-10-29T10:00:00.000Z',
};

const asRole = (role: 'owner' | 'operator' | 'viewer') =>
  useAuthStore.setState({
    session: {
      token: 't',
      user: { id: 'u', email: 'a@b.test' },
      organization: { id: 'o', name: 'S' },
      role,
    },
  });

describe('useDraftAutosave (REV-196)', () => {
  let queryClient: QueryClient;
  let save: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    queryClient = new QueryClient();
    asRole('owner');
    save = vi
      .spyOn(apiClient, 'saveOutreachDraft')
      .mockResolvedValue({ leadId: 'lead-1', savedAt: '2026-12-18T10:05:00.000Z' });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const mount = (item: ILeadItem = lead) =>
    renderHook(
      (props: { lead: ILeadItem }) => {
        const draft = useEmailDraft(props.lead, null, 'Studio');
        const status = useDraftAutosave(props.lead, draft);
        return { draft, status };
      },
      { lead: item },
      (child) => React.createElement(QueryClientProvider, { client: queryClient }, child),
    );
  const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

  it('saves nothing just because a lead was opened', async () => {
    const view = mount();
    await tick(DRAFT_AUTOSAVE_MS * 5);
    expect(save).not.toHaveBeenCalled();
    expect(view.result.current.status).toBe('idle');
    view.unmount();
    expect(save).not.toHaveBeenCalled();
  });

  it('does not save the default again when the signer changes it', async () => {
    const view = mount();
    await tick(DRAFT_AUTOSAVE_MS * 5);
    view.rerender({ lead });
    expect(save).not.toHaveBeenCalled();
    view.unmount();
  });

  it('saves one second after the last edit, the template text as it is', async () => {
    const view = mount();
    act(() => view.result.current.draft.setSubject('Hi'));
    await tick(DRAFT_AUTOSAVE_MS - 100);
    act(() => view.result.current.draft.setBody('Hello {{demoUrl}}'));
    await tick(DRAFT_AUTOSAVE_MS - 100);
    expect(save).not.toHaveBeenCalled();
    await tick(200);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('lead-1', {
      subject: 'Hi',
      preheader: expect.any(String),
      body: 'Hello {{demoUrl}}',
    });
    expect(view.result.current.status).toBe('saved');
    // Saved and unchanged: no second save
    await tick(DRAFT_AUTOSAVE_MS * 3);
    expect(save).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it('puts the saved draft into the cached lead list', async () => {
    queryClient.setQueryData(['leads', '', 'ALL', 'ALL'], { leads: [lead], total: 1 });
    queryClient.setQueryData(['leads', 'stats'], { total: 1, byStatus: {} });
    const view = mount();
    act(() => view.result.current.draft.setSubject('Hi'));
    await tick(DRAFT_AUTOSAVE_MS + 10);
    const list = queryClient.getQueryData<{ leads: ILeadItem[] }>(['leads', '', 'ALL', 'ALL']);
    expect(list!.leads[0]!.outreachDraft).toMatchObject({
      subject: 'Hi',
      savedAt: '2026-12-18T10:05:00.000Z',
    });
    expect(queryClient.getQueryData(['leads', 'stats'])).toEqual({ total: 1, byStatus: {} });
    view.unmount();
  });

  it('shows saving while the request runs', async () => {
    let finish!: () => void;
    save.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ leadId: 'lead-1', savedAt: '2026-12-18T10:05:00.000Z' });
        }),
    );
    const view = mount();
    act(() => view.result.current.draft.setSubject('Hi'));
    await tick(DRAFT_AUTOSAVE_MS + 10);
    expect(view.result.current.status).toBe('saving');
    await act(async () => finish());
    expect(view.result.current.status).toBe('saved');
    view.unmount();
  });

  it('does not save a value equal to the last saved one', async () => {
    const view = mount();
    const original = view.result.current.draft.subject;
    act(() => view.result.current.draft.setSubject('Hi'));
    await tick(DRAFT_AUTOSAVE_MS + 10);
    expect(save).toHaveBeenCalledTimes(1);
    // Back to a value the server does not have: saved; to the value it has: not
    act(() => view.result.current.draft.setSubject(original));
    await tick(DRAFT_AUTOSAVE_MS + 10);
    expect(save).toHaveBeenCalledTimes(2);
    act(() => view.result.current.draft.setSubject(original));
    await tick(DRAFT_AUTOSAVE_MS * 3);
    expect(save).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it('starts from the restored draft: unchanged is not saved, an edit is', async () => {
    const restored = {
      ...lead,
      outreachDraft: {
        subject: 'S',
        preheader: 'P',
        body: 'B',
        savedAt: '2026-12-18T09:00:00.000Z',
      },
    };
    const view = mount(restored);
    expect(view.result.current.status).toBe('saved');
    act(() => view.result.current.draft.setSubject('S'));
    await tick(DRAFT_AUTOSAVE_MS * 3);
    expect(save).not.toHaveBeenCalled();
    act(() => view.result.current.draft.setBody('B2'));
    await tick(DRAFT_AUTOSAVE_MS + 10);
    expect(save).toHaveBeenCalledWith('lead-1', { subject: 'S', preheader: 'P', body: 'B2' });
    view.unmount();
  });

  it('flushes a pending edit when the review unmounts', async () => {
    const view = mount();
    act(() => view.result.current.draft.setSubject('Hi'));
    await tick(DRAFT_AUTOSAVE_MS / 2);
    expect(save).not.toHaveBeenCalled();
    view.unmount();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('lead-1', expect.objectContaining({ subject: 'Hi' }));
  });

  it('does not flush on unmount when everything was already saved', async () => {
    const view = mount();
    act(() => view.result.current.draft.setSubject('Hi'));
    await tick(DRAFT_AUTOSAVE_MS + 10);
    view.unmount();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('shows an error and tries again on the next edit', async () => {
    save.mockRejectedValueOnce(new ApiError('Down', 503));
    const view = mount();
    act(() => view.result.current.draft.setSubject('Hi'));
    await tick(DRAFT_AUTOSAVE_MS + 10);
    expect(view.result.current.status).toBe('error');
    act(() => view.result.current.draft.setSubject('Hi again'));
    await tick(DRAFT_AUTOSAVE_MS + 10);
    expect(save).toHaveBeenCalledTimes(2);
    expect(view.result.current.status).toBe('saved');
    view.unmount();
  });

  it('never saves for a viewer', async () => {
    asRole('viewer');
    const view = mount();
    act(() => view.result.current.draft.setSubject('Hi'));
    await tick(DRAFT_AUTOSAVE_MS * 3);
    view.unmount();
    expect(save).not.toHaveBeenCalled();
  });

  it('never saves for a lead that is not awaiting approval', async () => {
    const view = mount({ ...lead, status: 'SCHEDULED' as ILeadItem['status'] });
    act(() => view.result.current.draft.setSubject('Hi'));
    await tick(DRAFT_AUTOSAVE_MS * 3);
    view.unmount();
    expect(save).not.toHaveBeenCalled();
  });

  it('stops when the lead is approved while an edit is pending, and does not flush', async () => {
    const view = mount();
    act(() => view.result.current.draft.setSubject('Hi'));
    await tick(DRAFT_AUTOSAVE_MS / 2);
    view.rerender({ lead: { ...lead, status: 'SCHEDULED' as ILeadItem['status'] } });
    await tick(DRAFT_AUTOSAVE_MS * 3);
    view.unmount();
    expect(save).not.toHaveBeenCalled();
  });
});
