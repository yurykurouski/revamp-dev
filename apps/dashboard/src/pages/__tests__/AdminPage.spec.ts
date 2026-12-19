/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import React, { act } from 'react';
import { environmentManager } from '@tanstack/react-query';
import type { ILot, IPlatformScan, Serialized } from '@revamp/shared-types';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { ApiError, adminApi } from '../../api/client.js';
import { formatDateTime, formatMoney } from '../../i18n/languages.js';
import { SCAN_POLL_MS } from '../../hooks/useAdmin.js';
import {
  buttonByText,
  choose,
  flushAll,
  mountApp,
  typeInto,
  type Mounted,
} from '../../components/__tests__/marketFixtures.js';
import { AdminPage } from '../AdminPage.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const oid = (n: number) => String(n).repeat(24);
const scan = (
  n: number,
  extra: Partial<Serialized<IPlatformScan>> = {},
): Serialized<IPlatformScan> => ({
  _id: oid(n),
  niche: 'dental',
  city: 'Warsaw',
  trigger: 'admin',
  status: 'DONE',
  counts: { found: 12, eligible: 7, audited: 5, skipped: 5, lots: 4 },
  createdAt: '2026-11-29T10:00:00.000Z',
  updatedAt: '2026-11-29T10:05:00.000Z',
  ...extra,
});
const lot = (n: number, extra: Partial<Serialized<ILot>> = {}): Serialized<ILot> => ({
  _id: oid(n),
  businessId: oid(n + 3),
  auditId: oid(n + 6),
  niche: 'auto',
  city: 'Gdansk',
  priceCents: 2900,
  currency: 'USD',
  band: 'B',
  need: 0.6,
  priceSignals: [],
  status: 'DRAFT',
  createdAt: '2026-11-29T10:00:00.000Z',
  updatedAt: '2026-11-29T10:00:00.000Z',
  ...extra,
});
const paged = <T>(items: T[]) => ({
  items,
  pagination: { page: 1, limit: 20, total: items.length, totalPages: 1 },
});

describe('AdminPage (REV-238)', () => {
  const wasServer = environmentManager.isServer();
  beforeAll(() => environmentManager.setIsServer(() => false));
  afterAll(() => environmentManager.setIsServer(() => wasServer));

  let app: Mounted | undefined;
  beforeEach(() => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    vi.spyOn(adminApi, 'demand').mockResolvedValue([
      { niche: 'dental', city: 'Warsaw', studios: 3 },
      { niche: 'auto', city: 'Gdansk', studios: 2 },
    ]);
    vi.spyOn(adminApi, 'scans').mockResolvedValue(
      paged([
        scan(1),
        scan(2, { trigger: 'demand', status: 'FAILED', error: 'Discovery quota exceeded' }),
      ]),
    );
    vi.spyOn(adminApi, 'lots').mockResolvedValue(
      paged([
        lot(1),
        lot(2, { status: 'OPEN', releaseAt: '2026-12-01T09:00:00.000Z' }),
        lot(3, { status: 'SOLD' }),
        lot(4, { status: 'WITHDRAWN' }),
      ]),
    );
    vi.spyOn(adminApi, 'platformEmails').mockResolvedValue({
      items: [],
      pagination: { page: 1, limit: 20, total: 0, totalPages: 1 },
    });
  });
  afterEach(() => {
    app?.unmount();
    app = undefined;
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const mount = async () => (app = await mountApp(React.createElement(AdminPage)));
  const tab = async (label: string) => {
    await act(async () => buttonByText(app!.container, label)!.click());
    await flushAll();
    await flushAll();
  };
  const rows = (testId: string) => [
    ...app!.container.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`),
  ];
  const alertText = () => app!.container.querySelector('[role="alert"]')?.textContent ?? '';

  it('has the six tabs and opens on the demand', async () => {
    const { container } = await mount();
    expect(container.querySelector('h1')!.textContent).toBe(en.admin.title);
    const tabs = [...container.querySelectorAll('[role="tab"]')].map((t) => t.textContent);
    expect(tabs).toEqual([
      en.admin.tabs.demand,
      en.admin.tabs.scans,
      en.admin.tabs.outbox,
      en.admin.tabs.lots,
      en.admin.tabs.simulation,
      en.admin.tabs.privacy,
    ]);
    expect(rows('demand-row')).toHaveLength(2);
    expect(adminApi.scans).not.toHaveBeenCalled();
    expect(adminApi.lots).not.toHaveBeenCalled();
    expect(adminApi.platformEmails).not.toHaveBeenCalled();
  });

  it('opens the privacy tab without calling the API until a subject is looked up', async () => {
    const lookup = vi.spyOn(adminApi, 'privacyLookup');
    const { container } = await mount();
    await tab(en.admin.tabs.privacy);
    expect(container.textContent).toContain(en.admin.privacy.intro);
    expect(lookup).not.toHaveBeenCalled();
  });

  describe('demand', () => {
    it('lists niche, city and the number of studios, never a studio', async () => {
      await mount();
      expect(rows('demand-row')[0]!.textContent).toContain(en.niches.dental);
      expect(rows('demand-row')[0]!.textContent).toContain('Warsaw');
      expect(rows('demand-row')[0]!.textContent).toContain('3');
    });

    it('asks for the minimum number of studios after a 400 ms pause, not on every keystroke', async () => {
      const { container } = await mount();
      expect(adminApi.demand).toHaveBeenLastCalledWith({ minStudios: 1 });
      const calls = vi.mocked(adminApi.demand).mock.calls.length;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const input = () => container.querySelector<HTMLInputElement>('input[name="minStudios"]')!;
      await typeInto(input(), '2');
      await act(async () => void (await vi.advanceTimersByTimeAsync(399)));
      await typeInto(input(), '3');
      await act(async () => void (await vi.advanceTimersByTimeAsync(399)));
      expect(vi.mocked(adminApi.demand).mock.calls.length).toBe(calls);
      await act(async () => void (await vi.advanceTimersByTimeAsync(1)));
      vi.useRealTimers();
      await flushAll();
      expect(adminApi.demand).toHaveBeenLastCalledWith({ minStudios: 3 });
      expect(vi.mocked(adminApi.demand).mock.calls.length).toBe(calls + 1);
    });

    it('starts a scan of a row, and says it is queued', async () => {
      const start = vi
        .spyOn(adminApi, 'startScan')
        .mockResolvedValue(scan(9, { status: 'QUEUED' }));
      await mount();
      await act(async () => buttonByText(rows('demand-row')[1]!, en.admin.demand.scan)!.click());
      await flushAll();
      expect(start).toHaveBeenCalledWith({ niche: 'auto', city: 'Gdansk' });
      expect(app!.container.textContent).toContain(
        en.admin.demand.scanQueued
          .replace('{{niche}}', en.niches.auto)
          .replace('{{city}}', 'Gdansk'),
      );
    });

    it('says SCAN_ALREADY_ACTIVE in words from error.code', async () => {
      vi.spyOn(adminApi, 'startScan').mockRejectedValue(
        new ApiError('server text', 409, 'SCAN_ALREADY_ACTIVE'),
      );
      await mount();
      await act(async () => buttonByText(rows('demand-row')[0]!, en.admin.demand.scan)!.click());
      await flushAll();
      expect(alertText()).toBe(en.marketErrors.SCAN_ALREADY_ACTIVE);
    });

    it('has an empty state', async () => {
      vi.mocked(adminApi.demand).mockResolvedValue([]);
      await mount();
      expect(app!.container.textContent).toContain(en.admin.demand.empty);
    });
  });

  describe('scans', () => {
    it('lists the scans with the counts, the trigger, the status and the error', async () => {
      await mount();
      await tab(en.admin.tabs.scans);
      expect(rows('scan-row')).toHaveLength(2);
      const first = rows('scan-row')[0]!.textContent!;
      expect(first).toContain(en.niches.dental);
      expect(first).toContain('Warsaw');
      expect(first).toContain(en.admin.scans.triggers.admin);
      expect(first).toContain(en.admin.scans.statuses.DONE);
      for (const n of ['12', '7', '5', '4']) expect(first).toContain(n);
      expect(first).toContain(formatDateTime('2026-11-29T10:00:00.000Z', 'en'));
      expect(rows('scan-row')[1]!.textContent).toContain(en.admin.scans.statuses.FAILED);
      expect(rows('scan-row')[1]!.textContent).toContain('Discovery quota exceeded');
      expect(rows('scan-row')[1]!.textContent).toContain(en.admin.scans.triggers.demand);
    });

    it('starts a scan from the form and reloads the list', async () => {
      const start = vi
        .spyOn(adminApi, 'startScan')
        .mockResolvedValue(scan(9, { status: 'QUEUED' }));
      await mount();
      await tab(en.admin.tabs.scans);
      const form = app!.container.querySelector('form')!;
      await choose(form.querySelector('select')!, 'legal');
      await typeInto(form.querySelector('input')!, ' Poznan ');
      await act(async () => buttonByText(form, en.admin.scans.start)!.click());
      await flushAll();
      expect(start).toHaveBeenCalledWith({ niche: 'legal', city: 'Poznan' });
      expect(adminApi.scans).toHaveBeenCalledTimes(2);
      expect(app!.container.textContent).toContain(en.admin.scans.started);
    });

    it('asks for a city without calling the API, and says SCAN_ALREADY_ACTIVE from the code', async () => {
      const start = vi
        .spyOn(adminApi, 'startScan')
        .mockRejectedValue(new ApiError('server text', 409, 'SCAN_ALREADY_ACTIVE'));
      await mount();
      await tab(en.admin.tabs.scans);
      const form = app!.container.querySelector('form')!;
      await act(async () => buttonByText(form, en.admin.scans.start)!.click());
      expect(start).not.toHaveBeenCalled();
      expect(alertText()).toBe(en.admin.scans.cityRequired);
      await typeInto(form.querySelector('input')!, 'Poznan');
      await act(async () => buttonByText(form, en.admin.scans.start)!.click());
      await flushAll();
      expect(alertText()).toBe(en.marketErrors.SCAN_ALREADY_ACTIVE);
    });

    it('refreshes every ten seconds only while a scan is queued or running', async () => {
      // Fake timers from the start: the refresh timer is created when the list first loads
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
      vi.mocked(adminApi.scans).mockResolvedValue(paged([scan(1, { status: 'RUNNING' })]));
      app = await mountApp(React.createElement(AdminPage), '/', false);
      await tick(0);
      await act(async () => buttonByText(app!.container, en.admin.tabs.scans)!.click());
      await tick(0);
      expect(vi.mocked(adminApi.scans).mock.calls.length).toBe(1);
      await tick(SCAN_POLL_MS * 2 + 10);
      expect(vi.mocked(adminApi.scans).mock.calls.length).toBe(3);

      vi.mocked(adminApi.scans).mockResolvedValue(paged([scan(1, { status: 'DONE' })]));
      await tick(SCAN_POLL_MS);
      const settled = vi.mocked(adminApi.scans).mock.calls.length;
      await tick(SCAN_POLL_MS * 5);
      expect(vi.mocked(adminApi.scans).mock.calls.length).toBe(settled);
    });

    it('has an empty state', async () => {
      vi.mocked(adminApi.scans).mockResolvedValue(paged([]));
      await mount();
      await tab(en.admin.tabs.scans);
      expect(app!.container.textContent).toContain(en.admin.scans.empty);
    });
  });

  describe('lots', () => {
    it('lists the lots with business ids, not names, and their status', async () => {
      await mount();
      await tab(en.admin.tabs.lots);
      expect(rows('admin-lot-row')).toHaveLength(4);
      const first = rows('admin-lot-row')[0]!.textContent!;
      expect(first).toContain(en.niches.auto);
      expect(first).toContain('Gdansk');
      expect(first).toContain(formatMoney(2900, 'USD', 'en'));
      expect(first).toContain(en.admin.lots.statuses.DRAFT);
      expect(first).toContain(oid(4));
      expect(rows('admin-lot-row')[1]!.textContent).toContain(
        formatDateTime('2026-12-01T09:00:00.000Z', 'en'),
      );
    });

    it('shows the audit price and the current price, empty when the lot has none (REV-242)', async () => {
      vi.mocked(adminApi.lots).mockResolvedValue(
        paged([
          lot(1, {
            status: 'OPEN',
            releaseAt: '2026-12-01T09:00:00.000Z',
            currentPriceCents: 2000,
          }),
          lot(2),
        ]),
      );
      await mount();
      await tab(en.admin.tabs.lots);
      expect(app!.container.textContent).toContain(en.admin.lots.currentPrice);
      expect(app!.container.textContent).toContain(en.admin.lots.auditPrice);
      const [open, draft] = rows('admin-lot-row');
      expect(open!.textContent).toContain(formatMoney(2900, 'USD', 'en'));
      expect(open!.querySelector('[data-testid="admin-lot-current-price"]')!.textContent).toBe(
        formatMoney(2000, 'USD', 'en'),
      );
      expect(draft!.querySelector('[data-testid="admin-lot-current-price"]')!.textContent).toBe('');
    });

    it('filters by status through the API', async () => {
      await mount();
      await tab(en.admin.tabs.lots);
      await choose(
        app!.container.querySelector<HTMLSelectElement>('select[name="status"]')!,
        'OPEN',
      );
      await flushAll();
      expect(adminApi.lots).toHaveBeenLastCalledWith({ status: 'OPEN', page: 1, limit: 20 });
    });

    it('offers Open only on a draft and Withdraw only on a lot that can still change', async () => {
      await mount();
      await tab(en.admin.tabs.lots);
      const [draft, open, sold, withdrawn] = rows('admin-lot-row');
      expect(buttonByText(draft!, en.admin.lots.open)).toBeDefined();
      expect(buttonByText(draft!, en.admin.lots.withdraw)).toBeDefined();
      expect(buttonByText(open!, en.admin.lots.open)).toBeUndefined();
      expect(buttonByText(open!, en.admin.lots.withdraw)).toBeDefined();
      expect(buttonByText(sold!, en.admin.lots.withdraw)).toBeUndefined();
      expect(buttonByText(sold!, en.admin.lots.open)).toBeUndefined();
      expect(buttonByText(withdrawn!, en.admin.lots.withdraw)).toBeUndefined();
    });

    it('opens a draft at the next slot and shows the release time the API returned', async () => {
      const opened = vi
        .spyOn(adminApi, 'openLot')
        .mockResolvedValue(lot(1, { status: 'OPEN', releaseAt: '2026-12-01T15:00:00.000Z' }));
      await mount();
      await tab(en.admin.tabs.lots);
      await act(async () => buttonByText(rows('admin-lot-row')[0]!, en.admin.lots.open)!.click());
      await flushAll();
      expect(opened).toHaveBeenCalledWith(oid(1));
      expect(app!.container.textContent).toContain(
        en.admin.lots.opened.replace('{{date}}', formatDateTime('2026-12-01T15:00:00.000Z', 'en')),
      );
      expect(adminApi.lots).toHaveBeenCalledTimes(2);
    });

    it.each([
      'LOT_NOT_ELIGIBLE',
      'LOT_ALREADY_LIVE',
      'RELEASE_TIME_NOT_ALLOWED',
      'NO_COMPLETED_PLATFORM_AUDIT',
      'LOT_NOT_PRICEABLE',
    ] as const)('says %s in words from error.code', async (code) => {
      vi.spyOn(adminApi, 'openLot').mockRejectedValue(new ApiError('server text', 409, code));
      await mount();
      await tab(en.admin.tabs.lots);
      await act(async () => buttonByText(rows('admin-lot-row')[0]!, en.admin.lots.open)!.click());
      await flushAll();
      expect(alertText()).toBe(en.marketErrors[code]);
    });

    it('asks to confirm a withdrawal, and withdraws only after the confirmation', async () => {
      const withdraw = vi
        .spyOn(adminApi, 'withdrawLot')
        .mockResolvedValue(lot(2, { status: 'WITHDRAWN' }));
      await mount();
      await tab(en.admin.tabs.lots);
      await act(async () =>
        buttonByText(rows('admin-lot-row')[1]!, en.admin.lots.withdraw)!.click(),
      );
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
      expect(dialog.textContent).toContain(en.admin.lots.withdrawTitle);
      expect(withdraw).not.toHaveBeenCalled();

      await act(async () => buttonByText(dialog, en.admin.lots.cancel)!.click());
      await flushAll();
      expect(withdraw).not.toHaveBeenCalled();

      await act(async () =>
        buttonByText(rows('admin-lot-row')[1]!, en.admin.lots.withdraw)!.click(),
      );
      await act(async () =>
        buttonByText(
          document.querySelector<HTMLElement>('[role="dialog"]')!,
          en.admin.lots.withdrawConfirm,
        )!.click(),
      );
      await flushAll();
      expect(withdraw).toHaveBeenCalledWith(oid(2));
      expect(app!.container.textContent).toContain(en.admin.lots.withdrawn);
    });

    it('has an empty state', async () => {
      vi.mocked(adminApi.lots).mockResolvedValue(paged([]));
      await mount();
      await tab(en.admin.tabs.lots);
      expect(app!.container.textContent).toContain(en.admin.lots.empty);
    });
  });
});
