import React, { useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  List,
  ListItem,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import type { IPrivacyEraseResult, IPrivacyLookup, IPrivacyMatch } from '@revamp/shared-types';
import { PrivacyEraseSchema } from '@revamp/validation';
import { ApiError, type PrivacySubjectBody } from '../../api/client.js';
import { usePrivacyErase, usePrivacyExport, usePrivacyLookup } from '../../hooks/useAdmin.js';
import { marketErrorMessage } from '../../utils/marketErrors.js';
import {
  downloadJson,
  privacySubjectBody,
  privacySubjectText,
} from '../../utils/privacySubject.js';

type Collection = IPrivacyMatch['collection'];
const BLOCK_REASONS = ['sole_owner_with_members', 'live_reservations', 'self'] as const;
interface Blocker {
  userId: string;
  reason: (typeof BLOCK_REASONS)[number];
}

/** The accounts a blocked erasure names (`details.blockers` of `PRIVACY_ERASE_BLOCKED`), or none for any other error */
const blockersOf = (error: unknown): Blocker[] => {
  if (!(error instanceof ApiError) || error.code !== 'PRIVACY_ERASE_BLOCKED') return [];
  const list = (error.details as { blockers?: unknown } | undefined)?.blockers;
  return Array.isArray(list)
    ? list.filter(
        (b): b is Blocker =>
          typeof b === 'object' &&
          b !== null &&
          typeof (b as Blocker).userId === 'string' &&
          (BLOCK_REASONS as readonly unknown[]).includes((b as Blocker).reason),
      )
    : [];
};

/**
 * Data-subject requests (REV-295): look an email address or a domain up, export what holds it as a JSON file, or erase it
 * after typing it again. The dialog says what stays (accounting, rights, the opt-out). Nothing here is stored in the
 * browser; the API records every call with a hash of the subject, not the subject.
 */
export const PrivacyTab: React.FC = () => {
  const { t } = useTranslation();
  const [input, setInput] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [subject, setSubject] = useState<PrivacySubjectBody | null>(null);
  const [found, setFound] = useState<IPrivacyLookup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exported, setExported] = useState<string | null>(null);
  const [result, setResult] = useState<IPrivacyEraseResult | null>(null);
  const [dialog, setDialog] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [blockers, setBlockers] = useState<Blocker[]>([]);
  const [eraseError, setEraseError] = useState<string | null>(null);
  const lookup = usePrivacyLookup();
  const exportData = usePrivacyExport();
  const erase = usePrivacyErase();

  const reset = () => {
    setFound(null);
    setError(null);
    setExported(null);
    setResult(null);
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const body = privacySubjectBody(input);
    if (!body) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    reset();
    setSubject(body);
    lookup.mutate(body, {
      onSuccess: (data) => setFound(data),
      onError: (e) => setError(marketErrorMessage(t, e)),
    });
  };

  const startExport = () => {
    if (!subject) return;
    setError(null);
    exportData.mutate(subject, {
      onSuccess: (data) => {
        const file = `privacy-export-${data.requestId}.json`;
        downloadJson(file, data);
        setExported(file);
      },
      onError: (e) => setError(marketErrorMessage(t, e)),
    });
  };

  const confirmed =
    subject !== null && PrivacyEraseSchema.safeParse({ ...subject, confirm }).success;
  const closeDialog = () => {
    setDialog(false);
    setConfirm('');
    setBlockers([]);
    setEraseError(null);
  };
  const doErase = () => {
    if (!subject || !confirmed) return;
    setEraseError(null);
    setBlockers([]);
    erase.mutate(
      { ...subject, confirm },
      {
        onSuccess: (data) => {
          closeDialog();
          setFound(null);
          setResult(data);
        },
        onError: (e) => {
          setBlockers(blockersOf(e));
          setEraseError(marketErrorMessage(t, e));
        },
      },
    );
  };

  const subjectText = subject ? privacySubjectText(subject) : '';
  const collectionLabel = (name: Collection): string => t(`admin.privacy.collections.${name}`);

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <Typography sx={{ color: 'text.secondary' }}>{t('admin.privacy.intro')}</Typography>
      <Box
        component="form"
        onSubmit={submit}
        noValidate
        sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap', alignItems: 'flex-start' }}
      >
        <TextField
          size="small"
          label={t('admin.privacy.subjectLabel')}
          helperText={invalid ? t('admin.privacy.invalid') : t('admin.privacy.subjectHelp')}
          error={invalid}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          sx={{ minWidth: { xs: '100%', sm: 320 } }}
        />
        <Button type="submit" variant="contained" disabled={lookup.isPending}>
          {t('admin.privacy.lookup')}
        </Button>
      </Box>

      {error && <Alert severity="error">{error}</Alert>}
      {exported && (
        <Alert severity="success">{t('admin.privacy.exported', { file: exported })}</Alert>
      )}

      {found && (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <Typography variant="h6" component="h2">
            {t('admin.privacy.foundTitle', { subject: subjectText })}
          </Typography>
          {found.matches.length === 0 && found.retained.length === 0 ? (
            <Typography sx={{ color: 'text.secondary' }}>
              {t('admin.privacy.nothingFound')}
            </Typography>
          ) : (
            <>
              <CountTable
                rows={found.matches}
                label={collectionLabel}
                headCollection={t('admin.privacy.collection')}
                headCount={t('admin.privacy.records')}
                testId="privacy-matches"
              />
              {found.retained.length > 0 && (
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                  <Typography variant="subtitle1" component="h3">
                    {t('admin.privacy.retainedTitle')}
                  </Typography>
                  <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                    {t('admin.privacy.retainedNote')}
                  </Typography>
                  <CountTable
                    rows={found.retained}
                    label={collectionLabel}
                    headCollection={t('admin.privacy.collection')}
                    headCount={t('admin.privacy.records')}
                    testId="privacy-retained"
                  />
                </Box>
              )}
              <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap' }}>
                <Button variant="outlined" onClick={startExport} disabled={exportData.isPending}>
                  {t('admin.privacy.export')}
                </Button>
                <Button
                  variant="outlined"
                  color="error"
                  onClick={() => setDialog(true)}
                  disabled={found.matches.length === 0}
                >
                  {t('admin.privacy.erase')}
                </Button>
              </Box>
            </>
          )}
        </Box>
      )}

      {result && (
        <Box
          sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}
          data-testid="privacy-result"
        >
          <Alert severity="success">{t('admin.privacy.done', { id: result.requestId })}</Alert>
          {result.storageFailed.length > 0 && (
            <Alert severity="warning">
              {t('admin.privacy.storageFailed', { count: result.storageFailed.length })}
            </Alert>
          )}
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>{t('admin.privacy.collection')}</TableCell>
                <TableCell align="right">{t('admin.privacy.matched')}</TableCell>
                <TableCell align="right">{t('admin.privacy.deleted')}</TableCell>
                <TableCell align="right">{t('admin.privacy.anonymised')}</TableCell>
                <TableCell align="right">{t('admin.privacy.kept')}</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {result.counts.map((row) => (
                <TableRow key={row.collection}>
                  <TableCell>{collectionLabel(row.collection)}</TableCell>
                  <TableCell align="right">{row.matched}</TableCell>
                  <TableCell align="right">{row.deleted}</TableCell>
                  <TableCell align="right">{row.anonymised}</TableCell>
                  <TableCell align="right">{row.retained}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      )}

      <Dialog open={dialog} onClose={closeDialog} fullWidth maxWidth="sm">
        <DialogTitle>{t('admin.privacy.eraseTitle', { subject: subjectText })}</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
          <Typography>{t('admin.privacy.eraseWillDelete')}</Typography>
          <Alert severity="info">{t('admin.privacy.eraseKeeps')}</Alert>
          <TextField
            size="small"
            autoFocus
            label={t('admin.privacy.confirmLabel', { subject: subjectText })}
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            slotProps={{ htmlInput: { autoComplete: 'off', spellCheck: false } }}
          />
          {eraseError && (
            <Alert severity="error">
              {eraseError}
              {blockers.length > 0 && (
                <List dense disablePadding>
                  {blockers.map((blocker) => (
                    <ListItem key={`${blocker.userId}-${blocker.reason}`} disableGutters>
                      {t(`admin.privacy.blockers.${blocker.reason}`)}
                      {` (${blocker.userId})`}
                    </ListItem>
                  ))}
                </List>
              )}
            </Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={closeDialog}>{t('admin.privacy.cancel')}</Button>
          <Button
            color="error"
            variant="contained"
            onClick={doErase}
            disabled={!confirmed || erase.isPending}
          >
            {t('admin.privacy.confirm')}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

const CountTable: React.FC<{
  rows: { collection: Collection; count: number }[];
  label: (collection: Collection) => string;
  headCollection: string;
  headCount: string;
  testId: string;
}> = ({ rows, label, headCollection, headCount, testId }) => (
  <Table size="small" data-testid={testId}>
    <TableHead>
      <TableRow>
        <TableCell>{headCollection}</TableCell>
        <TableCell align="right">{headCount}</TableCell>
      </TableRow>
    </TableHead>
    <TableBody>
      {rows.map((row) => (
        <TableRow key={row.collection}>
          <TableCell>{label(row.collection)}</TableCell>
          <TableCell align="right">{row.count}</TableCell>
        </TableRow>
      ))}
    </TableBody>
  </Table>
);
