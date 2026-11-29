import React from 'react';
import {
  Box,
  Card,
  Typography,
  Chip,
  Button,
  IconButton,
  Tooltip,
} from '@mui/material';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import LocationOnOutlinedIcon from '@mui/icons-material/LocationOnOutlined';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlined';
import ReportProblemOutlinedIcon from '@mui/icons-material/ReportProblemOutlined';
import { useTranslation } from 'react-i18next';
import type { ILeadItem } from '../../api/client.js';
import { useOpenLead } from '../../hooks/useOpenLead.js';
import { LeadLink } from '../LeadLink.js';
import { withPreviewVersion } from '../../hooks/useLeads.js';
import { RegenerateMvpButton } from '../RegenerateMvpButton.js';
import { GenerateMvpButton } from '../GenerateMvpButton.js';
import { SiteComplexityChip } from '../SiteComplexityChip.js';
import { ScoreChip } from '../ScoreChip.js';
import type { Stage } from '../../theme/theme.js';
import { leadStage } from '../../utils/leadStages.js';
import { AuditFailedActions } from '../AuditFailedActions.js';
import { isAuditFailed } from '../../utils/auditFailure.js';
import { useLanguageStore } from '../../store/useLanguageStore.js';
import { formatDate } from '../../i18n/languages.js';
import { isDashboardNiche } from '../../i18n/niches.js';
import { criticalIssueFields } from '../../utils/completeness.js';

interface KanbanCardProps {
  lead: ILeadItem;
  stage: Stage;
}

export const KanbanCard: React.FC<KanbanCardProps> = ({ lead, stage }) => {
  const openLead = useOpenLead();
  const { t } = useTranslation();
  const { language } = useLanguageStore();

  return (
    <Card
      sx={{
        p: 1.5,
        display: 'flex',
        flexDirection: 'column',
        gap: 1.25,
        transition: 'border-color 0.15s ease',
        '&:hover': { borderColor: 'border.strong' },
        ...((stage === 'needs_approval' || stage === 'rejected') && {
          boxShadow: (theme) => `inset 2px 0 0 ${theme.palette.stage[stage]}`,
        }),
      }}
    >
      {/* Card Title & Score */}
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <Box sx={{ pr: 1 }}>
          <Typography
            variant="subtitle2"
            sx={{ lineHeight: 1.3, color: 'text.primary' }}
          >
            <LeadLink leadId={lead.id}>{lead.businessName}</LeadLink>
          </Typography>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mt: 0.5 }}>
            <Typography
              variant="caption"
              sx={{ color: 'text.secondary', wordBreak: 'break-all' }}
            >
              {lead.domain}
            </Typography>
            <Tooltip title={t('kanban.openWebsite')}>
              <IconButton
                size="small"
                href={lead.originalUrl}
                target="_blank"
                rel="noopener noreferrer"
                sx={{ p: 0.2 }}
              >
                <OpenInNewIcon sx={{ fontSize: 13, color: 'text.secondary' }} />
              </IconButton>
            </Tooltip>
          </Box>
        </Box>

        {lead.totalScore !== undefined && (
          <ScoreChip score={lead.totalScore} />
        )}
      </Box>

      {/* Metadata chips */}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        <Chip
          label={isDashboardNiche(lead.niche) ? t(`niches.${lead.niche}`) : lead.niche}
          size="small"
          variant="outlined"
        />
        <SiteComplexityChip complexity={lead.siteComplexity} />
        {lead.city && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.3, color: 'text.secondary' }}>
            <LocationOnOutlinedIcon sx={{ fontSize: 14 }} />
            <Typography variant="caption">{lead.city}</Typography>
          </Box>
        )}
      </Box>

      {/* Banner Thumbnail (if generated) */}
      {lead.comparisonBannerUrl && (
        <Box
          component="img"
          src={withPreviewVersion(lead.comparisonBannerUrl, lead.mvpGeneratedAt)}
          alt={t('kanban.comparisonBanner')}
          sx={{
            width: '100%',
            height: 70,
            objectFit: 'cover',
            borderRadius: 1,
            border: '1px solid',
            borderColor: 'divider',
          }}
        />
      )}

      {/* Last MVP generation failure (REV-31); the operator can retry */}
      {lead.generationError && lead.status !== 'GENERATING' && (
        <Tooltip title={lead.generationError}>
          <Chip
            icon={<ErrorOutlineIcon sx={{ fontSize: 14 }} />}
            label={t('kanban.generationFailed')}
            size="small"
            color="error"
            variant="outlined"
            sx={{ alignSelf: 'flex-start' }}
          />
        </Tooltip>
      )}

      {/* The site could not be audited (REV-44); the reason is in the tooltip */}
      {isAuditFailed(lead) && (
        <Tooltip title={lead.auditError ?? ''}>
          <Chip
            icon={<ErrorOutlineIcon sx={{ fontSize: 14 }} />}
            label={t('auditFailure.chip')}
            size="small"
            color="error"
            variant="outlined"
            sx={{ alignSelf: 'flex-start' }}
          />
        </Tooltip>
      )}

      {/* Critical business data the MVP lost or changed (REV-36) */}
      {lead.status !== 'GENERATING' && criticalIssueFields(null, lead.completeness).length > 0 && (
        <Tooltip
          title={t('completeness.kanbanTooltip', {
            fields: criticalIssueFields(null, lead.completeness)
              .map((field) => t(`completeness.fields.${field}`))
              .join(', '),
          })}
        >
          <Chip
            icon={<ReportProblemOutlinedIcon sx={{ fontSize: 14 }} />}
            label={t('completeness.kanbanChip')}
            size="small"
            color="warning"
            variant="outlined"
            sx={{ alignSelf: 'flex-start' }}
          />
        </Tooltip>
      )}

      {/* Action Footer */}
      <Box
        sx={{
          pt: 1,
          borderTop: '1px solid',
          borderColor: 'divider',
          display: 'flex',
          alignItems: 'center',
          gap: 0.5,
        }}
      >
        <Typography
          variant="caption"
          sx={{
            color: "text.secondary",
            mr: 'auto'
          }}>
          {formatDate(lead.createdAt, language, {
            day: 'numeric',
            month: 'short',
          })}
        </Typography>

        {leadStage(lead.status) === 'needs_approval' && (
          <Button
            variant="contained"
            color="warning"
            size="small"
            startIcon={<AutoAwesomeIcon sx={{ fontSize: 15 }} />}
            onClick={() => openLead(lead.id)}
          >
            {t('kanban.hitlReview')}
          </Button>
        )}

        {lead.status === 'QUEUED' && (
          <Chip
            label={t('kanban.queued')}
            size="small"
          />
        )}

        {lead.status === 'AUDITING' && (
          <Chip
            label={t('kanban.auditing')}
            size="small"
            color="info"
            variant="outlined"
          />
        )}

        {isAuditFailed(lead) && <AuditFailedActions lead={lead} />}

        {lead.status === 'AUDITED' && <GenerateMvpButton lead={lead} />}

        {lead.status === 'GENERATING' && (
          <Chip
            label={t('kanban.generating')}
            size="small"
            color="warning"
            variant="outlined"
          />
        )}

        {leadStage(lead.status) === 'rejected' && (
          <Chip
            label={t('kanban.rejected')}
            size="small"
            color="error"
            variant="outlined"
          />
        )}

        {lead.previewUrl && leadStage(lead.status) !== 'needs_approval' && (
          <Button
            size="small"
            variant="outlined"
            color="primary"
            href={withPreviewVersion(lead.previewUrl, lead.mvpGeneratedAt)}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('kanban.openMvp')}
          </Button>
        )}

        <RegenerateMvpButton lead={lead} />
      </Box>
    </Card>
  );
};
