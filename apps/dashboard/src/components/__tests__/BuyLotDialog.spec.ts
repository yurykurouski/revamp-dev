/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import React, { act } from 'react';
import { environmentManager } from '@tanstack/react-query';
import type { IReservationView, IReserveLotResponse, Serialized } from '@revamp/shared-types';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { ApiError, marketApi } from '../../api/client.js';
import { formatMoney } from '../../i18n/languages.js';
import { LEADS_QUERY_KEY } from '../../hooks/useLeads.js';
import { LOTS_QUERY_KEY, RESERVATION_POLL_MS } from '../../hooks/useMarket.js';
import { CHECK_TIMEOUT_MS } from '../../utils/purchaseFlow.js';
import { BuyLotDialog } from '../market/BuyLotDialog.js';
import { buttonByText, maskedLot, mountApp, type Mounted } from './marketFixtures.js';

// Stripe is a test double here and in no runtime code: the card form is Stripe's own Payment Element (REV-238)
const stripe = vi.hoisted(() => ({
  confirmPayment: vi.fn(),
  loadStripe: vi.fn((_key: string) => Promise.resolve({ fake: 'stripe' })),
  elementsOptions: [] as unknown[],
}));
vi.mock('@stripe/stripe-js/pure', () => ({ loadStripe: stripe.loadStripe }));
vi.mock('@stripe/react-stripe-js', async () => {
  const React = await import('react');
  return {
    Elements: (props: { options: unknown; children: React.ReactNode }) => {
      stripe.elementsOptions.push(props.options);
      return React.createElement('div', { 'data-testid': 'elements' }, props.children);
    },
    PaymentElement: () => React.createElement('div', { 'data-testid': 'payment-element' }),
    useStripe: () => ({ confirmPayment: stripe.confirmPayment }),
    useElements: () => ({ fake: 'elements' }),
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const T0 = Date.parse('2026-12-01T09:00:00.000Z');
const RESERVED: IReserveLotResponse = {
  reservationId: 'r1',
  clientSecret: 'pi_secret_x',
  publishableKey: 'pk_test_abc',
  expiresAt: new Date(T0 + 15 * 60_000).toISOString(),
  amountCents: 4900,
  currency: 'USD',
};
const view = (
  status: IReservationView['status'],
  extra: Partial<Serialized<IReservationView>> = {},
): Serialized<IReservationView> => ({
  id: 'r1',
  lotId: maskedLot().id,
  status,
  expiresAt: RESERVED.expiresAt,
  amountCents: 4900,
  currency: 'USD',
  ...extra,
});

describe('BuyLotDialog (REV-238)', () => {
  const wasServer = environmentManager.isServer();
  beforeAll(() => environmentManager.setIsServer(() => false));
  afterAll(() => environmentManager.setIsServer(() => wasServer));

  let app: Mounted | undefined;
  let onClose: ReturnType<typeof vi.fn<() => void>>;

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      now: T0,
    });
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    onClose = vi.fn<() => void>();
    stripe.confirmPayment.mockReset();
    stripe.loadStripe.mockClear();
    stripe.elementsOptions.length = 0;
    vi.spyOn(marketApi, 'reserve').mockResolvedValue(RESERVED);
    vi.spyOn(marketApi, 'reservation').mockResolvedValue(view('PENDING'));
    vi.spyOn(marketApi, 'cancelReservation').mockResolvedValue({ status: 'CANCELED' });
  });
  afterEach(() => {
    app?.unmount();
    app = undefined;
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const open = async () => {
    app = await mountApp(
      React.createElement(BuyLotDialog, { lot: maskedLot(), onClose }),
      '/market',
      false,
    );
    await tick(0);
    await tick(0);
  };
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
  const text = () => dialog().textContent ?? '';
  const pay = async () => {
    await act(async () =>
      buttonByText(
        dialog(),
        en.market.buy.pay.replace('{{amount}}', formatMoney(4900, 'USD', 'en')),
      )!.click(),
    );
    await tick(0);
  };

  it('reserves the lot once, loads Stripe with the key the API returned and shows the card form with the amount', async () => {
    await open();
    expect(marketApi.reserve).toHaveBeenCalledTimes(1);
    expect(marketApi.reserve).toHaveBeenCalledWith(maskedLot().id);
    expect(stripe.loadStripe).toHaveBeenCalledWith('pk_test_abc');
    expect(dialog().querySelector('[data-testid="payment-element"]')).not.toBeNull();
    expect(text()).toContain(en.market.buy.cardNotice);
    expect(text()).toContain(formatMoney(4900, 'USD', 'en'));
    expect(text()).toContain(en.niches.dental);
  });

  it('shows the Verified owner request marker for an inbound lot and none for a platform lot (REV-259)', async () => {
    app = await mountApp(
      React.createElement(BuyLotDialog, {
        lot: maskedLot({ verifiedOwnerRequest: true }),
        onClose,
      }),
      '/market',
      false,
    );
    await tick(0);
    await tick(0);
    expect(text()).toContain(en.market.lot.verifiedOwner);
    app.unmount();
    await open();
    expect(text()).not.toContain(en.market.lot.verifiedOwner);
  });

  it('gives Stripe the client secret and an appearance built from the theme, not literals', async () => {
    await open();
    const options = stripe.elementsOptions[0] as {
      clientSecret: string;
      appearance: { variables: Record<string, string> };
    };
    expect(options.clientSecret).toBe('pi_secret_x');
    const colors = Object.entries(options.appearance.variables).filter(([key]) =>
      key.startsWith('color'),
    );
    expect(colors.length).toBeGreaterThan(0);
    for (const [, value] of colors) expect(value).toMatch(/^(#|rgb|hsl)/i);
  });

  it('counts down to the end of the reservation', async () => {
    await open();
    expect(dialog().querySelector('[data-testid="countdown"]')!.textContent).toBe('15:00');
    await tick(61_000);
    expect(dialog().querySelector('[data-testid="countdown"]')!.textContent).toBe('13:59');
  });

  it('flips to expired exactly when the reservation ends, even while the card form is shown, and Pay is gone', async () => {
    await open();
    await tick(15 * 60_000 - 1);
    expect(dialog().querySelector('[data-testid="payment-element"]')).not.toBeNull();
    await tick(1);
    expect(text()).toContain(en.market.buy.expired);
    expect(dialog().querySelector('[data-testid="payment-element"]')).toBeNull();
    expect(buttonByText(dialog(), /^Pay /)).toBeUndefined();
    expect(buttonByText(dialog(), en.market.buy.close)).toBeDefined();
  });

  const lotInvalidations = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.filter(
      ([filters]) =>
        JSON.stringify((filters as { queryKey: unknown[] }).queryKey) ===
        JSON.stringify(LOTS_QUERY_KEY),
    ).length;

  it('refreshes the listing when the dialog closes, whatever state it was in', async () => {
    await open();
    const invalidate = vi.spyOn(app!.queryClient, 'invalidateQueries');
    await act(async () => buttonByText(dialog(), en.market.buy.cancel)!.click());
    expect(lotInvalidations(invalidate)).toBe(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('refreshes the listing at expiry and again 5 seconds later, once the worker has released the lot', async () => {
    await open();
    await tick(15 * 60_000 - 1);
    const invalidate = vi.spyOn(app!.queryClient, 'invalidateQueries');
    await tick(1);
    expect(text()).toContain(en.market.buy.expired);
    expect(lotInvalidations(invalidate)).toBe(1);
    await tick(4_999);
    expect(lotInvalidations(invalidate)).toBe(1);
    await tick(1);
    expect(lotInvalidations(invalidate)).toBe(2);
  });

  it('makes no refresh after the dialog is unmounted', async () => {
    await open();
    await tick(15 * 60_000);
    const invalidate = vi.spyOn(app!.queryClient, 'invalidateQueries');
    app!.unmount();
    app = undefined;
    await tick(10_000);
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("a declined card keeps the form, shows Stripe's message, keeps Pay working and reserves nothing again", async () => {
    stripe.confirmPayment.mockResolvedValue({ error: { message: 'Your card was declined.' } });
    await open();
    await pay();
    expect(stripe.confirmPayment).toHaveBeenCalledWith(
      expect.objectContaining({ redirect: 'if_required' }),
    );
    expect(text()).toContain('Your card was declined.');
    expect(dialog().querySelector('[data-testid="payment-element"]')).not.toBeNull();
    const payButton = buttonByText(dialog(), /^Pay /)!;
    expect(payButton.disabled).toBe(false);
    expect(marketApi.reserve).toHaveBeenCalledTimes(1);
    expect(marketApi.reservation).not.toHaveBeenCalled();
    // The next attempt can succeed
    stripe.confirmPayment.mockResolvedValue({});
    await pay();
    expect(text()).not.toContain('Your card was declined.');
    expect(stripe.confirmPayment).toHaveBeenCalledTimes(2);
  });

  it("a failed 3-D Secure check is a decline: the form stays with Stripe's message", async () => {
    stripe.confirmPayment.mockResolvedValue({
      error: { type: 'card_error', message: 'We are unable to authenticate your payment method.' },
    });
    await open();
    await pay();
    expect(text()).toContain('We are unable to authenticate your payment method.');
    expect(buttonByText(dialog(), /^Pay /)!.disabled).toBe(false);
  });

  it('a throw from confirmPayment returns to the form with the message, Pay works, the countdown still ends it, and Cancel works', async () => {
    stripe.confirmPayment.mockRejectedValue(new Error('x'));
    await open();
    await pay();
    expect(text()).toContain(en.market.buy.payFailed);
    expect(dialog().querySelector('[data-testid="payment-element"]')).not.toBeNull();
    expect(buttonByText(dialog(), /^Pay /)!.disabled).toBe(false);
    // The expiry timer runs again
    await tick(15 * 60_000);
    expect(text()).toContain(en.market.buy.expired);
  });

  it('can cancel after a throw from confirmPayment', async () => {
    stripe.confirmPayment.mockRejectedValue(new Error('x'));
    await open();
    await pay();
    await act(async () => buttonByText(dialog(), en.market.buy.cancel)!.click());
    await tick(0);
    expect(marketApi.cancelReservation).toHaveBeenCalledWith('r1');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('uses its own text when Stripe gives no message', async () => {
    stripe.confirmPayment.mockResolvedValue({ error: {} });
    await open();
    await pay();
    expect(text()).toContain(en.market.buy.payFailed);
  });

  it('a successful payment polls the reservation until the lead exists, then offers to open it', async () => {
    stripe.confirmPayment.mockResolvedValue({});
    vi.mocked(marketApi.reservation).mockReset();
    vi.mocked(marketApi.reservation)
      .mockResolvedValueOnce(view('PENDING'))
      .mockResolvedValueOnce(view('PAID'))
      .mockResolvedValue(view('SUCCEEDED', { leadId: 'lead42', mvpQueued: true }));
    await open();
    await pay();
    expect(text()).toContain(en.market.buy.checking);
    await tick(RESERVATION_POLL_MS);
    expect(text()).toContain(en.market.buy.paid);
    await tick(RESERVATION_POLL_MS);
    expect(text()).toContain(en.market.buy.done);
    expect(text()).not.toContain(en.market.buy.generateHint);
    const invalidate = vi.spyOn(app!.queryClient, 'invalidateQueries');
    await act(async () => buttonByText(dialog(), en.market.buy.openLead)!.click());
    expect(app!.location()).toBe('/leads/lead42');
    expect(onClose).toHaveBeenCalled();
    invalidate.mockRestore();
  });

  it('refreshes the leads and the listing when the purchase completes, and says when the prototype was not queued', async () => {
    stripe.confirmPayment.mockResolvedValue({});
    vi.mocked(marketApi.reservation).mockResolvedValue(
      view('SUCCEEDED', { leadId: 'lead42', mvpQueued: false }),
    );
    await open();
    const invalidate = vi.spyOn(app!.queryClient, 'invalidateQueries');
    await pay();
    await tick(0);
    const keys = invalidate.mock.calls.map(
      ([filters]) => (filters as { queryKey: unknown[] }).queryKey,
    );
    expect(keys).toContainEqual(LEADS_QUERY_KEY);
    expect(keys).toContainEqual(LOTS_QUERY_KEY);
    expect(text()).toContain(en.market.buy.generateHint);
  });

  it.each([
    ['closed', { invalidReason: 'closed' as const }, en.market.buy.refunds.closed],
    ['unreachable', { invalidReason: 'unreachable' as const }, en.market.buy.refunds.unreachable],
    ['redesigned', { invalidReason: 'redesigned' as const }, en.market.buy.refunds.redesigned],
    ['blocked', { invalidReason: 'blocked' as const }, en.market.buy.refunds.blocked],
    [
      'verification failed',
      { refundReason: 'verification_failed' as const },
      en.market.buy.refunds.verification_failed,
    ],
    ['another reason', { refundReason: 'lot_unavailable' as const }, en.market.buy.refunds.generic],
  ])(
    'says the payment is refunded when the re-check ends with %s',
    async (_label, extra, expected) => {
      stripe.confirmPayment.mockResolvedValue({});
      vi.mocked(marketApi.reservation).mockResolvedValue(view('REFUNDED', extra));
      await open();
      await pay();
      await tick(0);
      expect(text()).toContain(expected);
      expect(text()).not.toContain(en.market.buy.openLead);
    },
  );

  it('treats an expired or canceled reservation after a payment as refunded (a late payment)', async () => {
    stripe.confirmPayment.mockResolvedValue({});
    vi.mocked(marketApi.reservation).mockResolvedValue(view('EXPIRED'));
    await open();
    await pay();
    await tick(0);
    expect(text()).toContain(en.market.buy.refunds.generic);
  });

  it('stops polling after a final status and after the dialog is closed', async () => {
    stripe.confirmPayment.mockResolvedValue({});
    vi.mocked(marketApi.reservation).mockResolvedValue(
      view('SUCCEEDED', { leadId: 'lead42', mvpQueued: true }),
    );
    await open();
    await pay();
    await tick(0);
    const calls = vi.mocked(marketApi.reservation).mock.calls.length;
    await tick(RESERVATION_POLL_MS * 10);
    expect(vi.mocked(marketApi.reservation).mock.calls.length).toBe(calls);

    vi.mocked(marketApi.reservation).mockClear();
    vi.mocked(marketApi.reservation).mockResolvedValue(view('PAID'));
    app!.unmount();
    app = undefined;
    await open();
    await pay();
    await tick(RESERVATION_POLL_MS * 2);
    app!.unmount();
    app = undefined;
    const before = vi.mocked(marketApi.reservation).mock.calls.length;
    await tick(RESERVATION_POLL_MS * 10);
    expect(vi.mocked(marketApi.reservation).mock.calls.length).toBe(before);
  });

  it('gives up waiting after three minutes with a note that the lead will appear', async () => {
    stripe.confirmPayment.mockResolvedValue({});
    vi.mocked(marketApi.reservation).mockResolvedValue(view('PAID'));
    await open();
    await pay();
    await tick(CHECK_TIMEOUT_MS + RESERVATION_POLL_MS);
    expect(text()).toContain(en.market.buy.timeout);
    const calls = vi.mocked(marketApi.reservation).mock.calls.length;
    await tick(RESERVATION_POLL_MS * 10);
    expect(vi.mocked(marketApi.reservation).mock.calls.length).toBe(calls);
  });

  it.each([
    ['LOT_NOT_AVAILABLE', 409],
    ['RIGHTS_LIMIT_REACHED', 409],
    ['PAYMENTS_NOT_CONFIGURED', 503],
    ['PAYMENT_PROVIDER_ERROR', 502],
  ] as const)(
    'shows %s in words from error.code when the reservation is refused',
    async (code, status) => {
      vi.mocked(marketApi.reserve).mockRejectedValue(new ApiError('server text', status, code));
      await open();
      expect(text()).toContain(en.marketErrors[code]);
      expect(dialog().querySelector('[data-testid="payment-element"]')).toBeNull();
      expect(stripe.loadStripe).not.toHaveBeenCalled();
    },
  );

  it('refuses a reservation answer without the publishable key as not configured', async () => {
    vi.mocked(marketApi.reserve).mockResolvedValue({ ...RESERVED, publishableKey: undefined });
    await open();
    expect(text()).toContain(en.marketErrors.PAYMENTS_NOT_CONFIGURED);
    expect(stripe.loadStripe).not.toHaveBeenCalled();
  });

  it('cancels the reservation when the buyer cancels or closes while paying', async () => {
    await open();
    await act(async () => buttonByText(dialog(), en.market.buy.cancel)!.click());
    await tick(0);
    expect(marketApi.cancelReservation).toHaveBeenCalledWith('r1');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes without a cancel once the payment was sent', async () => {
    stripe.confirmPayment.mockResolvedValue({});
    vi.mocked(marketApi.reservation).mockResolvedValue(view('PAID'));
    await open();
    await pay();
    await act(async () => buttonByText(dialog(), en.market.buy.close)!.click());
    expect(marketApi.cancelReservation).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('disables Pay while a payment is being confirmed', async () => {
    let resolve!: (value: object) => void;
    stripe.confirmPayment.mockReturnValue(new Promise((r) => (resolve = r)));
    await open();
    await act(async () => buttonByText(dialog(), /^Pay /)!.click());
    expect(buttonByText(dialog(), en.market.buy.paying)!.disabled).toBe(true);
    await act(async () => resolve({ error: { message: 'declined' } }));
    await tick(0);
    expect(text()).toContain('declined');
  });
});
