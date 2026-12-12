import React from 'react';
import { Alert, Box, Button, Typography } from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import { useTranslation } from 'react-i18next';
import type { DiscoverySearch } from '../../hooks/useDiscoverySearch.js';
import { importableIds, summarizeImport } from '../../hooks/useDiscovery.js';
import { DiscoveryDrawerFooter } from '../DiscoveryDrawerFooter.js';
import { DiscoverySearchAgainButton } from './DiscoverySearchAgainButton.js';

/** The Import step: what the last import did, and what to do next */
export const DiscoveryImportStep: React.FC<{ search: DiscoverySearch }> = ({ search }) => {
  const { t } = useTranslation();
  const { importResult, status } = search;
  if (!importResult) return null;
  const summary = summarizeImport(importResult);
  // Candidates the operator left unselected can still be imported
  const remaining = Array.isArray(status?.result?.candidates)
    ? importableIds(status.result.candidates).length
    : 0;
  const stats = [
    { key: 'imported', value: summary.imported, color: 'success.main' },
    { key: 'skipped', value: summary.skipped + summary.unavailable, color: 'text.primary' },
    {
      key: 'failed',
      value: summary.failed,
      color: summary.failed > 0 ? 'error.main' : 'text.primary',
    },
  ] as const;

  return (
    <>
      <Box
        sx={{
          flexGrow: 1,
          minHeight: 0,
          overflowY: 'auto',
          px: 3,
          py: 3,
          display: 'flex',
          flexDirection: 'column',
          gap: 2.5,
        }}
      >
        {search.searchAgainError && <Alert severity="error">{search.searchAgainError}</Alert>}
        <Alert severity={summary.failed > 0 ? 'warning' : 'success'}>
          {t('discovery.importDone', { imported: summary.imported })}
          {summary.skipped > 0 && ` ${t('discovery.importSkipped', { skipped: summary.skipped })}`}
          {summary.unavailable > 0 &&
            ` ${t('discovery.importUnavailable', { count: summary.unavailable })}`}
          {summary.failed > 0 && ` ${t('discovery.importFailedCount', { failed: summary.failed })}`}
        </Alert>
        <Box
          component="dl"
          sx={{ m: 0, display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 1.5 }}
        >
          {stats.map((s) => (
            <Box
              key={s.key}
              sx={{ p: 2, border: '1px solid', borderColor: 'divider', borderRadius: 1 }}
            >
              <Typography
                component="dt"
                variant="caption"
                sx={{
                  color: 'text.secondary',
                }}
              >
                {t(`discovery.importStats.${s.key}`)}
              </Typography>
              <Typography
                component="dd"
                variant="h5"
                sx={{ m: 0, fontWeight: 700, color: s.color, fontVariantNumeric: 'tabular-nums' }}
              >
                {s.value}
              </Typography>
            </Box>
          ))}
        </Box>
        {summary.imported > 0 && (
          <Typography
            variant="body2"
            sx={{
              color: 'text.secondary',
            }}
          >
            {t('discovery.importNextHint')}
          </Typography>
        )}
      </Box>
      <DiscoveryDrawerFooter>
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
          {remaining > 0 && (
            <Button onClick={search.backToReview} color="inherit" sx={{ fontWeight: 600 }}>
              {t('discovery.reviewRemaining', { count: remaining })}
            </Button>
          )}
          <DiscoverySearchAgainButton search={search} />
          <Button
            onClick={search.changeSearch}
            color="inherit"
            startIcon={<SearchIcon />}
            sx={{ fontWeight: 600 }}
          >
            {t('discovery.newSearch')}
          </Button>
        </Box>
        <Button variant="contained" onClick={search.close} sx={{ px: 3 }}>
          {t('discovery.done')}
        </Button>
      </DiscoveryDrawerFooter>
    </>
  );
};
