# REV-242: Lower the price of an unsold lot at each release slot — Implementation Plan

> **For agentic workers:** the `implementer` agent builds this plan task by task in the worktree `../Revamp-dev-rev242` (branch `ymorpheus/rev-242-declining-lot-price`). Steps use checkbox (`- [ ]`) syntax for tracking. Report every deviation.

**Goal:** An OPEN lot that stays unsold gets cheaper at every release slot after its release, down to the floor; the masked listing shows that current price and a reservation charges it.

**Architecture:** One pure function in `@revamp/validation` computes the current price from the stored audit price, the release time and `now` (no background writes, no stored history). The simulation's declining rule delegates to the same function, so the evidence and the product use one rule. The API computes the price in one helper used by the listing, the reservation and the admin list; `@revamp/db` stays free of env and `@revamp/validation` by taking the price as a callback.

**Tech Stack:** TypeScript, Zod, Mongoose (real in-memory replica set in tests), Express, React + MUI, Vitest.

**Spec:** Linear REV-242 (acceptance criteria below), evidence in `../Revamp-docs/research.md` §5 (REV-239).

## Global Constraints

- New variable `LOT_PRICE_DECAY_PERCENT`, integer 0–90, default **15**; `0` turns the decay off (price = stored price). Empty string = unset, a bad value throws a ZodError at startup (same pattern as `lotPriceSettingsFromEnv`).
- Rule, per slot: `price = max(floor, roundToStep(price * (1 - percent / 100), stepCents))`, compounding, starting from the stored `Lot.priceCents`. Same arithmetic as the simulation's `decliningPrice` today (`1 - 15/100` and `1 - 0.15` are the same double), so the seed-42 report stays byte-identical.
- A slot counts when `releaseAt < slot <= now` (a slot at exactly `now` has already dropped the price; the release slot itself does not count). Slots are `LOT_RELEASE_HOURS_UTC` (`scanSettings.releaseHoursUtc`), UTC only.
- The current price is never above the stored price (a floor raised after the lot was made does not raise its price) and never below `min(floor, stored)`.
- Deterministic and pure: no clock inside the function, no DB writes, no LLM. `Lot.priceCents` keeps the audit price; nothing new is stored on the lot.
- The reservation stores the price it charged (`LotReservation.amountCents`); the PaymentIntent, ledger and refund keep using the reservation amount (unchanged code).
- A studio sees only the current price: no original price, decay percent or slot count in `MaskedLotSchema` (strict schema stays as it is).
- The simulation keeps its own stated 15 % (`DECLINE_PER_SLOT`): `LOT_PRICE_DECAY_PERCENT` does not change simulation results.
- Five locales (en, ru, be, pl, lt) for any new dashboard string; theme tokens only.

## Review Focus

1. **Reservation across a slot boundary** — a studio reserves at 16:59:30 and pays at 17:00:30: the charge is the 16:59 price stored on the reservation, not the lower 17:00 price, and the lot does not reprice under a PENDING reservation. → Task 3 test.
2. **Floor raised after creation** — a lot stored at €15 when `LOT_PRICE_FLOOR_CENTS` is now €20: the current price stays €15, never €20. → Task 1 test.
3. **Rounding fixed point** — with a 500 step, 1500 × 0.85 = 1275 rounds back to 1500: the price stops there (no infinite loop, no oscillation) and a lot open for a year computes in constant-bounded time. → Task 1 test.
4. **Lot opened at a non-slot time / release in the future** — `releaseAt` after `now` gives 0 slots (stored price), and a `releaseAt` that is not itself a slot counts the slots after it. → Task 1 test.
5. **Stale card in the dashboard** — the card shows €40 from a listing fetched before 17:00, the reservation charges €35: the buy dialog shows the reservation's amount (`state.amountCents`) before the studio confirms. → checked in Chrome (Task 5), existing `BuyLotDialog` behaviour; add an assertion if `purchaseFlow.spec.ts` covers the amount label.

---

### Task 1: Pure current-price function and the setting

**Files:**
- Modify: `packages/validation/src/lot-release.ts` (add `releaseSlotsBetween`)
- Modify: `packages/validation/src/lot-price.ts` (add `decayedLotPrice`, `currentLotPrice`, `lotPriceDecayPercentFromEnv`, `DEFAULT_LOT_PRICE_DECAY_PERCENT`)
- Modify: `apps/api/src/simulation/pricing.ts` (`decliningPrice` delegates)
- Test: `packages/validation/__tests__/lot-release.spec.ts`, `packages/validation/__tests__/lot-price.spec.ts`

**Interfaces (Produces):**
- `releaseSlotsBetween(from: Date, to: Date, hoursUtc: readonly number[]): number` — slots `s` with `from < s <= to`; `0` when `to <= from` or `hoursUtc` is empty. Computed arithmetically (slots up to `t` = `floor(t / DAY) * hours.length + #{h : dayStart + h·HOUR <= t}`), not by iterating days.
- `decayedLotPrice(storedCents: number, slots: number, opts: { decayPercent: number; stepCents: number; floorCents: number }): number` — compounding rule from Global Constraints; effective floor `min(floorCents, storedCents)`; returns `storedCents` when `slots <= 0` or `decayPercent === 0`; stops early when the price stops changing.
- `currentLotPrice(input: { storedCents: number; releaseAt: Date; now: Date; hoursUtc: readonly number[]; decayPercent: number; stepCents: number; floorCents: number }): number`
- `DEFAULT_LOT_PRICE_DECAY_PERCENT = 15`; `lotPriceDecayPercentFromEnv(env: Record<string, string | undefined>): number` (Zod `int().min(0).max(90)`).

- [ ] **Step 1: Failing tests** in `lot-release.spec.ts` (`describe('releaseSlotsBetween')`), hours `[9, 17]`:
  - `09:00 → 16:59:59.999` same day = 0; `09:00 → 17:00:00.000` = 1; `09:00 → 09:00 next day` = 2; `09:00 → 09:00 + 7 days` = 14
  - `12:34 → 17:00` = 1 (non-slot release); `to < from` = 0; `to === from` = 0; `hoursUtc []` = 0
  - consistency: for 200 seeded random `(from, to)` pairs within 30 days, equals a brute-force count over `nextReleaseTimes` (write the brute force in the test)
- [ ] **Step 2: Failing tests** in `lot-price.spec.ts` (`describe('decayedLotPrice / currentLotPrice')`), step 500, floor 1500:
  - `decayedLotPrice(4000, 1, 15%)` = 3500 (3400 → 3500); `(4000, 2)` = 3000 (2975 → 3000); `(9900, 1)` = 8500 (8415 → 8500)
  - floor: `(2000, 1)` = 1500 (1700 → 1500); `(2000, 5)` = 1500
  - fixed point: `(1500, 100)` = 1500; with floor 1000, `(1500, 10)` = 1500 (1275 rounds back) — and `(9900, 100_000)` returns in < 50 ms
  - stored below floor: `decayedLotPrice(1500, 3, { floorCents: 2000, … })` = 1500
  - off: `decayPercent 0` → stored price for any slots; `slots 0` → stored price
  - `currentLotPrice` with `releaseAt` 09:00 and `now` 16:59 → stored; `now` 17:00 → one drop; `releaseAt` in the future → stored
  - sameness with the simulation: for stored ∈ {1500, 2500, 4000, 9900} and slots 0–30, `decayedLotPrice(…, 15%)` equals the old loop (inline the old `decliningPrice` loop in the test as the reference)
  - `lotPriceDecayPercentFromEnv`: unset/empty → 15; `"0"` → 0; `"90"` → 90; `"91"`, `"-1"`, `"2.5"`, `"abc"` throw
- [ ] **Step 3: Run** `npx vitest run packages/validation/__tests__/lot-price.spec.ts packages/validation/__tests__/lot-release.spec.ts` → FAIL (functions not exported)
- [ ] **Step 4: Implement** the four exports; export them from the package index if `lot-price.ts` / `lot-release.ts` are re-exported by name.
- [ ] **Step 5: Simulation delegates:** add `DECLINE_PERCENT_PER_SLOT = 15` in `pricing.ts`, define `DECLINE_PER_SLOT = DECLINE_PERCENT_PER_SLOT / 100` (keep its comment), and make `decliningPrice(auditPriceCents, unsoldSlots, settings)` return `decayedLotPrice(auditPriceCents, unsoldSlots, { decayPercent: DECLINE_PERCENT_PER_SLOT, stepCents: settings.stepCents, floorCents: settings.floorCents })`. The percent is the integer constant, so the setting and the simulation share one integer-percent input.
- [ ] **Step 6: Run** `npm run build:packages && npx vitest run packages/validation apps/api/src/simulation` → PASS, including `seed42-report.spec.ts` (byte-identical report).
- [ ] **Step 7: Commit** `feat(REV-242): current lot price falls at each release slot (pure, shared with the simulation)`

### Task 2: Listing shows the current price

**Files:**
- Modify: `apps/api/src/config/env.ts` (export `lotPriceDecayPercent = lotPriceDecayPercentFromEnv(process.env)`)
- Modify: `apps/api/src/services/lot.service.ts` (add `currentPriceOfLot`; `toMaskedCandidate(row, now)`)
- Test: `apps/api/src/routes/__tests__/lot.routes.spec.ts`

**Interfaces:**
- Consumes: `currentLotPrice` (Task 1), `scanSettings.releaseHoursUtc`, `lotPriceSettings.{stepCents, floorCents}`.
- Produces: `currentPriceOfLot(lot: { priceCents: number; releaseAt?: Date | string | null }, now: Date, decayPercent: number = lotPriceDecayPercent): number` in `lot.service.ts` — returns `lot.priceCents` when `releaseAt` is missing. The only place the API computes a lot's price.

- [ ] **Step 1: Failing tests** in `lot.routes.spec.ts` (injected `fetchLots` and `now`, as the file already does): rows with `priceCents 4000`, `releaseAt` today 09:00 UTC
  - `now` 16:59 → item `priceCents` 4000; `now` 17:00 → 3500; `now` next day 09:00 → 3000
  - a row with `priceCents 1500` at `now` + 10 days → 1500 (floor)
  - the item has exactly the existing `MaskedLotSchema` keys (no `basePriceCents`, `decay`, `slots`)
  - decay 0: `currentPriceOfLot({ priceCents: 4000, releaseAt }, now + 3 days, 0)` = 4000 (unit test on the helper)
- [ ] **Step 2: Run** `npx vitest run apps/api/src/routes/__tests__/lot.routes.spec.ts` → FAIL (listing returns 4000 at 17:00)
- [ ] **Step 3: Implement** — `listMaskedLotsForStudio` computes `now` once, passes it to the fetcher and to `toMaskedCandidate(row, now)`, which sets `priceCents: currentPriceOfLot(row, now)`.
- [ ] **Step 4: Run** the spec → PASS
- [ ] **Step 5: Commit** `feat(REV-242): the masked listing shows the current price`

### Task 3: Reservation charges the current price

**Files:**
- Modify: `packages/db/src/lot-purchase.ts` (`ReserveLotInput.priceOf`)
- Modify: `apps/api/src/services/payments/purchase.service.ts` (pass `priceOf`)
- Test: `packages/db/src/__tests__/real-mongo.spec.ts` (real-MongoDB tests live in this one file), `apps/api/src/routes/__tests__/purchase.routes.spec.ts`

**Interfaces:**
- Consumes: `currentPriceOfLot` (Task 2).
- Produces: `ReserveLotInput.priceOf?: (lot: { priceCents: number; releaseAt?: Date }, now: Date) => number` — called inside the transaction with the same `now` the reservation uses; default `lot.priceCents`. `reserveLot` throws a plain `Error` when the result is not a non-negative integer or exceeds `lot.priceCents` (a programming error, never a studio-facing code).

- [ ] **Step 1: Failing db tests** (real-mongo.spec.ts, `describe('reserveLot price (REV-242)')`):
  - `priceOf` returning 3500 for a lot stored at 4000 → `reservation.amountCents === 3500`, `Lot.priceCents` still 4000
  - no `priceOf` → 4000 (existing callers unchanged)
  - `priceOf` returning 4500, `-1` or `3500.5` → rejects, lot still OPEN, no reservation written
  - `priceOf` receives the reservation's `now` (assert the argument equals `input.now`)
- [ ] **Step 2: Failing route tests** (purchase.routes.spec.ts, fake Stripe gateway as the file already uses; set the lot's `releaseAt` today 09:00 and drive `now` with `vi.setSystemTime`):
  - reserve at 16:59:30 → 201, PaymentIntent amount 4000, reservation 4000; then at 17:00:30 the reservation and the gateway call still show 4000 (succeeded webhook path unchanged, ledger entry 4000)
  - the reservation expires, lot reopens; reserve again at 17:10 → PaymentIntent amount 3500, reservation 3500
  - with decay 0 injected (if the service reads `lotPriceDecayPercent` from env, make `reserveLotForStudio` take an optional `deps.decayPercent` for the test) → 4000 at any time
- [ ] **Step 3: Run** both specs → FAIL
- [ ] **Step 4: Implement** `priceOf` in `reserveLot` (`amountCents: priceOf(lot, now)` after the lot's compare-and-set, before `LotReservation.create`); `reserveLotForStudio` passes `priceOf: (lot, now) => currentPriceOfLot(lot, now, decayPercent)`.
- [ ] **Step 5: Run** both specs and `npx vitest run apps/workers/src/services/__tests__/purchase-verification.spec.ts` → PASS
- [ ] **Step 6: Commit** `feat(REV-242): a reservation charges the current price and keeps it`

### Task 4: Admin list shows the current price

**Files:**
- Modify: `apps/api/src/services/lot.service.ts` (`listLots` adds `currentPriceCents` to OPEN rows with `releaseAt <= now`)
- Modify: `packages/shared-types/src/index.ts` (admin lot row type: `currentPriceCents?: number`)
- Modify: `apps/dashboard/src/components/admin/AdminLotsTab.tsx` (column "Current price"; existing column renamed "Audit price")
- Modify: the five locale files (`admin.lots.auditPrice`, `admin.lots.currentPrice`)
- Test: admin lots route spec (the file that covers `GET /admin/lots`), and a dashboard spec for the column if `AdminLotsTab` has one; otherwise a `.spec.ts` with `createElement` (`.spec.tsx` is skipped)

- [ ] **Step 1: Failing test:** `GET /admin/lots` at 17:00 for an OPEN lot stored at 4000 released 09:00 → `currentPriceCents 3500`, `priceCents 4000`; a DRAFT, SOLD or not-yet-released lot has no `currentPriceCents`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS; dashboard test renders "Current price" with the formatted 35,00 €-style value and an empty cell for a DRAFT row.
- [ ] **Step 5: Commit** `feat(REV-242): the admin lot list shows the audit price and the current price`

### Task 5: Settings, docs in this repo, gates and end-to-end check

**Files:**
- Modify: `.env.example` (after `LOT_PRICE_STEP_CENTS`: comment + `LOT_PRICE_DECAY_PERCENT=15`)
- Modify: `README.md` (pricing settings list), `apps/api/AGENTS.md` (market rules: the current price is computed by `currentPriceOfLot` only; listing, reservation and admin use it; `Lot.priceCents` is the audit price; no background repricing)
- Modify: `docker-compose.full.yml` / deploy env lists only if they enumerate the `LOT_PRICE_*` variables (grep first)

- [ ] **Step 1:** Edit the files above; `grep -rn LOT_PRICE_STEP_CENTS` across the repo (outside `node_modules`, `dist`) and add the new variable everywhere that list appears.
- [ ] **Step 2: Gates** in the worktree: `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors, no new warnings), `npm test` (0 failures; on mass 5 s timeouts check `uptime` and rerun), `npm run build`.
- [ ] **Step 3: End to end on an isolated stack** (in-memory replset :27118, an empty spare Redis DB, API :4100, Vite :5174; never the shared `revamp-mongo`):
  - make a lot and open it through the admin endpoint, then set its `releaseAt` two slots in the past directly in the isolated in-memory database (the clock cannot be moved in the running app);
  - `GET /lots` shows the price two drops down; the admin tab shows the audit and the current price;
  - reserve in Chrome: the buy dialog and the Stripe test PaymentIntent show the decayed amount; stop there (no payment needed); no new console errors.
- [ ] **Step 4: Commit** `docs(REV-242): LOT_PRICE_DECAY_PERCENT and the current-price rule`

## Out of scope

- Repricing a RESERVED lot or changing a reservation's amount.
- Showing the studio any price history, a countdown to the next drop, or the decay setting.
- Changing the simulation's assumptions or report (it must stay byte-identical).
- `../Revamp-docs` (spec §3.13 current price, OpenAPI description of `priceCents`, research.md §5 "follow-up done", database-expertise note that `Lot.priceCents` is the audit price): done in the pipeline's docs step after merge.
