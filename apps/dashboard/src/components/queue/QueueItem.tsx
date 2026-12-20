import React from 'react';
import { Box, Chip, ListItemButton, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import type { ILeadItem } from '../../api/client.js';
import { useLanguageStore } from '../../store/useLanguageStore.js';
import { ScoreChip } from '../ScoreChip.js';
import { OfferKindChip } from '../OfferKindChip.js';
import { isAuditFailed } from '../../utils/auditFailure.js';
import { isKnownLeadStatus, LEAD_STATUS_CHIP_COLOR } from '../../utils/leadStages.js';
import { formatAge } from '../../utils/reviewQueue.js';

interface QueueItemProps {
  lead: ILeadItem;
  selected: boolean;
  now: number;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
}

export const QueueItem: React.FC<QueueItemProps> = ({ lead, selected, now, onSelect, onOpen }) => {
  const { t } = useTranslation();
  const language = useLanguageStore((s) => s.language);
  const known = isKnownLeadStatus(lead.status);

  return (
    <ListItemButton
      selected={selected}
      aria-current={selected ? 'true' : undefined}
      data-queue-item={lead.id}
      onClick={() => onSelect(lead.id)}
      onKeyDown={(event) => {
        // Enter on a focused lead opens it, like Enter on the selected lead with nothing focused
        if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey) {
          // ButtonBase turns Enter into a click after onKeyDown (v9: unless defaultMuiPrevented); that Enter already opened the lead
          (event as React.KeyboardEvent & { defaultMuiPrevented?: boolean }).defaultMuiPrevented =
            true;
          event.preventDefault();
          onOpen(lead.id);
        }
      }}
      divider
      sx={{ flexDirection: 'column', alignItems: 'stretch', gap: 0.75, py: 1.75, px: 2.5 }}
    >
      <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1.5 }}>
        <Typography variant="body2" sx={{ fontWeight: 600, minWidth: 0 }} noWrap>
          {lead.businessName}
        </Typography>
        <Typography
          variant="caption"
          sx={{
            color: 'text.secondary',
            flexShrink: 0,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {formatAge(lead.createdAt, now, language)}
        </Typography>
      </Box>
      <Typography
        variant="caption"
        noWrap
        sx={{
          color: 'text.secondary',
        }}
      >
        {[lead.domain, lead.city].filter(Boolean).join(' · ')}
      </Typography>
      <Box sx={{ display: 'flex', gap: 0.75, alignItems: 'center', flexWrap: 'wrap' }}>
        <Chip
          label={known ? t(`statuses.${lead.status}`) : lead.status}
          size="small"
          color={known ? LEAD_STATUS_CHIP_COLOR[lead.status] : 'default'}
        />
        {isAuditFailed(lead) ? (
          <Typography
            variant="caption"
            sx={{
              color: 'text.secondary',
            }}
          >
            {t('queue.auditFailedHint')}
          </Typography>
        ) : (
          typeof lead.totalScore === 'number' && <ScoreChip score={lead.totalScore} />
        )}
        <OfferKindChip kind={lead.offer?.kind} reasons={lead.offer?.reasons} />
      </Box>
    </ListItemButton>
  );
};
