import React, { useState } from 'react';
import {
  Alert,
  Box,
  Button,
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
import {
  SIMULATION_RULES,
  type ISimulationParams,
  type ISimulationReport,
} from '@revamp/shared-types';
import { SIMULATION_LIMITS, SimulationRequestSchema } from '@revamp/validation';
import { useSimulate } from '../../hooks/useAdmin.js';
import { formatMoney } from '../../i18n/languages.js';
import { useLanguageStore } from '../../store/useLanguageStore.js';
import { marketErrorMessage } from '../../utils/marketErrors.js';

const FIELDS = ['seed', 'lots', 'studios', 'releases'] as const;
const DEFAULTS: Record<(typeof FIELDS)[number], string> = Object.fromEntries(
  Object.entries(SimulationRequestSchema.parse({})).map(([key, value]) => [key, String(value)]),
) as Record<(typeof FIELDS)[number], string>;

const percent = (share: number, language: string): string =>
  new Intl.NumberFormat(language, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(
    share * 100,
  );

/**
 * The market simulation (REV-239): a synthetic, seeded model run by the API on request. Nothing is stored; the Markdown
 * report is written by the `simulate:market` script, not here.
 */
export const SimulationTab: React.FC = () => {
  const { t } = useTranslation();
  const language = useLanguageStore((s) => s.language);
  const simulate = useSimulate();
  const [values, setValues] = useState(DEFAULTS);
  const [invalid, setInvalid] = useState(false);
  const [report, setReport] = useState<ISimulationReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const typed = Object.fromEntries(
      FIELDS.map((name) => [name, values[name].trim() === '' ? Number.NaN : Number(values[name])]),
    );
    const parsed = SimulationRequestSchema.safeParse(typed);
    if (!parsed.success) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setError(null);
    simulate.mutate(parsed.data as ISimulationParams, {
      onSuccess: (data) => setReport(data),
      onError: (e) => {
        setReport(null);
        setError(marketErrorMessage(t, e));
      },
    });
  };

  const money = (cents: number, currency: string) => formatMoney(cents, currency, language);

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <Typography
        sx={{
          color: 'text.secondary',
        }}
      >
        {t('admin.simulation.intro')}
      </Typography>
      <Box
        component="form"
        onSubmit={submit}
        noValidate
        aria-label={t('admin.tabs.simulation')}
        sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap', alignItems: 'center' }}
      >
        {FIELDS.map((name) => (
          <TextField
            key={name}
            size="small"
            type="number"
            name={name}
            label={t(`admin.simulation.${name}`)}
            value={values[name]}
            onChange={(event) => setValues((v) => ({ ...v, [name]: event.target.value }))}
            slotProps={{
              htmlInput: {
                name,
                min: SIMULATION_LIMITS[name].min,
                max: SIMULATION_LIMITS[name].max,
                step: 1,
              },
            }}
            sx={{ width: 150 }}
          />
        ))}
        <Button type="submit" variant="contained" size="small" disabled={simulate.isPending}>
          {simulate.isPending ? t('admin.simulation.running') : t('admin.simulation.run')}
        </Button>
      </Box>
      {invalid && (
        <Alert severity="error">
          {t('admin.simulation.invalid', {
            seedMax: SIMULATION_LIMITS.seed.max,
            lotsMin: SIMULATION_LIMITS.lots.min,
            lotsMax: SIMULATION_LIMITS.lots.max,
            studiosMin: SIMULATION_LIMITS.studios.min,
            studiosMax: SIMULATION_LIMITS.studios.max,
            releasesMin: SIMULATION_LIMITS.releases.min,
            releasesMax: SIMULATION_LIMITS.releases.max,
          })}
        </Alert>
      )}
      {error && <Alert severity="error">{error}</Alert>}

      {report && (
        <>
          <Box>
            <Typography variant="h6" component="h2">
              {t('admin.simulation.assumptions')}
            </Typography>
            <Typography
              variant="caption"
              sx={{
                color: 'text.secondary',
              }}
            >
              {t('admin.simulation.englishNote')}
            </Typography>
            <List dense disablePadding sx={{ listStyle: 'disc', pl: 2.5 }}>
              {report.assumptions.map((line) => (
                <ListItem key={line} disableGutters sx={{ display: 'list-item', py: 0.25 }}>
                  {line}
                </ListItem>
              ))}
            </List>
          </Box>

          {report.scenarios.map((scenario) => (
            <Box key={scenario.name} data-testid="simulation-scenario" sx={{ overflowX: 'auto' }}>
              <Typography variant="subtitle1" component="h3" sx={{ mb: 0.5 }}>
                {t('admin.simulation.scenario', {
                  value: scenario.valueSigma.toFixed(1),
                  mask: scenario.maskSigma.toFixed(1),
                  limit: scenario.rightsLimit ?? t('admin.simulation.noLimit'),
                  budget: money(scenario.meanBudgetCents, report.currency),
                })}
              </Typography>
              <Typography
                variant="caption"
                component="p"
                sx={{
                  color: 'text.secondary',
                  mb: 0.5,
                }}
              >
                {t('admin.simulation.cutOff', { count: scenario.listingCutOff })}
              </Typography>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>{t('admin.simulation.rule')}</TableCell>
                    <TableCell align="right">{t('admin.simulation.revenue')}</TableCell>
                    <TableCell align="right">{t('admin.simulation.sold')}</TableCell>
                    <TableCell align="right">{t('admin.simulation.unsold')} (%)</TableCell>
                    <TableCell align="right">{t('admin.simulation.hhi')}</TableCell>
                    <TableCell align="right">{t('admin.simulation.top')} (%)</TableCell>
                    <TableCell align="right">{t('admin.simulation.overpaid')} (%)</TableCell>
                    <TableCell align="right">{t('admin.simulation.overpayment')}</TableCell>
                    <TableCell align="right">{t('admin.simulation.surplus')}</TableCell>
                    <TableCell align="right">{t('admin.simulation.capBound')} (%)</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {SIMULATION_RULES.map((rule) => {
                    const m = scenario.results[rule];
                    return (
                      <TableRow key={rule}>
                        <TableCell component="th" scope="row">
                          {t(`admin.simulation.rules.${rule}`)}
                          {m.thin && (
                            <Typography
                              variant="caption"
                              component="span"
                              sx={{
                                color: 'text.secondary',
                                display: 'block',
                              }}
                            >
                              {t('admin.simulation.thin')}
                            </Typography>
                          )}
                        </TableCell>
                        <TableCell align="right">
                          {money(m.revenueCents, report.currency)}
                        </TableCell>
                        <TableCell align="right">{m.soldCount}</TableCell>
                        <TableCell align="right">{percent(m.unsoldShare, language)}</TableCell>
                        <TableCell align="right">{m.buyerHHI.toFixed(4)}</TableCell>
                        <TableCell align="right">{percent(m.topBuyerShare, language)}</TableCell>
                        <TableCell align="right">{percent(m.overpaidShare, language)}</TableCell>
                        <TableCell align="right">
                          {money(m.overpaymentCents, report.currency)}
                        </TableCell>
                        <TableCell align="right">
                          {money(m.meanSurplusCents, report.currency)}
                        </TableCell>
                        <TableCell align="right">{percent(m.capBoundShare, language)}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </Box>
          ))}

          <Box>
            <Typography variant="h6" component="h2">
              {t('admin.simulation.summary')}
            </Typography>
            <List dense disablePadding sx={{ listStyle: 'disc', pl: 2.5 }}>
              {report.summary.map((line) => (
                <ListItem key={line} disableGutters sx={{ display: 'list-item', py: 0.25 }}>
                  {line}
                </ListItem>
              ))}
            </List>
          </Box>
          <Typography
            variant="caption"
            sx={{
              color: 'text.secondary',
            }}
          >
            {t('admin.simulation.cliNote')}
          </Typography>
        </>
      )}
    </Box>
  );
};
