import React from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  FormControlLabel,
  Switch,
  Typography,
} from '@mui/material';
import PlaylistAddIcon from '@mui/icons-material/PlaylistAdd';
import { DiscoveryCandidateStatus, IDiscoveryJobResult } from '@revamp/shared-types';
import { useTranslation } from 'react-i18next';
import { discoverySearchOutcome } from '../hooks/useDiscovery.js';
import { useDiscoverySelection } from '../hooks/useDiscoverySelection.js';
import { ASSESSMENT_CHIP_COLOR, ASSESSMENT_FILTER_BUCKETS } from '../utils/siteAssessment.js';
import { DiscoveryDrawerFooter } from './DiscoveryDrawerFooter.js';
import { DiscoveryCandidateRow, STATUS_CHIP_COLOR } from './discovery/DiscoveryCandidateRow.js';

const STATUS_ORDER: DiscoveryCandidateStatus[] = [
  'new',
  'existing_lead',
  'duplicate',
  'no_website',
  'invalid',
];

interface DiscoveryReviewProps {
  jobId: string;
  result: IDiscoveryJobResult;
  /** How many new businesses the search asked for */
  limit: number;
  /** Returns to the Where step with this search's parameters */
  onBack: () => void;
  /** The "Search again, skip checked" action (REV-107), when this search can be continued */
  searchAgain?: React.ReactNode;
  /** Why starting that search failed */
  searchAgainError?: string | null;
}

/**
 * The Review step of the discovery drawer (REV-78): lists the new businesses a search found and
 * imports the operator's selection as leads (REV-29). Businesses that are already leads are hidden
 * behind a toggle (REV-35). Each new business shows its site pre-assessment, and the list can be
 * filtered and sorted by its verdict (REV-98); select all and import act on the listed rows only.
 * Renders the step's scrolling body and its footer.
 */
export const DiscoveryReview: React.FC<DiscoveryReviewProps> = ({
  jobId,
  result,
  limit,
  onBack,
  searchAgain,
  searchAgainError,
}) => {
  const { t } = useTranslation();
  const {
    rows,
    counts,
    assessmentCounts,
    assessed,
    selected,
    toggle,
    toggleAll,
    allSelected,
    importable,
    showExisting,
    setShowExisting,
    showSkipped,
    setShowSkipped,
    assessmentFilter,
    setAssessmentFilter,
    sortBest,
    setSortBest,
    importSelected,
    importError,
    isImporting,
    openLead,
  } = useDiscoverySelection({ jobId, candidates: result.candidates });

  const otherSkippedCount = counts.duplicate + counts.no_website + counts.invalid;
  const searchOutcome = discoverySearchOutcome(result, limit);

  return (
    <>
      <Box
        sx={{
          flexGrow: 1,
          minHeight: 0,
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <Box sx={{ px: 3, pt: 2, pb: 1.5, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            {STATUS_ORDER.filter((status) => counts[status] > 0).map((status) => (
              <Chip
                key={status}
                size="small"
                variant={status === 'new' ? 'filled' : 'outlined'}
                color={STATUS_CHIP_COLOR[status]}
                label={`${t(`discovery.candidateStatus.${status}`)}: ${counts[status]}`}
              />
            ))}
            {Boolean(result.skippedChecked) && (
              <Chip
                size="small"
                variant="outlined"
                label={t('discovery.skippedChecked', { count: result.skippedChecked })}
                data-testid="skipped-checked"
              />
            )}
          </Box>

          {searchOutcome !== 'filled' && (
            <Alert severity="info">
              {t(
                searchOutcome === 'exhausted'
                  ? 'discovery.searchExhausted'
                  : 'discovery.searchCapped',
                {
                  new: result.counts?.new ?? counts.new,
                  limit,
                },
              )}
            </Alert>
          )}
          {counts.new === 0 && <Alert severity="info">{t('discovery.nothingNewHint')}</Alert>}
          {importError && <Alert severity="error">{importError}</Alert>}
          {searchAgainError && <Alert severity="error">{searchAgainError}</Alert>}

          {assessed && (
            <Box
              role="group"
              aria-label={t('discovery.assessment.filterLabel')}
              sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}
            >
              <Typography
                variant="body2"
                sx={{
                  color: 'text.secondary',
                  fontWeight: 600,
                  mr: 0.5,
                }}
              >
                {t('discovery.assessment.filterLabel')}
              </Typography>
              <Chip
                size="small"
                clickable
                variant={assessmentFilter === 'all' ? 'filled' : 'outlined'}
                color={assessmentFilter === 'all' ? 'primary' : 'default'}
                aria-pressed={assessmentFilter === 'all'}
                label={t('discovery.assessment.all')}
                onClick={() => setAssessmentFilter('all')}
              />
              {ASSESSMENT_FILTER_BUCKETS.filter(
                (bucket) => assessmentCounts[bucket] > 0 || assessmentFilter === bucket,
              ).map((bucket) => (
                <Chip
                  key={bucket}
                  size="small"
                  clickable
                  variant={assessmentFilter === bucket ? 'filled' : 'outlined'}
                  color={ASSESSMENT_CHIP_COLOR[bucket]}
                  aria-pressed={assessmentFilter === bucket}
                  label={`${t(`discovery.assessment.verdict.${bucket}`)}: ${assessmentCounts[bucket]}`}
                  onClick={() => setAssessmentFilter(bucket)}
                  data-testid={`assessment-filter-${bucket}`}
                />
              ))}
              <Box sx={{ flexGrow: 1 }} />
              <FormControlLabel
                sx={{ mr: 0 }}
                control={
                  <Switch
                    size="small"
                    checked={sortBest}
                    onChange={(e) => setSortBest(e.target.checked)}
                  />
                }
                label={
                  <Typography
                    variant="body2"
                    sx={{
                      color: 'text.secondary',
                    }}
                  >
                    {t('discovery.assessment.sortBest')}
                  </Typography>
                }
              />
              <Typography
                variant="caption"
                component="p"
                sx={{
                  color: 'text.secondary',
                  width: '100%',
                  m: 0,
                }}
              >
                {t('discovery.assessment.hint')} {t('discovery.assessment.scoring')}
              </Typography>
            </Box>
          )}
        </Box>

        {/* Toolbar: select all on the left, the hidden groups' toggles on the right */}
        <Box
          sx={{
            px: 3,
            py: 1,
            display: 'flex',
            alignItems: 'center',
            gap: 2,
            flexWrap: 'wrap',
            borderTop: '1px solid',
            borderBottom: '1px solid',
            borderColor: 'divider',
          }}
        >
          <FormControlLabel
            sx={{ ml: -1, mr: 0 }}
            control={
              <Checkbox
                checked={allSelected}
                indeterminate={selected.size > 0 && !allSelected}
                disabled={importable.length === 0 || isImporting}
                onChange={toggleAll}
              />
            }
            label={
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                {t('discovery.selectAll')}
              </Typography>
            }
          />
          <Box sx={{ flexGrow: 1 }} />
          {counts.existing_lead > 0 && (
            <FormControlLabel
              sx={{ mr: 0 }}
              control={
                <Switch
                  size="small"
                  checked={showExisting}
                  onChange={(e) => setShowExisting(e.target.checked)}
                />
              }
              label={
                <Typography
                  variant="body2"
                  sx={{
                    color: 'text.secondary',
                  }}
                >
                  {t('discovery.existingSummary', { existing: counts.existing_lead })}
                </Typography>
              }
            />
          )}
          {otherSkippedCount > 0 && (
            <FormControlLabel
              sx={{ mr: 0 }}
              control={
                <Switch
                  size="small"
                  checked={showSkipped}
                  onChange={(e) => setShowSkipped(e.target.checked)}
                />
              }
              label={
                <Typography
                  variant="body2"
                  sx={{
                    color: 'text.secondary',
                  }}
                >
                  {t('discovery.showSkipped', { skipped: otherSkippedCount })}
                </Typography>
              }
            />
          )}
        </Box>

        <Box
          component="ul"
          aria-label={t('discovery.columns.business')}
          sx={{ listStyle: 'none', m: 0, p: 0 }}
        >
          {rows.map((c) => (
            <DiscoveryCandidateRow
              key={c.externalId}
              candidate={c}
              isSelected={selected.has(c.externalId)}
              isImporting={isImporting}
              onToggle={() => toggle(c.externalId)}
              onOpenLead={openLead}
            />
          ))}
        </Box>
      </Box>

      <DiscoveryDrawerFooter hint={counts.new > 0 ? t('discovery.reviewHint') : undefined}>
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
          <Button onClick={onBack} color="inherit" disabled={isImporting} sx={{ fontWeight: 600 }}>
            {t('discovery.back')}
          </Button>
          {searchAgain}
        </Box>
        {importable.length > 0 && (
          <Button
            variant="contained"
            onClick={importSelected}
            disabled={selected.size === 0 || isImporting}
            startIcon={
              isImporting ? <CircularProgress size={18} color="inherit" /> : <PlaylistAddIcon />
            }
            sx={{ fontWeight: 700 }}
          >
            {isImporting
              ? t('discovery.importing')
              : t('discovery.import', { selected: selected.size })}
          </Button>
        )}
      </DiscoveryDrawerFooter>
    </>
  );
};
