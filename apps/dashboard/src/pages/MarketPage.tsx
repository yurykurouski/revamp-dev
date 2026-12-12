import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Box, Button, Pagination, Skeleton, Typography } from '@mui/material';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { IMaskedLot, LotBandCode, NicheType, Serialized } from '@revamp/shared-types';
import { BuyLotDialog } from '../components/market/BuyLotDialog.js';
import { InterestsPanel } from '../components/market/InterestsPanel.js';
import { LotCard } from '../components/market/LotCard.js';
import { LotFilters } from '../components/market/LotFilters.js';
import { ReleaseStrip } from '../components/market/ReleaseStrip.js';
import { useInterests, useLots } from '../hooks/useMarket.js';
import { usePermissions } from '../hooks/usePermissions.js';
import { marketErrorMessage } from '../utils/marketErrors.js';
import { interestKey, MARKET_PAGE_SIZE, parseMarketParams } from '../utils/marketFormat.js';

/** The city box is applied to the URL (and so to the listing) after this pause */
const CITY_DEBOUNCE_MS = 400;

/**
 * The market (REV-238): the masked lots released to every studio, with filters kept in the URL, the release times, the
 * studio's interests, and Buy for roles that can write. Identity appears only on the lead a purchase creates.
 */
export const MarketPage: React.FC = () => {
  const { t } = useTranslation();
  const { canWrite } = usePermissions();
  const [searchParams, setSearchParams] = useSearchParams();
  const filters = useMemo(() => parseMarketParams(searchParams), [searchParams]);
  const [cityText, setCityText] = useState(filters.city ?? '');
  const [onlyInterests, setOnlyInterests] = useState(false);
  const [buying, setBuying] = useState<Serialized<IMaskedLot> | null>(null);

  const lots = useLots({
    niche: filters.niche,
    city: filters.city,
    band: filters.band,
    page: filters.page,
    limit: MARKET_PAGE_SIZE,
  });
  const interests = useInterests();

  const update = (changes: {
    niche?: NicheType | null;
    city?: string | null;
    band?: LotBandCode | null;
    page?: number | null;
  }) =>
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        for (const [key, value] of Object.entries({ page: null, ...changes })) {
          if (
            value === null ||
            value === undefined ||
            value === '' ||
            (key === 'page' && value === 1)
          )
            next.delete(key);
          else next.set(key, String(value));
        }
        return next;
      },
      { replace: true },
    );

  // The city is applied after a pause, so each keystroke does not spend one of the studio's listing requests
  useEffect(() => {
    const typed = cityText.trim();
    if (typed === (filters.city ?? '')) return;
    const id = setTimeout(() => update({ city: typed || null }), CITY_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [cityText, filters.city]);

  const interestKeys = useMemo(
    () => new Set((interests.data ?? []).map((i) => interestKey(i.niche, i.city))),
    [interests.data],
  );
  const matches = (lot: Serialized<IMaskedLot>) =>
    interestKeys.has(interestKey(lot.niche, lot.city));

  const items = lots.data?.items ?? [];
  // Documented limit: the toggle filters the lots of the current page only; the API has no interest filter
  const shown = onlyInterests ? items.filter(matches) : items;
  const pages = lots.data ? Math.max(1, Math.ceil(lots.data.total / MARKET_PAGE_SIZE)) : 1;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2.5 }}>
      <Box>
        <Typography variant="h5" component="h1">
          {t('market.title')}
        </Typography>
        <Typography
          variant="body2"
          sx={{
            color: 'text.secondary',
          }}
        >
          {t('market.subtitle')}
        </Typography>
      </Box>

      <ReleaseStrip />
      {!canWrite && <Alert severity="info">{t('market.readOnly')}</Alert>}

      <Box
        sx={{
          display: 'grid',
          gap: 3,
          gridTemplateColumns: { xs: '1fr', md: 'minmax(0, 1fr) 320px' },
          alignItems: 'start',
        }}
      >
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
          <LotFilters
            niche={filters.niche}
            cityText={cityText}
            band={filters.band}
            onlyInterests={onlyInterests}
            onNiche={(niche) => update({ niche: niche ?? null })}
            onCityText={setCityText}
            onBand={(band) => update({ band: band ?? null })}
            onOnlyInterests={setOnlyInterests}
          />

          {lots.isError ? (
            <Alert
              severity="error"
              action={
                <Button color="inherit" size="small" onClick={() => void lots.refetch()}>
                  {t('market.retry')}
                </Button>
              }
            >
              {marketErrorMessage(t, lots.error)}
            </Alert>
          ) : lots.isPending ? (
            <Box
              aria-label={t('market.loading')}
              role="status"
              sx={{
                display: 'grid',
                gap: 2,
                gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
              }}
            >
              {[0, 1, 2].map((n) => (
                <Skeleton key={n} variant="rounded" height={190} />
              ))}
            </Box>
          ) : shown.length === 0 ? (
            <Typography
              sx={{
                color: 'text.secondary',
              }}
            >
              {onlyInterests && items.length > 0 ? t('market.emptyInterests') : t('market.empty')}
            </Typography>
          ) : (
            <Box
              sx={{
                display: 'grid',
                gap: 2,
                gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
              }}
            >
              {shown.map((lot) => (
                <LotCard
                  key={lot.id}
                  lot={lot}
                  matchesInterest={matches(lot)}
                  onBuy={canWrite ? setBuying : undefined}
                />
              ))}
            </Box>
          )}

          {pages > 1 && (
            <Pagination
              count={pages}
              page={filters.page}
              onChange={(_event, page) => update({ page })}
              aria-label={t('market.pages')}
              getItemAriaLabel={(type, page) =>
                type === 'page'
                  ? t('market.pageNumber', { page })
                  : type === 'previous'
                    ? t('market.previousPage')
                    : type === 'next'
                      ? t('market.nextPage')
                      : ''
              }
            />
          )}
        </Box>
        <InterestsPanel />
      </Box>

      {buying && <BuyLotDialog key={buying.id} lot={buying} onClose={() => setBuying(null)} />}
    </Box>
  );
};
