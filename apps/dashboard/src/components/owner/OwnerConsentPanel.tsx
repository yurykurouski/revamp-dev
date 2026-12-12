import React, { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  CircularProgress,
  FormControlLabel,
  Stack,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import type { IOwnerCheckView } from '@revamp/shared-types';

interface OwnerConsentPanelProps {
  offer: NonNullable<IOwnerCheckView['consentOffer']>;
  onConsent: () => void;
  busy: boolean;
  error: string | null;
  /** The server has a newer text than the one the owner was reading: the tick is cleared and the text is read again */
  textChanged: boolean;
}

/** The text the owner agrees to is stored exactly as shown, so it is shown exactly as offered (English only), in a block of its own */
export const ConsentText: React.FC<{ text: string }> = ({ text }) => (
  <Box
    lang="en"
    component="blockquote"
    sx={{
      m: 0,
      p: 1.5,
      borderLeft: 3,
      borderColor: 'border.subtle',
      backgroundColor: 'action.hover',
      borderRadius: 1,
      whiteSpace: 'pre-wrap',
      typography: 'body2',
    }}
  >
    {text}
  </Box>
);

export const OwnerConsentPanel: React.FC<OwnerConsentPanelProps> = ({
  offer,
  onConsent,
  busy,
  error,
  textChanged,
}) => {
  const { t } = useTranslation();
  const [ticked, setTicked] = useState(false);

  // A new text (or a change the server reported) has to be read again
  useEffect(() => setTicked(false), [offer.text, offer.textVersion, textChanged]);

  return (
    <Stack spacing={1.5} component="section" aria-label={t('ownerCheck.consent.title')}>
      <Typography variant="subtitle1" component="h2">
        {t('ownerCheck.consent.title')}
      </Typography>
      {textChanged && <Alert severity="warning">{t('ownerCheck.consent.textChanged')}</Alert>}
      {error && <Alert severity="error">{error}</Alert>}
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        {t('ownerCheck.consent.textLabel', { version: offer.textVersion })}
      </Typography>
      <ConsentText text={offer.text} />
      <FormControlLabel
        control={<Checkbox checked={ticked} onChange={(e) => setTicked(e.target.checked)} />}
        label={t('ownerCheck.consent.tick')}
      />
      <Button
        variant="contained"
        sx={{ alignSelf: 'flex-start' }}
        disabled={!ticked || busy}
        onClick={onConsent}
        startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}
      >
        {busy ? t('ownerCheck.consent.agreeing') : t('ownerCheck.consent.agree')}
      </Button>
    </Stack>
  );
};
