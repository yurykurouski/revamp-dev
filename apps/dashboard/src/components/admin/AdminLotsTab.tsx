import React, { useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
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
import { LOT_STATUSES, type LotStatus } from '@revamp/shared-types';
import { canLotTransition, LOT_ADMIN_OPENABLE } from '@revamp/validation';
import { useAdminLots, useOpenLot, useWithdrawLot } from '../../hooks/useAdmin.js';
import { formatDateTime, formatMoney } from '../../i18n/languages.js';
import { useLanguageStore } from '../../store/useLanguageStore.js';
import { marketErrorMessage } from '../../utils/marketErrors.js';
import { nicheLabel } from '../../utils/marketFormat.js';

const STATUS_COLOR: Record<LotStatus, 'default' | 'info' | 'success' | 'warning'> = {
  DRAFT: 'default',
  OPEN: 'success',
  RESERVED: 'warning',
  SOLD: 'info',
  WITHDRAWN: 'default',
};
const PAGE_SIZE = 20;

/**
 * The platform's lots (REV-232): open a draft at the next release slot, withdraw one that can still change. The admin
 * list shows business ids, never names: it is the platform's own data.
 */
export const AdminLotsTab: React.FC = () => {
  const { t } = useTranslation();
  const language = useLanguageStore((s) => s.language);
  const [status, setStatus] = useState<LotStatus | undefined>();
  const [page, setPage] = useState(1);
  const lots = useAdminLots({ status, page, limit: PAGE_SIZE });
  const open = useOpenLot();
  const withdraw = useWithdrawLot();
  const [notice, setNotice] = useState<{ severity: 'success' | 'error'; text: string } | null>(
    null,
  );
  const [withdrawing, setWithdrawing] = useState<string | null>(null);

  const openLot = (id: string) => {
    setNotice(null);
    open.mutate(id, {
      onSuccess: (lot) => {
        const releaseAt = (lot as { releaseAt?: string }).releaseAt;
        if (releaseAt)
          setNotice({
            severity: 'success',
            text: t('admin.lots.opened', { date: formatDateTime(releaseAt, language) }),
          });
      },
      onError: (error) => setNotice({ severity: 'error', text: marketErrorMessage(t, error) }),
    });
  };

  const confirmWithdraw = () => {
    const id = withdrawing;
    setWithdrawing(null);
    if (!id) return;
    setNotice(null);
    withdraw.mutate(id, {
      onSuccess: () => setNotice({ severity: 'success', text: t('admin.lots.withdrawn') }),
      onError: (error) => setNotice({ severity: 'error', text: marketErrorMessage(t, error) }),
    });
  };

  const busy = open.isPending || withdraw.isPending;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <TextField
        select
        size="small"
        name="status"
        value={status ?? ''}
        onChange={(event) => {
          setStatus((event.target.value || undefined) as LotStatus | undefined);
          setPage(1);
        }}
        slotProps={{
          select: { native: true },
          htmlInput: { 'aria-label': t('admin.lots.status') },
        }}
        sx={{ width: 200 }}
      >
        <option value="">{t('admin.lots.allStatuses')}</option>
        {LOT_STATUSES.map((s) => (
          <option key={s} value={s}>
            {t(`admin.lots.statuses.${s}`)}
          </option>
        ))}
      </TextField>
      {notice && <Alert severity={notice.severity}>{notice.text}</Alert>}

      {lots.isPending ? (
        <Skeleton variant="rounded" height={120} />
      ) : lots.isError ? (
        <Alert severity="error">{marketErrorMessage(t, lots.error)}</Alert>
      ) : lots.data.items.length === 0 ? (
        <Typography
          sx={{
            color: 'text.secondary',
          }}
        >
          {t('admin.lots.empty')}
        </Typography>
      ) : (
        <Box sx={{ overflowX: 'auto' }}>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>{t('admin.lots.niche')}</TableCell>
                <TableCell>{t('admin.lots.city')}</TableCell>
                <TableCell>{t('admin.lots.band')}</TableCell>
                <TableCell>{t('admin.lots.auditPrice')}</TableCell>
                <TableCell>{t('admin.lots.currentPrice')}</TableCell>
                <TableCell>{t('admin.lots.status')}</TableCell>
                <TableCell>{t('admin.lots.release')}</TableCell>
                <TableCell>{t('admin.lots.business')}</TableCell>
                <TableCell align="right">{t('admin.lots.actions')}</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {lots.data.items.map((lot) => (
                <TableRow key={lot._id} data-testid="admin-lot-row">
                  <TableCell>{nicheLabel(t, lot.niche)}</TableCell>
                  <TableCell>{lot.city}</TableCell>
                  <TableCell>{lot.band}</TableCell>
                  <TableCell>{formatMoney(lot.priceCents, lot.currency, language)}</TableCell>
                  <TableCell data-testid="admin-lot-current-price">
                    {lot.currentPriceCents === undefined
                      ? ''
                      : formatMoney(lot.currentPriceCents, lot.currency, language)}
                  </TableCell>
                  <TableCell>
                    <Chip
                      size="small"
                      color={STATUS_COLOR[lot.status]}
                      label={t(`admin.lots.statuses.${lot.status}`)}
                    />
                  </TableCell>
                  <TableCell>
                    {lot.releaseAt ? formatDateTime(lot.releaseAt, language) : ''}
                  </TableCell>
                  <TableCell sx={{ fontFamily: 'monospace', fontSize: '0.75rem' }}>
                    {lot.businessId}
                  </TableCell>
                  <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                    {LOT_ADMIN_OPENABLE.includes(lot.status) && (
                      <Button size="small" disabled={busy} onClick={() => openLot(lot._id)}>
                        {t('admin.lots.open')}
                      </Button>
                    )}
                    {canLotTransition(lot.status, 'WITHDRAWN') && (
                      <Button
                        size="small"
                        color="error"
                        disabled={busy}
                        onClick={() => setWithdrawing(lot._id)}
                      >
                        {t('admin.lots.withdraw')}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      )}
      {lots.data && lots.data.pagination.totalPages > 1 && (
        <Pagination
          count={lots.data.pagination.totalPages}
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

      <Dialog
        open={withdrawing !== null}
        onClose={() => setWithdrawing(null)}
        aria-labelledby="withdraw-lot-title"
      >
        <DialogTitle id="withdraw-lot-title">{t('admin.lots.withdrawTitle')}</DialogTitle>
        <DialogContent>
          <DialogContentText>{t('admin.lots.withdrawBody')}</DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setWithdrawing(null)}>{t('admin.lots.cancel')}</Button>
          <Button color="error" variant="contained" onClick={confirmWithdraw}>
            {t('admin.lots.withdrawConfirm')}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};
