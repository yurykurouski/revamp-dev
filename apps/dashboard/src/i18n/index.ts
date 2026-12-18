import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { en } from './locales/en.js';
import { useLanguageStore } from '../store/useLanguageStore.js';
import { logClientError } from '../utils/logger.js';
import { isLanguageLoaded, loadLanguage } from './loadLanguage.js';
import type { AppLanguage } from './languages.js';

function applyDocumentLanguage(language: AppLanguage) {
  if (typeof document !== 'undefined') document.documentElement.lang = language;
}

function logLoadFailure(language: AppLanguage, error: unknown) {
  logClientError('network', 'Interface language failed to load', { language }, error);
}

const initialLanguage = useLanguageStore.getState().language;

// Only English is bundled here (REV-253): keys resolve to English until another language's bundle is added
void i18n.use(initReactI18next).init({
  resources: { en: { translation: en } },
  lng: initialLanguage,
  fallbackLng: 'en',
  // React escapes rendered text already
  interpolation: { escapeValue: false },
});
applyDocumentLanguage(initialLanguage);

/**
 * The language switchers' entry point (REV-253): loads the bundle first, then changes the store.
 * A failed chunk keeps the current language and is logged.
 */
export async function switchLanguage(language: AppLanguage): Promise<boolean> {
  try {
    await loadLanguage(language);
  } catch (error) {
    logLoadFailure(language, error);
    return false;
  }
  useLanguageStore.getState().setLanguage(language);
  return true;
}

/**
 * Before the first render (main.tsx): the saved language's bundle. On failure the session runs in English
 * for now, without overwriting the saved choice.
 */
export async function prepareInitialLanguage(): Promise<void> {
  const language = useLanguageStore.getState().language;
  try {
    await loadLanguage(language);
    await i18n.changeLanguage(language);
  } catch (error) {
    logLoadFailure(language, error);
    // setState, not setLanguage: the saved choice in localStorage stays for the next visit
    useLanguageStore.setState({ language: 'en' });
    await i18n.changeLanguage('en');
    applyDocumentLanguage('en');
  }
}

// The language store is the source of truth; i18next and <html lang> follow it. Safety net for a direct
// `setLanguage` call: the switchers load the bundle first, so a loaded bundle changes the language at once
useLanguageStore.subscribe((state, previous) => {
  if (state.language === previous.language) return;
  const language = state.language;
  if (isLanguageLoaded(language)) {
    void i18n.changeLanguage(language);
    applyDocumentLanguage(language);
    return;
  }
  // <html lang> follows only once the text is in that language: a failed chunk leaves both as they were
  loadLanguage(language).then(
    () => {
      if (useLanguageStore.getState().language !== language) return;
      void i18n.changeLanguage(language);
      applyDocumentLanguage(language);
    },
    (error: unknown) => logLoadFailure(language, error),
  );
});

export default i18n;
