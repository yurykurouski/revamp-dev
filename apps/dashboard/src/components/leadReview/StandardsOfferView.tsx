import React, { useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  Chip,
  CircularProgress,
  Snackbar,
  Typography,
} from '@mui/material';
import RefreshIcon from '@mui/icons-material/Refresh';
import { useTranslation } from 'react-i18next';
import type { ILeadItem } from '../../api/client.js';
import {
  canRegenerateMvp,
  useGenerateMvpMutation,
  useIsMvpGenerationPending,
} from '../../hooks/useLeads.js';
import { usePermissions } from '../../hooks/usePermissions.js';
import { offerReasonsText } from '../../utils/offer.js';
import { MvpGenerationDialog, type MvpGenerationChoice } from '../MvpGenerationDialog.js';
import { StandardsOfferDetails } from '../standards/StandardsOfferDetails.js';
import { MvpGenerationFailure, hasGenerationFailure } from './MvpGenerationFailure.js';

/**
 * The Prototype step of a lead whose site is too complex to redesign (REV-124): the web-standards checks it fails,
 * a `<head>` fix for each that code could build from the audit (or advice when it could not), the score before and
 * after, and "Generate redesign anyway". Nothing here is written by a model.
 */
export const StandardsOfferView: React.FC<{ lead: ILeadItem }> = ({ lead }) => {
  const { t } = useTranslation();
  const { canWrite } = usePermissions();
  const generate = useGenerateMvpMutation();
  const isPending = useIsMvpGenerationPending(lead.id);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const offer = lead.offer;
  const standards = offer?.standards;
  const busy = lead.status === 'GENERATING' || isPending;
  // Generation is possible only in the statuses the API allows (REV-31); a running one shows the chip instead
  const canGenerate = canWrite && canRegenerateMvp(lead.status);

  const confirmRedesign = (choice: MvpGenerationChoice) => {
    setConfirmOpen(false);
    generate.mutate(
      {
        auditId: lead.auditId || lead.id,
        leadId: lead.id,
        forceRegenerate: true,
        forceRedesign: true,
        ...choice,
      },
      { onError: (err) => setError(err instanceof Error ? err.message : String(err)) },
    );
  };

  return (
    <Card
      data-testid="standards-offer"
      sx={{
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        p: 2,
        overflowX: 'hidden',
        overflowY: 'auto',
        height: { xs: 720, lg: '100%' },
      }}
    >
      {hasGenerationFailure(lead) && !isPending && <MvpGenerationFailure lead={lead} />}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
        <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 700 }}>
          {t('offer.view.title')}
        </Typography>
        {busy && (
          <Chip
            icon={<CircularProgress size={12} />}
            label={t('kanban.generating')}
            size="small"
            color="warning"
            variant="outlined"
          />
        )}
      </Box>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        {t('offer.view.intro')}
      </Typography>
      {offer?.reasons.length ? (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {t('offer.view.reasonLine', { reasons: offerReasonsText(t, offer.reasons) })}
        </Typography>
      ) : null}

      <StandardsOfferDetails standards={standards} />

      {/* A viewer reads the offer but cannot start a generation (REV-207) */}
      {canGenerate && (
        <Box sx={{ mt: 'auto', display: 'flex', flexDirection: 'column', gap: 0.5 }}>
          <Button
            variant="outlined"
            sx={{ alignSelf: 'flex-start', fontWeight: 600 }}
            disabled={busy}
            onClick={() => setConfirmOpen(true)}
          >
            {t('offer.view.redesign')}
          </Button>
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            {t('offer.view.redesignHint')}
          </Typography>
        </Box>
      )}

      <MvpGenerationDialog
        open={confirmOpen}
        title={t('offer.view.confirmTitle')}
        body={t('offer.view.confirmBody', { name: lead.businessName })}
        confirmLabel={t('offer.view.confirm')}
        confirmIcon={<RefreshIcon />}
        onClose={() => setConfirmOpen(false)}
        onConfirm={confirmRedesign}
      />
      <Snackbar
        open={Boolean(error)}
        autoHideDuration={6000}
        onClose={() => setError(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert severity="error" onClose={() => setError(null)}>
          {t('regenerate.failed', { message: error ?? '' })}
        </Alert>
      </Snackbar>
    </Card>
  );
};
