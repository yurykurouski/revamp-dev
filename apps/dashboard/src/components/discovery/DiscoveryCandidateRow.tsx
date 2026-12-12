import React from 'react';
import { Box, Checkbox, Chip, Link, Typography } from '@mui/material';
import type { IDiscoveryCandidate } from '@revamp/shared-types';
import { useTranslation } from 'react-i18next';
import { useLanguageStore } from '../../store/useLanguageStore.js';
import { unavailableLabel } from '../../utils/discoveryLabels.js';
import { AssessmentDetails, AssessmentVerdictChip } from '../CandidateAssessment.js';

export const STATUS_CHIP_COLOR = {
  new: 'success',
  existing_lead: 'info',
  duplicate: 'default',
  no_website: 'default',
  invalid: 'warning',
} as const;

interface DiscoveryCandidateRowProps {
  candidate: IDiscoveryCandidate;
  isSelected: boolean;
  isImporting: boolean;
  onToggle: () => void;
  onOpenLead: (leadId: string) => void;
}

/** One business of the Review step: its selection checkbox, site pre-assessment and status chips */
export const DiscoveryCandidateRow: React.FC<DiscoveryCandidateRowProps> = ({
  candidate: c,
  isSelected,
  isImporting,
  onToggle,
  onOpenLead,
}) => {
  const { t } = useTranslation();
  const { language } = useLanguageStore();
  const isNew = c.status === 'new';
  // Another studio holds it, it is in cooldown or it opted out: shown but never selectable (REV-228)
  const selectable = isNew && !c.unavailable;
  const details = [c.city, c.phone].filter(Boolean).join(' · ');

  return (
    <Box
      component="li"
      data-testid="discovery-candidate"
      onClick={selectable && !isImporting ? onToggle : undefined}
      sx={{
        display: 'grid',
        gridTemplateColumns: 'auto minmax(0, 1fr) auto',
        gap: 1.5,
        alignItems: 'center',
        px: 3,
        py: 1,
        borderBottom: '1px solid',
        borderColor: 'divider',
        cursor: selectable ? 'pointer' : 'default',
        opacity: selectable || c.status === 'existing_lead' ? 1 : 0.6,
        '&:hover': selectable ? { backgroundColor: 'action.hover' } : undefined,
      }}
    >
      <Checkbox
        checked={isSelected}
        disabled={!selectable || isImporting}
        onClick={(e) => e.stopPropagation()}
        onChange={onToggle}
        sx={{ ml: -1 }}
        slotProps={{
          input: { 'aria-label': c.name },
        }}
      />
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="body2" sx={{ fontWeight: 600 }} noWrap title={c.name}>
          {c.name}
        </Typography>
        <Typography
          variant="caption"
          component="div"
          noWrap
          sx={{
            color: 'text.secondary',
          }}
        >
          {c.website && (
            <Link
              href={c.website}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
            >
              {c.domain ?? c.website}
            </Link>
          )}
          {c.website && details && ' · '}
          {details}
        </Typography>
        {c.assessment && <AssessmentDetails assessment={c.assessment} />}
      </Box>
      <Box
        sx={{
          textAlign: 'right',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-end',
          gap: 0.5,
        }}
      >
        {c.assessment && <AssessmentVerdictChip assessment={c.assessment} />}
        <Chip
          size="small"
          variant="outlined"
          color={STATUS_CHIP_COLOR[c.status]}
          label={t(`discovery.candidateStatus.${c.status}`)}
        />
        {c.unavailable && (
          <Chip
            size="small"
            color="warning"
            data-testid="candidate-unavailable"
            label={unavailableLabel(t, language, c.unavailable)}
          />
        )}
        {c.status === 'existing_lead' && c.leadId && (
          <Link
            component="button"
            type="button"
            variant="caption"
            onClick={() => onOpenLead(c.leadId as string)}
            sx={{ display: 'block', ml: 'auto', fontWeight: 600 }}
          >
            {t('discovery.openLead')}
          </Link>
        )}
      </Box>
    </Box>
  );
};
