import React from 'react';
import { Alert, Box, Button, Card, CircularProgress, Stack, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { RevampLogo } from '../components/RevampLogo.js';
import { useOwnerWithdrawal } from '../hooks/useOwnerWithdrawal.js';
import { formatDate, isAppLanguage } from '../i18n/languages.js';

const DATE = { day: 'numeric', month: 'long', year: 'numeric' } as const;

/**
 * The public page behind the withdrawal link of the owner's confirmation email (REV-258). No session, no studio: the token
 * in the link's fragment is the credential. It says what happens and never names a studio, a right or a refund.
 */
export const OwnerWithdrawPage: React.FC = () => {
  const { t, i18n } = useTranslation();
  const { state, withdraw, retry } = useOwnerWithdrawal();
  const language = isAppLanguage(i18n.language) ? i18n.language : 'en';
  const date = (iso: string) => formatDate(iso, language, DATE);

  const shell = (children: React.ReactNode) => (
    <Box sx={{ minHeight: '100vh', display: 'grid', placeItems: 'center', p: 2, backgroundColor: 'background.default' }}>
      <Card component="main" sx={{ width: '100%', maxWidth: 480, p: 3.5 }}>
        <Stack spacing={2}>
          <RevampLogo />
          {children}
        </Stack>
      </Card>
    </Box>
  );

  if (state.step === 'loading') {
    return shell(
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
        <CircularProgress size={18} />
        <Typography variant="body2">{t('ownerWithdraw.loading')}</Typography>
      </Box>,
    );
  }
  if (state.step === 'invalid') return shell(<Alert severity="error">{t('ownerWithdraw.invalid')}</Alert>);
  if (state.step === 'error') {
    return shell(
      <>
        <Alert severity="error">{t('ownerWithdraw.error')}</Alert>
        <Button variant="outlined" onClick={retry}>
          {t('ownerWithdraw.retry')}
        </Button>
      </>,
    );
  }

  const { view, busy, failed } = state;
  return shell(
    <>
      <Box>
        <Typography variant="h5" component="h1">
          {t('ownerWithdraw.title')}
        </Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {view.domain}
        </Typography>
      </Box>
      {view.state === 'NOT_CONSENTED' && <Typography variant="body2">{t('ownerWithdraw.notConsented')}</Typography>}
      {view.state === 'CONSENTED' && (
        <>
          {view.consentedAt && (
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              {t('ownerWithdraw.consentedOn', { date: date(view.consentedAt) })}
            </Typography>
          )}
          <Typography variant="body2">{t('ownerWithdraw.explain')}</Typography>
          {failed && <Alert severity="error">{t('ownerWithdraw.error')}</Alert>}
          <Button variant="contained" disabled={busy} onClick={withdraw} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}>
            {busy ? t('ownerWithdraw.withdrawing') : t('ownerWithdraw.button')}
          </Button>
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
  );
};
