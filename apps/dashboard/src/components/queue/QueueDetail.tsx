import React from 'react';
import { Alert, Box, IconButton, Tooltip } from '@mui/material';
import OpenInFullIcon from '@mui/icons-material/OpenInFull';
import { useTranslation } from 'react-i18next';
import type { ILeadItem } from '../../api/client.js';
import { AuditFailedActions } from '../AuditFailedActions.js';
import { LeadReview, type ReviewDecision } from '../leadReview/LeadReview.js';
import { isAuditFailed } from '../../utils/auditFailure.js';

interface QueueDetailProps {
  lead: ILeadItem;
  onDecision: (decision: ReviewDecision) => void;
  onOpen: (id: string) => void;
}

/** The selected lead's review, with the audit failure banner and the open-full-screen button (REV-89) */
export const QueueDetail: React.FC<QueueDetailProps> = ({ lead, onDecision, onOpen }) => {
  const { t } = useTranslation();

  return (
    <>
      {isAuditFailed(lead) && (
        <Alert
          severity="error"
          action={
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <AuditFailedActions lead={lead} />
            </Box>
          }
        >
          {lead.auditError || t('auditFailure.chip')}
        </Alert>
      )}
      <Box sx={{ flexGrow: 1, minHeight: 0 }}>
        <LeadReview
          key={lead.id}
          lead={lead}
          headingComponent="h2"
          onDecision={onDecision}
          headerActions={
            <Tooltip title={t('queue.openFullScreen')}>
              <IconButton
                size="small"
                aria-label={t('queue.openFullScreen')}
                data-testid="queue-open-full-screen"
                onClick={() => onOpen(lead.id)}
              >
                <OpenInFullIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          }
        />
      </Box>
    </>
  );
};
