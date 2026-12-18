import React, { useState } from 'react';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  Snackbar,
  Tooltip,
} from '@mui/material';
import ReplayIcon from '@mui/icons-material/Replay';
import BlockIcon from '@mui/icons-material/Block';
import { useTranslation } from 'react-i18next';
import { usePermissions } from '../hooks/usePermissions.js';
import { ILeadItem } from '../api/client.js';
import { useRejectLeadMutation, useRetryAuditMutation } from '../hooks/useLeads.js';
import { auditFailureRejectReason } from '../utils/auditFailure.js';
import { tableLabel } from '../utils/tableLabel.js';

interface AuditFailedActionsProps {
  lead: Pick<ILeadItem, 'id' | 'businessName' | 'auditError'>;
  /** The All leads table's short Retry label, the full one in a tooltip (REV-290) */
  compact?: boolean;
}

/**
 * Retry / Reject for a lead whose audit failed (REV-44). Retrying re-queues the audit; rejecting
 * archives the lead as REJECTED. Nothing is sent from here.
 */
export const AuditFailedActions: React.FC<AuditFailedActionsProps> = ({ lead, compact }) => {
  const { t } = useTranslation();
  const { canWrite } = usePermissions();
  const retryAuditMutation = useRetryAuditMutation();
  const rejectLeadMutation = useRejectLeadMutation();
  const [confirmRejectOpen, setConfirmRejectOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isPending =
    (retryAuditMutation.isPending && retryAuditMutation.variables?.leadId === lead.id) ||
    (rejectLeadMutation.isPending && rejectLeadMutation.variables?.leadId === lead.id);
  const onError = (err: unknown) => setError(err instanceof Error ? err.message : String(err));

  const fullRetry = t('auditFailure.retry');
  const retry = compact ? tableLabel(t('grid.short.retryAudit'), fullRetry) : null;

  // A viewer cannot change data (REV-207); the API would answer 403
  if (!canWrite) return null;

  const retryButton = (
    <Button
      variant="outlined"
      color="primary"
      size="small"
      disabled={isPending}
      aria-label={retry?.tooltip ? fullRetry : undefined}
      startIcon={<ReplayIcon sx={{ fontSize: 14 }} />}
      onClick={(event) => {
        // Kanban cards open the inspector on click; keep this action separate
        event.stopPropagation();
        retryAuditMutation.mutate({ leadId: lead.id }, { onError });
      }}
    >
      {retry ? retry.label : fullRetry}
    </Button>
  );

  return (
    <>
      {retry?.tooltip ? <Tooltip title={retry.tooltip}>{retryButton}</Tooltip> : retryButton}

      <Tooltip title={t('auditFailure.reject')}>
        <span>
          <IconButton
            size="small"
            color="error"
            aria-label={t('auditFailure.reject')}
            disabled={isPending}
            onClick={(event) => {
              event.stopPropagation();
              setConfirmRejectOpen(true);
            }}
            sx={{ p: 0.5 }}
          >
            <BlockIcon sx={{ fontSize: 18 }} />
          </IconButton>
        </span>
      </Tooltip>

      <Dialog
        open={confirmRejectOpen}
        onClose={() => setConfirmRejectOpen(false)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>{t('auditFailure.rejectTitle')}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {t('auditFailure.rejectBody', { name: lead.businessName })}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmRejectOpen(false)}>{t('auditFailure.cancel')}</Button>
          <Button
            color="error"
            variant="contained"
            onClick={() => {
              setConfirmRejectOpen(false);
              rejectLeadMutation.mutate(
                { leadId: lead.id, reason: auditFailureRejectReason(lead.auditError) },
                { onError },
              );
            }}
          >
            {t('auditFailure.confirmReject')}
          </Button>
        </DialogActions>
      </Dialog>

      <Snackbar
        open={Boolean(error)}
        autoHideDuration={6000}
        onClose={() => setError(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert severity="error" onClose={() => setError(null)}>
          {t('auditFailure.failed', { message: error ?? '' })}
        </Alert>
      </Snackbar>
    </>
  );
};
