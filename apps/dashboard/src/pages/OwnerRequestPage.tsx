import React, { useState } from 'react';
import { Alert, Box, Button, CircularProgress, Stack, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { OwnerAddressForm } from '../components/owner/OwnerAddressForm.js';
import { OwnerAuditSummary } from '../components/owner/OwnerAuditSummary.js';
import { OwnerConfirmationWaiting } from '../components/owner/OwnerConfirmationWaiting.js';
import { OwnerConsentPanel } from '../components/owner/OwnerConsentPanel.js';
import { OwnerConsentRecord } from '../components/owner/OwnerConsentRecord.js';
import { OwnerPreviewPanel } from '../components/owner/OwnerPreviewPanel.js';
import { PublicPageShell } from '../components/owner/PublicPageShell.js';
import { useOwnerRequest } from '../hooks/useOwnerRequest.js';
import { formatDate, isAppLanguage } from '../i18n/languages.js';
import { ROUTES } from '../routes/paths.js';

const DATE = { day: 'numeric', month: 'long', year: 'numeric' } as const;

const NewCheckLink: React.FC = () => {
  const { t } = useTranslation();
  return (
    <Button
      component={RouterLink}
      to={ROUTES.ownerCheck}
      variant="outlined"
      sx={{ alignSelf: 'flex-start' }}
    >
      {t('ownerCheck.request.newCheck')}
    </Button>
  );
};

/**
 * The owner's private request page (REV-259): what the check found, the address confirmation, the prototype, the
 * consent and its withdrawal pointer. Everything comes from `useOwnerRequest`; which screen is drawn is a pure function
 * of the API view. It never names a studio, a right, a lot or a price.
 */
export const OwnerRequestPage: React.FC = () => {
  const { t, i18n } = useTranslation();
  const request = useOwnerRequest();
  const { screen, view } = request;
  const [copied, setCopied] = useState(false);
  const language = isAppLanguage(i18n.language) ? i18n.language : 'en';

  const copyLink = () => {
    void navigator.clipboard?.writeText(window.location.href).then(
      () => setCopied(true),
      () => undefined,
    );
  };

  const stalledNotice = request.stalled && (
    <Alert
      severity="info"
      action={
        <Button color="inherit" size="small" onClick={request.checkAgain}>
          {t('ownerCheck.request.checkAgain')}
        </Button>
      }
    >
      {t('ownerCheck.request.stalled')}
    </Alert>
  );
  const previewPanel = view && (
    <OwnerPreviewPanel
      preview={view.preview}
      domain={view.domain}
      busy={request.previewBusy}
      error={request.previewError}
      onRetry={request.retryPreview}
    />
  );
  const audit = view && <OwnerAuditSummary audit={view.audit} />;
  const showKeepLink = !!view && screen !== 'expired' && screen !== 'withdrawn';

  return (
    <PublicPageShell
      wide
      focusKey={screen === 'loading' ? undefined : screen}
      title={view ? t('ownerCheck.request.title', { domain: view.domain }) : t('ownerCheck.title')}
    >
      {showKeepLink && (
        <Stack
          direction="row"
          spacing={1}
          sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 1 }}
        >
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            {t('ownerCheck.request.keepLink')}
          </Typography>
          <Button size="small" variant="text" onClick={copyLink} sx={{ ml: -0.625 }}>
            {copied ? t('ownerCheck.request.copied') : t('ownerCheck.request.copyLink')}
          </Button>
        </Stack>
      )}
      {screen === 'loading' && (
        <Box role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
          <CircularProgress size={18} />
          <Typography variant="body2">{t('ownerCheck.loading')}</Typography>
        </Box>
      )}
      {screen === 'invalid' && (
        <>
          <Alert severity="error">{t('ownerCheck.request.invalid')}</Alert>
          <NewCheckLink />
        </>
      )}
      {screen === 'expired' && (
        <>
          <Alert severity="warning">{t('ownerCheck.request.expired')}</Alert>
          <NewCheckLink />
        </>
      )}
      {screen === 'error' && (
        <>
          <Alert severity="error">{request.loadError ?? t('ownerCheck.errors.generic')}</Alert>
          <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} onClick={request.retry}>
            {t('ownerCheck.errors.retry')}
          </Button>
        </>
      )}
      {view && screen === 'auditing' && (
        <>
          <Box
            role="status"
            aria-live="polite"
            sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}
          >
            <CircularProgress size={18} />
            <Typography variant="body2">{t('ownerCheck.request.auditing')}</Typography>
          </Box>
          {stalledNotice}
        </>
      )}
      {view && screen === 'auditFailed' && (
        <>
          <Alert severity="error">
            {t('ownerCheck.request.auditFailed', { domain: view.domain })}
          </Alert>
          <NewCheckLink />
        </>
      )}
      {view && screen === 'pickAddress' && (
        <>
          {audit}
          <OwnerAddressForm
            domain={view.contactOptions?.domain ?? view.domain}
            siteEmail={view.contactOptions?.siteEmail}
            busy={request.confirmationBusy}
            error={request.confirmationError}
            onSubmit={request.requestConfirmation}
          />
        </>
      )}
      {view && screen === 'waitingConfirmation' && !view.confirmation && (
        <>
          {audit}
          <Typography variant="body2">{t('ownerCheck.waiting.simulatedExplain')}</Typography>
          {stalledNotice}
        </>
      )}
      {view && screen === 'waitingConfirmation' && view.confirmation && (
        <>
          {audit}
          <OwnerConfirmationWaiting
            email={view.confirmation.email}
            expiresAt={view.confirmation.expiresAt}
            domain={view.contactOptions?.domain ?? view.domain}
            siteEmail={view.contactOptions?.siteEmail}
            busy={request.confirmationBusy}
            error={request.confirmationError}
            onSubmit={request.requestConfirmation}
          />
          {stalledNotice}
        </>
      )}
      {view && screen === 'confirmed' && (
        <>
          {audit}
          {previewPanel}
          {view.consentOffer && (
            <OwnerConsentPanel
              offer={view.consentOffer}
              onConsent={request.consent}
              busy={request.consentBusy}
              error={request.consentError}
              textChanged={request.textChanged}
            />
          )}
          {stalledNotice}
        </>
      )}
      {view && screen === 'consented' && (
        <>
          {view.consent ? (
            <OwnerConsentRecord consent={view.consent} canWithdraw={!!view.canWithdraw} />
          ) : (
            <Alert severity="success">{t('ownerCheck.consented.neutralNoEmail')}</Alert>
          )}
          {view.preview && previewPanel}
          {stalledNotice}
        </>
      )}
      {view && screen === 'withdrawn' && (
        <Alert severity="info">
          {view.consent?.withdrawnAt
            ? t('ownerCheck.withdrawn.on', {
                date: formatDate(view.consent.withdrawnAt, language, DATE),
              })
            : t('ownerCheck.withdrawn.noDate')}
        </Alert>
      )}
    </PublicPageShell>
  );
};
