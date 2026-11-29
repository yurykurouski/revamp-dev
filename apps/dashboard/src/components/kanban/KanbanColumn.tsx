import React from 'react';
import { Box, Typography, Chip } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { useTranslation } from 'react-i18next';
import type { ILeadItem } from '../../api/client.js';
import { RADIUS, type Stage } from '../../theme/theme.js';
import { KanbanCard } from './KanbanCard.js';

interface KanbanColumnProps {
  id: Stage;
  icon: React.ReactNode;
  leads: ILeadItem[];
}

export const KanbanColumn: React.FC<KanbanColumnProps> = ({ id, icon, leads }) => {
  const { t } = useTranslation();

  return (
    <Box
      key={id}
      sx={{
        width: 300,
        minWidth: 300,
        backgroundColor: 'surface.sunken',
        borderRadius: `${RADIUS.lg}px`,
        p: 1.25,
        display: 'flex',
        flexDirection: 'column',
        gap: 1.25,
        border: '1px solid',
        borderColor: 'divider',
        // The stage color runs along the top edge of the column
        borderTop: '2px solid',
        borderTopColor: `stage.${id}`,
      }}
    >
      {/* Column Header */}
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          px: 0.5,
          pt: 0.25,
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Box sx={{ color: `stage.${id}`, display: 'flex', alignItems: 'center' }}>
            {icon}
          </Box>
          <Typography variant="subtitle2">
            {t(`kanban.columns.${id}`)}
          </Typography>
        </Box>
        <Chip
          label={leads.length}
          size="small"
          sx={(theme) => ({
            minWidth: 28,
            backgroundColor: alpha(theme.palette.stage[id], theme.palette.mode === 'dark' ? 0.14 : 0.1),
            color: theme.palette.stage[id],
          })}
        />
      </Box>

      {/* Column Cards */}
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        {leads.length === 0 ? (
          <Box
            sx={{
              py: 4,
              textAlign: 'center',
              color: 'text.secondary',
              fontSize: '0.8125rem',
              border: '1px dashed',
              borderColor: 'border.strong',
              borderRadius: 1,
            }}
          >
            {t('kanban.empty')}
          </Box>
        ) : (
          leads.map((lead) => <KanbanCard key={lead.id} lead={lead} stage={id} />)
        )}
      </Box>
    </Box>
  );
};
