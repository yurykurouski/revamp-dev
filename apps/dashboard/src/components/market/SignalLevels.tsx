import React from 'react';
import { Box, Chip } from '@mui/material';
import { useTranslation } from 'react-i18next';
import type { IMaskedLotSignal, NeedLevel, Serialized } from '@revamp/shared-types';

const LEVEL_COLOR: Record<NeedLevel, 'warning' | 'info' | 'default'> = {
  high: 'warning',
  medium: 'info',
  low: 'default',
};

/** The levels of the measured signals of a lot (REV-233): "Site age: high"; the measurements themselves are never listed */
export const SignalLevels: React.FC<{ signals: Serialized<IMaskedLotSignal>[] }> = ({
  signals,
}) => {
  const { t } = useTranslation();
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
      {signals.map(({ signal, level }) => (
        <Chip
          key={signal}
          size="small"
          variant="outlined"
          color={LEVEL_COLOR[level]}
          label={t('market.lot.signal', {
            name: t(`market.lot.signals.${signal}`),
            level: t(`market.lot.signalLevels.${signal}.${level}`),
          })}
        />
      ))}
    </Box>
  );
};
