import React, { useRef } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Drawer,
  IconButton,
  LinearProgress,
  Step,
  StepLabel,
  Stepper,
  Typography,
} from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import SearchIcon from '@mui/icons-material/Search';
import { useTranslation } from 'react-i18next';
import { useDiscoverySearch } from '../hooks/useDiscoverySearch.js';
import { DISCOVERY_STEPS, discoveryStateBucket } from '../hooks/useDiscovery.js';
import { DiscoveryReview } from './DiscoveryReview.js';
import { DiscoveryDrawerFooter } from './DiscoveryDrawerFooter.js';
import { DiscoveryWhereForm } from './discovery/DiscoveryWhereForm.js';
import { DiscoverySearchSummary } from './discovery/DiscoverySearchSummary.js';
import { DiscoveryImportStep } from './discovery/DiscoveryImportStep.js';
import { DiscoverySearchAgainButton } from './discovery/DiscoverySearchAgainButton.js';

const TITLE_ID = 'discovery-drawer-title';

/**
 * Business discovery as a right-side drawer (REV-78, replacing the REV-27 modal) with three steps:
 * Where (the search form), Review (the search's progress, then its candidates) and Import (the
 * outcome). The flow lives in `useDiscoverySearch`; this renders the step it reports.
 */
export const DiscoveryDrawer: React.FC = () => {
  const search = useDiscoverySearch();
  const {
    isOpen,
    close,
    activeJobId,
    status,
    statusFailed,
    statusError,
    finished,
    step,
    stepIndex,
    changeSearch,
    searchAgainError,
  } = search;
  const { t } = useTranslation();
  const locationRef = useRef<HTMLInputElement>(null);

  /** A Review step without candidates to pick: loading, running, failed, or a search from before REV-29 */
  const renderReviewNotice = (body: React.ReactNode, withFooter: boolean) => (
    <>
      <Box sx={{ flexGrow: 1, minHeight: 0, overflowY: 'auto', px: 3, py: 3 }}>{body}</Box>
      {withFooter && (
        <DiscoveryDrawerFooter>
          <Button onClick={close} color="inherit" sx={{ fontWeight: 600 }}>
            {t('discovery.close')}
          </Button>
          <Button
            variant="contained"
            onClick={changeSearch}
            startIcon={<SearchIcon />}
            sx={{ px: 2 }}
          >
            {t('discovery.changeSearch')}
          </Button>
        </DiscoveryDrawerFooter>
      )}
    </>
  );

  const renderReview = () => {
    if (statusFailed) {
      return renderReviewNotice(
        <Alert severity="error">
          {statusError instanceof Error ? statusError.message : t('discovery.errors.statusFailed')}
        </Alert>,
        true,
      );
    }
    if (!status) {
      return renderReviewNotice(
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
          <CircularProgress />
        </Box>,
        false,
      );
    }

    const bucket = discoveryStateBucket(status.state);
    const { params, result } = status;

    if (!finished) {
      return renderReviewNotice(
        <Box>
          <LinearProgress />
          <Typography
            variant="body2"
            sx={{
              color: 'text.secondary',
              mt: 1.5,
            }}
          >
            {t('discovery.runningHint')}
          </Typography>
        </Box>,
        false,
      );
    }
    if (bucket === 'failed' || !result) {
      return renderReviewNotice(
        <Alert severity="error">{status.error ?? t('discovery.errors.statusFailed')}</Alert>,
        true,
      );
    }
    if (!Array.isArray(result.candidates)) {
      // Searches from before REV-29 imported automatically and kept no candidate list
      return renderReviewNotice(<Alert severity="info">{t('discovery.legacyResult')}</Alert>, true);
    }
    return (
      <DiscoveryReview
        key={status.jobId}
        jobId={status.jobId}
        result={result}
        limit={params.limit}
        onBack={changeSearch}
        searchAgain={<DiscoverySearchAgainButton search={search} />}
        searchAgainError={searchAgainError}
      />
    );
  };

  return (
    <Drawer
      anchor="right"
      open={isOpen}
      onClose={close}
      slotProps={{
        paper: {
          role: 'dialog',
          'aria-modal': true,
          'aria-labelledby': TITLE_ID,
          sx: {
            width: { xs: '100%', sm: 600 },
            display: 'flex',
            flexDirection: 'column',
            borderRight: 'none',
            borderLeft: '1px solid',
            borderColor: 'divider',
          },
        },
        // The focus trap takes focus while the drawer slides in, so the form's first field gets it once it has
        transition: { onEntered: () => locationRef.current?.focus() },
      }}
    >
      {/* Header: the title, "Run in background" while a search runs, and close */}
      <Box
        sx={{
          flexShrink: 0,
          height: 64,
          px: 3,
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          borderBottom: '1px solid',
          borderColor: 'divider',
        }}
      >
        <Typography
          id={TITLE_ID}
          variant="h6"
          component="h2"
          sx={{ fontWeight: 700, flexGrow: 1 }}
          noWrap
        >
          {t('discovery.title')}
        </Typography>
        {activeJobId && !finished && !statusFailed && (
          <Button onClick={close} color="inherit" sx={{ fontWeight: 600, color: 'text.secondary' }}>
            {t('discovery.runInBackground')}
          </Button>
        )}
        <IconButton onClick={close} aria-label={t('discovery.close')} edge="end">
          <CloseIcon />
        </IconButton>
      </Box>

      <Stepper
        activeStep={stepIndex}
        aria-label={t('discovery.stepsLabel')}
        sx={{ flexShrink: 0, px: 3, py: 2, borderBottom: '1px solid', borderColor: 'divider' }}
      >
        {DISCOVERY_STEPS.map((s, idx) => (
          <Step key={s} completed={idx < stepIndex}>
            <StepLabel aria-current={idx === stepIndex ? 'step' : undefined}>
              {t(`discovery.steps.${s}`)}
            </StepLabel>
          </Step>
        ))}
      </Stepper>

      {step !== 'where' && status && (
        <DiscoverySearchSummary status={status} step={step} onChangeSearch={changeSearch} />
      )}

      {step === 'where' && <DiscoveryWhereForm search={search} locationRef={locationRef} />}
      {step === 'review' && renderReview()}
      {step === 'import' && <DiscoveryImportStep search={search} />}
    </Drawer>
  );
};
