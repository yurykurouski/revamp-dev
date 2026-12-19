/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React, { act } from 'react';
import { LLM_PROVIDER_CATALOG, type ILlmProvidersResponse } from '@revamp/shared-types';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { apiClient } from '../../api/client.js';
import { useLlmChoiceStore } from '../../store/useLlmChoiceStore.js';
import { GenerateMvpButton } from '../GenerateMvpButton.js';
import { RegenerateMvpButton } from '../RegenerateMvpButton.js';
import { flush, makeLead, useMountHarness, waitUntil } from './renderHelpers.js';

const providers: ILlmProvidersResponse = {
  workersOnline: true,
  providers: LLM_PROVIDER_CATALOG.map((p) => ({ ...p, available: p.id === 'anthropic' })),
};

const audited = makeLead('lead-1', { status: 'AUDITED', auditId: 'audit-1' });
const reviewed = makeLead('lead-1', { status: 'NEEDS_APPROVAL', auditId: 'audit-1' });

const generated = { success: true, status: 'GENERATING' } as const;

describe('MVP generation buttons (REV-69)', () => {
  const h = useMountHarness();

  beforeEach(() => {
    act(() => useLlmChoiceStore.getState().resetToDefault());
    vi.spyOn(apiClient, 'getLlmProviders').mockResolvedValue(providers);
  });

  describe('Generate MVP', () => {
    const button = () => h.buttonByText(en.kanban.generateMvp);
    const generate = () => h.buttonByText(en.generate.confirm);
    const element = (lead = audited) => React.createElement(GenerateMvpButton, { lead });

    it('opens the dialog naming the business and does not call the API yet', async () => {
      const spy = vi.spyOn(apiClient, 'generateMvp');
      await h.mount(element());
      expect(h.dialog()).toBeNull();
      await h.click(button());
      expect(h.dialog()?.textContent).toContain(en.generate.confirmTitle);
      expect(h.dialog()?.textContent).toContain(
        en.generate.confirmBody.replace('{{name}}', audited.businessName),
      );
      expect(spy).not.toHaveBeenCalled();
    });

    it('Cancel closes the dialog without a call', async () => {
      const spy = vi.spyOn(apiClient, 'generateMvp');
      await h.mount(element());
      await h.click(button());
      await h.click(h.buttonByText(en.regenerate.cancel));
      await waitUntil(() => h.dialog() === null, 'dialog closed');
      expect(spy).not.toHaveBeenCalled();
    });

    it('Confirm generates from the lead audit without forcing a regeneration', async () => {
      const spy = vi.spyOn(apiClient, 'generateMvp').mockResolvedValue(generated);
      await h.mount(element());
      await h.click(button());
      await h.click(generate());
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith(
        'audit-1',
        expect.objectContaining({ leadId: 'lead-1', forceRegenerate: false }),
      );
      await waitUntil(() => h.dialog() === null, 'dialog closed');
    });

    it('sends no provider while the server default is chosen', async () => {
      const spy = vi.spyOn(apiClient, 'generateMvp').mockResolvedValue(generated);
      await h.mount(element());
      await h.click(button());
      await h.click(generate());
      expect(spy.mock.calls[0]![1]).not.toHaveProperty('provider');
    });

    it('sends the remembered provider and model when the workers can run it', async () => {
      act(() => useLlmChoiceStore.getState().setProvider('anthropic'));
      const spy = vi.spyOn(apiClient, 'generateMvp').mockResolvedValue(generated);
      await h.mount(element());
      await h.click(button());
      await h.click(generate());
      expect(spy.mock.calls[0]![1]).toMatchObject({
        provider: 'anthropic',
        model: useLlmChoiceStore.getState().model,
      });
    });

    it('falls back to the lead id when the lead has no audit id', async () => {
      const spy = vi.spyOn(apiClient, 'generateMvp').mockResolvedValue(generated);
      await h.mount(element({ ...audited, auditId: undefined }));
      await h.click(button());
      await h.click(generate());
      expect(spy).toHaveBeenCalledWith('lead-1', expect.objectContaining({ leadId: 'lead-1' }));
    });

    it('shows the failure in a snackbar', async () => {
      vi.spyOn(apiClient, 'generateMvp').mockRejectedValue(new Error('Audit not found'));
      await h.mount(element());
      await h.click(button());
      await h.click(generate());
      await flush();
      expect(h.alertText()).toBe(en.generate.failed.replace('{{message}}', 'Audit not found'));
    });

    it('disables the button while the request is pending', async () => {
      let finish!: (value: typeof generated) => void;
      vi.spyOn(apiClient, 'generateMvp').mockReturnValue(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      await h.mount(element());
      await h.click(button());
      await h.click(generate());
      expect(button()!.disabled).toBe(true);
      await act(async () => finish(generated));
      await flush();
      expect(button()!.disabled).toBe(false);
    });

    it('keeps its clicks from reaching a parent that opens the lead (the Kanban card)', async () => {
      const onParentClick = vi.fn();
      vi.spyOn(apiClient, 'generateMvp').mockResolvedValue(generated);
      await h.mount(React.createElement('div', { onClick: onParentClick }, element()));
      await h.click(button());
      await h.click(generate());
      expect(onParentClick).not.toHaveBeenCalled();
    });
  });

  describe('Regenerate MVP', () => {
    const element = (variant?: 'icon' | 'button', lead = reviewed) =>
      React.createElement(RegenerateMvpButton, { lead, variant });
    const iconButton = () => h.buttonByName(en.regenerate.action);
    const textButton = () => h.buttonByText(en.regenerate.action);
    const confirm = () => h.buttonByText(en.regenerate.confirm);

    it('is hidden while the status does not allow a regeneration', async () => {
      await h.mount(element('icon', makeLead('lead-1', { status: 'QUEUED' })));
      expect(iconButton()).toBeUndefined();
      expect(h.container.textContent).toBe('');
    });

    it('is also hidden before the first MVP exists, where Generate is offered instead', async () => {
      await h.mount(element('button', audited));
      expect(textButton()).toBeUndefined();
    });

    it('shows an icon button named Regenerate MVP by default', async () => {
      await h.mount(element());
      expect(iconButton()).toBeDefined();
      expect(h.container.querySelector('button')!.textContent).toBe('');
    });

    it('shows a text button with the same name for the button variant', async () => {
      await h.mount(element('button'));
      expect(textButton()).toBeDefined();
    });

    it.each(['icon', 'button'] as const)(
      'the %s variant asks first and Confirm regenerates with forceRegenerate',
      async (variant) => {
        const spy = vi.spyOn(apiClient, 'generateMvp').mockResolvedValue(generated);
        await h.mount(element(variant));
        await h.click(variant === 'icon' ? iconButton() : textButton());
        expect(h.dialog()?.textContent).toContain(en.regenerate.confirmTitle);
        expect(h.dialog()?.textContent).toContain(
          en.regenerate.confirmBody.replace('{{name}}', reviewed.businessName),
        );
        expect(spy).not.toHaveBeenCalled();
        await h.click(confirm());
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy).toHaveBeenCalledWith(
          'audit-1',
          expect.objectContaining({ leadId: 'lead-1', forceRegenerate: true }),
        );
      },
    );

    it('Cancel closes the dialog without a call', async () => {
      const spy = vi.spyOn(apiClient, 'generateMvp');
      await h.mount(element());
      await h.click(iconButton());
      await h.click(h.buttonByText(en.regenerate.cancel));
      await waitUntil(() => h.dialog() === null, 'dialog closed');
      expect(spy).not.toHaveBeenCalled();
    });

    it('falls back to the lead id when the lead has no audit id', async () => {
      const spy = vi.spyOn(apiClient, 'generateMvp').mockResolvedValue(generated);
      await h.mount(element('icon', { ...reviewed, auditId: undefined }));
      await h.click(iconButton());
      await h.click(confirm());
      expect(spy).toHaveBeenCalledWith(
        'lead-1',
        expect.objectContaining({ forceRegenerate: true }),
      );
    });

    it('shows the failure in a snackbar', async () => {
      vi.spyOn(apiClient, 'generateMvp').mockRejectedValue(new Error('Outreach already scheduled'));
      await h.mount(element());
      await h.click(iconButton());
      await h.click(confirm());
      await flush();
      expect(h.alertText()).toBe(
        en.regenerate.failed.replace('{{message}}', 'Outreach already scheduled'),
      );
    });

    it('keeps its clicks from reaching a parent that opens the lead (the Kanban card)', async () => {
      const onParentClick = vi.fn();
      vi.spyOn(apiClient, 'generateMvp').mockResolvedValue(generated);
      await h.mount(React.createElement('div', { onClick: onParentClick }, element()));
      await h.click(iconButton());
      await h.click(confirm());
      expect(onParentClick).not.toHaveBeenCalled();
    });
  });
});
