import React from 'react';
import {
  Box,
  FormControlLabel,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import { LOT_BANDS, type LotBandCode, type NicheType } from '@revamp/shared-types';
import { NICHES } from '../../i18n/niches.js';

interface LotFiltersProps {
  niche?: NicheType;
  /** What is typed in the city box; the page applies it to the URL after a pause */
  cityText: string;
  band?: LotBandCode;
  onlyInterests: boolean;
  onNiche: (niche: NicheType | undefined) => void;
  onCityText: (city: string) => void;
  onBand: (band: LotBandCode | undefined) => void;
  onOnlyInterests: (value: boolean) => void;
}

/** Niche, city and band of the market listing (REV-238); the page keeps them in the URL query */
export const LotFilters: React.FC<LotFiltersProps> = ({
  niche,
  cityText,
  band,
  onlyInterests,
  onNiche,
  onCityText,
  onBand,
  onOnlyInterests,
}) => {
  const { t } = useTranslation();
  return (
    <Box
      component="section"
      aria-label={t('market.filters.label')}
      sx={{ display: 'flex', gap: 2, flexWrap: 'wrap', alignItems: 'center' }}
    >
      <TextField
        select
        size="small"
        name="niche"
        value={niche ?? ''}
        onChange={(event) => onNiche((event.target.value || undefined) as NicheType | undefined)}
        slotProps={{
          select: { native: true },
          htmlInput: { 'aria-label': t('market.filters.niche') },
        }}
        sx={{ minWidth: 180 }}
      >
        <option value="">{t('market.filters.allNiches')}</option>
        {NICHES.map((n) => (
          <option key={n} value={n}>
            {t(`niches.${n}`)}
          </option>
        ))}
      </TextField>
      <TextField
        size="small"
        name="city"
        label={t('market.filters.city')}
        value={cityText}
        onChange={(event) => onCityText(event.target.value)}
        slotProps={{ htmlInput: { maxLength: 100 } }}
      />
      <ToggleButtonGroup
        size="small"
        exclusive
        value={band ?? 'ALL'}
        onChange={(_event, value: LotBandCode | 'ALL' | null) =>
          onBand(value && value !== 'ALL' ? value : undefined)
        }
        aria-label={t('market.filters.band')}
      >
        <ToggleButton value="ALL">{t('market.filters.allBands')}</ToggleButton>
        {LOT_BANDS.map((b) => (
          <ToggleButton key={b} value={b}>
            {b}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
      <FormControlLabel
        control={
          <Switch
            size="small"
            name="onlyInterests"
            checked={onlyInterests}
            onChange={(event) => onOnlyInterests(event.target.checked)}
          />
        }
        label={t('market.filters.onlyInterests')}
      />
    </Box>
  );
};
