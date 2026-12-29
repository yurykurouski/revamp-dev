# REV-313: phone, opening hours, full-page capture, consent box — Implementation Plan

> **For agentic workers:** the `implementer` agent (Sonnet) executes this plan task by task on branch `ymorpheus/rev-313-contacts-capture-consent`, in its own worktree cut from `origin/main` (`e8e871ba` or later). Steps use checkbox (`- [ ]`) syntax. Report every deviation.

**Goal:** the audit stores a phone or opening hours only when the text really is one, the full-page capture is as wide as the viewport, and a visitor has to tick the consent box themselves.

**Architecture:** the page only collects candidate texts; new pure functions in Node (`contact-fields.ts`) decide what is a phone or opening hours, so the rules are unit-tested without a browser. The full-page capture always passes a clip of the viewport's width. The form template drops `checked`, and its script refuses to submit without consent.

**Tech Stack:** TypeScript, Playwright, Vitest.

**Spec:** [REV-313](https://linear.app/revamp-proect/issue/REV-313)

## Findings the ticket does not have yet

1. **The phone pattern also cuts real numbers.** Measured on today's pattern: `+48 22 542 18 04` gives `+48 22 542 18`, `+7 (812) 333-22-11` gives `+7 (812) 333-22`, `+370 5 263 9650` gives `5 263 9650`. It happens whenever a site has no `tel:` link and no schema.org phone.
2. **An invalid schema.org phone hides a good one.** `sanitizePhone(structured?.telephone || rawData.phone)` never tries the second value when the first is rejected.
3. **Cause of the narrow screenshot.** Until the site's carousels have started, the page overflows: one run measured 3022 × 11090 before the capture and 1445 × 6514 after it. The faulty image has the proportions of a page about 30,000 × 11,200, the same height as that early state. Playwright's `fullPage` takes the document's scroll width, and we clip only pages over the height cap.
4. **Removing `checked` is not enough.** The form is `novalidate` and its script never reads `#policy-consent`, so it would send without consent.

5. **The planned candidate pattern absorbed what followed a phone** (found in review): an hour, a year, part of a date, a postcode or a second number. The pattern was tightened: what is certainly not a phone is cut out first, a number of a fixed-length plan ends at its national length, an over-long run is rejected, and dotted or month-named ranges are no longer opening hours. A year after a number of another plan cannot be told from its last group, so it stays.

## Global Constraints

- When the code is not sure, the field stays empty; no value is guessed (root `AGENTS.md` §3.2.2, REV-45).
- Contacts come only from code, never from a model. No new dependency, environment variable, database field or UI text.
- Contact precedence stays: schema.org, then the dedicated element (`tel:` link), then visible text.
- Never add or audit a lead on the shared `revamp-mongo`; never approve outreach.
- Vitest runs from the repository root. Real-browser specs are listed in `vitest.browser-specs.ts`.
- Commits: `fix(REV-313): …`, with the attribution lines the session gives.

## Review Focus

1. A company or tax number next to the phone (`NIP 525-21-12-345`): not a phone. Test in Task 1.
2. Two phones in one block: the first one alone, never joined. Test in Task 1.
3. A price such as `1 200 000 zł` in the footer: not a phone. Test in Task 1.
4. An event schedule (`January 10-12`, `2026-2027`) in a `schedule` element: not opening hours. Test in Task 1.
5. A page that is shorter than the window, or whose height could not be read: still captured at viewport width. Test in Task 3.

## File Structure

| File | Change |
|---|---|
| `apps/workers/src/services/contact-fields.ts` | Create: pure rules for phones and opening hours |
| `apps/workers/src/services/__tests__/contact-fields.spec.ts` | Create |
| `apps/workers/src/services/brand-extractor.service.ts` | Raw types, precedence, `sanitizePhone` |
| `apps/workers/src/services/browser.service.ts` | Collect candidate texts; clip the capture |
| `apps/workers/src/services/__tests__/browser-capture.browser.spec.ts` | Create: real Chromium; add to `vitest.browser-specs.ts` |
| `apps/workers/src/templates/shared/booking.ts` | Consent box and script |
| Existing specs of these files | Update |

---

### Task 1: Rules for phones and opening hours

**Files:** create `contact-fields.ts` and its spec.

**Interfaces — produces:**

```ts
/** False for dates, year ranges and time ranges, and outside 7 to 18 digits */
export function looksLikePhone(value: string): boolean;
/** `marked`: texts of elements marked as a phone; `general`: contact, footer and header texts, in that order */
export function findPhone(texts: { marked: string[]; general: string[] }): string | undefined;
export function looksLikeOpeningHours(value: string): boolean;
```

- [ ] **Step 1: Write the failing tests**

```ts
it.each(['23-12-2026', '23.12.2026', '23/12/2026', '2026-12-23', '2005–2026', '9.00-18.00', '12345'])(
  '%s is not a phone', (v) => expect(looksLikePhone(v)).toBe(false));
it.each(['+370 5 263 9650', '8 5 263 9650', '+48 22 542 18 04', '(22) 123-45-67', '+7 (812) 333-22-11',
  '+370 612 34567', '+44 20 7946 0958', '+48111222333'])(
  '%s is a phone and is found whole', (v) => {
    expect(looksLikePhone(v)).toBe(true);
    expect(findPhone({ marked: [`Tel. ${v}`], general: [] })).toBe(v);
  });
it('skips a date before the phone', () =>
  expect(findPhone({ marked: [], general: ['News 23-12-2026 EHU strengthens', 'Call +370 5 263 9650'] })).toBe('+370 5 263 9650'));
it('prefers a marked element', () =>
  expect(findPhone({ marked: ['8 5 263 9650'], general: ['+48 22 542 18 04'] })).toBe('8 5 263 9650'));
it('takes the first of two phones', () =>
  expect(findPhone({ marked: ['+370 5 263 9650, +370 612 34567'], general: [] })).toBe('+370 5 263 9650'));
it.each(['NIP 525-21-12-345', 'REGON: 012345678', 'PVM kodas LT100001234567', '1 200 000 zł', 'Copyright 2005–2026'])(
  'finds no phone in %s', (v) => expect(findPhone({ marked: [], general: [v] })).toBeUndefined());

it.each(['Mon-Fri: 9am - 6pm', 'Pon-Pt: 09:00 – 19:00', 'I-V 9.00-18.00', 'Пн-Пт 9-18', '24/7'])(
  '%s is opening hours', (v) => expect(looksLikeOpeningHours(v)).toBe(true));
it.each(['14', '19:14:40', '9-18', 'January 10-12', '2026-2027', '23-12-2026', 'Centrum handlowe'])(
  '%s is not opening hours', (v) => expect(looksLikeOpeningHours(v)).toBe(false));
```

- [ ] **Step 2: Run them, expect FAIL** (module not found): `npx vitest run apps/workers/src/services/__tests__/contact-fields.spec.ts`
- [ ] **Step 3: Implement**, with these decisions:
  - Candidate pattern: `/(?<![\p{L}\d])(?:\+|00)?\(?\d(?:[ \u00a0.()\-–/]{0,3}\d){6,14}(?!\d)/gu`. A line break ends a candidate, so callers must not collapse line breaks.
  - A date needs a day of 1 to 31 and a month of 1 to 12, in `d-m-yyyy`, `m-d-yyyy` or `yyyy-m-d` order, with one of `-`, `.`, `/` or a space between the parts.
  - Skip a candidate when the 20 characters before it contain `NIP`, `REGON`, `KRS`, `VAT`, `PVM`, `IBAN`, `kodas`, `ИНН` or `УНП` as a word (any case).
  - Order: an international number (`+` or `00`) in `marked`, any valid one in `marked`, then the same two passes over `general`. In `general`, a number without `+` or `00` needs at least 9 digits.
  - Opening hours need one of: a time range where a side has minutes or am/pm; `24/7`; a weekday word (en, pl, lt, ru, be, full or short) with a range of hours up to 24.
- [ ] **Step 4: Run them, expect PASS**
- [ ] **Step 5: Commit** `fix(REV-313): rules for what counts as a phone and opening hours`

### Task 2: The audit uses the rules

**Files:** modify `brand-extractor.service.ts`, `browser.service.ts` (from lines 550 and 602) and their specs; create `browser-capture.browser.spec.ts` and list it in `vitest.browser-specs.ts`.

**Interfaces — consumes** Task 1. **Produces**, in `RawBrandExtractionData`: `phone?: string` (now only the `tel:` link), `phoneTexts?: { marked: string[]; general: string[] }`, `workingHoursTexts?: string[]` (replaces `workingHours`).

- [ ] **Step 1: Write the failing tests** in `brand-extractor.service.spec.ts`
  - schema.org phone `23-12-2026` with `tel:` phone `+370 5 263 9650` gives `+370 5 263 9650`;
  - no schema.org phone and no `tel:` link, `phoneTexts.general: ['23-12-2026', '+370 5 263 9650']` gives `+370 5 263 9650`;
  - only `23-12-2026` anywhere gives `undefined`;
  - `workingHoursTexts: ['14', 'Mon-Fri: 9am - 6pm']` gives `Mon-Fri: 9am - 6pm`; `['14']` gives `undefined`;
  - `sanitizePhone('23.12.2026')` gives `undefined`.
- [ ] **Step 2: Write the failing real-browser test.** `page.setContent` with a header, a `<div class="hourse time_left">14</div>`, a `<div class="contact-news">23-12-2026 News</div>`, a footer with `<div class="footer-contacts__phone">\n +370 5 263 9650 </div>` and no `tel:` link. After `extractRawBrandData(page)` and `processBrandData`, expect the phone `+370 5 263 9650` and `workingHours` undefined.
- [ ] **Step 3: Run both, expect FAIL**
- [ ] **Step 4: Implement**
  - In the page: `marked` from `[itemprop="telephone"], [class*="phone" i]`; `general` from `[class*="contact" i]`, then `footer`, then `header`. At most 50 elements each, each text cut to 5000 characters, line breaks kept. `workingHoursTexts` from today's selector, at most 20 elements, whitespace collapsed.
  - Phone: `sanitizePhone(structured?.telephone) ?? sanitizePhone(rawData.phone) ?? findPhone(rawData.phoneTexts)`; `sanitizePhone` also returns `undefined` when `looksLikePhone` is false.
  - Hours: `structured?.openingHours || content?.workingHoursText ||` the first of `workingHoursTexts` that `looksLikeOpeningHours`.
  - Change `workingHours` to `workingHoursTexts` in the raw data of `brand-extractor.service.spec.ts`, `browser.service.spec.ts`, `audit.worker.spec.ts` and `e2e-20-sites.spec.ts` where it is raw data, not the stored contact.
- [ ] **Step 5: Pin the empty case** in `mvp-page-finish.spec.ts`: with `contacts: {}` the finished page has no `tel:` and no `"telephone"`; in `mvp-source-brief.spec.ts`: without phone and hours, the placeholders contain neither `phone` nor `hours`. Both should pass without a code change; if one fails, fix the cause and report it.
- [ ] **Step 6: Run the five specs, expect PASS**
- [ ] **Step 7: Commit** `fix(REV-313): the audit stores only a real phone and real opening hours`

### Task 3: The full-page capture keeps the viewport's width

**Files:** modify `browser.service.ts` (`captureFullPageScreenshot`), `browser.service.spec.ts`, `browser-capture.browser.spec.ts`.

- [ ] **Step 1: Write the failing real-browser tests.** A page with a 30,000 px wide block, read back from the PNG header (width at byte 16, height at byte 20):

| Context | Page height | Expected PNG |
|---|---|---|
| 1440 × 900, scale 1 | 500 | 1440 × 900 |
| 1440 × 900, scale 1 | 3000 | 1440 × 3000 |
| 1440 × 900, scale 1 | 20000 | 1440 × 12000 |
| 375 × 812, scale 2 | 3000 | 750 × 6000 |

- [ ] **Step 2: Run them, expect FAIL** (30000 wide)
- [ ] **Step 3: Implement:** when there is a viewport, always pass `clip: { x: 0, y: 0, width: viewport.width, height: maxHeight }` with `fullPage: true`. Playwright trims the clip to the page (measured, all rows of the table), so the page height is no longer needed for the decision. Keep `autoScroll`, which loads lazy images.
- [ ] **Step 4: Update the mocked tests:** "should not clip full-page screenshots for pages within the height cap" now expects the clip with `height: FULL_PAGE_MAX_HEIGHT.desktop`; add one where `evaluate` rejects and the clip is still passed.
- [ ] **Step 5: Run both specs, expect PASS**
- [ ] **Step 6: Commit** `fix(REV-313): the full-page capture is as wide as the viewport`

**Known limit:** a capture taken before a carousel has started is now the right width, but can still show that early state. Waiting for every site's scripts would slow all audits, so it is not part of this ticket.

### Task 4: Consent is given by the visitor

**Files:** modify `booking.ts`, `shared-booking.spec.ts`, `mvp-page-finish.browser.spec.ts`.

- [ ] **Step 1: Write the failing tests**
  - `shared-booking.spec.ts`: the `#policy-consent` input of `bookingFormHtml` has `required` and no `checked`.
  - `mvp-page-finish.browser.spec.ts`: the box starts unticked; with name and phone filled in and the box unticked, a click on the submit button leaves the form visible and sends no tracker request for the booking; after ticking it, the same click shows `#booking-success-message`.
- [ ] **Step 2: Run them, expect FAIL**
- [ ] **Step 3: Implement:** remove `checked`; in the submit handler, after the phone check, `if (consentInput && !consentInput.checked) { consentInput.reportValidity(); return; }`. The browser's own message appears in the visitor's language, so no new text is needed.
- [ ] **Step 4: Run them, expect PASS**
- [ ] **Step 5: Commit** `fix(REV-313): the prototype's consent box is not ticked in advance`

### Task 5: Documents and gates

- [ ] **Step 1:** add two short rules to `apps/workers/AGENTS.md`: phones and opening hours are accepted only through `contact-fields.ts` (unsure means empty); a full-page capture always clips to the viewport's width. Report which lines of `../Revamp-docs` `blueprint.md` (219) and `spec.md` (113) need a matching change; the main session makes it.
- [ ] **Step 2:** run every gate from the repository root and report the output: `npm audit --audit-level=high`, `npm run format:check`, `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, `npm run test:e2e`.
- [ ] **Step 3: Commit** `docs(REV-313): contact and capture rules`

---

## After the implementer (main session)

1. Review the whole diff against this plan and the ticket, and post the four findings above as a comment on REV-313 (its criteria ask for the cause of the narrow capture).
2. **Real check:** on a throw-away stack (own MongoDB and storage, spare Redis index, Claude account), audit `https://www.ehuniversity.lt/`. Expect the phone `+370 5 263 9650`, no `14` as opening hours, a full-width screenshot in the dashboard and an unticked consent box in the prototype, with no new console errors.
3. **Pages already published:** count them, read only, and write in the ticket which need work. The consent box is fixed by publishing a page again. A wrong phone is stored with the audit, so that lead needs a new audit first. Nothing is published again without the user's yes.
4. Push and open the PR. **Merging deploys to the public server, so it waits for the user's yes.** Then the docs repository, and close the ticket.

## Acceptance criteria → tasks

| Criterion | Where |
|---|---|
| Dates, year ranges and times are never a phone | 1, 2 |
| The real phone is found after a date; a marked element is preferred | 1, 2 |
| Today's phone formats still work | 1 |
| Countdowns and bare numbers are never opening hours | 1, 2 |
| No phone or hours: nothing shown, no `tel:`, no `telephone` | 2, step 5 |
| Cause of the narrow capture; right width on desktop and mobile | Findings, 3 |
| Consent box unticked, and no sending without it | 4 |
| Published prototypes looked at | After, 3 |
| New audit of the EHU site | After, 2 |
| Gates pass, docs match | 5; After, 4 |
