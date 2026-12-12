import React, { useState } from 'react';
import { Alert, Button, Chip, Stack, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { formatDateTime, isAppLanguage } from '../../i18n/languages.js';
import { OwnerAddressForm } from './OwnerAddressForm.js';

interface OwnerConfirmationWaitingProps {
  email: string;
  expiresAt: string;
  domain: string;
  siteEmail?: string;
  busy: boolean;
  error: string | null;
  onSubmit: (email: string) => void;
}

/**
 * A confirmation message was recorded (REV-259). Delivery is simulated (REV-221): the page says so and never claims
 * the message arrived. A resend, or another address, is the same form again.
 */
export const OwnerConfirmationWaiting: React.FC<OwnerConfirmationWaitingProps> = ({
  email,
  expiresAt,
  domain,
  siteEmail,
  busy,
  error,
  onSubmit,
}) => {
  const { t, i18n } = useTranslation();
  const [again, setAgain] = useState(false);
  const language = isAppLanguage(i18n.language) ? i18n.language : 'en';
  const expired = Date.parse(expiresAt) <= Date.now();

  return (
    <Stack spacing={2}>
      <Typography variant="subtitle1" component="h2">
        {t('ownerCheck.waiting.title')}
      </Typography>
      <Typography variant="body2">
        {t('ownerCheck.waiting.recorded', { email, date: formatDateTime(expiresAt, language) })}
      </Typography>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 1 }}>
        <Chip size="small" color="warning" label={t('ownerCheck.waiting.simulated')} />
        <Typography variant="caption" sx={{ color: 'text.secondary' }}>
          {t('ownerCheck.waiting.simulatedExplain')}
        </Typography>
      </Stack>
      {expired && <Alert severity="warning">{t('ownerCheck.waiting.expired')}</Alert>}
      {again || expired ? (
        <OwnerAddressForm
          domain={domain}
          siteEmail={siteEmail}
          busy={busy}
          error={error}
          onSubmit={onSubmit}
        />
      ) : (
        <Button
          variant="text"
          sx={{ alignSelf: 'flex-start', ml: -1 }}
          onClick={() => setAgain(true)}
        >
          {t('ownerCheck.waiting.again')}
        </Button>
      )}
    </Stack>
  );
};
