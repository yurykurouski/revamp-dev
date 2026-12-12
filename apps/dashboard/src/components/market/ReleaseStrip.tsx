import React from 'react';
import { Box, Skeleton, Tooltip, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { useReleases } from '../../hooks/useMarket.js';
import { formatDateTime } from '../../i18n/languages.js';
import { useLanguageStore } from '../../store/useLanguageStore.js';
import { hoursLabel } from '../../utils/marketFormat.js';

/** The next release times, in the browser's time zone, with the fixed UTC hours as the tooltip (REV-237, REV-238) */
export const ReleaseStrip: React.FC = () => {
  const { t } = useTranslation();
  const language = useLanguageStore((s) => s.language);
  const { data, isPending } = useReleases();
  const next = data?.next.slice(0, 3) ?? [];

  return (
    <Box
      data-testid="release-strip"
      sx={{ display: 'flex', gap: 1, alignItems: 'baseline', flexWrap: 'wrap' }}
    >
      <Typography
        variant="overline"
        sx={{
          color: 'text.secondary',
        }}
      >
        {t('market.releases.label')}
      </Typography>
      {isPending ? (
        <Skeleton width={260} />
      ) : next.length === 0 ? (
        <Typography
          variant="body2"
          sx={{
            color: 'text.secondary',
          }}
        >
          {t('market.releases.none')}
        </Typography>
      ) : (
        <Tooltip title={t('market.releases.daily', { hours: hoursLabel(data!.hoursUtc) })}>
          <Typography variant="body2" component="span" tabIndex={0} sx={{ cursor: 'help' }}>
            {next.map((at) => formatDateTime(at, language)).join(' · ')}
          </Typography>
        </Tooltip>
      )}
    </Box>
  );
};
