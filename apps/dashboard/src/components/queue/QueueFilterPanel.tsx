import React from 'react';
import { Box, Button } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { isKnownLeadStatus } from '../../utils/leadStages.js';
import {
  toggleValue,
  type FilterOption,
  type QueueFilters,
  type ScoreBand,
} from '../../utils/reviewQueue.js';
import { FilterChips } from './FilterChips.js';

export const FILTERS_ID = 'queue-filters';

interface QueueFilterPanelProps {
  filters: QueueFilters;
  filtering: boolean;
  statusOptions: readonly FilterOption<string>[];
  bandOptions: readonly FilterOption<ScoreBand>[];
  updateFilters: (next: Partial<QueueFilters>) => void;
  clearFilters: () => void;
}

/** The quick filters of the queue's list: status and score band (REV-80) */
export const QueueFilterPanel: React.FC<QueueFilterPanelProps> = ({
  filters,
  filtering,
  statusOptions,
  bandOptions,
  updateFilters,
  clearFilters,
}) => {
  const { t } = useTranslation();

  return (
    <Box
      id={FILTERS_ID}
      role="region"
      aria-label={t('queue.filters.label')}
      sx={{
        px: 2.5,
        py: 1.25,
        display: 'flex',
        flexDirection: 'column',
        gap: 1,
        borderBottom: '1px solid',
        borderColor: 'divider',
        flexShrink: 0,
      }}
    >
      {statusOptions.length > 1 && (
        <FilterChips
          label={t('queue.filters.status')}
          group="status"
          options={statusOptions}
          picked={filters.statuses}
          optionLabel={(status) => (isKnownLeadStatus(status) ? t(`statuses.${status}`) : status)}
          onToggle={(status) => updateFilters({ statuses: toggleValue(filters.statuses, status) })}
        />
      )}
      <FilterChips
        label={t('queue.filters.score')}
        group="score"
        options={bandOptions}
        picked={filters.scoreBands}
        optionLabel={(band) => t(`queue.filters.bands.${band}`)}
        onToggle={(band) => updateFilters({ scoreBands: toggleValue(filters.scoreBands, band) })}
      />
      {filtering && (
        <Button
          size="small"
          onClick={() => clearFilters()}
          sx={{ alignSelf: 'flex-start', ml: -0.5 }}
        >
          {t('queue.filters.clear')}
        </Button>
      )}
    </Box>
  );
};
