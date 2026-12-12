/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { authApi } from '../../api/client.js';
import { useAuthStore } from '../../store/useAuthStore.js';
import { RequireAdmin } from '../RequireAdmin.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const base = {
  token: 'tok',
  user: { id: 'u1', email: 'a@studio.test' },
  organization: { id: 'o1', name: 'Pixel' },
  role: 'owner' as const,
};

describe('RequireAdmin (REV-238)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));
  const mount = async () => {
    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/admin'] },
          React.createElement(
            Routes,
            null,
            React.createElement(
              Route,
              { element: React.createElement(RequireAdmin) },
              React.createElement(Route, {
                path: '/admin',
                element: React.createElement('p', null, 'admin page'),
              }),
            ),
            React.createElement(Route, {
              path: '/',
              element: React.createElement('p', null, 'queue'),
            }),
          ),
        ),
      );
    });
    await flush();
    await flush();
  };

  it('shows the page to a platform admin without asking the server again', async () => {
    useAuthStore.setState({ session: { ...base, platformAdmin: true } });
    const me = vi.spyOn(authApi, 'me');
    await mount();
    expect(container.textContent).toBe('admin page');
    expect(me).not.toHaveBeenCalled();
  });

  it('sends anyone else to the queue and never renders the page', async () => {
    useAuthStore.setState({ session: { ...base, platformAdmin: false } });
    await mount();
    expect(container.textContent).toBe('queue');
  });

  it('asks /auth/me when the flag is unknown, then follows the answer', async () => {
    useAuthStore.setState({ session: base });
    const me = vi.spyOn(authApi, 'me').mockResolvedValue({
      user: base.user,
      organization: base.organization,
      role: 'owner',
      platformAdmin: true,
    });
    await mount();
    expect(me).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe('admin page');
  });

  it('shows nothing while it asks, and sends a non-admin to the queue afterwards', async () => {
    useAuthStore.setState({ session: base });
    let answer!: (value: Awaited<ReturnType<typeof authApi.me>>) => void;
    vi.spyOn(authApi, 'me').mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await mount();
    expect(container.textContent).toBe('');
    await act(async () =>
      answer({
        user: base.user,
        organization: base.organization,
        role: 'owner',
        platformAdmin: false,
      }),
    );
    await flush();
    expect(container.textContent).toBe('queue');
  });

  it('treats a failed check as not an admin', async () => {
    useAuthStore.setState({ session: base });
    vi.spyOn(authApi, 'me').mockRejectedValue(new Error('offline'));
    await mount();
    expect(container.textContent).toBe('queue');
  });
});
