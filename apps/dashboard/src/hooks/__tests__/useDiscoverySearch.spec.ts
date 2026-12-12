/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { IDiscoveryCandidate, IDiscoveryJobStatus } from '@revamp/shared-types';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { apiClient } from '../../api/client.js';
import { useDiscoveryStore } from '../../store/useDiscoveryStore.js';
import { useDiscoverySearch } from '../useDiscoverySearch.js';
import { renderHook } from './renderHook.js';

const params = {
  provider: 'osm' as const,
  niche: 'dental' as const,
  location: 'Vilnius',
  keyword: 'orthodontist',
  limit: 10,
};

const candidate = (
  externalId: string,
  status: IDiscoveryCandidate['status'],
): IDiscoveryCandidate => ({
  provider: 'osm',
  externalId,
  name: `Business ${externalId}`,
  status,
  website: `https://${externalId}.example`,
  domain: `${externalId}.example`,
});

const completed = (candidates: IDiscoveryCandidate[]): IDiscoveryJobStatus =>
  ({
    jobId: 'disc-1',
    state: 'completed',
    params,
    result: {
      candidates,
      counts: { new: 0, existing_lead: 0, duplicate: 0, no_website: 0, invalid: 0 },
    },
    error: null,
    attemptsMade: 1,
    createdAt: '2026-09-27T10:00:00.000Z',
    finishedAt: null,
  }) as IDiscoveryJobStatus;

describe('useDiscoverySearch (REV-78, REV-247)', () => {
  let client: QueryClient;
  let hook: ReturnType<typeof mount> | undefined;

  const mount = () =>
    renderHook(useDiscoverySearch, undefined, (child) =>
      React.createElement(QueryClientProvider, { client }, child),
    );
  const flush = () =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
    });
  const fill = (values: Partial<Record<'location' | 'keyword' | 'limit', string>>) =>
    act(() => {
      for (const [key, value] of Object.entries(values))
        hook!.result.current.setField(key as 'location', value);
    });
  const submit = () =>
    act(async () => hook!.result.current.submit({ preventDefault: () => {} } as React.FormEvent));
  const stubGeolocation = (geolocation: unknown) =>
    Object.defineProperty(globalThis.navigator, 'geolocation', {
      value: geolocation,
      configurable: true,
    });

  beforeEach(() => {
    useDiscoveryStore.setState({
      isOpen: true,
      activeJobId: null,
      resultsSeen: false,
      notifiedJobId: null,
      importResult: null,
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

  it('starts on the Where step with the default form', () => {
    hook = mount();
    expect(hook.result.current.step).toBe('where');
    expect(hook.result.current.stepIndex).toBe(0);
    expect(hook.result.current.formError).toBeNull();
  });

  it('shows the translated validation error and starts nothing for an invalid form', async () => {
    const start = vi.spyOn(apiClient, 'startDiscovery');
    hook = mount();
    fill({ location: '' });
    await submit();
    expect(hook.result.current.formError).toBe(en.discovery.errors.location);
    expect(start).not.toHaveBeenCalled();
  });

  it('starts the job on a valid submit and makes it the active one', async () => {
    const start = vi
      .spyOn(apiClient, 'startDiscovery')
      .mockResolvedValue({ jobId: 'disc-1' } as never);
    vi.spyOn(apiClient, 'getDiscoveryStatus').mockResolvedValue(completed([]));
    hook = mount();
    fill({ location: 'Vilnius', keyword: 'orthodontist', limit: '5' });
    await submit();
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ location: 'Vilnius', keyword: 'orthodontist', limit: 5 }),
    );
    expect(useDiscoveryStore.getState().activeJobId).toBe('disc-1');
    expect(hook.result.current.formError).toBeNull();
  });

  it('shows the server message when the start fails', async () => {
    vi.spyOn(apiClient, 'startDiscovery').mockRejectedValue(new Error('Queue unavailable'));
    hook = mount();
    fill({ location: 'Vilnius' });
    await submit();
    expect(hook.result.current.formError).toBe('Queue unavailable');
    expect(useDiscoveryStore.getState().activeJobId).toBeNull();
  });

  it('fills the location from the detected place', async () => {
    stubGeolocation({
      getCurrentPosition: (ok: (p: unknown) => void) =>
        ok({ coords: { latitude: 54.7, longitude: 25.3 } }),
    });
    vi.spyOn(apiClient, 'reverseGeocode').mockResolvedValue({ location: 'Vilnius' } as never);
    hook = mount();
    await act(async () => hook!.result.current.detectLocation());
    expect(hook.result.current.form.location).toBe('Vilnius');
    expect(hook.result.current.isDetecting).toBe(false);
  });

  it('maps a refused location to its message key', async () => {
    stubGeolocation({
      getCurrentPosition: (_ok: unknown, fail: (e: { code: number }) => void) => fail({ code: 1 }),
    });
    hook = mount();
    await act(async () => hook!.result.current.detectLocation());
    expect(hook.result.current.formError).toBe(en.discovery.errors.geoDenied);
    expect(hook.result.current.isDetecting).toBe(false);
  });

  it('refills the form from the finished search when the operator changes it', async () => {
    vi.spyOn(apiClient, 'getDiscoveryStatus').mockResolvedValue(completed([candidate('a', 'new')]));
    useDiscoveryStore.setState({ activeJobId: 'disc-1' });
    hook = mount();
    await flush();
    expect(hook.result.current.step).toBe('review');

    act(() => hook!.result.current.changeSearch());
    expect(hook.result.current.form).toEqual({
      provider: 'osm',
      niche: 'dental',
      location: 'Vilnius',
      keyword: 'orthodontist',
      limit: '10',
    });
    expect(useDiscoveryStore.getState().activeJobId).toBeNull();
    expect(hook.result.current.step).toBe('where');
  });

  it('searches again without the domains already checked', async () => {
    vi.spyOn(apiClient, 'getDiscoveryStatus').mockResolvedValue(
      completed([candidate('a', 'new'), candidate('b', 'new')]),
    );
    const start = vi
      .spyOn(apiClient, 'startDiscovery')
      .mockResolvedValue({ jobId: 'disc-2' } as never);
    useDiscoveryStore.setState({ activeJobId: 'disc-1' });
    hook = mount();
    await flush();
    expect(hook.result.current.againInput?.excludeDomains).toEqual(['a.example', 'b.example']);

    await act(async () => hook!.result.current.searchAgain());
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ excludeDomains: ['a.example', 'b.example'] }),
    );
    expect(useDiscoveryStore.getState().activeJobId).toBe('disc-2');
  });

  it('keeps the step and shows the message when searching again fails', async () => {
    vi.spyOn(apiClient, 'getDiscoveryStatus').mockResolvedValue(completed([candidate('a', 'new')]));
    vi.spyOn(apiClient, 'startDiscovery').mockRejectedValue(new Error('Too many searches'));
    useDiscoveryStore.setState({ activeJobId: 'disc-1' });
    hook = mount();
    await flush();
    await act(async () => hook!.result.current.searchAgain());
    expect(hook.result.current.searchAgainError).toBe('Too many searches');
    expect(useDiscoveryStore.getState().activeJobId).toBe('disc-1');
  });

  it('marks the results seen once the finished outcome shows in the open drawer', async () => {
    vi.spyOn(apiClient, 'getDiscoveryStatus').mockResolvedValue(completed([candidate('a', 'new')]));
    useDiscoveryStore.setState({ activeJobId: 'disc-1', resultsSeen: false });
    hook = mount();
    expect(useDiscoveryStore.getState().resultsSeen).toBe(false);
    await flush();
    expect(hook.result.current.finished).toBe(true);
    expect(useDiscoveryStore.getState().resultsSeen).toBe(true);
  });

  it('does not mark the results seen while the drawer is closed', async () => {
    vi.spyOn(apiClient, 'getDiscoveryStatus').mockResolvedValue(completed([candidate('a', 'new')]));
    useDiscoveryStore.setState({ isOpen: false, activeJobId: 'disc-1', resultsSeen: false });
    hook = mount();
    await flush();
    expect(useDiscoveryStore.getState().resultsSeen).toBe(false);
  });

  it('close drops focus and closes the drawer', () => {
    hook = mount();
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    act(() => hook!.result.current.close());
    expect(document.activeElement).not.toBe(input);
    expect(useDiscoveryStore.getState().isOpen).toBe(false);
    input.remove();
  });
});
