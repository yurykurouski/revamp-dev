import React from 'react';
import { Box } from '@mui/material';
import PendingActionsIcon from '@mui/icons-material/PendingActions';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import ScheduleIcon from '@mui/icons-material/Schedule';
import SendIcon from '@mui/icons-material/Send';
import MarkEmailReadIcon from '@mui/icons-material/MarkEmailRead';
import TouchAppIcon from '@mui/icons-material/TouchApp';
import WhatshotIcon from '@mui/icons-material/Whatshot';
import BlockIcon from '@mui/icons-material/Block';
import { ILeadItem } from '../api/client.js';
import type { Stage } from '../theme/theme.js';
import { groupLeadsByStage } from '../utils/leadStages.js';
import { KanbanColumn } from './kanban/KanbanColumn.js';

interface KanbanColumnConfig {
  id: Stage;
  icon: React.ReactNode;
}

// One column per pipeline stage; the statuses in each come from LEAD_STATUS_STAGE (REV-62)
const COLUMNS: KanbanColumnConfig[] = [
  { id: 'queued', icon: <PendingActionsIcon sx={{ fontSize: 18 }} /> },
  { id: 'needs_approval', icon: <AutoAwesomeIcon sx={{ fontSize: 18 }} /> },
  { id: 'scheduled', icon: <ScheduleIcon sx={{ fontSize: 18 }} /> },
  { id: 'sent', icon: <SendIcon sx={{ fontSize: 18 }} /> },
  { id: 'opened', icon: <MarkEmailReadIcon sx={{ fontSize: 18 }} /> },
  { id: 'clicked', icon: <TouchAppIcon sx={{ fontSize: 18 }} /> },
  { id: 'engaged', icon: <WhatshotIcon sx={{ fontSize: 18 }} /> },
  { id: 'rejected', icon: <BlockIcon sx={{ fontSize: 18 }} /> },
];

interface KanbanBoardProps {
  leads: ILeadItem[];
}

export const KanbanBoard: React.FC<KanbanBoardProps> = ({ leads }) => {
  const byStage = groupLeadsByStage(leads);

  return (
    <Box
      data-testid="kanban-board"
      sx={{
        display: 'flex',
        gap: 1.5,
        overflowX: 'auto',
        pb: 3,
        pt: 1,
        minHeight: 'calc(100vh - 280px)',
        alignItems: 'flex-start',
      }}
    >
      {COLUMNS.map((col) => (
        <KanbanColumn key={col.id} id={col.id} icon={col.icon} leads={byStage[col.id]} />
      ))}
    </Box>
  );
};
