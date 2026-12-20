import React from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  FormControlLabel,
  Tooltip,
  Typography,
} from '@mui/material';
import SendIcon from '@mui/icons-material/Send';
import DoDisturbIcon from '@mui/icons-material/DoDisturb';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import MarkEmailReadIcon from '@mui/icons-material/MarkEmailRead';
import KeyboardIcon from '@mui/icons-material/Keyboard';
import { Link as RouterLink, useInRouterContext } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ROUTES } from '../../routes/paths.js';
import { type ReviewActionsInput, useReviewActions } from '../../hooks/useReviewActions.js';
import { ariaKeyShortcuts, getShortcut } from '../../utils/shortcuts.js';
import { ShortcutTitle } from '../KeyCaps.js';
import { useLanguageStore } from '../../store/useLanguageStore.js';
import { formatDate } from '../../i18n/languages.js';
import { DATE_FORMAT } from '../../utils/contactRight.js';
import { hasStandardsOffer } from '../../utils/offer.js';
import { REVIEW_STEPS } from './steps.js';
import { ReviewActionDialogs } from './ReviewActionDialogs.js';

export { APPROVE_ARM_DELAY_MS } from '../../hooks/useReviewActions.js';

interface ReviewActionBarProps extends ReviewActionsInput {
  onBack: () => void;
  onNext: () => void;
}

/** A link to Settings; a plain anchor when the bar is shown outside the router */
const SettingsLink: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const inRouter = useInRouterContext();
  return inRouter ? (
    <Button
      component={RouterLink}
      to={ROUTES.settings}
      size="small"
      color="inherit"
      sx={{ fontWeight: 600 }}
    >
      {children}
    </Button>
  ) : (
    <Button href={ROUTES.settings} size="small" color="inherit" sx={{ fontWeight: 600 }}>
      {children}
    </Button>
  );
};

/**
 * The lead review's bottom bar (REV-77): one primary action per step (Next, Next, Approve & send), Reject on
 * every step, and the human-in-the-loop notice next to the approve button. Approve exists only on the email
 * step, so nothing is sent without the operator having seen the email.
 */
export const ReviewActionBar: React.FC<ReviewActionBarProps> = ({
  lead,
  step,
  onBack,
  onNext,
  isActionLoading = false,
  criticalDataIssues = [],
  ...actionProps
}) => {
  const { t } = useTranslation();
  const { language } = useLanguageStore();
  const {
    isEmailStep,
    stepNumber,
    canWrite,
    canManageMembers,
    canApprove,
    canReject,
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
    clearSuccess,
    clearError,
    testDialog,
    rejectDialog,
    dataConfirm,
    approveSubmit,
  } = useReviewActions({ lead, step, isActionLoading, criticalDataIssues, ...actionProps });

  return (
    <Box sx={{ flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      {successAlert && (
        <Alert severity="success" onClose={() => clearSuccess()}>
          {successAlert}
        </Alert>
      )}
      {errorAlert && (
        <Alert severity="error" onClose={() => clearError()}>
          {errorAlert}
        </Alert>
      )}
      {!canWrite && (
        <Alert severity="info" data-testid="read-only-notice">
          {t('permissions.readOnly')}
        </Alert>
      )}
      {canWrite && isEmailStep && canApprove && senderMissing && (
        <Alert
          severity="warning"
          data-testid="sender-missing-notice"
          action={
            canManageMembers ? (
              <SettingsLink>{t('email.sender.openSettings')}</SettingsLink>
            ) : undefined
          }
        >
          {canManageMembers
            ? t('email.sender.notConfigured')
            : `${t('email.sender.notConfigured')} ${t('email.sender.askOwner')}`}
        </Alert>
      )}
      {canWrite && isEmailStep && canApprove && !senderMissing && rightBlocked && (
        <Alert severity="warning" data-testid="contact-right-blocked-notice">
          {optedOut ? t('contactRight.approveBlockedOptedOut') : t('contactRight.approveBlocked')}
        </Alert>
      )}
      {canWrite && isEmailStep && canApprove && !senderMissing && !rightBlocked && (
        <>
          {marketing.outcome === 'CONSENT_REQUIRED' && (
            <Alert severity="warning" data-testid="marketing-consent-notice">
              {t('marketing.consentRequired')}
            </Alert>
          )}
          {needsLegalPersonConfirmation && (
            <Alert severity="warning" data-testid="legal-person-notice">
              {t('marketing.legalPersonHelp')}
              <Box>
                <FormControlLabel
                  control={
                    <Checkbox
                      checked={legalPersonConfirmed}
                      onChange={(event) => setLegalPersonConfirmed(event.target.checked)}
                      disabled={isActionLoading}
                    />
                  }
                  label={t('marketing.legalPersonLabel')}
                />
              </Box>
            </Alert>
          )}
          {!marketingBlocked && !needsLegalPersonConfirmation && (
            <Typography
              variant="caption"
              data-testid="marketing-country-note"
              sx={{ color: 'text.secondary' }}
            >
              {!marketing.country
                ? t('marketing.countryUnknown')
                : marketing.ownerConsent && marketing.rule !== 'LEGITIMATE_INTEREST'
                  ? t('marketing.consentOnFile', { country: marketing.country })
                  : t('marketing.countryNote', { country: marketing.country })}
            </Typography>
          )}
        </>
      )}
      {isEmailStep && lead.status === 'NEEDS_APPROVAL' && lead.outreachError && (
        <Alert severity="error" data-testid="outreach-error-notice">
          {t(`outreachError.${lead.outreachError.code}`)}{' '}
          {t('outreachError.at', {
            date: formatDate(lead.outreachError.at, language, DATE_FORMAT),
          })}
        </Alert>
      )}
      {canWrite && isEmailStep && !canApprove && !successAlert && (
        <Alert severity="info" data-testid="outreach-status-notice">
          {t(canReject ? 'email.approveUnavailable' : 'email.outreachClosed', {
            status: lead.status,
          })}
        </Alert>
      )}

      <Box
        data-testid="review-action-bar"
        sx={{
          px: 2.5,
          py: 1.5,
          backgroundColor: 'background.paper',
          border: '1px solid',
          borderColor: 'divider',
          borderRadius: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 1.5,
        }}
      >
        <Box
          sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap', minWidth: 0 }}
        >
          <Typography
            variant="caption"
            sx={{
              color: 'text.secondary',
              fontWeight: 600,
            }}
          >
            {t('review.stepOf', { step: stepNumber, total: REVIEW_STEPS.length })}
          </Typography>
          <Typography
            variant="caption"
            sx={{
              color: 'text.secondary',
            }}
          >
            {step === 'email'
              ? t('inspector.hitlNotice')
              : step === 'prototype' && hasStandardsOffer(lead)
                ? t('offer.hint')
                : t(`review.hints.${step}`)}
          </Typography>
          {isEmailStep && canApprove && (
            <Chip
              icon={<KeyboardIcon sx={{ fontSize: 16 }} />}
              label={t('email.shortcut')}
              size="small"
              variant="outlined"
              sx={{ fontWeight: 600, color: 'text.secondary' }}
            />
          )}
        </Box>

        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
          {step !== 'audit' && (
            <Button
              color="inherit"
              startIcon={<ArrowBackIcon />}
              onClick={onBack}
              sx={{ fontWeight: 600 }}
            >
              {t('review.back')}
            </Button>
          )}

          {isEmailStep && (
            <Button
              color="inherit"
              variant="outlined"
              startIcon={<MarkEmailReadIcon />}
              onClick={testDialog.show}
              disabled={isActionLoading || !canWrite || senderMissing}
              sx={{ fontWeight: 600 }}
            >
              {t('email.sendTestToMe')}
            </Button>
          )}

          <Button
            color="error"
            variant="outlined"
            startIcon={<DoDisturbIcon />}
            onClick={rejectDialog.show}
            disabled={isActionLoading || !canReject || !canWrite}
            sx={{ fontWeight: 600 }}
          >
            {t('email.reject')}
          </Button>

          {/* Keyed by step, so the button remounts and focus never carries from Next to Approve */}
          {step === 'email' ? (
            <Tooltip
              key="approve"
              title={<ShortcutTitle label={t('email.approve')} shortcut="approve" />}
            >
              {/* A disabled button fires no events, so the tooltip listens on this wrapper */}
              <Box component="span" sx={{ display: 'inline-flex' }}>
                <Button
                  color="primary"
                  variant="contained"
                  startIcon={
                    isActionLoading ? <CircularProgress size={18} color="inherit" /> : <SendIcon />
                  }
                  onClick={approveSubmit}
                  disabled={
                    isActionLoading ||
                    !canApprove ||
                    !approveArmed ||
                    !canWrite ||
                    senderMissing ||
                    rightBlocked ||
                    marketingBlocked
                  }
                  aria-keyshortcuts={ariaKeyShortcuts(getShortcut('approve'))}
                  sx={{ px: 2 }}
                >
                  {t('email.approve')}
                </Button>
              </Box>
            </Tooltip>
          ) : (
            <Button
              key={`next-${step}`}
              color="primary"
              variant="contained"
              endIcon={<ArrowForwardIcon />}
              onClick={onNext}
              sx={{ px: 2 }}
            >
              {step === 'audit' && hasStandardsOffer(lead)
                ? t('offer.nextFromAudit')
                : t(`review.next.${step}`)}
            </Button>
          )}
        </Box>
      </Box>

      <ReviewActionDialogs
        testDialog={testDialog}
        rejectDialog={rejectDialog}
        dataConfirm={dataConfirm}
        criticalDataIssues={criticalDataIssues}
        isActionLoading={isActionLoading}
      />
    </Box>
  );
};
