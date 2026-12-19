import { useEffect, useState } from 'react';
import type { CompletenessField, ISenderView } from '@revamp/shared-types';
import { canApproveOutreach, canRejectLead } from '@revamp/validation';
import { useTranslation } from 'react-i18next';
import { ApiError, type IApproveOptions, type IEmailDraft, type ILeadItem } from '../api/client.js';
import { usePermissions } from './usePermissions.js';
import { useShortcuts } from './useShortcuts.js';
import { useNow } from './useNow.js';
import { useLanguageStore } from '../store/useLanguageStore.js';
import { contactRightState, refusalMessage } from '../utils/contactRight.js';
import { leadMarketingState } from '../utils/emailMarketing.js';
import { REVIEW_STEPS, type ReviewStep } from '../components/leadReview/steps.js';

/**
 * Approve sits where Next was, so it is armed only a moment after the email step opens: a double click
 * or a held Enter on Next never sends the email.
 */
export const APPROVE_ARM_DELAY_MS = 500;

export interface ReviewActionsInput {
  lead: ILeadItem;
  step: ReviewStep;
  /** The draft as the inbox preview shows it, with its variables substituted (REV-72) */
  getDraft: () => IEmailDraft;
  /** The second argument is passed only when the operator confirmed the business is a company (REV-298) */
  onApprove: (draft: IEmailDraft, options?: IApproveOptions) => Promise<void>;
  /** Sends the draft to the operator's address (REV-60) */
  onSendTest: (testEmail: string, draft: IEmailDraft) => Promise<void>;
  onReject: (reason: string) => Promise<void>;
  isActionLoading?: boolean;
  /** Critical business data the MVP lost or changed; approving then needs an extra confirmation (REV-36) */
  criticalDataIssues?: CompletenessField[];
  /**
   * The studio's sender (REV-221). Without a configured one Approve and Send test are disabled; undefined (not loaded
   * yet) blocks nothing, because the API refuses with SENDER_NOT_CONFIGURED anyway
   */
  sender?: ISenderView;
  /** Called when the API says the studio has no sender, so the sender is read again */
  onSenderMissing?: () => void;
  /** Called when the API refuses for the contact right or an opt-out, so the lead (and its chip) is read again (REV-228) */
  onRightRefused?: () => void;
}

/**
 * The flow of the lead review's action bar (REV-77, REV-247): dialogs, alerts, the arming delay of Approve,
 * the checks that disable it and how an action's failure is shown. The bar only renders what this returns.
 */
export function useReviewActions({
  lead,
  step,
  getDraft,
  onApprove,
  onSendTest,
  onReject,
  isActionLoading = false,
  criticalDataIssues = [],
  sender,
  onSenderMissing,
  onRightRefused,
}: ReviewActionsInput) {
  const { t } = useTranslation();
  const { language } = useLanguageStore();
  // The clock moves while the review is open: a right that ends then disables Approve without a reload (REV-228)
  const now = useNow(60_000);
  // A viewer reads the review and changes nothing (REV-207); the API would answer 403 to each of these actions
  const { canWrite, canManageMembers } = usePermissions();
  // Approval and test sends need the studio's sender (REV-221)
  const senderMissing = sender?.configured === false;
  const [testDialogOpen, setTestDialogOpen] = useState(false);
  const [testEmail, setTestEmail] = useState('operator@revamp.io');
  const [rejectDialogOpen, setRejectDialogOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState(() => t('email.defaultRejectReason'));
  const [successAlert, setSuccessAlert] = useState<string | null>(null);
  const [errorAlert, setErrorAlert] = useState<string | null>(null);
  const [dataConfirmOpen, setDataConfirmOpen] = useState(false);
  const [approveArmed, setApproveArmed] = useState(false);
  // REV-298: Lithuania without the owner's consent needs the operator to confirm the business is a company
  const [legalPersonConfirmed, setLegalPersonConfirmed] = useState(false);

  const isEmailStep = step === 'email';
  const stepNumber = REVIEW_STEPS.indexOf(step) + 1;
  // The API refuses approve/reject outside these statuses (REV-59), so neither is offered there
  const canApprove = canApproveOutreach(lead.status);
  const canReject = canRejectLead(lead.status);
  // Approval needs the studio's active contact right (REV-226). A lead without the field is not loaded from the API
  // and blocks nothing; the API refuses with CONTACT_RIGHT_REQUIRED anyway
  const rightState = contactRightState(lead.contactRight, now);
  const rightBlocked =
    canApprove &&
    lead.contactRight !== undefined &&
    (rightState === 'ended' || rightState === 'none');
  const optedOut = lead.contactRight?.endReason === 'opted_out';
  // The country's rule for marketing email (REV-298). Poland without consent blocks Approve; Lithuania without consent
  // blocks it until the operator confirms a company. The API checks the same rule and stays the gate
  const marketing = leadMarketingState(lead, legalPersonConfirmed);
  const marketingBlocked = canApprove && marketing.outcome !== 'ALLOWED';
  const needsLegalPersonConfirmation =
    canApprove && marketing.rule === 'LEGAL_PERSON_ONLY' && !marketing.ownerConsent;

  /** Runs an action and shows its failure instead of reporting a success that did not happen (REV-45) */
  const runAction = async (action: () => Promise<void>): Promise<boolean> => {
    setErrorAlert(null);
    try {
      await action();
      return true;
    } catch (err) {
      setSuccessAlert(null);
      if (err instanceof ApiError && err.code === 'SENDER_NOT_CONFIGURED') {
        // The sender query is stale: read it again, so the warning and the disabled buttons show
        onSenderMissing?.();
        setErrorAlert(t('email.sender.notConfigured'));
        return false;
      }
      const refusal = refusalMessage(t, err, language);
      if (refusal) {
        setErrorAlert(refusal);
        if (
          err instanceof ApiError &&
          (err.code === 'CONTACT_RIGHT_REQUIRED' ||
            err.code === 'BUSINESS_OPTED_OUT' ||
            err.code === 'MARKETING_CONSENT_REQUIRED')
        )
          onRightRefused?.();
        return false;
      }
      setErrorAlert(
        t('email.actionFailed', { error: err instanceof Error ? err.message : String(err) }),
      );
      return false;
    }
  };

  // A confirmation belongs to one lead
  useEffect(() => setLegalPersonConfirmed(false), [lead.id]);

  useEffect(() => {
    setApproveArmed(false);
    if (!isEmailStep) return;
    const timer = setTimeout(() => setApproveArmed(true), APPROVE_ARM_DELAY_MS);
    return () => clearTimeout(timer);
  }, [isEmailStep]);

  const approve = async () => {
    const draft = getDraft();
    const approved = await runAction(() =>
      needsLegalPersonConfirmation
        ? onApprove(draft, { recipientIsLegalPerson: true })
        : onApprove(draft),
    );
    if (approved) setSuccessAlert(t('email.approvedSimulated'));
  };

  // Missing or changed critical business data needs an explicit extra confirmation (REV-36)
  const approveSubmit = async () => {
    if (
      !canWrite ||
      !isEmailStep ||
      !approveArmed ||
      !canApprove ||
      senderMissing ||
      rightBlocked ||
      marketingBlocked ||
      isActionLoading
    )
      return;
    if (criticalDataIssues.length > 0) {
      setDataConfirmOpen(true);
      return;
    }
    await approve();
  };

  const confirmDataApprove = async () => {
    setDataConfirmOpen(false);
    await approve();
  };

  const sendTestSubmit = async () => {
    const draft = getDraft();
    // Close first: the outcome shows as an alert, and the opener stays disabled while the send runs
    setTestDialogOpen(false);
    const sent = await runAction(() => onSendTest(testEmail, draft));
    if (sent) setSuccessAlert(t('email.testSimulated', { email: testEmail }));
  };

  const rejectSubmit = async () => {
    await runAction(() => onReject(rejectReason));
    setRejectDialogOpen(false);
  };

  // ⌘ + Enter / Ctrl + Enter approves, on the email step only, through the button's own checks (REV-47)
  useShortcuts({ approve: isEmailStep ? () => void approveSubmit() : undefined });

  return {
    isEmailStep,
    stepNumber,
    canWrite,
    canManageMembers,
    canApprove,
    canReject,
    rightState,
    rightBlocked,
    optedOut,
    marketing,
    marketingBlocked,
    needsLegalPersonConfirmation,
    legalPersonConfirmed,
    setLegalPersonConfirmed,
    senderMissing,
    approveArmed,
    successAlert,
    errorAlert,
    clearSuccess: () => setSuccessAlert(null),
    clearError: () => setErrorAlert(null),
    testDialog: {
      open: testDialogOpen,
      email: testEmail,
      setEmail: setTestEmail,
      show: () => setTestDialogOpen(true),
      close: () => setTestDialogOpen(false),
      submit: sendTestSubmit,
    },
    rejectDialog: {
      open: rejectDialogOpen,
      reason: rejectReason,
      setReason: setRejectReason,
      show: () => setRejectDialogOpen(true),
      close: () => setRejectDialogOpen(false),
      submit: rejectSubmit,
    },
    dataConfirm: {
      open: dataConfirmOpen,
      close: () => setDataConfirmOpen(false),
      confirm: confirmDataApprove,
    },
    approveSubmit,
  };
}

export type ReviewActions = ReturnType<typeof useReviewActions>;
