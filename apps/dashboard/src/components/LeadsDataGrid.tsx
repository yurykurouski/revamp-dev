import React from 'react';
import { Box, Chip, Button, IconButton, Tooltip, Typography } from '@mui/material';
import { DataGrid, GridColDef, GridRenderCellParams } from '@mui/x-data-grid';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import VisibilityIcon from '@mui/icons-material/Visibility';
import { isKnownLeadStatus, LEAD_STATUS_CHIP_COLOR } from '../utils/leadStages.js';
import { ILeadItem } from '../api/client.js';
import { SiteComplexityChip } from './SiteComplexityChip.js';
import { OfferKindChip } from './OfferKindChip.js';
import { ScoreChip } from './ScoreChip.js';
import { ContactRightChip } from './ContactRightChip.js';
import { AuditFailedActions } from './AuditFailedActions.js';
import { isAuditFailed } from '../utils/auditFailure.js';
import { useOpenLead } from '../hooks/useOpenLead.js';
import { LeadLink } from './LeadLink.js';
import { useLeadFilterStore } from '../store/useLeadFilterStore.js';
import { useTranslation } from 'react-i18next';
import { useLanguageStore } from '../store/useLanguageStore.js';
import { formatDate } from '../i18n/languages.js';
import { NICHE_EMOJI, isDashboardNiche } from '../i18n/niches.js';
import { tableLabel } from '../utils/tableLabel.js';

/**
 * Column widths of the All leads table (REV-252). The fixed columns plus the business name's minimum must fit the grid at a
 * 1440 px window (1440 − rail − page padding − border ≈ 1318 px), so the Actions column is never cut off; the business name
 * takes every pixel left over. Contact right keeps 170 px for its compact chip (REV-229).
 */
export const LEADS_GRID_WIDTHS = {
  businessMin: 240,
  niche: 128,
  status: 160,
  score: 98,
  siteComplexity: 134,
  city: 80,
  contactRight: 170,
  createdAt: 120,
  actions: 178,
} as const;

/** The business name takes the width the fixed columns leave (happy-dom has no layout, so a test reads this). */
export const LEADS_GRID_BUSINESS_LAYOUT = {
  flex: 1.5,
  minWidth: LEADS_GRID_WIDTHS.businessMin,
} as const;

interface LeadsDataGridProps {
  leads: ILeadItem[];
  isLoading?: boolean;
}

export const LeadsDataGrid: React.FC<LeadsDataGridProps> = ({ leads, isLoading }) => {
  const openLead = useOpenLead();
  const { page, pageSize, setPage, setPageSize } = useLeadFilterStore();
  const { t } = useTranslation();
  const { language } = useLanguageStore();

  const columns: GridColDef<ILeadItem>[] = [
    {
      field: 'businessName',
      headerName: t('grid.company'),
      ...LEADS_GRID_BUSINESS_LAYOUT,
      renderCell: (params: GridRenderCellParams<ILeadItem>) => (
        <Box
          sx={{
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            height: '100%',
          }}
        >
          <Typography
            variant="body2"
            sx={{ fontWeight: 600, color: 'text.primary', lineHeight: 1.2 }}
          >
            <LeadLink leadId={params.row.id}>{params.row.businessName}</LeadLink>
          </Typography>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
              {params.row.domain}
            </Typography>
            <Tooltip title={t('grid.openOriginal')}>
              <IconButton
                size="small"
                href={params.row.originalUrl}
                target="_blank"
                rel="noopener noreferrer"
                sx={{ p: 0.2 }}
              >
                <OpenInNewIcon sx={{ fontSize: 12, color: 'text.secondary' }} />
              </IconButton>
            </Tooltip>
          </Box>
        </Box>
      ),
    },
    {
      field: 'niche',
      headerName: t('grid.niche'),
      width: LEADS_GRID_WIDTHS.niche,
      renderCell: (params: GridRenderCellParams<ILeadItem>) => {
        const niche = params.row.niche;
        if (!isDashboardNiche(niche)) {
          return <Chip label={niche} size="small" variant="outlined" sx={{ fontWeight: 500 }} />;
        }
        const { label, tooltip } = tableLabel(
          t(`grid.short.niches.${niche}`),
          t(`niches.${niche}`),
        );
        const chip = (
          <Chip
            label={`${NICHE_EMOJI[niche]} ${label}`}
            size="small"
            variant="outlined"
            sx={{ fontWeight: 500 }}
          />
        );
        return tooltip ? <Tooltip title={tooltip}>{chip}</Tooltip> : chip;
      },
    },
    {
      field: 'status',
      headerName: t('grid.status'),
      width: LEADS_GRID_WIDTHS.status,
      renderCell: (params: GridRenderCellParams<ILeadItem>) => {
        const status = params.row.status;
        // A status the dashboard does not know (e.g. from a newer API) is shown as is
        const known = isKnownLeadStatus(status);
        const { label, tooltip: fullLabel } = known
          ? tableLabel(t(`grid.short.statuses.${status}`), t(`statuses.${status}`))
          : { label: status, tooltip: null };
        const chip = (
          <Chip
            label={label}
            size="small"
            color={known ? LEAD_STATUS_CHIP_COLOR[status] : 'default'}
          />
        );
        // REV-44: the reason a failed audit failed is in the tooltip; otherwise a shortened label's full text (REV-290)
        const tooltip =
          isAuditFailed(params.row) && params.row.auditError ? params.row.auditError : fullLabel;
        return tooltip ? <Tooltip title={tooltip}>{chip}</Tooltip> : chip;
      },
    },
    {
      field: 'totalScore',
      headerName: t('grid.score'),
      width: LEADS_GRID_WIDTHS.score,
      renderCell: (params: GridRenderCellParams<ILeadItem>) => {
        const score = params.row.totalScore;
        if (score === undefined) {
          return (
            <Typography
              variant="caption"
              sx={{
                color: 'text.secondary',
              }}
            >
              —
            </Typography>
          );
        }
        return <ScoreChip score={score} />;
      },
    },
    {
      field: 'siteComplexity',
      headerName: t('siteComplexity.label'),
      width: LEADS_GRID_WIDTHS.siteComplexity,
      renderCell: (params: GridRenderCellParams<ILeadItem>) =>
        params.row.siteComplexity && params.row.siteComplexity !== 'UNKNOWN' ? (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
            <SiteComplexityChip complexity={params.row.siteComplexity} short />
            <OfferKindChip
              kind={params.row.offer?.kind}
              reasons={params.row.offer?.reasons}
              short
            />
          </Box>
        ) : (
          <Typography
            variant="caption"
            sx={{
              color: 'text.secondary',
            }}
          >
            —
          </Typography>
        ),
    },
    {
      field: 'city',
      headerName: t('grid.city'),
      width: LEADS_GRID_WIDTHS.city,
      renderCell: (params: GridRenderCellParams<ILeadItem>) => (
        <Typography
          variant="body2"
          sx={{
            color: 'text.secondary',
          }}
        >
          {params.row.city || '—'}
        </Typography>
      ),
    },
    {
      field: 'contactRight',
      headerName: t('contactRight.column'),
      width: LEADS_GRID_WIDTHS.contactRight,
      // Sorted by the expiry date; a lead without a right sorts last
      valueGetter: (_value, row) =>
        row.contactRight ? new Date(row.contactRight.expiresAt).getTime() : null,
      renderCell: (params: GridRenderCellParams<ILeadItem>) => (
        <ContactRightChip right={params.row.contactRight} variant="compact" />
      ),
    },
    {
      field: 'createdAt',
      headerName: t('grid.dateAdded'),
      width: LEADS_GRID_WIDTHS.createdAt,
      renderCell: (params: GridRenderCellParams<ILeadItem>) => (
        <Typography
          variant="body2"
          sx={{
            color: 'text.secondary',
          }}
        >
          {formatDate(params.row.createdAt, language, {
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
          })}
        </Typography>
      ),
    },
    {
      field: 'actions',
      headerName: t('grid.actions'),
      width: LEADS_GRID_WIDTHS.actions,
      sortable: false,
      renderCell: (params: GridRenderCellParams<ILeadItem>) => {
        const isNeedsApproval = params.row.status === 'NEEDS_APPROVAL';
        return (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            {isAuditFailed(params.row) ? (
              <AuditFailedActions lead={params.row} compact />
            ) : isNeedsApproval ? (
              <Button
                variant="contained"
                color="warning"
                size="small"
                startIcon={<AutoAwesomeIcon sx={{ fontSize: 14 }} />}
                onClick={() => openLead(params.row.id)}
              >
                {t('grid.hitlReview')}
              </Button>
            ) : params.row.previewUrl ? (
              <Button
                variant="outlined"
                color="primary"
                size="small"
                startIcon={<VisibilityIcon sx={{ fontSize: 14 }} />}
                href={params.row.previewUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                {t('grid.mvpDemo')}
              </Button>
            ) : (
              <Typography
                variant="caption"
                sx={{
                  color: 'text.secondary',
                }}
              >
                {t('grid.processing')}
              </Typography>
            )}
          </Box>
        );
      },
    },
  ];

  return (
    <Box sx={{ width: '100%' }}>
      <DataGrid
        rows={leads}
        columns={columns}
        loading={isLoading}
        paginationModel={{ page, pageSize }}
        onPaginationModelChange={(model) => {
          setPage(model.page);
          setPageSize(model.pageSize);
        }}
        pageSizeOptions={[5, 10, 25]}
        disableRowSelectionOnClick
        // A row opens the lead (REV-76); links and buttons inside it keep their own action
        onRowClick={(params, event) => {
          if ((event.target as HTMLElement).closest('a, button')) return;
          openLead(String(params.id));
        }}
        sx={{ '& .MuiDataGrid-row': { cursor: 'pointer' } }}
        autoHeight
      />
    </Box>
  );
};
