import i18n from 'i18next';
import type { Translation } from './locales/en.js';
import { SUPPORTED_LANGUAGES, type AppLanguage } from './languages.js';

/** Every language but English is its own chunk (REV-253); English is the fallback and ships in the entry chunk */
const LOADERS: Record<Exclude<AppLanguage, 'en'>, () => Promise<Translation>> = {
  ru: () => import('./locales/ru.js').then((m) => m.ru),
  be: () => import('./locales/be.js').then((m) => m.be),
  pl: () => import('./locales/pl.js').then((m) => m.pl),
  lt: () => import('./locales/lt.js').then((m) => m.lt),
};

const inFlight = new Map<AppLanguage, Promise<void>>();

/** True once the language's bundle is in i18next (English always is, from the entry chunk) */
export function isLanguageLoaded(language: AppLanguage): boolean {
  return language === 'en' || i18n.hasResourceBundle(language, 'translation');
}

/**
 * Adds a language's bundle to i18next once; resolves at once for English or a bundle already added.
 * A failed load is forgotten so a later call retries.
 */
export function loadLanguage(language: AppLanguage): Promise<void> {
  if (isLanguageLoaded(language)) return Promise.resolve();
  const pending = inFlight.get(language);
  if (pending) return pending;
  const load = LOADERS[language as Exclude<AppLanguage, 'en'>]()
    .then((bundle) => {
      i18n.addResourceBundle(language, 'translation', bundle, true, true);
    })
    .finally(() => {
      inFlight.delete(language);
    });
  inFlight.set(language, load);
  return load;
}

/** Test helper: every bundle, so specs can switch languages synchronously */
export async function loadAllLanguages(): Promise<void> {
  await Promise.all(SUPPORTED_LANGUAGES.map((language) => loadLanguage(language)));
}
