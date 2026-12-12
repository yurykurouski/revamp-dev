/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { ApiError, marketApi, type IMaskedLotPage } from '../../api/client.js';
import { formatDateTime, formatMoney } from '../../i18n/languages.js';
import { useAuthStore } from '../../store/useAuthStore.js';
import {
  buttonByText,
  choose,
  flushAll,
  maskedLot,
  mountApp,
  typeInto,
  type Mounted,
} from '../../components/__tests__/marketFixtures.js';
import { MarketPage } from '../MarketPage.js';

// The dialog has its own spec; here only which lot it is opened for matters
vi.mock('../../components/market/BuyLotDialog.js', () => ({
  BuyLotDialog: ({ lot, onClose }: { lot: { id: string }; onClose: () => void }) =>
    React.createElement(
      'button',
      { 'data-testid': 'buy-dialog', 'data-lot': lot.id, onClick: onClose },
      'dialog',
    ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const id = (n: number) => String(n).repeat(24);
const LOT_A = maskedLot({ id: id(1), niche: 'dental', city: 'Warsaw', band: 'A' });
const LOT_B = maskedLot({
  id: id(2),
  niche: 'auto',
  city: 'Gdansk',
  band: 'C',
  priceCents: 1900,
  currency: 'EUR',
});
const page = (items = [LOT_A, LOT_B], total = items.length): IMaskedLotPage => ({
  items,
  total,
  page: 1,
  limit: 20,
});
const RELEASES = {
  hoursUtc: [9, 15],
  next: [
    '2026-12-01T09:00:00.000Z',
    '2026-12-01T15:00:00.000Z',
    '2026-12-02T09:00:00.000Z',
    '2026-12-02T15:00:00.000Z',
  ],
};

describe('MarketPage (REV-238)', () => {
  let app: Mounted | undefined;
  beforeEach(() => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    vi.spyOn(marketApi, 'listLots').mockResolvedValue(page());
    vi.spyOn(marketApi, 'releases').mockResolvedValue(RELEASES);
    vi.spyOn(marketApi, 'interests').mockResolvedValue([]);
  });
  afterEach(() => {
    app?.unmount();
    app = undefined;
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const mount = async (entry = '/market') =>
    (app = await mountApp(React.createElement(MarketPage), entry));
  const cards = () => [...app!.container.querySelectorAll<HTMLElement>('[data-testid="lot-card"]')];
  const asRole = (role: 'owner' | 'operator' | 'viewer') =>
    useAuthStore.setState({
      session: {
        token: 't',
        user: { id: 'u', email: 'a@b.test' },
        organization: { id: 'o', name: 'S' },
        role,
      },
    });
  const lastQuery = () => vi.mocked(marketApi.listLots).mock.calls.at(-1)![0];

  it('lists the lots with the masked fields: niche, city, band, price, release time and the signal levels', async () => {
    await mount();
    expect(cards()).toHaveLength(2);
    const first = cards()[0]!.textContent!;
    expect(first).toContain(en.niches.dental);
    expect(first).toContain('Warsaw');
    expect(first).toContain(en.market.lot.band.replace('{{band}}', 'A'));
    expect(first).toContain(formatMoney(4900, 'USD', 'en'));
    expect(first).toContain(formatDateTime('2026-12-01T09:00:00.000Z', 'en'));
    expect(first).toContain(
      en.market.lot.signal
        .replace('{{name}}', en.market.lot.signals.siteEra)
        .replace('{{level}}', en.market.lot.signalLevels.siteEra.high),
    );
    expect(first).toContain(
      en.market.lot.signal
        .replace('{{name}}', en.market.lot.signals.lcp)
        .replace('{{level}}', en.market.lot.signalLevels.lcp.low),
    );
    expect(cards()[1]!.textContent).toContain(formatMoney(1900, 'EUR', 'en'));
  });

  it('an inbound lot card shows Verified owner request with its hint; a platform lot card shows no marker (REV-259)', async () => {
    vi.mocked(marketApi.listLots).mockResolvedValue(
      page([maskedLot({ id: id(3), verifiedOwnerRequest: true }), LOT_B]),
    );
    await mount();
    expect(cards()[0]!.textContent).toContain(en.market.lot.verifiedOwner);
    expect(cards()[0]!.innerHTML).toContain(en.market.lot.verifiedOwnerHint);
    expect(cards()[1]!.textContent).not.toContain(en.market.lot.verifiedOwner);
  });

  it('renders no identity even when a field of the business sneaks into the response', async () => {
    const leaky = {
      ...LOT_A,
      businessName: 'Secret Dental Ltd',
      domain: 'secret-dental.example',
      businessId: 'c'.repeat(24),
      auditId: 'd'.repeat(24),
      contactEmail: 'boss@secret-dental.example',
      phone: '+48 600 100 200',
    };
    vi.mocked(marketApi.listLots).mockResolvedValue(page([leaky]));
    await mount();
    const html = app!.container.innerHTML;
    for (const secret of [
      'Secret Dental',
      'secret-dental.example',
      'c'.repeat(24),
      'd'.repeat(24),
      'boss@',
      '+48 600',
    ]) {
      expect(html).not.toContain(secret);
    }
  });

  it('shows the next three release times in local time, with the UTC hours as the tooltip', async () => {
    const { container } = await mount();
    const strip = container.querySelector<HTMLElement>('[data-testid="release-strip"]')!;
    expect(strip.textContent).toContain(en.market.releases.label);
    for (const at of RELEASES.next.slice(0, 3))
      expect(strip.textContent).toContain(formatDateTime(at, 'en'));
    expect(strip.textContent).not.toContain(formatDateTime(RELEASES.next[3]!, 'en'));
    expect(strip.querySelector('[aria-label]')?.getAttribute('aria-label')).toContain(
      '09:00, 15:00',
    );
  });

  it('lets a keyboard user focus the release times to open the UTC tooltip', async () => {
    const { container } = await mount();
    const trigger = container.querySelector<HTMLElement>(
      '[data-testid="release-strip"] [aria-label]',
    )!;
    expect(trigger.getAttribute('tabindex')).toBe('0');
  });

  it('says so when no release times are published, and keeps the lots', async () => {
    vi.mocked(marketApi.releases).mockResolvedValue({ hoursUtc: [], next: [] });
    const { container } = await mount();
    expect(container.querySelector('[data-testid="release-strip"]')!.textContent).toContain(
      en.market.releases.none,
    );
    expect(cards()).toHaveLength(2);
  });

  it('starts from the filters in the URL and sends only the valid ones', async () => {
    await mount('/market?niche=dental&city=%20Warsaw%20&band=B&page=2');
    expect(lastQuery()).toEqual({ niche: 'dental', city: 'Warsaw', band: 'B', page: 2, limit: 20 });
    app!.unmount();
    await mount('/market?niche=pirates&band=Z&page=-4');
    expect(lastQuery()).toEqual({
      niche: undefined,
      city: undefined,
      band: undefined,
      page: 1,
      limit: 20,
    });
  });

  it('a niche, a band and a city write the URL and the query, the city after a 400 ms pause', async () => {
    await mount();
    await choose(
      app!.container.querySelector<HTMLSelectElement>('select[name="niche"]')!,
      'dental',
    );
    expect(lastQuery()).toMatchObject({ niche: 'dental', page: 1 });
    expect(app!.location()).toContain('niche=dental');

    await act(async () => buttonByText(app!.container, 'B')!.click());
    await flushAll();
    expect(lastQuery()).toMatchObject({ niche: 'dental', band: 'B' });
    expect(app!.location()).toContain('band=B');

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const calls = vi.mocked(marketApi.listLots).mock.calls.length;
    await typeInto(app!.container.querySelector<HTMLInputElement>('input[name="city"]')!, '  Gda');
    await act(async () => void (await vi.advanceTimersByTimeAsync(399)));
    expect(vi.mocked(marketApi.listLots).mock.calls.length).toBe(calls);
    await typeInto(
      app!.container.querySelector<HTMLInputElement>('input[name="city"]')!,
      '  Gdansk ',
    );
    await act(async () => void (await vi.advanceTimersByTimeAsync(399)));
    expect(vi.mocked(marketApi.listLots).mock.calls.length).toBe(calls);
    await act(async () => void (await vi.advanceTimersByTimeAsync(1)));
    vi.useRealTimers();
    await flushAll();
    expect(lastQuery()).toMatchObject({ niche: 'dental', band: 'B', city: 'Gdansk', page: 1 });
    expect(app!.location()).toContain('city=Gdansk');
  });

  it('clearing a band chip shows all bands again', async () => {
    await mount('/market?band=B');
    await act(async () => buttonByText(app!.container, en.market.filters.allBands)!.click());
    await flushAll();
    expect(lastQuery().band).toBeUndefined();
    expect(app!.location()).not.toContain('band');
  });

  it('pages through the listing by the total', async () => {
    vi.mocked(marketApi.listLots).mockResolvedValue({ ...page([LOT_A], 45) });
    const { container } = await mount();
    const pager = container.querySelector<HTMLElement>('nav[aria-label]')!;
    expect(pager.querySelectorAll('button').length).toBeGreaterThanOrEqual(3);
    await act(async () => buttonByText(pager, /page 2/i)!.click());
    await flushAll();
    expect(lastQuery().page).toBe(2);
    expect(app!.location()).toContain('page=2');
  });

  it('marks the lots that match an interest, comparing the city by its normalized key', async () => {
    vi.mocked(marketApi.interests).mockResolvedValue([
      { id: id(7), niche: 'dental', city: '  WARSAW ', createdAt: '2026-11-29T10:00:00.000Z' },
    ]);
    await mount();
    expect(cards()[0]!.textContent).toContain(en.market.lot.matchesInterest);
    expect(cards()[1]!.textContent).not.toContain(en.market.lot.matchesInterest);
  });

  it('"only my interests" keeps the matching lots of the page', async () => {
    vi.mocked(marketApi.interests).mockResolvedValue([
      { id: id(7), niche: 'auto', city: 'gdansk', createdAt: '2026-11-29T10:00:00.000Z' },
    ]);
    const { container } = await mount();
    const toggle = container.querySelector<HTMLInputElement>('input[name="onlyInterests"]')!;
    await act(async () => toggle.click());
    expect(cards()).toHaveLength(1);
    expect(cards()[0]!.textContent).toContain(en.niches.auto);
    await act(async () => toggle.click());
    expect(cards()).toHaveLength(2);
  });

  it('says there are no lots, and when the interest filter leaves none', async () => {
    vi.mocked(marketApi.listLots).mockResolvedValue(page([], 0));
    await mount();
    expect(app!.container.textContent).toContain(en.market.empty);
    app!.unmount();
    vi.mocked(marketApi.listLots).mockResolvedValue(page());
    await mount();
    await act(async () =>
      app!.container.querySelector<HTMLInputElement>('input[name="onlyInterests"]')!.click(),
    );
    expect(app!.container.textContent).toContain(en.market.emptyInterests);
  });

  it('shows a rate limit with its seconds, and an unavailable listing with a Retry button', async () => {
    vi.mocked(marketApi.listLots).mockRejectedValue(
      new ApiError('x', 429, 'RATE_LIMITED', { retryAfterSeconds: 17 }),
    );
    await mount();
    expect(app!.container.querySelector('[role="alert"]')!.textContent).toContain(
      en.marketErrors.RATE_LIMITED.replace('{{seconds}}', '17'),
    );
    app!.unmount();

    vi.mocked(marketApi.listLots)
      .mockRejectedValueOnce(new ApiError('x', 503, 'LISTINGS_UNAVAILABLE'))
      .mockResolvedValue(page());
    await mount();
    expect(app!.container.querySelector('[role="alert"]')!.textContent).toContain(
      en.marketErrors.LISTINGS_UNAVAILABLE,
    );
    await act(async () => buttonByText(app!.container, en.market.retry)!.click());
    await flushAll();
    expect(cards()).toHaveLength(2);
    expect(app!.container.querySelector('[role="alert"]')).toBeNull();
  });

  it('lets an owner and an operator buy: Buy opens the dialog for that lot, and closing it removes it', async () => {
    for (const role of ['owner', 'operator'] as const) {
      asRole(role);
      await mount();
      const buy = buttonByText(cards()[1]!, en.market.lot.buy)!;
      expect(buy.getAttribute('aria-label')).toBe(
        en.market.lot.buyLabel.replace('{{niche}}', en.niches.auto).replace('{{city}}', 'Gdansk'),
      );
      await act(async () => buy.click());
      expect(
        app!.container.ownerDocument
          .querySelector('[data-testid="buy-dialog"]')!
          .getAttribute('data-lot'),
      ).toBe(id(2));
      await act(async () =>
        app!.container.ownerDocument
          .querySelector<HTMLElement>('[data-testid="buy-dialog"]')!
          .click(),
      );
      expect(app!.container.ownerDocument.querySelector('[data-testid="buy-dialog"]')).toBeNull();
      app!.unmount();
    }
  });

  it('shows a viewer the lots without Buy, with a read-only notice', async () => {
    asRole('viewer');
    const { container } = await mount();
    expect(cards()).toHaveLength(2);
    expect(buttonByText(container, en.market.lot.buy)).toBeUndefined();
    expect(container.querySelectorAll('[data-testid="lot-card"] button')).toHaveLength(0);
    expect(container.textContent).toContain(en.market.readOnly);
  });

  it('shows no read-only notice to someone who can write', async () => {
    const { container } = await mount();
    expect(container.textContent).not.toContain(en.market.readOnly);
  });
});
