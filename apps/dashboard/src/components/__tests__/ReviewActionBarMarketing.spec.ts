/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { EmailDraftEditor } from '../EmailDraftEditor.js';
import { APPROVE_ARM_DELAY_MS, ReviewActionBar } from '../leadReview/ReviewActionBar.js';
import { useEmailDraft } from '../../hooks/useEmailDraft.js';
import { type ILeadItem } from '../../api/client.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = new Date('2026-11-27T12:00:00.000Z');

const baseLead: ILeadItem = {
  id: 'lead-1',
  businessName: 'Dr. Smile',
  domain: 'drsmile.pl',
  originalUrl: 'https://drsmile.pl',
  niche: 'dental',
  city: 'Warsaw',
  status: 'NEEDS_APPROVAL',
  previewUrl: 'https://demo.example/dr-smile',
  createdAt: NOW.toISOString(),
};

const EmailStep: React.FC<
  Omit<React.ComponentProps<typeof ReviewActionBar>, 'step' | 'onBack' | 'onNext' | 'getDraft'>
> = (props) => {
  const draft = useEmailDraft(props.lead);
  return React.createElement(
    React.Fragment,
    null,
    React.createElement(EmailDraftEditor, { lead: props.lead, draft }),
    React.createElement(ReviewActionBar, {
      ...props,
      step: 'email',
      onBack: () => {},
      onNext: () => {},
      getDraft: draft.rendered,
    }),
  );
};

describe('lead review and the country rule for marketing email (REV-298)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(NOW);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  const mount = (
    lead: ILeadItem,
    props: Partial<React.ComponentProps<typeof ReviewActionBar>> = {},
  ) =>
    act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(EmailStep, {
            lead,
            onApprove: async () => {},
            onSendTest: async () => {},
            onReject: async () => {},
            ...props,
          }),
        ),
      );
    });
  const armApprove = () => act(() => new Promise((r) => setTimeout(r, APPROVE_ARM_DELAY_MS + 20)));
  const button = (label: string) =>
    [...document.body.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
  const byId = (id: string) => document.body.querySelector(`[data-testid="${id}"]`);
  const checkbox = () => document.body.querySelector<HTMLInputElement>('input[type="checkbox"]');
  const withRight = (extra: Partial<ILeadItem>): ILeadItem => ({
    ...baseLead,
    contactRight: {
      expiresAt: new Date(NOW.getTime() + 10 * 86_400_000).toISOString(),
      active: true,
    },
    ...extra,
  });

  it('disables Approve with the reason for a Polish lead without the owner consent', async () => {
    await mount(withRight({ countryCode: 'PL' }));
    await armApprove();
    expect(button(en.email.approve)!.disabled).toBe(true);
    expect(byId('marketing-consent-notice')!.textContent).toBe(en.marketing.consentRequired);
    expect(checkbox()).toBeNull();
    expect(byId('marketing-country-note')).toBeNull();
  });

  it('enables Approve for a Polish lead whose owner consented, and says so', async () => {
    await mount(withRight({ countryCode: 'PL', ownerConsentedAt: NOW.toISOString() }));
    await armApprove();
    expect(button(en.email.approve)!.disabled).toBe(false);
    expect(byId('marketing-consent-notice')).toBeNull();
    expect(byId('marketing-country-note')!.textContent).toBe(
      en.marketing.consentOnFile.replace('{{country}}', 'PL'),
    );
  });

  it('holds a Lithuanian lead until the operator confirms a company, then approves with the confirmation', async () => {
    const onApprove = vi.fn().mockResolvedValue(undefined);
    await mount(withRight({ countryCode: 'LT' }), { onApprove });
    await armApprove();
    expect(byId('legal-person-notice')!.textContent).toContain(en.marketing.legalPersonHelp);
    expect(document.body.textContent).toContain(en.marketing.legalPersonLabel);
    expect(checkbox()!.checked).toBe(false);
    expect(button(en.email.approve)!.disabled).toBe(true);

    await act(async () => checkbox()!.click());
    expect(checkbox()!.checked).toBe(true);
    expect(button(en.email.approve)!.disabled).toBe(false);

    await act(async () => button(en.email.approve)!.click());
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onApprove.mock.calls[0]![1]).toEqual({ recipientIsLegalPerson: true });
  });

  it('shows no checkbox in Lithuania when the owner consented', async () => {
    await mount(withRight({ countryCode: 'LT', ownerConsentedAt: NOW.toISOString() }));
    await armApprove();
    expect(checkbox()).toBeNull();
    expect(button(en.email.approve)!.disabled).toBe(false);
  });

  it('shows a quiet note, not a block, for another country and for an unknown one', async () => {
    await mount(withRight({ countryCode: 'DE' }));
    await armApprove();
    expect(button(en.email.approve)!.disabled).toBe(false);
    expect(byId('marketing-country-note')!.textContent).toBe(
      en.marketing.countryNote.replace('{{country}}', 'DE'),
    );

    await mount(withRight({}));
    await armApprove();
    expect(button(en.email.approve)!.disabled).toBe(false);
    expect(byId('marketing-country-note')!.textContent).toBe(en.marketing.countryUnknown);
    expect(byId('marketing-consent-notice')).toBeNull();
  });

  it('shows nothing about the rule after the lead left review', async () => {
    await mount(withRight({ countryCode: 'PL', status: 'SCHEDULED' }));
    expect(byId('marketing-consent-notice')).toBeNull();
    expect(byId('marketing-country-note')).toBeNull();
  });

  it('says the ended right first, not the country rule', async () => {
    await mount({ ...baseLead, countryCode: 'PL', contactRight: null });
    await armApprove();
    expect(byId('contact-right-blocked-notice')).not.toBeNull();
    expect(byId('marketing-consent-notice')).toBeNull();
  });
});
