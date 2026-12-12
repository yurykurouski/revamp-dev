import React from 'react';
import { Box, Chip, Link, Typography } from '@mui/material';
import type { IDiscoveryJobStatus } from '@revamp/shared-types';
import { useTranslation } from 'react-i18next';
import {
  discoveryStateBucket,
  isDiscoveryFinished,
  type DiscoveryStep,
} from '../../hooks/useDiscovery.js';
import { isDashboardNiche } from '../../i18n/niches.js';

const STATE_CHIP_COLOR = {
  queued: 'default',
  running: 'info',
  completed: 'success',
  failed: 'error',
} as const;

interface DiscoverySearchSummaryProps {
  status: IDiscoveryJobStatus;
  step: DiscoveryStep;
  onChangeSearch: () => void;
}

/** What was searched, where and how it went; shown above the Review and Import steps */
export const DiscoverySearchSummary: React.FC<DiscoverySearchSummaryProps> = ({
  status: s,
  step,
  onChangeSearch,
}) => {
  const { t } = useTranslation();
  const bucket = discoveryStateBucket(s.state);
  const { params } = s;
  return (
    <Box
      sx={{
        px: 3,
        py: 1.5,
        display: 'flex',
        alignItems: 'center',
        gap: 1.5,
        backgroundColor: 'action.hover',
        borderBottom: '1px solid',
        borderColor: 'divider',
      }}
    >
      <Box sx={{ minWidth: 0, flexGrow: 1 }}>
        <Typography variant="body2" sx={{ fontWeight: 600 }} noWrap>
          {t('discovery.searchSummary', {
            what:
              params.keyword ??
              (isDashboardNiche(params.niche) ? t(`nichesPlural.${params.niche}`) : params.niche),
            location: params.location,
            provider: t(`discovery.providers.${params.provider}`),
          })}
        </Typography>
      </Box>
      <Chip
        label={t(`discovery.states.${bucket}`)}
        color={STATE_CHIP_COLOR[bucket]}
        size="small"
        sx={{ fontWeight: 600 }}
      />
      {step === 'review' && isDiscoveryFinished(s) && (
        <Link
          component="button"
          type="button"
          variant="body2"
          onClick={onChangeSearch}
          sx={{ fontWeight: 600, whiteSpace: 'nowrap' }}
        >
          {t('discovery.changeSearch')}
        </Link>
      )}
    </Box>
  );
};
