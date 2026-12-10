import React from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import type { IOwnerAuditSummary } from '@revamp/shared-types';
import { ScoreChip } from '../ScoreChip.js';

const SCORE_ROWS = [
  ['total', 'ownerCheck.audit.total'],
  ['design', 'ownerCheck.audit.design'],
  ['accessibility', 'ownerCheck.audit.accessibility'],
  ['performance', 'ownerCheck.audit.performance'],
  ['standards', 'ownerCheck.audit.standards'],
] as const;

const Row: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2 }}>
    <Typography variant="body2">{label}</Typography>
    {children}
  </Box>
);

/**
 * The measured results of the owner's site (REV-259): only what the audit measured, deterministically. A value that was
 * not measured is left out, never shown as a zero (REV-100).
 */
export const OwnerAuditSummary: React.FC<{ audit: IOwnerAuditSummary }> = ({ audit }) => {
  const { t } = useTranslation();
  if (audit.status !== 'COMPLETED' || !audit.scores) return null;
  const scores = audit.scores;
  const { lcp, cls } = audit.webVitals ?? {};
  return (
    <Stack spacing={1} component="section" aria-label={t('ownerCheck.audit.title')}>
      <Typography variant="subtitle1" component="h2">
        {t('ownerCheck.audit.title')}
      </Typography>
      {SCORE_ROWS.map(([key, label]) => {
        const value = scores[key];
        return value === undefined ? null : (
          <Row key={key} label={t(label)}>
            <ScoreChip score={value} />
          </Row>
        );
      })}
      {lcp !== undefined && (
        <Row label={t('ownerCheck.audit.lcp')}>
          <Typography variant="body2">{`${(lcp / 1000).toFixed(1)} s`}</Typography>
        </Row>
      )}
      {cls !== undefined && (
        <Row label={t('ownerCheck.audit.cls')}>
          <Typography variant="body2">{cls.toFixed(2)}</Typography>
        </Row>
      )}
    </Stack>
  );
};
