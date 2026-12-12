import React from 'react';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
  Typography,
} from '@mui/material';
import type { CompletenessField } from '@revamp/shared-types';
import { useTranslation } from 'react-i18next';
import type { ReviewActions } from '../../hooks/useReviewActions.js';

interface ReviewActionDialogsProps {
  testDialog: ReviewActions['testDialog'];
  rejectDialog: ReviewActions['rejectDialog'];
  dataConfirm: ReviewActions['dataConfirm'];
  criticalDataIssues: CompletenessField[];
  isActionLoading: boolean;
}

/** The action bar's three dialogs: the test email, Approve despite missing data (REV-36) and Reject */
export const ReviewActionDialogs: React.FC<ReviewActionDialogsProps> = ({
  testDialog,
  rejectDialog,
  dataConfirm,
  criticalDataIssues,
  isActionLoading,
}) => {
  const { t } = useTranslation();

  return (
    <>
      {/* Test Email Dialog */}
      <Dialog open={testDialog.open} onClose={testDialog.close}>
        <DialogTitle sx={{ fontWeight: 700 }}>{t('email.testDialogTitle')}</DialogTitle>
        <DialogContent sx={{ pt: 1 }}>
          <Typography
            variant="body2"
            sx={{
              color: 'text.secondary',
              mb: 2,
            }}
          >
            {t('email.testDialogBody')}
          </Typography>
          <TextField
            label={t('email.recipient')}
            value={testDialog.email}
            onChange={(e) => testDialog.setEmail(e.target.value)}
            fullWidth
            required
            autoFocus
          />
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={testDialog.close} color="inherit">
            {t('email.cancel')}
          </Button>
          <Button
            onClick={testDialog.submit}
            variant="contained"
            color="primary"
            disabled={isActionLoading || !testDialog.email.trim()}
            data-testid="send-test-submit"
          >
            {t('email.sendTest')}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Approve despite missing business data (REV-36) */}
      <Dialog open={dataConfirm.open} onClose={dataConfirm.close}>
        <DialogTitle sx={{ fontWeight: 700, color: 'warning.main' }}>
          {t('completeness.confirmTitle')}
        </DialogTitle>
        <DialogContent sx={{ pt: 1 }}>
          <Typography
            variant="body2"
            sx={{
              color: 'text.secondary',
            }}
          >
            {t('completeness.confirmBody', {
              fields: criticalDataIssues
                .map((field) => t(`completeness.fields.${field}`))
                .join(', '),
            })}
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={dataConfirm.close} color="inherit" autoFocus>
            {t('completeness.cancel')}
          </Button>
          <Button onClick={dataConfirm.confirm} variant="contained" color="warning">
            {t('completeness.confirmApprove')}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Reject Lead Dialog */}
      <Dialog open={rejectDialog.open} onClose={rejectDialog.close}>
        <DialogTitle sx={{ fontWeight: 700, color: 'error.main' }}>
          {t('email.rejectDialogTitle')}
        </DialogTitle>
        <DialogContent sx={{ pt: 1 }}>
          <Typography
            variant="body2"
            sx={{
              color: 'text.secondary',
              mb: 2,
            }}
          >
            {t('email.rejectDialogBody')}
          </Typography>
          <TextField
            label={t('email.rejectReason')}
            value={rejectDialog.reason}
            onChange={(e) => rejectDialog.setReason(e.target.value)}
            fullWidth
            required
            autoFocus
          />
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={rejectDialog.close} color="inherit">
            {t('email.cancel')}
          </Button>
          <Button
            onClick={rejectDialog.submit}
            variant="contained"
            color="error"
            data-testid="reject-submit"
          >
            {t('email.confirmReject')}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
};
