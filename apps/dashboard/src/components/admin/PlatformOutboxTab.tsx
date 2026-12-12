import React, { useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Pagination,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import type { IPlatformEmailView, Serialized } from '@revamp/shared-types';
import { usePlatformEmails } from '../../hooks/useAdmin.js';
import { formatDateTime } from '../../i18n/languages.js';
import { useLanguageStore } from '../../store/useLanguageStore.js';
import { marketErrorMessage } from '../../utils/marketErrors.js';

const PAGE_SIZE = 20;

/** The first http(s) URL of a text; the confirmation link the admin copies instead of reading it off the screen */
const firstLink = (text: string): string | undefined => /https?:\/\/\S+/.exec(text)?.[0];

/**
 * The platform outbox (REV-255): mail the platform would send, recorded and never delivered. Every row says so. A message
 * opens as plain text only: its HTML body is never rendered, so a stored message cannot inject anything into the page.
 */
export const PlatformOutboxTab: React.FC = () => {
  const { t } = useTranslation();
  const language = useLanguageStore((s) => s.language);
  const [page, setPage] = useState(1);
  const emails = usePlatformEmails({ page, limit: PAGE_SIZE });
  const [open, setOpen] = useState<Serialized<IPlatformEmailView> | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const link = open ? firstLink(open.text) : undefined;
  const close = () => {
    setOpen(null);
    setCopyError(null);
  };
  const copy = (text: string) => {
    setCopyError(null);
    // `navigator.clipboard` is missing on an insecure page; either way the notice says so instead of a silent nothing
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(text))
      .catch((error: unknown) =>
        setCopyError(
          t('admin.outbox.copyFailed', {
            error: error instanceof Error ? error.message : String(error),
          }),
        ),
      );
  };

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <Alert severity="info">{t('admin.outbox.simulatedNote')}</Alert>
      {emails.isPending ? (
        <Skeleton variant="rounded" height={120} />
      ) : emails.isError ? (
        <Alert severity="error">{marketErrorMessage(t, emails.error)}</Alert>
      ) : emails.data.items.length === 0 ? (
        <Typography sx={{ color: 'text.secondary' }}>{t('admin.outbox.empty')}</Typography>
      ) : (
        <Box sx={{ overflowX: 'auto' }}>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>{t('admin.outbox.date')}</TableCell>
                <TableCell>{t('admin.outbox.to')}</TableCell>
                <TableCell>{t('admin.outbox.subject')}</TableCell>
                <TableCell>{t('admin.outbox.kind')}</TableCell>
                <TableCell>{t('admin.outbox.mode')}</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {emails.data.items.map((mail) => (
                <TableRow
                  key={mail.id}
                  hover
                  data-testid="outbox-row"
                  onClick={() => {
                    setCopyError(null);
                    setOpen(mail);
                  }}
                  sx={{ cursor: 'pointer' }}
                >
                  <TableCell>{formatDateTime(mail.createdAt, language)}</TableCell>
                  <TableCell>{mail.to}</TableCell>
                  <TableCell>{mail.subject}</TableCell>
                  <TableCell>{t(`admin.outbox.kinds.${mail.kind}`)}</TableCell>
                  <TableCell>
                    <Chip
                      size="small"
                      color="warning"
                      variant="outlined"
                      label={t('admin.outbox.simulated')}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      )}
      {emails.data && emails.data.pagination.totalPages > 1 && (
        <Pagination
          count={emails.data.pagination.totalPages}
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
        open={open !== null}
        onClose={close}
        fullWidth
        maxWidth="md"
        aria-labelledby="outbox-dialog-title"
      >
        {open && (
          <>
            <DialogTitle id="outbox-dialog-title">{open.subject}</DialogTitle>
            <DialogContent>
              <Chip
                size="small"
                color="warning"
                variant="outlined"
                label={t('admin.outbox.simulated')}
                sx={{ mb: 1.5 }}
              />
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                {t('admin.outbox.from')}: {open.from}
              </Typography>
              <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1.5 }}>
                {t('admin.outbox.to')}: {open.to}
              </Typography>
              {copyError && (
                <Alert severity="error" sx={{ mb: 1.5 }}>
                  {copyError}
                </Alert>
              )}
              <Box
                component="pre"
                sx={{
                  m: 0,
                  p: 1.5,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  fontFamily: 'monospace',
                  fontSize: '0.8125rem',
                  bgcolor: 'action.hover',
                  borderRadius: 1,
                }}
              >
                {open.text}
              </Box>
            </DialogContent>
            <DialogActions>
              {link && <Button onClick={() => copy(link)}>{t('admin.outbox.copyLink')}</Button>}
              <Button onClick={close}>{t('admin.outbox.close')}</Button>
            </DialogActions>
          </>
        )}
      </Dialog>
    </Box>
  );
};
