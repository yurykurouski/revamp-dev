# REV-290: short table labels so the All leads table fits at 1440 px in every language

- **Ticket:** [REV-290](https://linear.app/revamp-proect/issue/REV-290/all-leads-table-chip-labels-in-rubepllt-are-cut-off-at-1440-px) (Bug).
- **Branch:** `ymorpheus/rev-290-short-table-labels`.
- **Worktree:** `../Revamp-dev-rev290`.

## Findings (Opus, 18 December 2026)

REV-252 fixed the column widths (`LEADS_GRID_WIDTHS`, 1308 of 1318 px at 1440). Several labels are longer than their column in ru/be/pl/lt, and no split of the widths can fix that. Measured widest content plus padding:

| Column | Width | ru | be | pl | lt |
|---|---|---|---|---|---|
| Site type | 134 | 211 | 187 | 157 | 166 |
| Status | 160 | 166 | 166 | 195 | 167 |
| Niche | 128 | 143 | 161 | 188 | 137 |
| Actions | 178 | 201 | 206 | 176 | 178 |

Correction to the ticket: "Аудит..." is the full Russian label of `AUDITING` (it ends in "..." on purpose), not a cut-off.

The long labels:
- **Site type:** «Небольшой многостраничный», «Одностраничный», «Невялікі шматстаронкавы», «Аднастаронкавы», «Mała wielostronicowa», «Jednostronicowa», «Nedidelė kelių puslapių».
- **Status:**
  - «Переход по ссылке», «Вовлечён (30с+ / CTA)», «Аудит завершён»;
  - «Пераход па спасылцы», «Уцягнуты (30с+ / CTA)»;
  - «Czeka na weryfikację», «Zaangażowany (30s+ / CTA)»;
  - «Atsisakė prenumeratos», «Įsitraukęs (30 s+ / CTA)».
- **Niche:** «Стоматология», «Недвижимость», «Салон красоты», «Стаматалогія», «Салон прыгажосці», «Warsztat samochodowy», «Nieruchomości», «Grožio salonas», «Odontologija».
- **Actions:** «Повторить аудит» and «Паўтарыць аўдыт» push the reject icon past the edge.

Every locale has the same typed shape (`Translation = DeepStrings<typeof en>`), and `locales.spec.ts` checks that every locale has exactly the English keys. So a short-label block must exist in all five languages with the full key set. Where the full label already fits, the short label is simply the same text.

## Approach

The table, and only the table, shows a short label. When the short label differs from the full one, the full label goes in a tooltip.

Other screens keep their full labels: the review queue, Kanban, the lead header and the filters.

`AuditFailedActions` gets an optional `compact` prop. Only the grid passes it, so the Kanban card and the queue keep "Повторить аудит".

## Changes

### 1. Locales: a new `grid.short` block in all five languages

Shape, in `en.ts` inside `grid`:

```ts
short: {
  siteComplexity: { ONE_PAGE_BROCHURE: '…', SMALL_MULTI_PAGE: '…', COMPLEX: '…' },
  statuses: { QUEUED: '…', …all 13… },
  niches: { dental: '…', …all 8… },
  retryAudit: '…',
},
```

Proposed texts. Where a cell says "= full", copy the existing full label.

**Site type** (column 134 px; the one-page chip also has a 14 px icon):

| | ONE_PAGE_BROCHURE | SMALL_MULTI_PAGE | COMPLEX |
|---|---|---|---|
| en | = full (One-page) | = full (Small multi-page) | = full |
| ru | 1 страница | Неск. страниц | = full (Сложный) |
| be | 1 старонка | Некалькі старонак | = full (Складаны) |
| pl | 1 strona | Kilka stron | = full (Złożona) |
| lt | 1 puslapis | Keli puslapiai | = full (Sudėtinga) |

**Status** (column 160 px). Every other status is "= full":

| | AUDITED | CLICKED | ENGAGED | NEEDS_APPROVAL | UNSUBSCRIBED |
|---|---|---|---|---|---|
| en | = full | = full | Engaged | = full | = full |
| ru | Аудит готов | Клик по ссылке | Вовлечён | = full | = full |
| be | Аўдыт гатовы | Клік па спасылцы | Уцягнуты | = full | = full |
| pl | = full | = full | Zaangażowany | Do weryfikacji | = full |
| lt | = full | = full | Įsitraukęs | = full | Atsisakė |

**Niche** (column 128 px, including the emoji). Every other niche is "= full":

| | dental | auto | beauty | real_estate |
|---|---|---|---|---|
| en | = full | = full | = full | = full |
| ru | Дантисты | = full | Красота | Риелторы |
| be | Дантысты | = full | Прыгажосць | Рыэлтары |
| pl | Dentyści | Warsztat | = full | Nieruchom. |
| lt | Odontologai | = full | Grožis | = full |

**`retryAudit`:**

| en | ru | be | pl | lt |
|---|---|---|---|---|
| Retry audit | Повторить | Паўтарыць | Ponów audyt | Kartoti |

**The measurement decides.**
- If a proposed text still doesn't fit, shorten it further. Prefer a whole word to an abbreviation with a dot.
- If a "= full" label turns out not to fit, give it a short text.
- Report every text you changed from this table.
- Keep the meaning. If you're unsure of a Belarusian or Lithuanian wording, keep the proposed one and flag it in the report rather than inventing one.

### 2. A helper: `apps/dashboard/src/utils/tableLabel.ts`

```ts
/** The table's short label and, when it differs, the full one for the tooltip (REV-290) */
export const tableLabel = (short: string, full: string): { label: string; tooltip: string | null } =>
  short === full ? { label: short, tooltip: null } : { label: short, tooltip: full };
```

### 3. `LeadsDataGrid.tsx`

- **Niche chip:** label `${emoji} ${short}`. When there's a tooltip, wrap the chip in `<Tooltip title={full}>`, where `full` is the existing `t('niches.x')`. An unknown niche stays as is.
- **Status chip:** the short label from `t('grid.short.statuses.X')` for a known status. The tooltip:
  - For `AUDIT_FAILED` with `auditError`, it's the error, as today.
  - Otherwise it's the full label when that differs.

  Don't nest two tooltips.
- **Site type:** `SiteComplexityChip` gets an optional `short?: boolean` prop. With it, the chip's label is `t('grid.short.siteComplexity.X')`. Its existing tooltip (`siteComplexity.hints.X`) becomes `${full label}: ${hint}` when the short label differs, and stays the hint alone otherwise. The grid passes `short`; every other caller is unchanged.
- **Actions:** `<AuditFailedActions lead={…} compact />`.
- No change to `LEADS_GRID_WIDTHS`.

### 4. `AuditFailedActions.tsx`

- Add an optional `compact?: boolean` prop.
- When it's set, the Retry button shows `t('grid.short.retryAudit')`. If that differs from `t('auditFailure.retry')`, wrap the button in a `Tooltip` with the full label, and set `aria-label` to the full label.
- Without `compact`, nothing changes.

### 5. Tests

- **`tableLabel` unit tests:** equal → no tooltip, different → tooltip.
- **`locales.spec.ts` (or a new focused spec):** for every language, every `grid.short` label is no longer than its full label, measured in characters. "No longer" is a cheap guard that a short label never grows; say so in the test name.
- **`LeadsDataGrid.spec.ts`, rendering in `ru`** (see how the existing tests pick a language; `getTheme('dark', 'ru')` plus `i18n.changeLanguage('ru')` if needed):
  - a `SMALL_MULTI_PAGE` lead shows «Неск. страниц» (or the final text), not the full label;
  - an `ENGAGED` lead shows «Вовлечён»;
  - an `AUDIT_FAILED` lead's Retry button shows the short label and has the full `aria-label`.

  Restore the language to English afterwards, so other tests aren't affected.
- **`AuditFailedActions` test (find the existing spec):** without `compact` it keeps the full label.
- **`SiteComplexityChip`:** without `short`, the full label shows.

### 6. Measure (required, same method as REV-252)

- Reuse `/private/tmp/claude-501/s/294128955918/scratchpad/rev252-impl/measure.mjs`: copy it to `.../rev290-impl/` and point it at this worktree.
- Run `npm run dev:dashboard` in the worktree only. Check port 5173 first, use `--port 5174` if it's taken, and stop the server by its PID.
- Measure at 1440×900 in all five languages. Every chip and the Actions cell must fit its column, meaning the content's `scrollWidth` is no more than the cell's `clientWidth` minus padding. Report the per-column table for main and the branch.
- The grid must not scroll horizontally at 1440.
- The extreme rows (a business name of 60+ characters, a very long city) are allowed to truncate, as before.
- **Screenshots** at 1440 in ru and en, light and dark, saved to `.../rev290-impl/`. Also hover one shortened chip and screenshot its tooltip.

### 7. Docs inside the repo

In `apps/dashboard/AGENTS.md`, extend the REV-252 line: "…; labels that don't fit use the table's short labels (`grid.short`, full text in a tooltip, REV-290)."

## Verification

1. The measurement table and the screenshots, in the report.
2. **Gates, all from the worktree root:**
   - `npm audit --audit-level=high`;
   - `npm run format:check`;
   - `npm run build:packages`;
   - `npm run typecheck`;
   - `npm run lint` (0 errors, 9 warnings);
   - `npm test`;
   - `npm run build`;
   - `npm run test:e2e`. It needs `revamp-redis` running; check with `docker ps` and never start or stop it. If an e2e spec reads a status or niche text in the table, it reads English, which doesn't change.
3. **Commit:** `fix(REV-290): All leads table, short chip and action labels with the full text in a tooltip, so every language fits at 1440 px`, with the Sonnet co-author line.

## Hard rules for the implementer

- Work only in `../Revamp-dev-rev290` on this branch. Never `git stash`. Never `npm ci` in the main checkout (in the worktree it's fine if `node_modules` is missing). Never read `.env`.
- Never touch `revamp-mongo`, `revamp-stack` or the dev data. Use only `dev:dashboard` in the worktree.
- Use foreground or background Bash only, never Monitor. Kill only the PIDs you started.
- Temp files go in `/private/tmp/claude-501/s/294128955918/scratchpad/rev290-impl`.
- If a label can't be made to fit, **stop and report**, with the numbers. Don't commit a truncation.
- Don't push and don't touch Linear. Report every deviation from this plan.
