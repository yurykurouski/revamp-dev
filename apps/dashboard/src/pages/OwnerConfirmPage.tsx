import React from 'react';
import { Alert, Box, Button, CircularProgress, Stack, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { PublicPageShell } from '../components/owner/PublicPageShell.js';
import { useOwnerConfirm } from '../hooks/useOwnerConfirm.js';
import { ownerRequestPath } from '../routes/paths.js';
import { freshCheck, useOwnerCheckStore } from '../store/useOwnerCheckStore.js';

/**
 * The page behind the emailed confirmation link (REV-259). No session and no studio. The request page lives behind a
 * link only the browser that started the check remembers, so the owner is also told to go back to that page, which
 * moves on by itself.
 */
export const OwnerConfirmPage: React.FC = () => {
  const { t } = useTranslation();
  const { state, errorText, retry } = useOwnerConfirm();
  const lastCheck = useOwnerCheckStore((s) => s.lastCheck);
  const remembered = freshCheck(lastCheck, Date.now());

  return (
    <PublicPageShell title={t('ownerCheck.waiting.title')} focusKey={state}>
      {state === 'confirming' && (
        <Box
          role="status"
          aria-live="polite"
          sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}
        >
          <CircularProgress size={18} />
          <Typography variant="body2">{t('ownerCheck.confirm.confirming')}</Typography>
        </Box>
      )}
      {state === 'confirmed' && (
        <Stack spacing={2}>
          <Alert severity="success">{t('ownerCheck.confirm.done')}</Alert>
          <Typography variant="body2">{t('ownerCheck.confirm.goBack')}</Typography>
          {remembered && (
            <Button
              component={RouterLink}
              to={ownerRequestPath(remembered.viewToken)}
              variant="contained"
              sx={{ alignSelf: 'flex-start' }}
            >
              {t('ownerCheck.confirm.openRequest')}
            </Button>
          )}
        </Stack>
      )}
      {state === 'invalid' && <Alert severity="error">{t('ownerCheck.confirm.invalid')}</Alert>}
      {state === 'error' && (
        <>
          <Alert severity="error">{errorText ?? t('ownerCheck.errors.generic')}</Alert>
          <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} onClick={retry}>
            {t('ownerCheck.errors.retry')}
          </Button>
        </>
      )}
    </PublicPageShell>
  );
};
