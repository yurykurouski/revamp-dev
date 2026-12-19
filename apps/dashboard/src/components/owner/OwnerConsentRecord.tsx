import React from 'react';
import { Alert, Stack, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import type { IOwnerCheckView } from '@revamp/shared-types';
import { formatDate, isAppLanguage } from '../../i18n/languages.js';
import { ConsentText } from './OwnerConsentPanel.js';

const DATE = { day: 'numeric', month: 'long', year: 'numeric' } as const;

/**
 * The recorded consent (REV-259). One wording for every outcome: it names no studio and says nothing about whether one
 * already holds the business, because the API sends the same view whatever the consent did (spec 2, anti-goals).
 */
export const OwnerConsentRecord: React.FC<{
  consent: NonNullable<IOwnerCheckView['consent']>;
  canWithdraw: boolean;
}> = ({ consent, canWithdraw }) => {
  const { t, i18n } = useTranslation();
  const language = isAppLanguage(i18n.language) ? i18n.language : 'en';
  return (
    <Stack spacing={1.5} component="section" aria-label={t('ownerCheck.consented.title')}>
      <Alert severity="success">
        {t('ownerCheck.consented.neutral', { email: consent.email })}
      </Alert>
      <Typography variant="body2">
        {t('ownerCheck.consented.on', { date: formatDate(consent.at, language, DATE) })}
      </Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        {t('ownerCheck.consented.storedLabel', { version: consent.textVersion })}
      </Typography>
      <ConsentText text={consent.text} language={consent.language} />
      {canWithdraw && (
        <Typography variant="body2">
          {t('ownerCheck.consented.withdrawHint', { email: consent.email })}
        </Typography>
      )}
    </Stack>
  );
};
