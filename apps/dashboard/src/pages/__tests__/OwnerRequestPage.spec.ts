/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '@mui/material';
import type { IOwnerCheckView, IOwnerPreviewView } from '@revamp/shared-types';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { ApiError } from '../../api/client.js';
import { ownerCheckApi } from '../../api/owner.js';
import { getTheme } from '../../theme/theme.js';
import { useAuthStore } from '../../store/useAuthStore.js';
import { ownerCheckQueryKey } from '../../hooks/useOwnerRequest.js';
import { formatDateTime } from '../../i18n/languages.js';
import { OwnerRequestPage } from '../OwnerRequestPage.js';

// happy-dom would fetch an http(s) frame; the real frame (sandbox, referrer policy, title) is pinned in OwnerPreviewFrame.spec.ts
vi.mock('../../components/owner/OwnerPreviewFrame.js', () => ({
  OwnerPreviewFrame: ({ url, domain }: { url: string; domain: string }) =>
    React.createElement('div', {
      'data-testid': 'preview-frame',
      'data-url': url,
      'data-domain': domain,
    }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TOKEN = 'p'.repeat(43);
const c = en.ownerCheck;
const AUDIT = {
  status: 'COMPLETED',
  scores: { total: 72, accessibility: 55, performance: 90, standards: 38 },
  webVitals: { lcp: 3400, cls: 0.12 },
  measurementErrors: [],
} as unknown as IOwnerCheckView['audit'];
const view = (over: Partial<IOwnerCheckView> = {}): IOwnerCheckView => ({
  status: 'AUDITED',
  domain: 'example-clinic.test',
  niche: 'dental',
  city: 'Vilnius',
  expiresAt: '2027-01-01T00:00:00.000Z',
  audit: AUDIT,
  contactOptions: { siteEmail: 'info@example-clinic.test', domain: 'example-clinic.test' },
  ...over,
});
const preview = (over: Partial<IOwnerPreviewView> = {}): IOwnerPreviewView => ({
  status: 'GENERATING',
  attempts: 1,
  canRetry: false,
  ...over,
});
const CONFIRMATION = { email: 'info@example-clinic.test', expiresAt: '2099-01-01T00:00:00.000Z' };
const OFFER = {
  textVersion: 'v3' as const,
  language: 'en' as const,
  text: 'I speak for this business. Contact me only at info@example-clinic.test.',
};
const confirmed = (p?: IOwnerPreviewView, over: Partial<IOwnerCheckView> = {}) =>
  view({
    status: 'CONFIRMED',
    confirmation: CONFIRMATION,
    canConsent: true,
    consentOffer: OFFER,
    ...(p ? { preview: p } : {}),
    ...over,
  });
const consented = (over: Partial<IOwnerCheckView> = {}) =>
  view({
    status: 'CONSENTED',
    confirmation: CONFIRMATION,
    consent: {
      at: '2026-12-10T10:00:00.000Z',
      textVersion: 'v3',
      language: 'en',
      email: 'info@example-clinic.test',
      text: OFFER.text,
    },
    canWithdraw: true,
    preview: preview({ status: 'READY', url: 'https://files.test/revamp-demos/p.html' }),
    ...over,
  });

describe('OwnerRequestPage (REV-259)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let client: QueryClient;

  beforeEach(() => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    vi.spyOn(ownerCheckApi, 'view').mockResolvedValue(view());
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const settle = () =>
    act(async () => {
      if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
      else await new Promise((r) => setTimeout(r, 0));
    });
  const mount = async (v: IOwnerCheckView | Error = view(), path = `/check/r#${TOKEN}`) => {
    if (v instanceof Error) vi.mocked(ownerCheckApi.view).mockRejectedValue(v);
    else vi.mocked(ownerCheckApi.view).mockResolvedValue(v);
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client },
          React.createElement(
            ThemeProvider,
            { theme: getTheme('light') },
            React.createElement(
              MemoryRouter,
              { initialEntries: [path] },
              React.createElement(OwnerRequestPage),
            ),
          ),
        ),
      );
    });
    await settle();
  };
  const text = () => container.textContent ?? '';
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent === label) as
      HTMLButtonElement | undefined;
  const setNative = (input: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };

  it('auditing: a status region with the progress text and no address form', async () => {
    await mount(
      view({
        status: 'AUDITING',
        audit: { status: 'RUNNING', measurementErrors: [] } as unknown as IOwnerCheckView['audit'],
        contactOptions: undefined,
      }),
    );
    const status = container.querySelector('[role="status"]')!;
    expect(status.textContent).toContain(c.request.auditing);
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(container.querySelector('input[type="radio"], input[name="email"]')).toBeNull();
    expect(container.querySelector('h1')!.textContent).toBe(
      c.request.title.replace('{{domain}}', 'example-clinic.test'),
    );
  });

  it('auditFailed: the failure text and a link to /check, never the server error text', async () => {
    await mount(
      view({
        status: 'FAILED',
        audit: {
          status: 'FAILED',
          errorMessage: 'Timed out in chromium at 10.0.0.1',
          measurementErrors: [],
        } as unknown as IOwnerCheckView['audit'],
      }),
    );
    expect(text()).toContain(c.request.auditFailed.replace('{{domain}}', 'example-clinic.test'));
    expect(text()).not.toContain('chromium');
    expect(container.querySelector('a[href="/check"]')).toBeTruthy();
  });

  it('pickAddress: scores with chips, vitals when present, the site address as a radio, and no stand-in for a missing value', async () => {
    await mount(
      view({
        audit: {
          ...AUDIT,
          scores: { total: 72, accessibility: 55 },
          webVitals: { lcp: 3400 },
        } as unknown as IOwnerCheckView['audit'],
      }),
    );
    expect(text()).toContain('72/100');
    expect(text()).toContain('55/100');
    expect(text()).toContain(c.audit.lcp);
    expect(text()).toContain('3.4 s');
    expect(text()).not.toContain(c.audit.cls);
    expect(text()).not.toContain(c.audit.design);
    expect(text()).not.toContain('0/100');
    expect(text()).toContain(c.address.siteEmail.replace('{{email}}', 'info@example-clinic.test'));
    expect(container.querySelectorAll('input[type="radio"]')).toHaveLength(2);
  });

  it('pickAddress: no site address means just the text field; an address outside the domain shows the inline error and makes no request', async () => {
    const send = vi.spyOn(ownerCheckApi, 'requestConfirmation');
    await mount(view({ contactOptions: { domain: 'example-clinic.test' } }));
    expect(container.querySelectorAll('input[type="radio"]')).toHaveLength(0);
    const input = container.querySelector('input[name="email"]') as HTMLInputElement;
    await act(async () => setNative(input, 'boss@gmail.com'));
    await act(async () => button(c.address.submit)!.click());
    expect(text()).toContain(c.address.notAllowed.replace('{{domain}}', 'example-clinic.test'));
    expect(send).not.toHaveBeenCalled();
  });

  it('pickAddress: the site address is sent when chosen', async () => {
    const send = vi
      .spyOn(ownerCheckApi, 'requestConfirmation')
      .mockResolvedValue({ status: 'CONFIRMATION_SENT', confirmation: CONFIRMATION });
    await mount();
    await act(async () => button(c.address.submit)!.click());
    expect(send).toHaveBeenCalledWith(TOKEN, 'info@example-clinic.test');
  });

  it('waitingConfirmation: the address, the date, the simulated chip, and no claim of delivery', async () => {
    await mount(view({ status: 'CONFIRMATION_SENT', confirmation: CONFIRMATION }));
    expect(text()).toContain(
      c.waiting.recorded
        .replace('{{email}}', 'info@example-clinic.test')
        .replace('{{date}}', formatDateTime(CONFIRMATION.expiresAt, 'en')),
    );
    expect(text()).toContain(c.waiting.simulated);
    expect(text()).toContain(c.waiting.simulatedExplain);
    const claims = text().replace(c.waiting.simulated, '').replace(c.waiting.simulatedExplain, '');
    expect(claims).not.toMatch(/sent to|delivered/i);
    expect(button(c.waiting.again)).toBeTruthy();
  });

  it('waitingConfirmation: an expired link says to send a new one', async () => {
    await mount(
      view({
        status: 'CONFIRMATION_SENT',
        confirmation: { email: 'info@example-clinic.test', expiresAt: '2020-01-01T00:00:00.000Z' },
      }),
    );
    expect(text()).toContain(c.waiting.expired);
  });

  it('confirmed + making', async () => {
    await mount(confirmed(preview({ status: 'GENERATING' })));
    expect(text()).toContain(c.preview.making);
    expect(container.querySelector('[data-testid="preview-frame"]')).toBeNull();
  });

  it('confirmed + capped shows the date and time, not the server message', async () => {
    await mount(
      confirmed(
        preview({
          status: 'WAITING',
          waitingUntil: '2026-12-11T08:00:00.000Z',
          message: 'server words about quotas',
        }),
      ),
    );
    expect(text()).toContain(
      c.preview.capped.replace('{{dateTime}}', formatDateTime('2026-12-11T08:00:00.000Z', 'en')),
    );
    expect(text()).not.toContain('server words');
  });

  it('confirmed + failed with Retry posts the retry; without it says it cannot be made again', async () => {
    const retry = vi
      .spyOn(ownerCheckApi, 'retryPreview')
      .mockResolvedValue(preview({ status: 'QUEUED' }));
    await mount(confirmed(preview({ status: 'FAILED', canRetry: true })));
    expect(text()).toContain(c.preview.failed);
    await act(async () => button(c.preview.retry)!.click());
    expect(retry).toHaveBeenCalledWith(TOKEN);
    await act(async () => root.unmount());
    root = createRoot(container);
    client.clear();
    await mount(confirmed(preview({ status: 'FAILED', canRetry: false })));
    expect(text()).toContain(c.preview.noRetry);
    expect(button(c.preview.retry)).toBeUndefined();
  });

  it('confirmed + ready: one frame with the url as given, and a safe new-tab link; a non-http url is never framed', async () => {
    await mount(confirmed(preview({ status: 'READY', url: 'about:blank#owner-preview' })));
    expect(container.querySelector('[data-testid="preview-frame"]')).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(container);
    client.clear();
    await mount(
      confirmed(
        preview({
          status: 'READY',
          url: 'http://localhost:9000/revamp-demos/p.html#owner-preview',
        }),
      ),
    );
    const frames = container.querySelectorAll('[data-testid="preview-frame"]');
    expect(frames).toHaveLength(1);
    expect(frames[0]!.getAttribute('data-url')).toBe(
      'http://localhost:9000/revamp-demos/p.html#owner-preview',
    );
    expect(frames[0]!.getAttribute('data-domain')).toBe('example-clinic.test');
    const open = [...container.querySelectorAll('a')].find(
      (a) => a.textContent === c.preview.openNewTab,
    )!;
    expect(open.getAttribute('rel')).toBe('noopener noreferrer');
    expect(open.getAttribute('target')).toBe('_blank');
  });

  it('confirmed + missing: a READY with an unusable URL, a DELETED one and no preview all say it is not available', async () => {
    for (const p of [
      preview({ status: 'READY', url: 'javascript:alert(1)' }),
      preview({ status: 'DELETED' }),
      undefined,
    ]) {
      await mount(confirmed(p));
      expect(text()).toContain(c.preview.missing);
      expect(container.querySelector('[data-testid="preview-frame"]')).toBeNull();
      await act(async () => root.unmount());
      root = createRoot(container);
      client.clear();
    }
  });

  it('confirmed: shows the consent offer exactly and consents with its version', async () => {
    const consent = vi.spyOn(ownerCheckApi, 'consent').mockResolvedValue(consented());
    await mount(confirmed(preview({ status: 'GENERATING' })));
    expect(container.querySelector('blockquote[lang="en"]')!.textContent).toBe(OFFER.text);
    expect(button(c.consent.agree)!.disabled).toBe(true);
    await act(async () =>
      (container.querySelector('input[type="checkbox"]') as HTMLInputElement).click(),
    );
    await act(async () => button(c.consent.agree)!.click());
    await settle();
    expect(consent).toHaveBeenCalledWith(TOKEN, 'v3', 'en');
    expect(text()).toContain(c.consented.neutral.replace('{{email}}', 'info@example-clinic.test'));
  });

  it('consented: the neutral text, the stored text and version, the date, the withdrawal pointer, no link to /check/withdraw and no studio, right, lot, price or refund', async () => {
    await mount(consented({ preview: undefined }));
    const neutral = c.consented.neutral.replace('{{email}}', 'info@example-clinic.test');
    expect(text()).toContain(neutral);
    expect(text()).toContain(c.consented.storedLabel.replace('{{version}}', 'v3'));
    expect(container.querySelector('blockquote[lang="en"]')!.textContent).toBe(OFFER.text);
    expect(text()).toContain('10 December 2026');
    expect(text()).toContain(
      c.consented.withdrawHint.replace('{{email}}', 'info@example-clinic.test'),
    );
    expect(
      [...container.querySelectorAll('a')].some((a) =>
        (a.getAttribute('href') ?? '').includes('/check/withdraw'),
      ),
    ).toBe(false);
    expect(text().replace(OFFER.text, '')).not.toMatch(
      /\b(rights?|lots?|prices?|refunds?|purchas\w*)\b/i,
    );
  });

  it('consented: a v1 consent shows its own version and text', async () => {
    await mount(
      consented({
        preview: undefined,
        consent: {
          at: '2026-12-05T10:00:00.000Z',
          textVersion: 'v1',
          email: 'info@example-clinic.test',
          text: 'The old v1 text',
        },
      }),
    );
    expect(text()).toContain(c.consented.storedLabel.replace('{{version}}', 'v1'));
    expect(container.querySelector('blockquote[lang="en"]')!.textContent).toBe('The old v1 text');
  });

  it('consented without canWithdraw has no withdrawal pointer; the prototype stays', async () => {
    await mount(
      consented({
        canWithdraw: undefined,
        preview: preview({ status: 'READY', url: 'https://f.test/p.html' }),
      }),
    );
    expect(text()).not.toContain(
      c.consented.withdrawHint.replace('{{email}}', 'info@example-clinic.test'),
    );
    expect(container.querySelectorAll('[data-testid="preview-frame"]')).toHaveLength(1);
  });

  it('withdrawn: the date text and no frame', async () => {
    await mount(
      view({
        status: 'WITHDRAWN',
        consent: {
          at: '2026-12-10T10:00:00.000Z',
          textVersion: 'v3',
          email: 'info@example-clinic.test',
          text: OFFER.text,
          withdrawnAt: '2026-12-12T09:00:00.000Z',
        },
      }),
    );
    expect(text()).toContain(c.withdrawn.on.replace('{{date}}', '12 December 2026'));
    expect(container.querySelector('[data-testid="preview-frame"]')).toBeNull();
  });

  it('expired: for a 404 and for an EXPIRED status, with a link to start a new check', async () => {
    await mount(new ApiError('gone', 404, 'OWNER_REQUEST_NOT_FOUND'));
    expect(text()).toContain(c.request.expired);
    expect(container.querySelector('a[href="/check"]')).toBeTruthy();
    await act(async () => root.unmount());
    root = createRoot(container);
    client.clear();
    await mount(view({ status: 'EXPIRED' }));
    expect(text()).toContain(c.request.expired);
  });

  it('invalid: no token means a "not valid" text and no request', async () => {
    await mount(view(), '/check/r');
    expect(text()).toContain(c.request.invalid);
    expect(ownerCheckApi.view).not.toHaveBeenCalled();
    expect(container.querySelector('a[href="/check"]')).toBeTruthy();
  });

  it('error: the network text with Retry', async () => {
    await mount(new TypeError('Failed to fetch'));
    expect(text()).toContain(en.ownerCheck.errors.network);
    vi.mocked(ownerCheckApi.view).mockResolvedValue(view());
    await act(async () => button(c.errors.retry)!.click());
    await settle();
    expect(container.querySelector('input[name="email"], input[type="radio"]')).toBeTruthy();
  });

  it('a 429 reads as a rate limit, not as an unreachable server (REV-259)', async () => {
    await mount(new ApiError('slow', 429, 'RATE_LIMITED', { retryAfterSeconds: 120 }));
    expect(text()).toContain(c.errors.rateLimited.replace('{{minutes}}', '2'));
    expect(text()).not.toContain(c.errors.network);
  });

  it.each([
    [
      'waitingConfirmation',
      { status: 'CONFIRMATION_SENT' as const, confirmation: undefined },
      c.waiting.simulatedExplain,
    ],
    [
      'consented',
      { status: 'CONSENTED' as const, consent: undefined, canWithdraw: undefined },
      c.consented.neutralNoEmail,
    ],
    ['withdrawn', { status: 'WITHDRAWN' as const, consent: undefined }, c.withdrawn.noDate],
  ])('%s without its detail still draws a generic body', async (_name, over, expected) => {
    await mount(view({ ...over }));
    expect(text()).toContain(expected);
  });

  it('Copy link copies the address of the page', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    await mount();
    expect(text()).toContain(c.request.keepLink);
    await act(async () => button(c.request.copyLink)!.click());
    expect(writeText).toHaveBeenCalledWith(window.location.href);
    await settle();
    expect(text()).toContain(c.request.copied);
  });

  it('renders signed out', async () => {
    useAuthStore.setState({ session: null });
    await mount();
    expect(container.querySelector('h1')).toBeTruthy();
    expect(text()).toContain(c.address.title);
  });

  it('moves focus to the h1 when the screen changes', async () => {
    await mount(
      view({
        status: 'AUDITING',
        audit: { status: 'RUNNING', measurementErrors: [] } as unknown as IOwnerCheckView['audit'],
        contactOptions: undefined,
      }),
    );
    // The first load does not take the focus; a later change of screen does
    expect(document.activeElement).not.toBe(container.querySelector('h1'));
    await act(async () => client.setQueryData(ownerCheckQueryKey(TOKEN), view()));
    await settle();
    expect(document.activeElement).toBe(container.querySelector('h1'));
  });

  it('shows Check again when polling stalled', async () => {
    vi.useFakeTimers();
    try {
      await mount(
        view({
          status: 'AUDITING',
          audit: {
            status: 'RUNNING',
            measurementErrors: [],
          } as unknown as IOwnerCheckView['audit'],
          contactOptions: undefined,
        }),
      );
      await act(async () => void (await vi.advanceTimersByTimeAsync(21 * 60 * 1000)));
      expect(text()).toContain(c.request.stalled);
      expect(button(c.request.checkAgain)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});
