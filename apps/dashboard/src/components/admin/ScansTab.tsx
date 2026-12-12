import React, { useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  Pagination,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import type { NicheType, ScanStatus } from '@revamp/shared-types';
import { CreateScanSchema } from '@revamp/validation';
import { useScans, useStartScan } from '../../hooks/useAdmin.js';
import { formatDateTime } from '../../i18n/languages.js';
import { NICHES } from '../../i18n/niches.js';
import { useLanguageStore } from '../../store/useLanguageStore.js';
import { marketErrorMessage } from '../../utils/marketErrors.js';
import { nicheLabel } from '../../utils/marketFormat.js';

const STATUS_COLOR: Record<ScanStatus, 'default' | 'info' | 'success' | 'error'> = {
  QUEUED: 'default',
  RUNNING: 'info',
  DONE: 'success',
  FAILED: 'error',
};
const PAGE_SIZE = 20;

/** Platform scans (REV-237): the list refreshes by itself while one is queued or running, and a form starts one */
export const ScansTab: React.FC = () => {
  const { t } = useTranslation();
  const language = useLanguageStore((s) => s.language);
  const [page, setPage] = useState(1);
  const scans = useScans({ page, limit: PAGE_SIZE });
  const start = useStartScan();
  const [niche, setNiche] = useState<NicheType>('dental');
  const [city, setCity] = useState('');
  const [notice, setNotice] = useState<{ severity: 'success' | 'error'; text: string } | null>(
    null,
  );

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const parsed = CreateScanSchema.safeParse({ niche, city });
    if (!parsed.success) {
      setNotice({ severity: 'error', text: t('admin.scans.cityRequired') });
      return;
    }
    setNotice(null);
    start.mutate(parsed.data, {
      onSuccess: () => {
        setCity('');
        setPage(1);
        setNotice({ severity: 'success', text: t('admin.scans.started') });
      },
      onError: (error) => setNotice({ severity: 'error', text: marketErrorMessage(t, error) }),
    });
  };

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <Box
        component="form"
        onSubmit={submit}
        noValidate
        aria-label={t('admin.scans.startTitle')}
        sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap', alignItems: 'center' }}
      >
        <TextField
          select
          size="small"
          value={niche}
          onChange={(event) => setNiche(event.target.value as NicheType)}
          slotProps={{
            select: { native: true },
            htmlInput: { 'aria-label': t('admin.scans.niche') },
          }}
        >
          {NICHES.map((n) => (
            <option key={n} value={n}>
              {t(`niches.${n}`)}
            </option>
          ))}
        </TextField>
        <TextField
          size="small"
          label={t('admin.scans.city')}
          value={city}
          onChange={(event) => setCity(event.target.value)}
          slotProps={{ htmlInput: { maxLength: 100 } }}
        />
        <Button type="submit" variant="contained" size="small" disabled={start.isPending}>
          {t('admin.scans.start')}
        </Button>
      </Box>
      {notice && <Alert severity={notice.severity}>{notice.text}</Alert>}

      {scans.isPending ? (
        <Skeleton variant="rounded" height={120} />
      ) : scans.isError ? (
        <Alert severity="error">{marketErrorMessage(t, scans.error)}</Alert>
      ) : scans.data.items.length === 0 ? (
        <Typography
          sx={{
            color: 'text.secondary',
          }}
        >
          {t('admin.scans.empty')}
        </Typography>
      ) : (
        <Box sx={{ overflowX: 'auto' }}>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>{t('admin.scans.created')}</TableCell>
                <TableCell>{t('admin.scans.niche')}</TableCell>
                <TableCell>{t('admin.scans.city')}</TableCell>
                <TableCell>{t('admin.scans.trigger')}</TableCell>
                <TableCell>{t('admin.scans.status')}</TableCell>
                <TableCell align="right">{t('admin.scans.found')}</TableCell>
                <TableCell align="right">{t('admin.scans.eligible')}</TableCell>
                <TableCell align="right">{t('admin.scans.audited')}</TableCell>
                <TableCell align="right">{t('admin.scans.skipped')}</TableCell>
                <TableCell align="right">{t('admin.scans.lots')}</TableCell>
                <TableCell>{t('admin.scans.error')}</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {scans.data.items.map((scan) => (
                <TableRow key={scan._id} data-testid="scan-row">
                  <TableCell>{formatDateTime(scan.createdAt, language)}</TableCell>
                  <TableCell>{nicheLabel(t, scan.niche)}</TableCell>
                  <TableCell>{scan.city}</TableCell>
                  <TableCell>{t(`admin.scans.triggers.${scan.trigger}`)}</TableCell>
                  <TableCell>
                    <Chip
                      size="small"
                      color={STATUS_COLOR[scan.status]}
                      label={t(`admin.scans.statuses.${scan.status}`)}
                    />
                  </TableCell>
                  <TableCell align="right">{scan.counts.found}</TableCell>
                  <TableCell align="right">{scan.counts.eligible}</TableCell>
                  <TableCell align="right">{scan.counts.audited}</TableCell>
                  <TableCell align="right">{scan.counts.skipped}</TableCell>
                  <TableCell align="right">{scan.counts.lots}</TableCell>
                  <TableCell>{scan.error ?? ''}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      )}
      {scans.data && scans.data.pagination.totalPages > 1 && (
        <Pagination
          count={scans.data.pagination.totalPages}
          page={page}
          onChange={(_event, next) => setPage(next)}
          aria-label={t('admin.pages')}
          getItemAriaLabel={(type, n) =>
            type === 'page'
              ? t('market.pageNumber', { page: n })
              : type === 'previous'
                ? t('market.previousPage')
                : type === 'next'
                  ? t('market.nextPage')
                  : ''
          }
        />
      )}
    </Box>
  );
};
