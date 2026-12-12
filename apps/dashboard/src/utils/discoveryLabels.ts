import type { TFunction } from 'i18next';
import type { IDiscoveryCandidate } from '@revamp/shared-types';
import { formatDate, type AppLanguage } from '../i18n/languages.js';
import { DATE_FORMAT } from './contactRight.js';

/** Why a new business can't be imported, in words: held by another studio, in cooldown or opted out (REV-228) */
export function unavailableLabel(
  t: TFunction,
  language: AppLanguage,
  { reason, until }: NonNullable<IDiscoveryCandidate['unavailable']>,
): string {
  const date = until ? formatDate(until, language, DATE_FORMAT) : undefined;
  if (reason === 'held')
    return date ? t('discovery.unavailable.held', { date }) : t('discovery.unavailable.heldNoDate');
  if (reason === 'cooldown')
    return date
      ? t('discovery.unavailable.cooldown', { date })
      : t('discovery.unavailable.cooldownNoDate');
  return t('discovery.unavailable.opted_out');
}
