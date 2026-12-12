import type { TFunction } from 'i18next';
import { LOT_BANDS, type LotBandCode, type NicheType } from '@revamp/shared-types';
import { normalizeCityKey } from '@revamp/validation';
import { isDashboardNiche } from '../i18n/niches.js';

/** Lots per page of the market listing (REV-238) */
export const MARKET_PAGE_SIZE = 20;

/** The niche in words; a niche the dashboard has no label for is shown as it is */
export const nicheLabel = (t: TFunction, niche: string): string =>
  isDashboardNiche(niche) ? t(`niches.${niche}`) : niche;

/** What a studio's interest and a lot meet on: the niche and the city's normalized key (the API's own rule, REV-236) */
export const interestKey = (niche: string, city: string): string =>
  `${niche}|${normalizeCityKey(city)}`;

export interface MarketParams {
  niche?: NicheType;
  city?: string;
  band?: LotBandCode;
  page: number;
}

/** The market filters from the URL query: a value that is not valid is dropped, never sent to the API */
export function parseMarketParams(params: URLSearchParams): MarketParams {
  const niche = params.get('niche') ?? '';
  const band = params.get('band') ?? '';
  const city = (params.get('city') ?? '').trim().slice(0, 100);
  const page = Number(params.get('page'));
  return {
    niche: isDashboardNiche(niche) ? niche : undefined,
    band: (LOT_BANDS as readonly string[]).includes(band) ? (band as LotBandCode) : undefined,
    city: city || undefined,
    page: Number.isInteger(page) && page >= 1 ? page : 1,
  };
}

/** The release hours as "09:00, 15:00" for the tooltip of the release strip */
export const hoursLabel = (hoursUtc: readonly number[]): string =>
  hoursUtc.map((h) => `${String(h).padStart(2, '0')}:00`).join(', ');
