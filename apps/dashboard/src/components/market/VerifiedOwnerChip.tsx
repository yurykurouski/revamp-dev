import React from 'react';
import { Chip, Tooltip } from '@mui/material';
import VerifiedOutlined from '@mui/icons-material/VerifiedOutlined';
import { useTranslation } from 'react-i18next';

/**
 * Marks a lot that came from the business owner's own request (REV-259, `verifiedOwnerRequest`): the owner confirmed an
 * address of the business and asked to be contacted. It names nothing about the business.
 */
export const VerifiedOwnerChip: React.FC = () => {
  const { t } = useTranslation();
  const hint = t('market.lot.verifiedOwnerHint');
  return (
    <Tooltip title={hint}>
      <Chip
        size="small"
        color="success"
        variant="outlined"
        icon={<VerifiedOutlined />}
        label={t('market.lot.verifiedOwner')}
        aria-label={`${t('market.lot.verifiedOwner')}. ${hint}`}
        sx={{ alignSelf: 'flex-start' }}
      />
    </Tooltip>
  );
};
