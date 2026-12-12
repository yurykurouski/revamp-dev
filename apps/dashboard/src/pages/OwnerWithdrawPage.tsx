import React from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api/client.js';
import { ownerCheckErrorMessage } from '../utils/ownerCheckErrors.js';
import { PublicPageShell } from '../components/owner/PublicPageShell.js';
import { useOwnerWithdrawal } from '../hooks/useOwnerWithdrawal.js';
import { formatDate, isAppLanguage } from '../i18n/languages.js';

const DATE = { day: 'numeric', month: 'long', year: 'numeric' } as const;

/**
 * The public page behind the withdrawal link of the owner's confirmation email (REV-258). No session, no studio: the token
 * in the link's fragment is the credential. It says what happens and never names a studio, a right or a refund.
 */
export const OwnerWithdrawPage: React.FC = () => {
  const { t, i18n } = useTranslation();
  const { state, ask, cancel, withdraw, retry } = useOwnerWithdrawal();
  const language = isAppLanguage(i18n.language) ? i18n.language : 'en';
  const date = (iso: string) => formatDate(iso, language, DATE);

  /** A rate limit has its own text; any other failure is the page's generic one */
  const failureText = (error: unknown) =>
    error instanceof ApiError && error.code === 'RATE_LIMITED'
      ? ownerCheckErrorMessage(t, error)
      : t('ownerWithdraw.error');

  const shell = (children: React.ReactNode, domain?: string) => (
    <PublicPageShell
      title={t('ownerWithdraw.title')}
      subtitle={domain}
      focusKey={state.step === 'loading' ? undefined : state.step}
    >
      {children}
    </PublicPageShell>
  );

  if (state.step === 'loading') {
    return shell(
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
        <CircularProgress size={18} />
        <Typography variant="body2">{t('ownerWithdraw.loading')}</Typography>
      </Box>,
    );
  }
  if (state.step === 'invalid')
    return shell(<Alert severity="error">{t('ownerWithdraw.invalid')}</Alert>);
  if (state.step === 'error') {
    return shell(
      <>
        <Alert severity="error">{failureText(state.error)}</Alert>
        <Button variant="outlined" onClick={retry}>
          {t('ownerWithdraw.retry')}
        </Button>
      </>,
    );
  }

  const { view, busy, failed, confirming } = state;
  return shell(
    <>
      {view.state === 'NOT_CONSENTED' && (
        <Typography variant="body2">{t('ownerWithdraw.notConsented')}</Typography>
      )}
      {view.state === 'CONSENTED' && (
        <>
          {view.consentedAt && (
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              {t('ownerWithdraw.consentedOn', { date: date(view.consentedAt) })}
            </Typography>
          )}
          <Typography variant="body2">{t('ownerWithdraw.explain')}</Typography>
          {failed && <Alert severity="error">{failureText(state.error)}</Alert>}
          <Button
            variant="contained"
            disabled={busy}
            onClick={ask}
            startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}
          >
            {busy ? t('ownerWithdraw.withdrawing') : t('ownerWithdraw.button')}
          </Button>
          <Dialog open={confirming} onClose={cancel} aria-labelledby="owner-withdraw-confirm-title">
            <DialogTitle id="owner-withdraw-confirm-title">
              {t('ownerWithdraw.confirmTitle')}
            </DialogTitle>
            <DialogContent>
              <DialogContentText>{t('ownerWithdraw.explain')}</DialogContentText>
            </DialogContent>
            <DialogActions>
              <Button onClick={cancel}>{t('ownerWithdraw.confirmCancel')}</Button>
              <Button variant="contained" color="error" onClick={withdraw}>
                {t('ownerWithdraw.confirmYes')}
              </Button>
            </DialogActions>
          </Dialog>
        </>
      )}
      {view.state === 'WITHDRAWN' && (
        <>
          <Alert severity="success">{t('ownerWithdraw.done')}</Alert>
          {view.withdrawnAt && (
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              {t('ownerWithdraw.withdrawnOn', { date: date(view.withdrawnAt) })}
            </Typography>
          )}
        </>
      )}
    </>,
    view.domain,
  );
};
