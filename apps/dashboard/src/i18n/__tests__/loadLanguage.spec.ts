// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * REV-253: every spec here gets its own module graph (own i18next instance, own language store), so the bundles the
 * shared test setup already added to the main instance do not hide what is being tested.
 */
async function fresh(options: { failing?: string[]; saved?: string } = {}) {
  vi.resetModules();
  localStorage.clear();
  if (options.saved) localStorage.setItem('revamp_language', options.saved);
  for (const code of options.failing ?? []) {
    vi.doMock(`../locales/${code}.js`, () => {
      throw new Error(`chunk ${code} failed`);
    });
  }
  const logger = await import('../../utils/logger.js');
  const logSpy = vi.spyOn(logger, 'logClientError').mockImplementation(() => undefined);
  const index = await import('../index.js');
  const loader = await import('../loadLanguage.js');
  const i18next = (await import('i18next')).default;
  const { useLanguageStore } = await import('../../store/useLanguageStore.js');
  return { index, loader, i18next, useLanguageStore, logSpy };
}

beforeEach(() => {
  document.documentElement.lang = '';
});

afterEach(() => {
  vi.doUnmock('../locales/pl.js');
  vi.doUnmock('../locales/ru.js');
  vi.restoreAllMocks();
});

describe('loadLanguage (REV-253)', () => {
  it('starts with English only', async () => {
    const { i18next } = await fresh({ saved: 'en' });
    expect(i18next.hasResourceBundle('en', 'translation')).toBe(true);
    for (const code of ['ru', 'be', 'pl', 'lt']) {
      expect(i18next.hasResourceBundle(code, 'translation')).toBe(false);
    }
  });

  it('resolves English without adding anything', async () => {
    const { loader, i18next } = await fresh({ saved: 'en' });
    const add = vi.spyOn(i18next, 'addResourceBundle');
    await loader.loadLanguage('en');
    expect(add).not.toHaveBeenCalled();
  });

  it('adds a bundle once, even for concurrent calls', async () => {
    const { loader, i18next } = await fresh({ saved: 'en' });
    const add = vi.spyOn(i18next, 'addResourceBundle');
    const first = loader.loadLanguage('ru');
    const second = loader.loadLanguage('ru');
    expect(second).toBe(first);
    await Promise.all([first, second]);
    await loader.loadLanguage('ru');
    expect(add).toHaveBeenCalledTimes(1);
    expect(i18next.hasResourceBundle('ru', 'translation')).toBe(true);
  });

  it('rejects when the chunk fails and keeps the bundle out of i18next', async () => {
    const { loader, i18next } = await fresh({ saved: 'en', failing: ['pl'] });
    await expect(loader.loadLanguage('pl')).rejects.toThrow();
    expect(i18next.hasResourceBundle('pl', 'translation')).toBe(false);
  });

  it('forgets a failed attempt, so the next call imports again', async () => {
    const { loader, i18next } = await fresh({ saved: 'en' });
    let attempts = 0;
    vi.doMock('../locales/ru.js', async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('offline');
      return vi.importActual('../locales/ru.js');
    });
    await expect(loader.loadLanguage('ru')).rejects.toThrow();
    await loader.loadLanguage('ru');
    expect(attempts).toBe(2);
    expect(i18next.hasResourceBundle('ru', 'translation')).toBe(true);
  });

  it('loadAllLanguages adds the four other bundles', async () => {
    const { loader, i18next } = await fresh({ saved: 'en' });
    const add = vi.spyOn(i18next, 'addResourceBundle');
    await loader.loadAllLanguages();
    expect(add).toHaveBeenCalledTimes(4);
  });
});

describe('switchLanguage (REV-253)', () => {
  it('loads the bundle, then changes the store, i18next and <html lang>', async () => {
    const { index, i18next, useLanguageStore } = await fresh({ saved: 'en' });
    expect(await index.switchLanguage('pl')).toBe(true);
    expect(useLanguageStore.getState().language).toBe('pl');
    expect(i18next.language).toBe('pl');
    expect(i18next.t('topBar.addLead')).toBe('Dodaj lead');
    expect(document.documentElement.lang).toBe('pl');
  });

  it('keeps the current language and logs a network error when the chunk fails', async () => {
    const { index, i18next, useLanguageStore, logSpy } = await fresh({
      saved: 'en',
      failing: ['pl'],
    });
    expect(await index.switchLanguage('pl')).toBe(false);
    expect(useLanguageStore.getState().language).toBe('en');
    expect(i18next.language).toBe('en');
    expect(logSpy).toHaveBeenCalledWith(
      'network',
      'Interface language failed to load',
      { language: 'pl' },
      expect.any(Error),
    );
  });
});

describe('prepareInitialLanguage (REV-253)', () => {
  it('has the saved language ready before the first render', async () => {
    const { index, i18next } = await fresh({ saved: 'pl' });
    expect(i18next.t('topBar.addLead')).toBe('Add lead');
    await index.prepareInitialLanguage();
    expect(i18next.language).toBe('pl');
    expect(i18next.t('topBar.addLead')).toBe('Dodaj lead');
  });

  it('runs in English without erasing the saved choice when the chunk fails', async () => {
    const { index, i18next, useLanguageStore, logSpy } = await fresh({
      saved: 'pl',
      failing: ['pl'],
    });
    await index.prepareInitialLanguage();
    expect(useLanguageStore.getState().language).toBe('en');
    expect(i18next.language).toBe('en');
    expect(localStorage.getItem('revamp_language')).toBe('pl');
    expect(document.documentElement.lang).toBe('en');
    expect(logSpy).toHaveBeenCalledWith(
      'network',
      'Interface language failed to load',
      { language: 'pl' },
      expect.any(Error),
    );
  });
});

describe('store subscription safety net (REV-253)', () => {
  it('loads a missing bundle when the store is set directly, then follows it', async () => {
    const { loader, i18next, useLanguageStore } = await fresh({ saved: 'en' });
    useLanguageStore.getState().setLanguage('lt');
    // <html lang> waits for the text: until the bundle is in, the page is still English
    expect(document.documentElement.lang).toBe('en');
    await loader.loadLanguage('lt');
    await vi.waitFor(() => expect(i18next.language).toBe('lt'));
    expect(document.documentElement.lang).toBe('lt');
  });
});
