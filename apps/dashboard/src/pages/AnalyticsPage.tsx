import React from 'react';
import { Alert, Box, Button, Card, CardContent, Chip, Skeleton, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { LEAD_STATUSES, type IAnalyticsOverview, type Serialized } from '@revamp/shared-types';
import { useAnalyticsOverviewQuery } from '../hooks/useAnalytics.js';
import { LEAD_STATUS_CHIP_COLOR } from '../utils/leadStages.js';

type Overview = Serialized<IAnalyticsOverview>;

interface TileProps {
  testId: string;
  label: string;
  /** "—" when there is nothing to divide by: a missing measurement is never shown as 0 */
  value: string;
  caption: string;
}

const Tile: React.FC<TileProps> = ({ testId, label, value, caption }) => (
  <Card variant="outlined" data-testid={testId}>
    <CardContent>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        {label}
      </Typography>
      <Typography variant="h4" component="p" sx={{ fontWeight: 700, my: 0.5 }}>
        {value}
      </Typography>
      <Typography variant="caption" sx={{ color: 'text.secondary' }}>
        {caption}
      </Typography>
    </CardContent>
  </Card>
);

/** The bar color of a status: its chip's palette color, a neutral one for the default chip */
const barColor = (status: (typeof LEAD_STATUSES)[number]): string => {
  const color = LEAD_STATUS_CHIP_COLOR[status];
  return color === 'default' ? 'text.disabled' : `${color}.main`;
};

/**
 * Analytics (REV-196): the studio's lead funnel, email opens and clicks and mean audit score, read from
 * `GET /analytics/overview` for every role. Rates with nothing to divide by show "—", never 0 %. The emails counted
 * as sent are simulated (REV-221): recorded in the outbox, never delivered.
 */
export const AnalyticsPage: React.FC = () => {
  const { t, i18n } = useTranslation();
  const query = useAnalyticsOverviewQuery();
  const data: Overview | undefined = query.data;

  const percent = new Intl.NumberFormat(i18n.language, {
    style: 'percent',
    maximumFractionDigits: 1,
  });
  const oneDecimal = new Intl.NumberFormat(i18n.language, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });

  const header = (
    <Box>
      <Typography variant="h5" component="h1">
        {t('analytics.title')}
      </Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        {t('analytics.subtitle')}
      </Typography>
    </Box>
  );

  if (query.isError) {
    return (
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }}>
        {header}
        <Alert
          severity="error"
          action={
            <Button color="inherit" size="small" onClick={() => void query.refetch()}>
              {t('analytics.retry')}
            </Button>
          }
        >
          {t('analytics.loadFailed', {
            error: query.error instanceof Error ? query.error.message : String(query.error),
          })}
        </Alert>
      </Box>
    );
  }

  if (!data) {
    return (
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }}>
        {header}
        <Box role="status" aria-label={t('analytics.loading')}>
          <Skeleton variant="rounded" height={120} />
        </Box>
      </Box>
    );
  }

  const { leads, emails, score } = data;
  const maxCount = Math.max(1, ...LEAD_STATUSES.map((status) => leads.byStatus[status] ?? 0));
  const noEmails = emails.sent === 0;
  const noScores = score.scoredLeads === 0;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }}>
      {header}

      {leads.total === 0 ? (
        <Alert severity="info">{t('analytics.empty')}</Alert>
      ) : (
        <>
          <Box
            sx={{
              display: 'grid',
              gap: 2,
              gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, 1fr)', lg: 'repeat(4, 1fr)' },
            }}
          >
            <Tile
              testId="analytics-leads"
              label={t('analytics.tileLeads')}
              value={String(leads.total)}
              caption=""
            />
            <Tile
              testId="analytics-open-rate"
              label={t('analytics.tileOpenRate')}
              value={noEmails ? '—' : percent.format(emails.openRate)}
              caption={
                noEmails
                  ? t('analytics.noEmails')
                  : `${t('analytics.opened', { count: emails.opened })} · ${t('analytics.ofSent', { count: emails.sent })}`
              }
            />
            <Tile
              testId="analytics-click-rate"
              label={t('analytics.tileClickRate')}
              value={noEmails ? '—' : percent.format(emails.clickRate)}
              caption={
                noEmails
                  ? t('analytics.noEmails')
                  : `${t('analytics.clicked', { count: emails.clicked })} · ${t('analytics.ofSent', { count: emails.sent })}`
              }
            />
            <Tile
              testId="analytics-score"
              label={t('analytics.tileScore')}
              value={noScores ? '—' : oneDecimal.format(score.average)}
              caption={
                noScores
                  ? t('analytics.noScores')
                  : t('analytics.ofScored', { count: score.scoredLeads })
              }
            />
          </Box>
          {!noEmails && (
            <Alert severity="info" icon={false}>
              <Chip label={t('analytics.sim')} size="small" sx={{ mr: 1 }} />
              {t('analytics.simNote')}
            </Alert>
          )}

          <Card variant="outlined">
            <CardContent>
              <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 700, mb: 1.5 }}>
                {t('analytics.funnel')}
              </Typography>
              <Box
                component="ul"
                aria-label={t('analytics.funnel')}
                sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1 }}
              >
                {LEAD_STATUSES.map((status) => {
                  const count = leads.byStatus[status] ?? 0;
                  return (
                    <Box
                      component="li"
                      key={status}
                      data-testid={`funnel-${status}`}
                      sx={{
                        display: 'grid',
                        gridTemplateColumns: { xs: '120px 1fr 40px', sm: '160px 1fr 48px' },
                        alignItems: 'center',
                        gap: 1.5,
                      }}
                    >
                      <Chip
                        label={t(`statuses.${status}`)}
                        size="small"
                        color={LEAD_STATUS_CHIP_COLOR[status]}
                        sx={{ justifySelf: 'start' }}
                      />
                      <Box
                        sx={{ height: 10, borderRadius: 1, backgroundColor: 'action.hover' }}
                        aria-hidden
                      >
                        <Box
                          sx={{
                            height: '100%',
                            borderRadius: 1,
                            width: `${(count / maxCount) * 100}%`,
                            backgroundColor: barColor(status),
                          }}
                        />
                      </Box>
                      <Typography variant="body2" sx={{ textAlign: 'right', fontWeight: 600 }}>
                        {count}
                      </Typography>
                    </Box>
                  );
                })}
              </Box>
            </CardContent>
          </Card>
        </>
      )}
    </Box>
  );
};
