/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { formatDate } from '../../i18n/languages.js';
import { ApiError, apiClient } from '../../api/client.js';
import { useLeadFilterStore } from '../../store/useLeadFilterStore.js';
import { AddLeadModal } from '../AddLeadModal.js';
import { DATE_FORMAT } from '../../utils/contactRight.js';
import { flush, makeLead, useMountHarness, waitUntil } from './renderHelpers.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('Add lead refusals (REV-228)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => useLeadFilterStore.setState({ isAddModalOpen: true }));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(AddLeadModal),
        ),
      );
    });
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  const submit = async (error: unknown) => {
    vi.spyOn(apiClient, 'createLead').mockRejectedValue(error);
    const input = document.body.querySelector<HTMLInputElement>(
      'input[type="text"], input:not([type])',
    )!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setValue.call(input, 'https://held-site.example');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      document.body
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  };
  const alert = () => document.body.querySelector('[role="alert"]')?.textContent;

  it.each([
    [
      'CONTACT_RIGHT_HELD',
      { expiresAt: '2026-12-31T00:00:00.000Z' },
      (d: string) => `Another studio holds this business until ${d}.`,
    ],
    [
      'BUSINESS_IN_COOLDOWN',
      { availableAt: '2026-12-31T00:00:00.000Z' },
      (d: string) => `This business can be added again from ${d}.`,
    ],
  ] as const)('%s shows its message with the date', async (code, details, text) => {
    await submit(new ApiError('raw server text', 409, code, details));
    expect(alert()).toBe(text(formatDate('2026-12-31T00:00:00.000Z', 'en', DATE_FORMAT)));
  });

  it('BUSINESS_OPTED_OUT shows its message', async () => {
    await submit(new ApiError('raw server text', 409, 'BUSINESS_OPTED_OUT'));
    expect(alert()).toBe(en.refusals.optedOut);
  });

  it('any other error keeps its own text', async () => {
    await submit(new ApiError('Lead already exists', 409, 'LEAD_ALREADY_EXISTS'));
    expect(alert()).toBe('Lead already exists');
  });
});

describe('adding a lead (REV-69)', () => {
  const h = useMountHarness();

  beforeEach(async () => {
    act(() => useLeadFilterStore.setState({ isAddModalOpen: true }));
    await h.mount(React.createElement(AddLeadModal));
  });
  afterEach(() => {
    act(() => useLeadFilterStore.setState({ isAddModalOpen: false }));
  });

  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  const field = (placeholder: string) =>
    document.body.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`)!;
  const urlField = () => field('https://example.com');
  const emailField = () => field('contact@business.com');
  const type = async (input: HTMLInputElement, value: string) => {
    await act(async () => {
      setValue.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const submit = async () => {
    await act(async () => {
      document.body
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flush();
  };
  const startButton = () => h.buttonByText(en.addLead.start) ?? h.buttonByText(en.addLead.starting);
  const created = makeLead('new-1', { status: 'QUEUED' });

  it('adds a URL typed without a protocol as https with the default niche, then closes', async () => {
    const createLead = vi.spyOn(apiClient, 'createLead').mockResolvedValue(created);
    await type(urlField(), 'example.com');
    await submit();
    expect(createLead).toHaveBeenCalledTimes(1);
    expect(createLead).toHaveBeenCalledWith({ url: 'https://example.com', niche: 'other' });
    expect(useLeadFilterStore.getState().isAddModalOpen).toBe(false);
    await waitUntil(() => h.dialog() === null, 'dialog closed');
  });

  it('sends the owner email when it is filled in', async () => {
    const createLead = vi.spyOn(apiClient, 'createLead').mockResolvedValue(created);
    await type(urlField(), 'https://example.com');
    await type(emailField(), '  owner@example.com ');
    await submit();
    expect(createLead).toHaveBeenCalledWith({
      url: 'https://example.com',
      niche: 'other',
      contactEmail: 'owner@example.com',
    });
  });

  it('starts empty again when it is reopened after an add', async () => {
    vi.spyOn(apiClient, 'createLead').mockResolvedValue(created);
    await type(urlField(), 'example.com');
    await type(emailField(), 'owner@example.com');
    await submit();
    await waitUntil(() => h.dialog() === null, 'dialog closed');
    act(() => useLeadFilterStore.getState().openAddModal());
    await flush();
    expect(urlField().value).toBe('');
    expect(emailField().value).toBe('');
  });

  it('shows the validation message for a URL that is not one and sends nothing', async () => {
    const createLead = vi.spyOn(apiClient, 'createLead');
    await type(urlField(), 'not a url');
    await submit();
    expect(h.alertText()).toBe('Enter a valid website URL (e.g. https://example.com)');
    expect(createLead).not.toHaveBeenCalled();
    expect(useLeadFilterStore.getState().isAddModalOpen).toBe(true);
  });

  it('shows the validation message for an invalid owner email and sends nothing', async () => {
    const createLead = vi.spyOn(apiClient, 'createLead');
    await type(urlField(), 'example.com');
    await type(emailField(), 'owner-at-example');
    await submit();
    expect(h.alertText()).toBe('Invalid email address');
    expect(createLead).not.toHaveBeenCalled();
  });

  it('clears the message and the fields on Cancel', async () => {
    await type(urlField(), 'not a url');
    await submit();
    expect(h.alertText()).toBeDefined();
    await h.click(h.buttonByText(en.addLead.cancel));
    expect(useLeadFilterStore.getState().isAddModalOpen).toBe(false);
    await waitUntil(() => h.dialog() === null, 'dialog closed');
    act(() => useLeadFilterStore.getState().openAddModal());
    await flush();
    expect(urlField().value).toBe('');
    expect(h.alertText()).toBeUndefined();
  });

  it('ignores a close request while the lead is being added', async () => {
    let finish!: (lead: typeof created) => void;
    vi.spyOn(apiClient, 'createLead').mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await type(urlField(), 'example.com');
    await submit();
    expect(startButton()!.textContent).toBe(en.addLead.starting);
    expect(startButton()!.disabled).toBe(true);
    expect(h.buttonByText(en.addLead.cancel)!.disabled).toBe(true);

    // Escape asks the dialog to close; the modal stays open
    await act(async () => {
      h.dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await flush();
    expect(useLeadFilterStore.getState().isAddModalOpen).toBe(true);
    expect(h.dialog()).not.toBeNull();

    await act(async () => finish(created));
    await flush();
    expect(useLeadFilterStore.getState().isAddModalOpen).toBe(false);
  });
});
