import React from 'react';
import { Box, Button, Card, Chip, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import type { IMaskedLot, LotBandCode, Serialized } from '@revamp/shared-types';
import { formatDateTime, formatMoney } from '../../i18n/languages.js';
import { useLanguageStore } from '../../store/useLanguageStore.js';
import { nicheLabel } from '../../utils/marketFormat.js';
import { SignalLevels } from './SignalLevels.js';
import { VerifiedOwnerChip } from './VerifiedOwnerChip.js';
import { OfferKindChip } from '../OfferKindChip.js';

const BAND_COLOR: Record<LotBandCode, 'success' | 'info' | 'warning' | 'default'> = {
  A: 'success',
  B: 'info',
  C: 'warning',
  D: 'default',
};

interface LotCardProps {
  lot: Serialized<IMaskedLot>;
  /** The lot matches one of the studio's interests */
  matchesInterest: boolean;
  /** Only a role that can write sees Buy (REV-207); the API stays the gate */
  onBuy?: (lot: Serialized<IMaskedLot>) => void;
}

/**
 * One listed lot. It reads only the masked fields it names, so a field of the business that reached the response by
 * mistake is never drawn (REV-233: nothing identifies the business before purchase).
 */
export const LotCard: React.FC<LotCardProps> = ({ lot, matchesInterest, onBuy }) => {
  const { t } = useTranslation();
  const language = useLanguageStore((s) => s.language);
  const niche = nicheLabel(t, lot.niche);
  return (
    <Card data-testid="lot-card" sx={{ p: 2, display: 'flex', flexDirection: 'column', gap: 1.25 }}>
      <Box
        sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 1 }}
      >
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 600 }}>
            {niche}
          </Typography>
          <Typography
            variant="body2"
            sx={{
              color: 'text.secondary',
            }}
          >
            {lot.city}
          </Typography>
        </Box>
        <Chip
          size="small"
          color={BAND_COLOR[lot.band]}
          label={t('market.lot.band', { band: lot.band })}
        />
      </Box>
      <Typography variant="h6" component="p">
        {formatMoney(lot.priceCents, lot.currency, language)}
      </Typography>
      <Typography
        variant="caption"
        sx={{
          color: 'text.secondary',
        }}
      >
        {t('market.lot.opens', { date: formatDateTime(lot.releaseAt, language) })}
      </Typography>
      <SignalLevels signals={lot.signals} />
      <OfferKindChip kind={lot.offer} hint={t('market.lot.standardsOfferHint')} />
      {lot.verifiedOwnerRequest === true && <VerifiedOwnerChip />}
      {matchesInterest && (
        <Chip
          size="small"
          color="primary"
          variant="outlined"
          label={t('market.lot.matchesInterest')}
          sx={{ alignSelf: 'flex-start' }}
        />
      )}
      {onBuy && (
        <Button
          variant="contained"
          size="small"
          sx={{ alignSelf: 'flex-start', mt: 'auto' }}
          aria-label={t('market.lot.buyLabel', { niche, city: lot.city })}
          onClick={() => onBuy(lot)}
        >
          {t('market.lot.buy')}
        </Button>
      )}
    </Card>
  );
};
