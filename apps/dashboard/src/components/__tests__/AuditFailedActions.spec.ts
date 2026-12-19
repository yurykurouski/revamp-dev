/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import React, { act } from 'react';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { ru } from '../../i18n/locales/ru.js';
import { apiClient } from '../../api/client.js';
import { useLanguageStore } from '../../store/useLanguageStore.js';
import { auditFailureRejectReason } from '../../utils/auditFailure.js';
import { AuditFailedActions } from '../AuditFailedActions.js';
import { flush, makeLead, useMountHarness, waitUntil } from './renderHelpers.js';

const lead = makeLead('lead-1', { status: 'AUDIT_FAILED', auditError: 'Site refused the crawler' });
const actions = (extra: Partial<React.ComponentProps<typeof AuditFailedActions>> = {}) =>
  React.createElement(AuditFailedActions, { lead, ...extra });

describe('AuditFailedActions (REV-69)', () => {
  const h = useMountHarness();
  const retryButton = () => h.buttonByText(en.auditFailure.retry);
  const rejectButton = () => h.buttonByName(en.auditFailure.reject);

  afterEach(() => {
    act(() => useLanguageStore.getState().setLanguage('en'));
  });

  describe('retry', () => {
    it('re-queues the audit of the lead once', async () => {
      const retry = vi
        .spyOn(apiClient, 'retryAudit')
        .mockResolvedValue({ success: true, status: 'QUEUED' });
      await h.mount(actions());
      await h.click(retryButton());
      expect(retry).toHaveBeenCalledTimes(1);
      expect(retry).toHaveBeenCalledWith('lead-1');
    });

    it('disables Retry and Reject while the request is pending', async () => {
      let finish!: (value: { success: boolean; status: 'QUEUED' }) => void;
      vi.spyOn(apiClient, 'retryAudit').mockReturnValue(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      await h.mount(actions());
      expect(retryButton()!.disabled).toBe(false);
      await h.click(retryButton());
      expect(retryButton()!.disabled).toBe(true);
      expect(rejectButton()!.disabled).toBe(true);

      await act(async () => finish({ success: true, status: 'QUEUED' }));
      await flush();
      expect(retryButton()!.disabled).toBe(false);
      expect(rejectButton()!.disabled).toBe(false);
    });

    it('shows the error message in a snackbar when the retry fails', async () => {
      vi.spyOn(apiClient, 'retryAudit').mockRejectedValue(new Error('Queue is full'));
      await h.mount(actions());
      await h.click(retryButton());
      expect(h.alertText()).toBe(en.auditFailure.failed.replace('{{message}}', 'Queue is full'));
      expect(retryButton()!.disabled).toBe(false);
    });
  });

  describe('reject', () => {
    it('asks for a confirmation naming the business before rejecting', async () => {
      const reject = vi.spyOn(apiClient, 'rejectLead');
      await h.mount(actions());
      expect(h.dialog()).toBeNull();
      await h.click(rejectButton());
      expect(h.dialog()?.textContent).toContain(en.auditFailure.rejectTitle);
      expect(h.dialog()?.textContent).toContain(
        en.auditFailure.rejectBody.replace('{{name}}', lead.businessName),
      );
      expect(reject).not.toHaveBeenCalled();
    });

    it('Cancel closes the dialog without a call', async () => {
      const reject = vi.spyOn(apiClient, 'rejectLead');
      await h.mount(actions());
      await h.click(rejectButton());
      await h.click(h.buttonByText(en.auditFailure.cancel));
      await waitUntil(() => h.dialog() === null, 'dialog closed');
      expect(reject).not.toHaveBeenCalled();
    });

    it('Confirm rejects the lead with the audit error as the reason', async () => {
      const reject = vi
        .spyOn(apiClient, 'rejectLead')
        .mockResolvedValue({ success: true, leadId: 'lead-1', status: 'REJECTED' });
      await h.mount(actions());
      await h.click(rejectButton());
      await h.click(h.buttonByText(en.auditFailure.confirmReject));
      expect(reject).toHaveBeenCalledTimes(1);
      expect(reject).toHaveBeenCalledWith('lead-1', auditFailureRejectReason(lead.auditError));
      expect(reject.mock.calls[0]![1]).toBe('Audit failed: Site refused the crawler');
      await waitUntil(() => h.dialog() === null, 'dialog closed');
    });

    it('names an unknown error when the lead has no audit error', async () => {
      const reject = vi
        .spyOn(apiClient, 'rejectLead')
        .mockResolvedValue({ success: true, leadId: 'lead-1', status: 'REJECTED' });
      await h.mount(actions({ lead: { ...lead, auditError: undefined } }));
      await h.click(rejectButton());
      await h.click(h.buttonByText(en.auditFailure.confirmReject));
      expect(reject).toHaveBeenCalledWith('lead-1', 'Audit failed: unknown error');
    });

    it('shows the error message in a snackbar when the rejection fails', async () => {
      vi.spyOn(apiClient, 'rejectLead').mockRejectedValue(new Error('Lead already sent'));
      await h.mount(actions());
      await h.click(rejectButton());
      await h.click(h.buttonByText(en.auditFailure.confirmReject));
      expect(h.alertText()).toBe(
        en.auditFailure.failed.replace('{{message}}', 'Lead already sent'),
      );
    });
  });

  describe('compact (the All leads table, REV-290)', () => {
    it('keeps the label when the short one is the same, and sets no aria-label', async () => {
      await h.mount(actions({ compact: true }));
      expect(retryButton()).toBeDefined();
      expect(retryButton()!.getAttribute('aria-label')).toBeNull();
    });

    it('shows the short label and names the button with the full one when they differ', async () => {
      act(() => useLanguageStore.getState().setLanguage('ru'));
      const retry = vi
        .spyOn(apiClient, 'retryAudit')
        .mockResolvedValue({ success: true, status: 'QUEUED' });
      await h.mount(actions({ compact: true }));
      const button = h.buttonByText(ru.grid.short.retryAudit);
      expect(button).toBeDefined();
      expect(button!.getAttribute('aria-label')).toBe(ru.auditFailure.retry);
      await h.click(button);
      expect(retry).toHaveBeenCalledWith('lead-1');
    });
  });
});
