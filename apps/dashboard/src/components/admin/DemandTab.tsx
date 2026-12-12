import React, { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import type { NicheType } from '@revamp/shared-types';
import { useDemand, useStartScan } from '../../hooks/useAdmin.js';
import { marketErrorMessage } from '../../utils/marketErrors.js';
import { nicheLabel } from '../../utils/marketFormat.js';

/** `minStudios` as the API takes it: a whole number from 1 to 1000; anything else counts as 1 */
const minStudiosOf = (text: string): number => {
  const n = Number(text);
  return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : 1;
};

/** Demand: how many studios follow each niche and city, never which (REV-236); a row can start its scan (REV-237) */
export const DemandTab: React.FC = () => {
  const { t } = useTranslation();
  const [minText, setMinText] = useState('1');
  // The minimum is applied after a pause, so each keystroke does not make a request (like the city filter of the market)
  const [minStudios, setMinStudios] = useState(1);
  useEffect(() => {
    const id = setTimeout(() => setMinStudios(minStudiosOf(minText)), 400);
    return () => clearTimeout(id);
  }, [minText]);
  const demand = useDemand({ minStudios });
  const scan = useStartScan();
  const [notice, setNotice] = useState<{ severity: 'success' | 'error'; text: string } | null>(
    null,
  );

  const startScan = (niche: NicheType, city: string) => {
    setNotice(null);
    scan.mutate(
      { niche, city },
      {
        onSuccess: () =>
          setNotice({
            severity: 'success',
            text: t('admin.demand.scanQueued', { niche: nicheLabel(t, niche), city }),
          }),
        onError: (error) => setNotice({ severity: 'error', text: marketErrorMessage(t, error) }),
      },
    );
  };

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <TextField
        size="small"
        type="number"
        name="minStudios"
        label={t('admin.demand.minStudios')}
        value={minText}
        onChange={(event) => setMinText(event.target.value)}
        slotProps={{ htmlInput: { min: 1, max: 1000 } }}
        sx={{ width: 180 }}
      />
      {notice && <Alert severity={notice.severity}>{notice.text}</Alert>}
      {demand.isPending ? (
        <Skeleton variant="rounded" height={120} />
      ) : demand.isError ? (
        <Alert severity="error">{marketErrorMessage(t, demand.error)}</Alert>
      ) : demand.data.length === 0 ? (
        <Alert severity="info">{t('admin.demand.empty')}</Alert>
      ) : (
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>{t('admin.demand.niche')}</TableCell>
              <TableCell>{t('admin.demand.city')}</TableCell>
              <TableCell align="right">{t('admin.demand.studios')}</TableCell>
              <TableCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {demand.data.map((row) => (
              <TableRow key={`${row.niche}|${row.city}`} data-testid="demand-row">
                <TableCell>{nicheLabel(t, row.niche)}</TableCell>
                <TableCell>{row.city}</TableCell>
                <TableCell align="right">{row.studios}</TableCell>
                <TableCell align="right">
                  <Button
                    size="small"
                    variant="outlined"
                    disabled={scan.isPending}
                    onClick={() => startScan(row.niche, row.city)}
                  >
                    {t('admin.demand.scan')}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Box>
  );
};
