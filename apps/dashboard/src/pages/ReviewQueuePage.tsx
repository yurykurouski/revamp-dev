import React from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  List,
  Snackbar,
  Tab,
  Tabs,
  Typography,
} from '@mui/material';
import InboxOutlinedIcon from '@mui/icons-material/InboxOutlined';
import FilterListIcon from '@mui/icons-material/FilterList';
import { useTranslation } from 'react-i18next';
import { useReviewQueue } from '../hooks/useReviewQueue.js';
import { MAIN_FILL_HEIGHT, MAIN_MIN_HEIGHT } from '../components/Layout.js';
import { LEAD_BUCKETS, type LeadBucket } from '../utils/leadStages.js';
import { activeFilterCount } from '../utils/reviewQueue.js';
import { QueueItem } from '../components/queue/QueueItem.js';
import { QueueFilterPanel, FILTERS_ID } from '../components/queue/QueueFilterPanel.js';
import { QueueDetail } from '../components/queue/QueueDetail.js';

/** Width of the lead list next to the review */
export const QUEUE_LIST_WIDTH = 380;

const tabId = (bucket: LeadBucket) => `queue-tab-${bucket}`;
const LIST_ID = 'queue-list';

/**
 * Hidden from sight but read by screen readers, for the page heading the layout has no room for. The sizes are
 * strings: in MUI `sx` a number up to 1 is a fraction, so `1` would mean 100% and stretch the page (REV-245).
 */
export const visuallyHidden = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  margin: '-1px',
  padding: 0,
  border: 0,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const;

/**
 * Review queue home (REV-79): the leads in four buckets (Needs you, In progress, Outreach, Closed), a
 * 380px list of the current bucket, and the selected lead's review (REV-77) next to it. The bucket and
 * the selected lead live in the URL (`?bucket=…&lead=…`), so a reload keeps the operator's place. When
 * the operator approves or rejects the selected lead the next one is selected; a lead a worker moves to
 * another bucket while it is selected stays listed and selected until the operator moves on (REV-86).
 * J / K move through the list and Enter, or the review's open-full-screen button (REV-89), opens the lead
 * as its own page. Quick filters (REV-80) narrow the
 * bucket's list by status and score band; they belong to the bucket and reset when it changes.
 */
export const ReviewQueuePage: React.FC = () => {
  const { t } = useTranslation();
  const {
    bucket,
    setBucket,
    counts,
    leads,
    isLoading,
    isError,
    bucketLeadsCount,
    selectedId,
    selectedLead,
    select,
    openLead,
    filters,
    filtering,
    filtersOpen,
    setFiltersOpen,
    updateFilters,
    clearFilters,
    statusOptions,
    bandOptions,
    listRef,
    onDecision,
    notice,
    clearNotice,
    now,
  } = useReviewQueue();

  return (
    <Box
      sx={{
        height: { lg: MAIN_FILL_HEIGHT },
        minHeight: { lg: MAIN_MIN_HEIGHT },
        display: 'flex',
        flexDirection: 'column',
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: 1,
        backgroundColor: 'background.paper',
        overflow: 'hidden',
      }}
    >
      <Typography variant="h5" component="h1" sx={visuallyHidden}>
        {t('queue.title')}
      </Typography>

      <Tabs
        value={bucket}
        onChange={(_event, value: LeadBucket) => setBucket(value)}
        aria-label={t('queue.bucketsLabel')}
        variant="scrollable"
        allowScrollButtonsMobile
        sx={{ px: 1.5, borderBottom: '1px solid', borderColor: 'divider', flexShrink: 0 }}
      >
        {LEAD_BUCKETS.map((b) => (
          <Tab
            key={b}
            value={b}
            id={tabId(b)}
            aria-controls={LIST_ID}
            data-bucket={b}
            iconPosition="end"
            icon={
              <Chip
                label={counts[b]}
                size="small"
                color={b === 'needs_you' && counts[b] > 0 ? 'warning' : 'default'}
                sx={{
                  height: 20,
                  fontVariantNumeric: 'tabular-nums',
                  '& .MuiChip-label': { px: 0.75 },
                }}
              />
            }
            label={t(`buckets.${b}`)}
            sx={{ minHeight: 48, textTransform: 'none', fontWeight: 600, gap: 1 }}
          />
        ))}
      </Tabs>

      <Box
        sx={{
          flexGrow: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: { xs: 'column', lg: 'row' },
        }}
      >
        {/* The bucket's leads */}
        <Box
          sx={{
            width: { lg: QUEUE_LIST_WIDTH },
            flexShrink: 0,
            maxHeight: { xs: 360, lg: 'none' },
            display: 'flex',
            flexDirection: 'column',
            borderRight: { lg: '1px solid' },
            borderBottom: { xs: '1px solid', lg: 'none' },
            borderColor: 'divider',
          }}
        >
          <Box
            sx={{
              pl: 2.5,
              pr: 1,
              py: 0.5,
              minHeight: 40,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 1,
              borderBottom: '1px solid',
              borderColor: 'divider',
              flexShrink: 0,
            }}
          >
            <Typography
              variant="caption"
              data-testid="queue-caption"
              noWrap
              sx={{
                color: 'text.secondary',
                minWidth: 0,
              }}
            >
              {t(`queue.listCaption.${bucket}`)}
              {filtering &&
                ` · ${t('queue.filters.shown', { shown: leads.length, total: bucketLeadsCount })}`}
            </Typography>
            <Button
              size="small"
              color={filtering ? 'primary' : 'inherit'}
              startIcon={<FilterListIcon fontSize="small" />}
              aria-expanded={filtersOpen}
              aria-controls={FILTERS_ID}
              data-testid="queue-filter-toggle"
              onClick={() => setFiltersOpen((open) => !open)}
              sx={{
                flexShrink: 0,
                color: filtering ? undefined : 'text.secondary',
                fontWeight: 600,
              }}
            >
              {filtering
                ? t('queue.filters.buttonActive', { count: activeFilterCount(filters) })
                : t('queue.filters.button')}
            </Button>
          </Box>

          {filtersOpen && (
            <QueueFilterPanel
              filters={filters}
              filtering={filtering}
              statusOptions={statusOptions}
              bandOptions={bandOptions}
              updateFilters={updateFilters}
              clearFilters={clearFilters}
            />
          )}

          <Box
            ref={listRef}
            id={LIST_ID}
            role="tabpanel"
            aria-labelledby={tabId(bucket)}
            sx={{ flexGrow: 1, minHeight: 0, overflowY: 'auto' }}
          >
            {isLoading ? (
              <Box sx={{ display: 'flex', justifyContent: 'center', py: 6 }}>
                <CircularProgress />
              </Box>
            ) : isError ? (
              <Typography
                sx={{
                  color: 'error.main',
                  p: 2.5,
                }}
              >
                {t('leadsPage.loadFailed')}
              </Typography>
            ) : leads.length === 0 && bucketLeadsCount > 0 ? (
              <Box
                data-testid="queue-filtered-empty"
                sx={{ p: 4, textAlign: 'center', color: 'text.secondary' }}
              >
                <FilterListIcon sx={{ fontSize: 32, mb: 1 }} />
                <Typography variant="body2">{t('queue.filters.noMatch')}</Typography>
                <Button size="small" onClick={() => clearFilters()} sx={{ mt: 1 }}>
                  {t('queue.filters.clear')}
                </Button>
              </Box>
            ) : leads.length === 0 ? (
              <Box
                data-testid="queue-empty"
                sx={{ p: 4, textAlign: 'center', color: 'text.secondary' }}
              >
                <InboxOutlinedIcon sx={{ fontSize: 32, mb: 1 }} />
                <Typography variant="body2">{t(`queue.empty.${bucket}`)}</Typography>
              </Box>
            ) : (
              <List disablePadding aria-label={t(`buckets.${bucket}`)}>
                {leads.map((lead) => (
                  <QueueItem
                    key={lead.id}
                    lead={lead}
                    selected={lead.id === selectedId}
                    now={now}
                    onSelect={select}
                    onOpen={openLead}
                  />
                ))}
              </List>
            )}
          </Box>

          <Typography
            variant="caption"
            sx={{
              color: 'text.secondary',
              px: 2.5,
              py: 1.25,
              borderTop: '1px solid',
              borderColor: 'divider',
              flexShrink: 0,
              display: { xs: 'none', lg: 'block' },
            }}
          >
            {t('queue.keyboardHint')}
          </Typography>
        </Box>

        {/* The selected lead's review */}
        <Box
          component="section"
          aria-label={t('queue.detailLabel')}
          sx={{
            flexGrow: 1,
            minWidth: 0,
            minHeight: { xs: 560, lg: 0 },
            p: 2.5,
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
        >
          {selectedLead ? (
            <QueueDetail lead={selectedLead} onDecision={onDecision} onOpen={openLead} />
          ) : (
            // An empty bucket says so in the list; the review side stays blank
            !isLoading &&
            leads.length > 0 && (
              <Box sx={{ m: 'auto', textAlign: 'center', color: 'text.secondary' }}>
                <Typography variant="body2">{t('queue.selectLead')}</Typography>
              </Box>
            )
          )}
        </Box>
      </Box>

      <Snackbar
        open={Boolean(notice)}
        autoHideDuration={5000}
        onClose={() => clearNotice()}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert severity="success" onClose={() => clearNotice()}>
          {notice}
        </Alert>
      </Snackbar>
    </Box>
  );
};
