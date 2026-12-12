/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import type { OrganizationRole } from '@revamp/shared-types';
import '../../i18n/index.js';
import { en } from '../../i18n/locales/en.js';
import { ApiError, type IEmailDraft, type ILeadItem } from '../../api/client.js';
import { useAuthStore } from '../../store/useAuthStore.js';
import {
  APPROVE_ARM_DELAY_MS,
  useReviewActions,
  type ReviewActionsInput,
} from '../useReviewActions.js';
import { renderHook } from './renderHook.js';

const lead: ILeadItem = {
  id: 'lead-1',
  businessName: 'Dr. Smile',
  domain: 'drsmile.pl',
  originalUrl: 'https://drsmile.pl',
  niche: 'dental',
  city: 'Warsaw',
  status: 'NEEDS_APPROVAL',
  createdAt: new Date().toISOString(),
};
const draft: IEmailDraft = { subject: 'Hi', preheader: 'Hello', body: 'Body' };

describe('useReviewActions (REV-247)', () => {
  let hook: ReturnType<typeof mount> | undefined;
  let onApprove: ReturnType<typeof vi.fn>;
  let onSenderMissing: ReturnType<typeof vi.fn>;
  let onRightRefused: ReturnType<typeof vi.fn>;

  const setRole = (role: OrganizationRole) =>
    useAuthStore.setState({
      session: {
        token: 't',
        user: { id: 'u', email: 'a@studio.test' },
        organization: { id: 'o', name: 'S' },
        role,
      },
    });

  const input = (extra: Partial<ReviewActionsInput> = {}): ReviewActionsInput => ({
    lead,
    step: 'email',
    getDraft: () => draft,
    onApprove: onApprove as never,
    onSendTest: async () => {},
    onReject: async () => {},
    onSenderMissing: onSenderMissing as never,
    onRightRefused: onRightRefused as never,
    ...extra,
  });
  const mount = (extra: Partial<ReviewActionsInput> = {}) =>
    renderHook(useReviewActions, input(extra));
  const arm = () => act(() => vi.advanceTimersByTime(APPROVE_ARM_DELAY_MS + 1));

  beforeEach(() => {
    vi.useFakeTimers();
    onApprove = vi.fn().mockResolvedValue(undefined);
    onSenderMissing = vi.fn();
    onRightRefused = vi.fn();
    act(() => setRole('owner'));
  });

  afterEach(() => {
    hook?.unmount();
    hook = undefined;
    vi.useRealTimers();
  });

  it('ignores Approve before it is armed and approves after the delay', async () => {
    hook = mount();
    await act(async () => hook!.result.current.approveSubmit());
    expect(onApprove).not.toHaveBeenCalled();
    expect(hook.result.current.approveArmed).toBe(false);

    arm();
    expect(hook.result.current.approveArmed).toBe(true);
    await act(async () => hook!.result.current.approveSubmit());
    expect(onApprove).toHaveBeenCalledWith(draft);
    expect(hook.result.current.successAlert).toBe(en.email.approvedSimulated);
  });

  it('disarms Approve again when the review leaves the email step', () => {
    hook = mount();
    arm();
    hook.rerender(input({ step: 'prototype' }));
    expect(hook.result.current.approveArmed).toBe(false);
    expect(hook.result.current.isEmailStep).toBe(false);
  });

  it('opens the confirmation instead of approving when critical data is missing', async () => {
    hook = mount({ criticalDataIssues: ['phone'] });
    arm();
    await act(async () => hook!.result.current.approveSubmit());
    expect(onApprove).not.toHaveBeenCalled();
    expect(hook.result.current.dataConfirm.open).toBe(true);

    await act(async () => hook!.result.current.dataConfirm.confirm());
    expect(hook.result.current.dataConfirm.open).toBe(false);
    expect(onApprove).toHaveBeenCalledTimes(1);
  });

  it('reads the sender again and says so when the API reports SENDER_NOT_CONFIGURED', async () => {
    onApprove.mockRejectedValue(new ApiError('no sender', 409, 'SENDER_NOT_CONFIGURED'));
    hook = mount();
    arm();
    await act(async () => hook!.result.current.approveSubmit());
    expect(onSenderMissing).toHaveBeenCalledTimes(1);
    expect(hook.result.current.errorAlert).toBe(en.email.sender.notConfigured);
    expect(hook.result.current.successAlert).toBeNull();
  });

  it('reads the lead again when the contact right is refused', async () => {
    onApprove.mockRejectedValue(new ApiError('no right', 409, 'CONTACT_RIGHT_REQUIRED'));
    hook = mount();
    arm();
    await act(async () => hook!.result.current.approveSubmit());
    expect(onRightRefused).toHaveBeenCalledTimes(1);
    expect(hook.result.current.errorAlert).toBeTruthy();
  });

  it('shows email.actionFailed for any other error', async () => {
    onApprove.mockRejectedValue(new Error('boom'));
    hook = mount();
    arm();
    await act(async () => hook!.result.current.approveSubmit());
    expect(hook.result.current.errorAlert).toBe(en.email.actionFailed.replace('{{error}}', 'boom'));
    expect(onSenderMissing).not.toHaveBeenCalled();
    expect(onRightRefused).not.toHaveBeenCalled();
  });

  it('never approves for a viewer', async () => {
    act(() => setRole('viewer'));
    hook = mount();
    arm();
    expect(hook.result.current.canWrite).toBe(false);
    await act(async () => hook!.result.current.approveSubmit());
    expect(onApprove).not.toHaveBeenCalled();
  });

  it('closes the test dialog first and reports the simulated send', async () => {
    const onSendTest = vi.fn().mockResolvedValue(undefined);
    hook = mount({ onSendTest });
    act(() => hook!.result.current.testDialog.show());
    expect(hook.result.current.testDialog.open).toBe(true);
    await act(async () => hook!.result.current.testDialog.submit());
    expect(hook.result.current.testDialog.open).toBe(false);
    expect(onSendTest).toHaveBeenCalledWith('operator@revamp.io', draft);
    expect(hook.result.current.successAlert).toContain('operator@revamp.io');
  });

  it('rejects with the typed reason and closes the dialog even when it fails', async () => {
    const onReject = vi.fn().mockRejectedValue(new Error('nope'));
    hook = mount({ onReject });
    act(() => hook!.result.current.rejectDialog.show());
    act(() => hook!.result.current.rejectDialog.setReason('Not a fit'));
    await act(async () => hook!.result.current.rejectDialog.submit());
    expect(onReject).toHaveBeenCalledWith('Not a fit');
    expect(hook.result.current.rejectDialog.open).toBe(false);
    expect(hook.result.current.errorAlert).toContain('nope');
  });
});
