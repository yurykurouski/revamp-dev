# REV-239 (E3.9): Market simulation comparing pricing rules — Implementation Plan

> **For agentic workers:** executed by the `implementer` agent (Sonnet), whole plan in one run, TDD (write each test, run it, see it fail, then implement). Steps use checkbox (`- [ ]`) syntax.

**Goal:** A seeded, deterministic market simulator that runs synthetic studios against synthetic lots under three pricing rules and produces a report comparing revenue, unsold share, buyer concentration and overpayment, with stated valuation assumptions and sensitivity runs; runnable as an npm script and from the Admin page.

**Architecture:** Pure TypeScript in `apps/api/src/simulation/` (no I/O, no clock, no `Math.random`, no LLM): a seeded PRNG, a lot generator, a studio model, a market loop and a metrics/report layer. Lot prices for the audit rule come from the real `priceFromAudit` (`@revamp/validation`), so the simulation prices exactly as production does. A CLI (`src/scripts/simulate-market.ts`) writes the report; `POST /admin/simulations` runs the same function synchronously with bounded sizes and returns the report JSON; a fourth Admin tab renders it.

**Tech Stack:** TypeScript, Zod, Express, React/MUI, Vitest.

**Spec:** Linear REV-239 acceptance criteria; Business Analysis US7 ("a simulator with studios of different valuations, pricing rules (the audit-based formula, a flat price, a price that falls while a lot stays unsold), and studio uncertainty about a business's value because they see only the masked profile; metrics for revenue and unsold lots … the same seed gives the same result; the report compares revenue, share of unsold lots, buyer concentration and overpayment (purchases above realized value) per pricing rule … valuation distributions are stated and varied in sensitivity runs"). Read first: root `AGENTS.md`, `apps/api/AGENTS.md` (admin routes), `apps/dashboard/AGENTS.md` (Admin page, locales, theme).

## Global Constraints

- Deterministic: the same seed and parameters give a byte-identical report (JSON and Markdown). No `Date`, no `Math.random`, no iteration over object keys whose order could vary (build objects in a fixed key order), numbers formatted with fixed decimals in the Markdown.
- No LLM, no network, no database: the simulation is synthetic and says so in the report (REV-45: this is a model, not data; the report's first line states "Synthetic simulation — not market data").
- `priceFromAudit` + `DEFAULT_LOT_PRICE_SETTINGS` (or the API's `lotPriceSettings` in the admin route) for the audit rule; `lotBandFromNeed` and `needLevel` for what studios see.
- Admin route behind `requirePlatformAdmin`; body validated by Zod; bounded sizes so a request cannot run long.
- New dashboard strings in all five locales; theme tokens only.

## Decisions (fixed here)

**PRNG:** `mulberry32(seed: number)` → `() => number` in [0,1); helpers `normal(rng)` (Box–Muller, one value per call, deterministic), `logNormal(rng, sigma)` = `exp(sigma * normal - sigma²/2)` (mean 1), `pick`, `shuffle` (Fisher–Yates). File `simulation/random.ts`.

**Lots (`simulation/lots.ts`):** `generateLots(rng, count)` → each lot: `siteEraScore` ∈ {0..8} (weights: 0→0.25, 1→0.15, 2→0.15, 3→0.15, 4→0.1, 5→0.08, 6→0.06, 7→0.04, 8→0.02), `violations` = floor(logNormal(0.9) × 8) capped 60, `standards` = 100 − 10 × binomial(10, 0.35), `lcpMs` = round(1500 + logNormal(0.6) × 2500); a 10 % chance per signal of "not measured" (left out, as REV-100). Then `need` via `priceFromAudit` and its `band`. **True value** (what the lead is worth to an average studio, hidden): `V = baseValue × (0.4 + 1.2 × need) × logNormal(valueSigma)` with `baseValue = 6000` cents (€60) — stated assumption.

**Studios (`simulation/studios.ts`):** `count` studios, each with `valuationMultiplier = logNormal(studioSigma)` (some value leads more), `budgetPerRelease` cents = round(10000 × logNormal(0.5)) (€100 typical), and a rights limit of 10. A studio's **estimate** of a lot uses only what the masked listing shows: `estimate = valuationMultiplier × E[V | band] × logNormal(maskSigma)`, where `E[V | band]` is the mean true value of all generated lots in that band (computed once per run — studios have learned the market average per band). Its **realized value** of a bought lot = `valuationMultiplier × V`.

**Market loop (`simulation/market.ts`):** lots are split evenly across `releases` release slots in generation order. At each slot: newly released lots join the unsold pool; studios act in a shuffled order (fair, seeded); each studio repeatedly buys the lot maximizing `estimate − price` while that surplus is > 0, the price fits its remaining budget for this slot and it holds fewer than 10 lots; bought lots leave the pool. Unsold lots stay for `maxListedReleases` (default 4) slots, then count as unsold.

**Pricing rules (`simulation/pricing.ts`):** `audit` (`priceFromAudit(lot).amountCents`), `flat` (the mean audit price over the run's lots, rounded to the price step), `declining` (starts at the audit price; after each slot unsold, −15 %, rounded to the step, never below the floor). Every rule runs on the same lots, studios and order (same seed) so differences come only from the rule.

**Metrics (`simulation/metrics.ts`) per rule:** `revenueCents`, `soldCount`, `unsoldShare` (unsold / lots), `buyerHHI` (Herfindahl index of purchase counts across studios, 0–1) and `topBuyerShare`, `overpaidShare` (purchases with price > realized value / purchases), `overpaymentCents` (sum of price − realized value over overpaid purchases), `meanSurplusCents` (mean realized value − price over purchases).

**Sensitivity:** scenarios over `valueSigma` ∈ {0.3, 0.6} × `maskSigma` ∈ {0.2, 0.5} × `studioSigma` 0.4 (4 scenarios), each with all three rules. Base parameters: 500 lots, 12 studios, 20 releases, seed from input (default 42).

**Report (`simulation/report.ts`):** `runSimulation(params) → SimulationReport` (typed: `params`, `assumptions: string[]` (every assumption above in one line each), `scenarios: { name, valueSigma, maskSigma, results: Record<'audit'|'flat'|'declining', RuleMetrics> }[]`, `summary: string[]` (deterministic sentences naming the rule with the highest revenue, lowest unsold share, lowest overpaid share per scenario)); `renderMarkdown(report)` → stable Markdown with the assumptions, one table per scenario and the summary.

**CLI:** `apps/api/src/scripts/simulate-market.ts`, `npm run simulate:market --workspace=@revamp/api -- [--seed 42] [--lots 500] [--studios 12] [--releases 20] [--out <file.md>] [--json <file.json>]`; prints the Markdown to stdout when no `--out`.

**Admin route:** `POST /admin/simulations` `SimulationRequestSchema { seed?: int 0–2^31−1 (default 42), lots?: 50–2000 (500), studios?: 2–100 (12), releases?: 5–100 (20) }` → `200 { data: SimulationReport }` using the API's `lotPriceSettings`. Synchronous (the default run must take < 1 s; test it).

**Dashboard:** Admin page gets a fourth tab "Simulation": a form (seed, lots, studios, releases, Run), then the assumptions list, a table per scenario (rows: rules; columns: revenue €, sold, unsold %, HHI, top buyer %, overpaid %, overpayment €, mean surplus €) and the summary; a "Download Markdown" button that builds the Markdown client-side is out of scope — show a note that the CLI writes it. All labels in five locales.

## Review Focus

1. **Byte-identical runs:** two runs with seed 42 produce `JSON.stringify` equal reports and equal Markdown; seed 43 differs. A test also runs the default sizes and asserts it finishes in < 1000 ms.
2. **Fair comparison:** all three rules see the same lots, studios and studio order: a test that the lot list and studio list are identical across rules within a scenario.
3. **Metric correctness on a hand-built micro-market** (2 studios, 3 lots, fixed values, no randomness through a test hook): exact revenue, unsold share, HHI, overpaid share and overpayment.
4. **Declining price never below the floor** and rounded to the step; a lot unsold after `maxListedReleases` counts once.
5. **Unmeasured signals** (10 %) are left out exactly as production does (no stand-in values) — the generator test asserts some lots have missing signals and `priceFromAudit` handles them.

---

### Task 1: Simulation core
**Files:** `apps/api/src/simulation/{random,lots,studios,pricing,market,metrics,report}.ts`, `apps/api/src/simulation/index.ts`; tests `apps/api/src/simulation/__tests__/*.spec.ts`.
- [ ] Failing tests: PRNG sequence for seed 42 (first 3 values pinned), `logNormal` mean ≈ 1 over 10 000 draws (±0.05), Review Focus 1–5 → implement → pass → commit `feat(REV-239): seeded market simulation core`.

### Task 2: CLI
**Files:** `apps/api/src/scripts/simulate-market.ts`, `apps/api/package.json` script `simulate:market`; test `apps/api/src/scripts/__tests__/simulate-market.spec.ts` (argument parsing, writes files to a temp dir).
- [ ] Failing tests → implement → pass → run it once with the defaults and save the output as `docs/simulation/2026-11-29-market-simulation-seed42.md` (committed, so the thesis has a fixed report) → commit `feat(REV-239): simulate:market script and the seed-42 report`.

### Task 3: Admin route
**Files:** `packages/validation/src/index.ts` or a new `simulation.ts` (`SimulationRequestSchema`), `apps/api/src/routes/admin.routes.ts`; tests in `admin.routes.spec.ts` (200 shape, 400 bounds, 403 non-admin) and `route-auth`/`tenant-isolation` classification (`NO_TENANT_DATA`).
- [ ] Failing tests → implement → pass → commit `feat(REV-239): run the simulation from the admin API`.

### Task 4: Admin tab
**Files:** `apps/dashboard/src/api/client.ts` (`adminApi.simulate`), `apps/dashboard/src/hooks/useAdmin.ts` (mutation), `apps/dashboard/src/components/admin/SimulationTab.tsx`, `apps/dashboard/src/pages/AdminPage.tsx`, locales ×5; tests `SimulationTab.spec.ts` (renders tables from a fixture, form bounds, error text via `marketErrorMessage`).
- [ ] Failing tests → implement → pass → commit `feat(REV-239): simulation tab on the admin page`.

### Task 5: Docs in repo and gates
- [ ] `apps/api/AGENTS.md`: the simulation (pure, seeded, where it lives, the rule that it stays synthetic and uses production pricing). README: the `simulate:market` script. Commit `docs(REV-239): area rules and README for the simulation`.
- [ ] Gates: `build:packages`, `typecheck`, `lint` (0 errors, 8 warnings), `npm test`, `npm run build`. No e2e stack needed beyond running the CLI (Task 2); the Opus session checks the Admin tab in Chrome.

## Docs to update (Opus session, after merge)
`research.md`: a section "Market simulation" with the assumptions, the seed-42 results table and the conclusion for the defaults (weights, k, reservation time, step) — the evidence US7 asks for; `spec.md` §3.13 (simulation requirements); OpenAPI (`POST /admin/simulations`) + CHANGELOG + request schema; `frontend-expertise.md` (Simulation tab); `npm run docs:index`.
