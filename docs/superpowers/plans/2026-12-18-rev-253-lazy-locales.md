# REV-253: load only the active interface language

- **Ticket:** [REV-253](https://linear.app/revamp-proect/issue/REV-253/dashboard-load-load-only-the-active-interface-language-not-all-five) (Improvement).
- **Branch:** `ymorpheus/rev-253-lazy-locales`.
- **Worktree:** `../Revamp-dev-rev253`.

## Findings (Opus, 18 December 2026)

- **`apps/dashboard/src/i18n/index.ts`:**
  - Imports all five dictionaries statically and passes them to `i18n.init({ resources, lng: <store language>, fallbackLng: 'en' })`.
  - Subscribes to `useLanguageStore` and calls `i18n.changeLanguage` plus sets `<html lang>` on every change.
  - Exports `resources`, which nothing else uses (`grep -rn "resources\b" apps/dashboard/src` finds only index.ts).
- **`main.tsx`:** imports `./i18n/index.js` for its side effect, then renders synchronously.
- **Switchers:** two places call `useLanguageStore.getState().setLanguage` directly.
  - `pages/SettingsPage.tsx:168`;
  - `components/owner/PublicPageShell.tsx:67`, on the public pages.
- **The store:** `useLanguageStore` is synchronous. It persists to `localStorage.revamp_language` and stays as is (ticket note).
- **The theme:** `theme/theme.ts` takes `language` from the store through `App.tsx` (`getTheme(mode, language)`, `MUI_LOCALES[language]`). The MUI and Data Grid locales are not part of this ticket; they keep following the store.
- **Tests:** about 50 dashboard specs `import '…/i18n/index.js'`, and about 10 switch the language synchronously.
  - For example, `LeadsDataGrid.spec.ts:155` sets `setLanguage('ru')` and renders at once; `SeoStandardsCard.spec.ts:105` loops over all five.
  - With lazy bundles these would render English unless the bundles are loaded first.
- **The logger:** `logClientError(kind, message, context?, error?)` in `utils/logger.ts`. Kinds: `'render' | 'request' | 'network' | 'uncaught' | 'unhandled-rejection'`. A failed chunk is `'network'`.

## Design

### 1. `apps/dashboard/src/i18n/loadLanguage.ts` (new)

The module imports the `i18next` singleton and `en` only, **never** `./index.js`, so the test setup can import it without initializing i18next.

```ts
import i18n from 'i18next';
import type { Translation } from './locales/en.js';
import type { AppLanguage } from './languages.js';

/** Every language but English is its own chunk (REV-253); English is the fallback and ships in the entry chunk */
const LOADERS: Record<Exclude<AppLanguage, 'en'>, () => Promise<Translation>> = {
  ru: () => import('./locales/ru.js').then((m) => m.ru),
  be: () => import('./locales/be.js').then((m) => m.be),
  pl: () => import('./locales/pl.js').then((m) => m.pl),
  lt: () => import('./locales/lt.js').then((m) => m.lt),
};

/** Adds a language's bundle to i18next once; resolves at once for English or a bundle already added. A failed load is forgotten so a later call retries. */
export function loadLanguage(language: AppLanguage): Promise<void>

/** Test helper: every bundle, so specs can switch languages synchronously */
export function loadAllLanguages(): Promise<void>
```

- **Caching:** keep one in-flight promise per language in a `Map`, and delete it on rejection.
- **Adding:** `i18n.addResourceBundle(language, 'translation', bundle, true, true)`.
- **Already present:** skip when `i18n.hasResourceBundle(language, 'translation')`.

### 2. `apps/dashboard/src/i18n/index.ts`

- Import only `en`. Init with `resources: { en: { translation: en } }`, `lng: initialLanguage` and `fallbackLng: 'en'`. Keys resolve to English until the bundle is added.
- Remove the unused `resources` export, but keep a local constant. If `typeof resources` is used for typing anywhere (check `i18next.d.ts`), keep a type that still points at `en`. `i18next.d.ts` stays unchanged.
- Add and export:
  ```ts
  /** The language switchers' entry point (REV-253): loads the bundle first, then changes the store. A failed chunk keeps the current language and is logged. */
  export async function switchLanguage(language: AppLanguage): Promise<boolean>
  ```
  - It awaits `loadLanguage`, then calls `useLanguageStore.getState().setLanguage(language)` and returns `true`.
  - On failure it calls `logClientError('network', 'Interface language failed to load', { language }, error)` and returns `false`. The store, i18next and `<html lang>` stay unchanged.
- Add and export:
  ```ts
  /** Before the first render (main.tsx): the saved language's bundle. On failure the session runs in English for now, without overwriting the saved choice. */
  export async function prepareInitialLanguage(): Promise<void>
  ```
  - It awaits `loadLanguage(initial)`, then `i18n.changeLanguage(initial)`, so i18next re-resolves with the bundle present.
  - On failure it logs as above, then `useLanguageStore.setState({ language: 'en' })` (not `setLanguage`, which would persist), `i18n.changeLanguage('en')` and sets `<html lang>` to en.
- **The store subscription stays as a safety net** for any direct `setLanguage` call: `void loadLanguage(lang).then(() => i18n.changeLanguage(lang), log)` plus `<html lang>`.
  - If the load fails there, log it and leave i18next on its current language.
  - The two switchers no longer rely on it, because they go through `switchLanguage`.

### 3. `main.tsx`

Render inside `void prepareInitialLanguage().finally(() => render())`. Don't use top-level `await`: the Vite build target may not support it. `installGlobalErrorLogging()` stays before it.

### 4. Switchers

- `SettingsPage.tsx` and `PublicPageShell.tsx` call `void switchLanguage(value as AppLanguage)` instead of the store's `setLanguage`.
- The select shows the store value, so it changes when the bundle arrives. That's fine: the chunk is tens of KB and cached afterwards.
- Remove the `setLanguage` selector if it becomes unused.

### 5. Tests

- **`vitest.setup.ts`**, in the dashboard branch of the existing `beforeEach` (or a `beforeAll` gated the same way):
  - `const i18next = (await import('i18next')).default`;
  - if `i18next.isInitialized`, `await (await import('./apps/dashboard/src/i18n/loadLanguage.js')).loadAllLanguages()`;
  - specs that never import i18n stay as they are.
  - Check that `i18next` resolves to the same instance the dashboard uses (hoisted). If not, import it through a path under `apps/dashboard` instead.
- **New `apps/dashboard/src/i18n/__tests__/loadLanguage.spec.ts`:**
  - `en` resolves without adding anything;
  - `ru` adds the bundle once, and two concurrent calls make one import;
  - a failed loader rejects, and a second call retries. Use `vi.doMock` of the locale module, or inject loaders through a non-exported seam only if needed; keep it simple.
  - `loadAllLanguages` adds four bundles.
- **`switchLanguage`:**
  - on success the store and `i18n.language` change, and `<html lang>` is set;
  - on failure the store is unchanged, `logClientError` is called with `'network'`, and it returns `false`.
- **`prepareInitialLanguage`:**
  - with a saved `pl`, after it resolves `i18n.t('language.label')` is the Polish text (no English first render);
  - on failure the store is `en` and `localStorage` still holds `pl`.
- **Existing specs:** `i18n.spec.ts` may assert `resources`; adapt it to the new shape and keep its intent. All the other specs must pass unchanged. If one still fails because it renders before the setup's load, add `await loadAllLanguages()` in that spec and report it.
- **Settings and the public page shell:** a test that picking a language calls `switchLanguage`, or the existing specs updated. Mock `../i18n/index.js`'s `switchLanguage` only where needed.

### 6. Measure (acceptance criterion)

- **Before and after:** measure in the worktree, first at the plan commit (before any code change), then again after your change. Never build in the main checkout.
- **Steps:**
  1. `npm run build --workspace=@revamp/dashboard`;
  2. `npx vite preview --port 4173 --strictPort` in `apps/dashboard` (background; record its PID and kill only it);
  3. `npm run measure:load --workspace=@revamp/dashboard`.
- **Record:** the entry chunk size (raw and gzip from the build output), the four new locale chunks, and the measure script's sign-in and queue totals, before and after. If 4173 is busy, report it, don't kill anything.
- **Report:** the numbers. Opus adds them to `frontend-expertise.md` §11 in Revamp-docs, so don't edit Revamp-docs.

### 7. Docs inside the repo

`apps/dashboard/AGENTS.md`: one line near the i18n or performance rules:
- languages other than English are lazy chunks (`i18n/loadLanguage.ts`, REV-253);
- switchers call `switchLanguage`, never the store's `setLanguage` directly;
- `main.tsx` awaits `prepareInitialLanguage`;
- a new language needs a loader entry.

Check whether a "new language" checklist exists anywhere (`grep -rn "new language\|locales/" AGENTS.md apps/dashboard/AGENTS.md README.md`) and add the loader there.

## Verification

1. The new and touched specs; then all dashboard specs (`npx vitest run apps/dashboard` from the repo root, never from inside the app).
2. **Gates, from the worktree root:**
   - `npm audit --audit-level=high`;
   - `npm run format:check`;
   - `npm run build:packages`;
   - `npm run typecheck`;
   - `npm run lint` (0 errors, 9 warnings);
   - `npm test`;
   - `npm run build`;
   - `npm run test:e2e`. It needs `revamp-redis` running; check with `docker ps`, never start or stop it.
3. **The build output:** `ru-*.js`, `be-*.js`, `pl-*.js` and `lt-*.js` are separate chunks, and the entry chunk no longer contains a Russian string. For example, `grep -c "Язык интерфейса" dist/assets/index-*.js` gives 0.
4. **Opus does the browser check:** all five languages, a reload with each saved, and the console.
5. **Commit:** `perf(REV-253): load only the active interface language; other languages are lazy chunks`, with the Sonnet co-author line.

## Hard rules for the implementer

- Work only in `../Revamp-dev-rev253` on this branch. Never `git stash`. Never `npm ci` in the main checkout (in the worktree it's fine if `node_modules` is missing). Never read `.env`.
- Never touch `revamp-mongo`, `revamp-stack` or the dev data. Don't start or stop containers.
- Use foreground or background Bash only, never Monitor. Kill only the PIDs you started, and no `pkill` by pattern.
- In zsh, quote globs, and a no-match glob aborts the command. Temp files go in `/private/tmp/claude-501/s/294128955918/scratchpad/rev253-impl`.
- Don't push and don't touch Linear. Report every deviation from this plan.
