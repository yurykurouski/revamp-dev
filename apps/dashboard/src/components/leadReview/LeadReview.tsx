import React, { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Box, Button, Chip, IconButton, Tab, Tabs, Tooltip, Typography } from '@mui/material';
import MarkEmailReadIcon from '@mui/icons-material/MarkEmailRead';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import CheckIcon from '@mui/icons-material/Check';
import { useTranslation } from 'react-i18next';
import type { IApproveOptions, IEmailDraft, ILeadItem } from '../../api/client.js';
import {
  LEADS_QUERY_KEY,
  useApproveOutreachMutation,
  useAuditQuery,
  useMvpQuery,
  useRejectLeadMutation,
  useSendTestEmailMutation,
} from '../../hooks/useLeads.js';
import { draftSignerName, useEmailDraft } from '../../hooks/useEmailDraft.js';
import { SENDER_QUERY_KEY, useSenderQuery } from '../../hooks/useSender.js';
import { useAuthStore } from '../../store/useAuthStore.js';
import { criticalIssueFields } from '../../utils/completeness.js';
import { isDashboardNiche } from '../../i18n/niches.js';
import { useDraftAutosave } from '../../hooks/useDraftAutosave.js';
import { EmailDraftEditor } from '../EmailDraftEditor.js';
import { ContactRightChip } from '../ContactRightChip.js';
import { OwnerConsentChip } from '../OwnerConsentChip.js';
import { hasStandardsOffer } from '../../utils/offer.js';
import { AuditStep, NOT_MEASURED } from './AuditStep.js';
import { PrototypeStep } from './PrototypeStep.js';
import { OutboxDialog } from './OutboxDialog.js';
import { ReviewActionBar } from './ReviewActionBar.js';
import { nextStep, previousStep, REVIEW_STEPS, ReviewStep } from './steps.js';

interface LeadReviewProps {
  lead: ILeadItem;
  /** Leaves the review; also called after the lead is rejected */
  onClose?: () => void;
  /** Called once outreach is approved or the lead rejected, e.g. so the review queue can confirm it (REV-79) */
  onDecision?: (decision: ReviewDecision) => void;
  /** The lead name's heading level; `h2` when the review sits under a page heading (REV-79) */
  headingComponent?: 'h1' | 'h2';
  /** Controls shown at the end of the header, e.g. the review queue's open-full-screen button (REV-89) */
  headerActions?: React.ReactNode;
}

export type ReviewDecision = 'approved' | 'rejected';

/** Statuses whose email has been (simulated as) sent, so the outbox has it (REV-221) */
const OUTBOX_STATUSES: ILeadItem['status'][] = [
  'SENT',
  'OPENED',
  'CLICKED',
  'ENGAGED',
  'UNSUBSCRIBED',
];

const tabId = (step: ReviewStep) => `lead-review-tab-${step}`;
const panelId = (step: ReviewStep) => `lead-review-panel-${step}`;

/**
 * One lead's review as three steps, one on screen at a time (REV-77): 1 Audit, 2 Prototype, 3 Email.
 * All steps stay mounted, so the prototype keeps its state and the email its unsaved edits while the
 * operator moves between them; approving outreach is offered on the email step only (HITL).
 * Key it by the lead id so another lead starts on the first step with a fresh draft.
 */
export const LeadReview: React.FC<LeadReviewProps> = ({
  lead,
  onClose,
  onDecision,
  headingComponent = 'h1',
  headerActions,
}) => {
  const { t } = useTranslation();
  const [step, setStep] = useState<ReviewStep>('audit');

  const {
    data: audit,
    isLoading: isAuditLoading,
    error: auditError,
  } = useAuditQuery(lead.auditId || lead.id);
  const {
    data: mvp,
    error: mvpError,
    refetch: refetchMvp,
    isFetching: isMvpFetching,
  } = useMvpQuery(lead.id);
  // A generation that publishes the lead's MVP is fetched at once, also the first one, which the query had
  // answered with none (REV-132)
  const queryClient = useQueryClient();
  const generated = useRef({ id: lead.id, at: lead.mvpGeneratedAt });
  useEffect(() => {
    const previous = generated.current;
    generated.current = { id: lead.id, at: lead.mvpGeneratedAt };
    if (previous.id === lead.id && previous.at !== lead.mvpGeneratedAt) {
      void queryClient.invalidateQueries({ queryKey: ['mvp', lead.id] });
    }
  }, [lead.id, lead.mvpGeneratedAt, queryClient]);
  const { data: sender } = useSenderQuery();
  const organizationName = useAuthStore((s) => s.session?.organization.name);
  const draft = useEmailDraft(lead, audit, draftSignerName(sender, organizationName));
  const draftSaveStatus = useDraftAutosave(lead, draft);
  const [outboxOpen, setOutboxOpen] = useState(false);

  const approveMutation = useApproveOutreachMutation();
  const sendTestMutation = useSendTestEmailMutation();
  const rejectMutation = useRejectLeadMutation();

  const handleApprove = async (emailData: IEmailDraft, options?: IApproveOptions) => {
    await approveMutation.mutateAsync({ leadId: lead.id, emailData, options });
    onDecision?.('approved');
  };

  const handleSendTest = async (testEmail: string, emailDraft: IEmailDraft) => {
    await sendTestMutation.mutateAsync({ leadId: lead.id, testEmail, draft: emailDraft });
  };

  const handleReject = async (reason: string) => {
    await rejectMutation.mutateAsync({ leadId: lead.id, reason });
    onDecision?.('rejected');
    onClose?.();
  };

  const goTo = (target: ReviewStep | null) => {
    if (target) setStep(target);
  };

  const stepIndex = REVIEW_STEPS.indexOf(step);
  // A complex site's second step holds the SEO and web-standards offer, not a prototype (REV-124)
  const stepLabel = (s: ReviewStep) =>
    s === 'prototype' && hasStandardsOffer(lead) ? t('offer.stepLabel') : t(`review.steps.${s}`);
  const flagCount = mvp?.grounding?.length ?? 0;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, height: '100%', minHeight: 0 }}>
      {/* Lead header */}
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 2,
          flexWrap: 'wrap',
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, minWidth: 0 }}>
          {onClose && (
            <Tooltip title={t('review.close')}>
              <IconButton onClick={onClose} aria-label={t('review.close')} size="small">
                <ArrowBackIcon />
              </IconButton>
            </Tooltip>
          )}
          <Box sx={{ minWidth: 0 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
              <Typography variant="h5" component={headingComponent} sx={{ fontWeight: 700 }}>
                {lead.businessName}
              </Typography>
              {lead.niche && (
                <Chip
                  label={isDashboardNiche(lead.niche) ? t(`niches.${lead.niche}`) : lead.niche}
                  size="small"
                  variant="outlined"
                  sx={{ fontWeight: 600 }}
                />
              )}
              {lead.city && (
                <Typography
                  variant="body2"
                  sx={{
                    color: 'text.secondary',
                  }}
                >
                  {lead.city}
                </Typography>
              )}
            </Box>
            <Typography
              variant="caption"
              sx={{
                color: 'text.secondary',
              }}
            >
              {t('inspector.original', { url: lead.originalUrl || lead.domain })}
            </Typography>
          </Box>
        </Box>
        {/* Wraps and may shrink: a nowrap chip row made the whole review wider than a phone (REV-214) */}
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', minWidth: 0 }}>
          <ContactRightChip right={lead.contactRight} />
          <OwnerConsentChip lead={lead} />
          {/* The original site's audit score; no MVP score is measured, so none is shown */}
          <Chip
            label={t('inspector.originalScore', { score: lead.totalScore ?? NOT_MEASURED })}
            size="small"
            color="error"
          />
          {headerActions}
        </Box>
      </Box>

      {/* Steps */}
      <Tabs
        value={step}
        onChange={(_e, value: ReviewStep) => setStep(value)}
        aria-label={t('review.stepsLabel')}
        // Three steps with their numbers do not fit a phone's card: they scroll instead of being clipped (REV-214)
        variant="scrollable"
        scrollButtons={false}
        sx={{ borderBottom: '1px solid', borderColor: 'divider', minHeight: 40 }}
      >
        {REVIEW_STEPS.map((s, idx) => (
          <Tab
            key={s}
            value={s}
            id={tabId(s)}
            aria-controls={panelId(s)}
            iconPosition="start"
            icon={
              idx < stepIndex ? (
                <CheckIcon sx={{ fontSize: 16, color: 'success.main' }} />
              ) : (
                <Box component="span" aria-hidden sx={{ fontVariantNumeric: 'tabular-nums' }}>
                  {idx + 1}
                </Box>
              )
            }
            label={
              s === 'prototype' && flagCount > 0 ? (
                <Box
                  component="span"
                  sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75 }}
                >
                  {stepLabel(s)}
                  {/* Facts the operator should check before approving (REV-140) */}
                  <Chip
                    label={t('mvpPage.flags.chip', { count: flagCount })}
                    size="small"
                    color="warning"
                    sx={{ height: 20, fontSize: '0.68rem', fontWeight: 700 }}
                  />
                </Box>
              ) : (
                stepLabel(s)
              )
            }
            sx={{
              minHeight: 40,
              textTransform: 'none',
              fontWeight: 700,
              gap: 0.5,
              // The three steps share a phone's card (REV-214)
              minWidth: { xs: 0, sm: 90 },
              px: { xs: 0.75, sm: '14px' },
            }}
          />
        ))}
      </Tabs>

      {/* The current step; the others stay mounted but hidden */}
      <Box sx={{ flexGrow: 1, minHeight: 0, overflowY: 'auto' }}>
        {REVIEW_STEPS.map((s) => (
          <Box
            key={s}
            role="tabpanel"
            id={panelId(s)}
            aria-labelledby={tabId(s)}
            hidden={step !== s}
            sx={{ height: s === 'email' ? undefined : { lg: '100%' } }}
          >
            {s === 'audit' && (
              <AuditStep audit={audit} mvp={mvp} isLoading={isAuditLoading} error={auditError} />
            )}
            {s === 'prototype' && (
              <PrototypeStep
                lead={lead}
                audit={audit}
                mvp={mvp}
                mvpError={mvpError}
                onRetryMvp={() => void refetchMvp()}
                isMvpRetrying={isMvpFetching}
              />
            )}
            {s === 'email' && (
              <>
                {OUTBOX_STATUSES.includes(lead.status) && (
                  <Box sx={{ mb: 1.5 }}>
                    <Button
                      variant="outlined"
                      color="inherit"
                      size="small"
                      startIcon={<MarkEmailReadIcon />}
                      onClick={() => setOutboxOpen(true)}
                      data-testid="open-outbox"
                    >
                      {t('email.outbox.open')}
                    </Button>
                    <OutboxDialog
                      leadId={lead.id}
                      open={outboxOpen}
                      onClose={() => setOutboxOpen(false)}
                    />
                  </Box>
                )}
                <EmailDraftEditor
                  lead={lead}
                  draft={draft}
                  mvp={mvp}
                  sender={sender}
                  saveStatus={draftSaveStatus}
                />
              </>
            )}
          </Box>
        ))}
      </Box>

      <ReviewActionBar
        lead={lead}
        step={step}
        onBack={() => goTo(previousStep(step))}
        onNext={() => goTo(nextStep(step))}
        getDraft={draft.rendered}
        onApprove={handleApprove}
        onSendTest={handleSendTest}
        onReject={handleReject}
        isActionLoading={
          approveMutation.isPending || sendTestMutation.isPending || rejectMutation.isPending
        }
        criticalDataIssues={criticalIssueFields(mvp?.completenessReport, lead.completeness)}
        sender={sender}
        onSenderMissing={() => void queryClient.invalidateQueries({ queryKey: SENDER_QUERY_KEY })}
        onRightRefused={() => void queryClient.invalidateQueries({ queryKey: LEADS_QUERY_KEY })}
      />
    </Box>
  );
};
