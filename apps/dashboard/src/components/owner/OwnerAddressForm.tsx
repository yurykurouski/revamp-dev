import React, { useState } from 'react';
import {
  Alert,
  Button,
  CircularProgress,
  FormControl,
  FormControlLabel,
  Radio,
  RadioGroup,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import { isOwnerAddressAllowed } from '@revamp/validation';

interface OwnerAddressFormProps {
  domain: string;
  siteEmail?: string;
  busy: boolean;
  /** The server's refusal, shown above the button */
  error: string | null;
  onSubmit: (email: string) => void;
}

/** Which address the owner confirms: the one on the site or another at the business domain (checked before any request) */
export const OwnerAddressForm: React.FC<OwnerAddressFormProps> = ({
  domain,
  siteEmail,
  busy,
  error,
  onSubmit,
}) => {
  const { t } = useTranslation();
  const [choice, setChoice] = useState<'site' | 'other'>(siteEmail ? 'site' : 'other');
  const [other, setOther] = useState('');
  const [invalid, setInvalid] = useState(false);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const email = choice === 'site' && siteEmail ? siteEmail : other.trim();
    if (!isOwnerAddressAllowed(email, domain, siteEmail)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    onSubmit(email);
  };

  return (
    <Stack component="form" spacing={2} noValidate onSubmit={submit}>
      <Typography variant="subtitle1" component="h2">
        {t('ownerCheck.address.title')}
      </Typography>
      <Typography variant="body2">{t('ownerCheck.address.explain')}</Typography>
      {error && <Alert severity="error">{error}</Alert>}
      <FormControl>
        {siteEmail && (
          <RadioGroup
            value={choice}
            onChange={(e) => setChoice(e.target.value as 'site' | 'other')}
          >
            <FormControlLabel
              value="site"
              control={<Radio />}
              label={t('ownerCheck.address.siteEmail', { email: siteEmail })}
            />
            <FormControlLabel
              value="other"
              control={<Radio />}
              label={t('ownerCheck.address.other', { domain })}
            />
          </RadioGroup>
        )}
        {(choice === 'other' || !siteEmail) && (
          <TextField
            name="email"
            type="email"
            label={t('ownerCheck.address.otherLabel')}
            value={other}
            onChange={(e) => {
              setOther(e.target.value);
              setInvalid(false);
            }}
            error={invalid}
            helperText={invalid ? t('ownerCheck.address.notAllowed', { domain }) : undefined}
            autoComplete="email"
            sx={{ mt: siteEmail ? 1 : 0 }}
          />
        )}
      </FormControl>
      <Button
        type="submit"
        variant="contained"
        disabled={busy}
        startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}
      >
        {t('ownerCheck.address.submit')}
      </Button>
    </Stack>
  );
};
