/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { ThemeProvider } from '@mui/material';
import type { IOwnerCheckView } from '@revamp/shared-types';
import { MemoryRouter } from 'react-router-dom';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { getTheme } from '../../theme/theme.js';
import { OwnerConsentPanel } from '../owner/OwnerConsentPanel.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const OFFER = {
  textVersion: 'v3' as const,
  language: 'en' as const,
  text: 'I speak for this business.\nOnly at a@b.test, "quoted" & <b>.',
};

describe('OwnerConsentPanel (REV-259)', () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const mount = (
    props: {
      onConsent?: () => void;
      busy?: boolean;
      error?: string | null;
      textChanged?: boolean;
      offer?: IOwnerCheckView['consentOffer'];
    } = {},
  ) =>
    act(() =>
      root.render(
        React.createElement(
          ThemeProvider,
          { theme: getTheme('light') },
          React.createElement(
            MemoryRouter,
            null,
            React.createElement(OwnerConsentPanel, {
              offer: props.offer ?? OFFER,
              onConsent: props.onConsent ?? vi.fn(),
              busy: props.busy ?? false,
              error: props.error ?? null,
              textChanged: props.textChanged ?? false,
            }),
          ),
        ),
      ),
    );
  const agree = () =>
    [...container.querySelectorAll('button')].find(
      (b) => b.textContent === en.ownerCheck.consent.agree,
    ) as HTMLButtonElement;
  const tick = () => container.querySelector('input[type="checkbox"]') as HTMLInputElement;

  it('shows the offered text exactly, its version, and marks it English', () => {
    mount();
    const block = container.querySelector('blockquote[lang="en"]')!;
    expect(block.textContent).toBe(OFFER.text);
    expect(container.textContent).toContain(
      en.ownerCheck.consent.textLabel.replace('{{version}}', 'v3'),
    );
  });

  it('marks the text with the language it is in (REV-176)', () => {
    mount({ offer: { textVersion: 'v3', language: 'pl', text: 'Występuję w imieniu firmy.' } });
    const block = container.querySelector('blockquote[lang="pl"]')!;
    expect(block.textContent).toBe('Występuję w imieniu firmy.');
    expect(container.querySelector('blockquote[lang="en"]')).toBeNull();
  });

  it('links to the privacy notice next to the text, in a new tab (REV-176)', () => {
    mount();
    const link = [...container.querySelectorAll('a')].find(
      (a) => a.textContent === en.legal.privacyLink,
    )!;
    expect(link.getAttribute('href')).toBe('/privacy');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('I agree is disabled until the checkbox is ticked, then calls onConsent once', () => {
    const onConsent = vi.fn();
    mount({ onConsent });
    expect(agree().disabled).toBe(true);
    act(() => tick().click());
    expect(tick().checked).toBe(true);
    expect(agree().disabled).toBe(false);
    act(() => agree().click());
    expect(onConsent).toHaveBeenCalledTimes(1);
  });

  it('is disabled while busy, even when ticked', () => {
    mount({ busy: true });
    act(() => tick().click());
    expect(agree()?.disabled ?? true).toBe(true);
  });

  it('shows the text-changed alert and an unticked box when the text changed', () => {
    mount();
    act(() => tick().click());
    expect(tick().checked).toBe(true);
    mount({ textChanged: true });
    expect(container.textContent).toContain(en.ownerCheck.consent.textChanged);
    expect(tick().checked).toBe(false);
    expect(agree().disabled).toBe(true);
  });

  it('unticks when a new text is offered', () => {
    mount();
    act(() => tick().click());
    mount({ offer: { textVersion: 'v3', language: 'en', text: 'A new text for a@b.test' } });
    expect(tick().checked).toBe(false);
  });

  it('shows an error in an alert', () => {
    mount({ error: 'Consent is not possible' });
    expect(container.querySelector('[role="alert"]')!.textContent).toContain(
      'Consent is not possible',
    );
  });
});
