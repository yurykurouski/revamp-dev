import React from 'react';
import { Button, CircularProgress, Tooltip } from '@mui/material';
import ManageSearchIcon from '@mui/icons-material/ManageSearch';
import { useTranslation } from 'react-i18next';
import type { DiscoverySearch } from '../../hooks/useDiscoverySearch.js';

/** Offered in the Review and Import footers while there are checked businesses to skip (REV-107) */
export const DiscoverySearchAgainButton: React.FC<{ search: DiscoverySearch }> = ({ search }) => {
  const { t } = useTranslation();
  const { againInput, isStarting, searchAgain } = search;
  if (!againInput) return null;

  return (
    <Tooltip
      title={t('discovery.searchAgainHint', { count: againInput.excludeDomains?.length ?? 0 })}
    >
      <span>
        <Button
          onClick={searchAgain}
          color="inherit"
          disabled={isStarting}
          startIcon={
            isStarting ? <CircularProgress size={18} color="inherit" /> : <ManageSearchIcon />
          }
          sx={{ fontWeight: 600 }}
        >
          {t('discovery.searchAgain')}
        </Button>
      </span>
    </Tooltip>
  );
};
