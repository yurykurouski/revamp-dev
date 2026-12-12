/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import type { IPlatformEmailView, Serialized } from '@revamp/shared-types';
import '../../../i18n/index.js';
import { en } from '../../../i18n/locales/en.js';
import { adminApi } from '../../../api/client.js';
import { buttonByText, flushAll, mountApp, type Mounted } from '../../__tests__/marketFixtures.js';
import { PlatformOutboxTab } from '../PlatformOutboxTab.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mail = (extra: Partial<IPlatformEmailView> = {}): IPlatformEmailView => ({
  id: 'a'.repeat(24),
  kind: 'OWNER_CONFIRMATION',
  deliveryMode: 'SIMULATED',
  from: 'Revamp <no-reply@revampdemo.com>',
  to: 'info@example.com',
  subject: 'Confirm your address for example.com',
  text: 'Open this link\n\nhttps://app.test/check/confirm#tok123\n\nThanks',
  createdAt: '2026-11-30T10:00:00.000Z',
  ...extra,
});
const page = (items: IPlatformEmailView[], totalPages = 1) => ({
  items: items as Serialized<IPlatformEmailView>[],
  pagination: { page: 1, limit: 20, total: items.length, totalPages },
});

describe('PlatformOutboxTab (REV-255)', () => {
  let app: Mounted | undefined;
  beforeEach(() =>
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    }),
  );
  afterEach(() => {
    app?.unmount();
    app = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const mount = async () => (app = await mountApp(React.createElement(PlatformOutboxTab)));
  const rows = () => [...document.body.querySelectorAll<HTMLElement>('[data-testid="outbox-row"]')];

  it('asks for the first page of 20 and shows a row per message with the simulated label', async () => {
    const spy = vi
      .spyOn(adminApi, 'platformEmails')
      .mockResolvedValue(page([mail(), mail({ id: 'b'.repeat(24), to: 'other@example.com' })]));
    await mount();
    expect(spy).toHaveBeenCalledWith({ page: 1, limit: 20 });
    expect(rows()).toHaveLength(2);
    expect(rows()[0]!.textContent).toContain('info@example.com');
    expect(rows()[0]!.textContent).toContain('Confirm your address for example.com');
    expect(rows()[0]!.textContent).toContain(en.admin.outbox.simulated);
    expect(en.admin.outbox.simulated).toBe('Simulated – not delivered');
    expect(document.body.textContent).toContain(en.admin.outbox.simulatedNote);
  });

  it('shows the empty state', async () => {
    vi.spyOn(adminApi, 'platformEmails').mockResolvedValue(page([]));
    await mount();
    expect(rows()).toHaveLength(0);
    expect(document.body.textContent).toContain(en.admin.outbox.empty);
  });

  it('shows the error state with the message', async () => {
    vi.spyOn(adminApi, 'platformEmails').mockRejectedValue(new Error('boom'));
    await mount();
    expect(
      [...document.body.querySelectorAll('[role="alert"]')].map((a) => a.textContent).join('|'),
    ).toContain('boom');
  });

  it('opens the text body in a pre on a click and renders markup in it as text', async () => {
    vi.spyOn(adminApi, 'platformEmails').mockResolvedValue(
      page([mail({ text: 'a <b id="injected">HTML BODY</b> https://app.test/x#t' })]),
    );
    await mount();
    await act(async () => rows()[0]!.click());
    await flushAll();
    const pre = document.body.querySelector('pre')!;
    expect(pre.textContent).toContain('<b id="injected">HTML BODY</b>');
    expect(document.body.querySelector('#injected')).toBeNull();
    expect(document.body.querySelector('[role="dialog"] iframe')).toBeNull();
  });

  it('copies the first link of the text', async () => {
    vi.spyOn(adminApi, 'platformEmails').mockResolvedValue(page([mail()]));
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...globalThis.navigator, clipboard: { writeText } });
    await mount();
    await act(async () => rows()[0]!.click());
    await flushAll();
    await act(async () => buttonByText(document.body, en.admin.outbox.copyLink)!.click());
    expect(writeText).toHaveBeenCalledWith('https://app.test/check/confirm#tok123');
  });

  it('shows an error notice and no unhandled rejection when the clipboard refuses', async () => {
    vi.spyOn(adminApi, 'platformEmails').mockResolvedValue(page([mail()]));
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    vi.stubGlobal('navigator', { ...globalThis.navigator, clipboard: { writeText } });
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    await mount();
    await act(async () => rows()[0]!.click());
    await flushAll();
    await act(async () => buttonByText(document.body, en.admin.outbox.copyLink)!.click());
    await flushAll();
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
    expect(document.body.querySelector('[role="dialog"]')!.textContent).toContain(
      'Could not copy the link: denied',
    );
  });

  it('shows no clipboard error when the copy works', async () => {
    vi.spyOn(adminApi, 'platformEmails').mockResolvedValue(page([mail()]));
    vi.stubGlobal('navigator', {
      ...globalThis.navigator,
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    await mount();
    await act(async () => rows()[0]!.click());
    await flushAll();
    await act(async () => buttonByText(document.body, en.admin.outbox.copyLink)!.click());
    await flushAll();
    expect(document.body.textContent).not.toContain('Could not copy the link: denied');
  });

  it('offers no copy button when the text has no link', async () => {
    vi.spyOn(adminApi, 'platformEmails').mockResolvedValue(page([mail({ text: 'no link here' })]));
    await mount();
    await act(async () => rows()[0]!.click());
    await flushAll();
    expect(buttonByText(document.body, en.admin.outbox.copyLink)).toBeUndefined();
  });

  it('shows pagination only for more than one page and asks for the next page', async () => {
    const spy = vi.spyOn(adminApi, 'platformEmails').mockResolvedValue(page([mail()], 2));
    await mount();
    const next = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="' + en.market.nextPage + '"]',
    )!;
    await act(async () => next.click());
    await flushAll();
    expect(spy).toHaveBeenLastCalledWith({ page: 2, limit: 20 });
  });
});
