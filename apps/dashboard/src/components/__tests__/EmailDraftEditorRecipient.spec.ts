/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { ru } from '../../i18n/locales/ru.js';
import { be } from '../../i18n/locales/be.js';
import { pl } from '../../i18n/locales/pl.js';
import { lt } from '../../i18n/locales/lt.js';
import { EmailDraftEditor } from '../EmailDraftEditor.js';
import { useEmailDraft } from '../../hooks/useEmailDraft.js';
import type { ILeadItem } from '../../api/client.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const base: ILeadItem = {
  id: 'lead-1',
  businessName: 'Demo Fitness Club',
  domain: 'fitness-club.test',
  originalUrl: 'https://fitness-club.test',
  niche: 'fitness',
  phone: '+48 600 111 222',
  status: 'NEEDS_APPROVAL',
  createdAt: new Date().toISOString(),
};

const Editor: React.FC<{ lead: ILeadItem }> = ({ lead }) => {
  const draft = useEmailDraft(lead);
  return React.createElement(EmailDraftEditor, { lead, draft });
};

describe('inbox preview recipient (REV-301)', () => {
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
  const mount = (extra: Partial<ILeadItem>) =>
    act(async () => {
      root.render(React.createElement(Editor, { lead: { ...base, ...extra } }));
    });
  const toLine = () =>
    [...container.querySelectorAll('span')].find((s) => s.textContent?.startsWith(en.email.to))
      ?.textContent ?? '';

  it('shows the owner name and the stored address', async () => {
    await mount({ ownerName: 'Anna Nowak', contactEmail: 'anna@club.test' });
    expect(toLine()).toContain('To: Anna Nowak <anna@club.test>');
    expect(container.textContent).not.toContain('info@fitness-club.test');
    expect(container.textContent).not.toContain(en.email.guessedRecipient);
  });

  it('falls back to the business name and never shows the phone number', async () => {
    await mount({ contactEmail: 'hello@club.test' });
    expect(toLine()).toContain('To: Demo Fitness Club <hello@club.test>');
    expect(toLine()).not.toContain('600');
  });

  it('flags a guessed address', async () => {
    await mount({ contactEmail: 'info@fitness-club.test', emailGuessed: true });
    expect(toLine()).toContain('To: Demo Fitness Club <info@fitness-club.test>');
    expect(container.textContent).toContain('Guessed address: replaced when the audit finds one');
  });

  it('warns when the lead has no contact email, without constructing one', async () => {
    await mount({});
    expect(container.textContent).toContain(`${en.email.to} ${en.email.noRecipient}`);
    expect(container.textContent).toContain('No contact email. Add one before approval');
    expect(container.textContent).not.toContain('info@fitness-club.test');
    expect(container.textContent).not.toContain('600');
  });

  it('has both texts in all five locales', () => {
    for (const l of [en, ru, be, pl, lt]) {
      expect(l.email.noRecipient.length).toBeGreaterThan(5);
      expect(l.email.guessedRecipient.length).toBeGreaterThan(5);
    }
  });
});
