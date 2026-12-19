import React from 'react';
import { Link } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ROUTES } from '../../routes/paths.js';
import { COARSE_POINTER, TOUCH_TARGET } from '../../theme/theme.js';

/**
 * REV-176: the link to the public privacy notice. It opens in a new tab, so a form the visitor is filling in (the
 * check, the consent, sign-in) is not lost, and it needs no session.
 */
export const PrivacyLink: React.FC = () => {
  const { t } = useTranslation();
  return (
    <Link
      component={RouterLink}
      to={ROUTES.privacy}
      target="_blank"
      rel="noopener noreferrer"
      // Alone on its line, not part of a sentence: a finger gets a 44px target (REV-214)
      sx={{
        [COARSE_POINTER]: { display: 'inline-flex', alignItems: 'center', minHeight: TOUCH_TARGET },
      }}
    >
      {t('legal.privacyLink')}
    </Link>
  );
};
