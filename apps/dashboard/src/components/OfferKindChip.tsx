import React from 'react';
import { Chip, Tooltip } from '@mui/material';
import ManageSearchOutlined from '@mui/icons-material/ManageSearchOutlined';
import { useTranslation } from 'react-i18next';
import type { OfferKind } from '@revamp/shared-types';
import { offerReasonsText } from '../utils/offer.js';

/**
 * Marks a lead or lot whose offer is SEO and web-standards fixes, not a redesign (REV-124). A redesign is the usual
 * offer, so it and a missing offer render nothing.
 */
export const OfferKindChip: React.FC<{
  kind: OfferKind | undefined;
  /** `complexity:` codes of the lead's offer, put in words in the tooltip */
  reasons?: readonly string[];
  /** The All leads table's short label */
  short?: boolean;
  /** A tooltip of the caller's own (the market lot has no reasons to show) */
  hint?: string;
}> = ({ kind, reasons, short, hint }) => {
  const { t } = useTranslation();
  if (kind !== 'standards') return null;
  const why = reasons?.length
    ? ` ${t('offer.why', { reasons: offerReasonsText(t, reasons) })}`
    : '';
  const tooltip = hint ?? `${t('offer.chipHint')}${why}`;
  const label = short ? t('offer.chipShort') : t('offer.chip');
  return (
    <Tooltip title={tooltip}>
      <Chip
        size="small"
        color="info"
        variant="outlined"
        icon={short ? undefined : <ManageSearchOutlined sx={{ fontSize: 14 }} />}
        label={label}
        aria-label={`${t('offer.chip')}. ${tooltip}`}
        sx={{ fontSize: '0.72rem', height: 20, alignSelf: 'flex-start' }}
      />
    </Tooltip>
  );
};
