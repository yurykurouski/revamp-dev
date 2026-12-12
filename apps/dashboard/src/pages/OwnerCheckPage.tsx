import React from 'react';
import { Alert, Box, Button, CircularProgress, Stack, TextField, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { PublicPageShell } from '../components/owner/PublicPageShell.js';
import { TurnstileWidget } from '../components/owner/TurnstileWidget.js';
import { useOwnerCheckForm } from '../hooks/useOwnerCheckForm.js';
import { ownerCheckErrorMessage } from '../utils/ownerCheckErrors.js';
import { NICHES } from '../i18n/niches.js';
import { ownerRequestPath } from '../routes/paths.js';

/**
 * The public check form (REV-259): a business owner enters a site, a niche and a city, passes the Turnstile check and
 * lands on a private request page. No account, no studio named; a closed check says so and shows no form.
 */
export const OwnerCheckPage: React.FC = () => {
  const { t } = useTranslation();
  const form = useOwnerCheckForm();

  return (
    <PublicPageShell
      title={t('ownerCheck.title')}
      subtitle={form.state === 'ready' ? t('ownerCheck.intro') : undefined}
      focusKey={form.state === 'loading' ? undefined : form.state}
    >
      {form.state === 'loading' && (
        <Box role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
          <CircularProgress size={18} />
          <Typography variant="body2">{t('ownerCheck.loading')}</Typography>
        </Box>
      )}
      {form.state === 'unavailable' && <Alert severity="info">{t('ownerCheck.unavailable')}</Alert>}
      {form.state === 'error' && (
        <>
          <Alert severity="error">{ownerCheckErrorMessage(t, form.configError)}</Alert>
          <Button variant="outlined" onClick={form.retryConfig}>
            {t('ownerCheck.errors.retry')}
          </Button>
        </>
      )}
      {form.state === 'ready' && form.siteKey && (
        <>
          {form.remembered && (
            <Alert
              severity="info"
              action={
                <Button color="inherit" size="small" onClick={form.forgetRemembered}>
                  {t('ownerCheck.forget')}
                </Button>
              }
            >
              <Typography
                variant="body2"
                component={RouterLink}
                to={ownerRequestPath(form.remembered.viewToken)}
                sx={{ color: 'inherit' }}
              >
                {t('ownerCheck.continue', { domain: form.remembered.domain })}
              </Typography>
            </Alert>
          )}
          <Stack
            component="form"
            spacing={2}
            noValidate
            onSubmit={(event: React.FormEvent) => {
              event.preventDefault();
              void form.submit();
            }}
          >
            {form.formError != null && (
              <Alert severity="error">{ownerCheckErrorMessage(t, form.formError)}</Alert>
            )}
            <TextField
              name="url"
              label={t('ownerCheck.fields.url')}
              value={form.values.url}
              onChange={(e) => form.setValue('url', e.target.value)}
              error={!!form.fieldErrors.url}
              helperText={
                form.fieldErrors.url
                  ? t('ownerCheck.errors.validation')
                  : t('ownerCheck.fields.urlHint')
              }
              autoComplete="url"
              inputMode="url"
              required
              autoFocus
            />
            <TextField
              name="niche"
              select
              label={t('ownerCheck.fields.niche')}
              value={form.values.niche}
              onChange={(e) => form.setValue('niche', e.target.value as typeof form.values.niche)}
              slotProps={{ select: { native: true } }}
            >
              {NICHES.map((niche) => (
                <option key={niche} value={niche}>
                  {t(`niches.${niche}`)}
                </option>
              ))}
            </TextField>
            <TextField
              name="city"
              label={t('ownerCheck.fields.city')}
              value={form.values.city}
              onChange={(e) => form.setValue('city', e.target.value)}
              autoComplete="address-level2"
              required
            />
            <TurnstileWidget
              siteKey={form.siteKey}
              resetKey={form.resetKey}
              onToken={form.setCaptchaToken}
            />
            <Button
              type="submit"
              variant="contained"
              disabled={!form.canSubmit}
              startIcon={
                form.submitting ? <CircularProgress size={16} color="inherit" /> : undefined
              }
            >
              {form.submitting ? t('ownerCheck.submitting') : t('ownerCheck.submit')}
            </Button>
          </Stack>
        </>
      )}
    </PublicPageShell>
  );
};
