import React from 'react';
import { Chip, Tooltip } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { useLanguageStore } from '../store/useLanguageStore.js';
import { formatDate } from '../i18n/languages.js';
import { DATE_FORMAT } from '../utils/contactRight.js';

/**
 * REV-257: the owner of this business asked to be contacted. Shown on the lead of the one studio that holds the right (the
 * API sets the fields on no other studio's lead); the tooltip names the confirmed address and the day of the consent.
 */
export const OwnerConsentChip: React.FC<{
  lead: { ownerConsentedAt?: string | null; ownerConsentEmail?: string | null };
  size?: 'small' | 'medium';
}> = ({ lead, size = 'small' }) => {
  const { t } = useTranslation();
  const { language } = useLanguageStore();
  if (!lead.ownerConsentedAt) return null;
  const date = formatDate(lead.ownerConsentedAt, language, DATE_FORMAT);
  return (
    <Tooltip
      title={t('contactRight.ownerConsentedTooltip', { email: lead.ownerConsentEmail ?? '', date })}
    >
      <Chip
        size={size}
        color="success"
        data-testid="owner-consent-chip"
        label={t('contactRight.ownerConsented')}
      />
    </Tooltip>
  );
};
