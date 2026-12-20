import React from 'react';
import { Alert, Box, Button, CircularProgress, Link, Stack, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import type { IOwnerPreviewView } from '@revamp/shared-types';
import { formatDateTime, isAppLanguage } from '../../i18n/languages.js';
import { offerReasonsText } from '../../utils/offer.js';
import { ownerPreviewScreen, safePreviewUrl } from '../../utils/ownerCheck.js';
import { StandardsOfferDetails } from '../standards/StandardsOfferDetails.js';
import { OwnerPreviewFrame } from './OwnerPreviewFrame.js';

interface OwnerPreviewPanelProps {
  preview: IOwnerPreviewView | undefined;
  domain: string;
  busy: boolean;
  error: string | null;
  onRetry: () => void;
}

/** The prototype block of the request page: each preview state has its own text, written here, never the server's message */
export const OwnerPreviewPanel: React.FC<OwnerPreviewPanelProps> = ({
  preview,
  domain,
  busy,
  error,
  onRetry,
}) => {
  const { t, i18n } = useTranslation();
  const language = isAppLanguage(i18n.language) ? i18n.language : 'en';
  const screen = ownerPreviewScreen(preview);
  const url = safePreviewUrl(preview?.url);

  return (
    <Stack spacing={1.5} component="section" aria-label={t('ownerCheck.preview.title')}>
      <Typography variant="subtitle1" component="h2">
        {t('ownerCheck.preview.title')}
      </Typography>
      {error && <Alert severity="error">{error}</Alert>}
      {screen === 'making' && (
        <Box
          role="status"
          aria-live="polite"
          sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}
        >
          <CircularProgress size={18} />
          <Typography variant="body2">{t('ownerCheck.preview.making')}</Typography>
        </Box>
      )}
      {screen === 'capped' && (
        <Alert severity="info">
          {preview?.waitingUntil
            ? t('ownerCheck.preview.capped', {
                dateTime: formatDateTime(preview.waitingUntil, language),
              })
            : t('ownerCheck.preview.making')}
        </Alert>
      )}
      {screen === 'failed' && (
        <>
          <Alert severity="warning">{t('ownerCheck.preview.failed')}</Alert>
          {preview?.canRetry ? (
            <Button
              variant="outlined"
              sx={{ alignSelf: 'flex-start' }}
              disabled={busy}
              onClick={onRetry}
            >
              {t('ownerCheck.preview.retry')}
            </Button>
          ) : (
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              {t('ownerCheck.preview.noRetry')}
            </Typography>
          )}
        </>
      )}
      {screen === 'ready' && url && (
        <>
          <OwnerPreviewFrame url={url} domain={domain} />
          <Link
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            variant="body2"
            sx={{ alignSelf: 'flex-start' }}
          >
            {t('ownerCheck.preview.openNewTab')}
          </Link>
        </>
      )}
      {screen === 'standards' && preview?.offer && (
        <>
          <Typography variant="subtitle2" component="h3">
            {t('ownerCheck.preview.standardsTitle')}
          </Typography>
          <Typography variant="body2">{t('ownerCheck.preview.standardsIntro')}</Typography>
          {preview.offer.reasons.length > 0 && (
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              {t('ownerCheck.preview.standardsReason', {
                reasons: offerReasonsText(t, preview.offer.reasons),
              })}
            </Typography>
          )}
          <StandardsOfferDetails standards={preview.offer.standards} />
        </>
      )}
      {screen === 'missing' && (
        <Typography variant="body2">{t('ownerCheck.preview.missing')}</Typography>
      )}
    </Stack>
  );
};
