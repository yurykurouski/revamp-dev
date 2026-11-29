# REV-245: review queue scrolls as a whole page on desktop — implementation plan

Ticket: [REV-245](https://linear.app/revamp-proect/issue/REV-245). Branch: `ymorpheus/rev-245-queue-desktop-scroll`. Worktree: `../Revamp-dev-rev245`.

## Reproduction (2026-11-29)

Setup: Playwright Chromium, the dashboard from `main`, a routed API with 40 leads and an audit with 12 flaws and 10 quick wins, and the queue opened at `/?lead=lead-0`.

| Viewport | Page scroll (document) | List area / card step area (client px) | Wheel over the card |
| -- | -- | -- | -- |
| 1280×720 | **82 px** | 479 / 287 | card scrolls |
| 1440×900 | **82 px** | 659 / 495 | card scrolls |
| 1920×1080 | **82 px** | 839 / 675 | **the page scrolls** (`html` scrollTop 82) |
| 1280×600 | **82 px** | 431 / 239 | card scrolls; the action bar ends at 620 px, below the fold |

The list and the card already scroll on their own (`#queue-list` and the `LeadReview` step area). On top of that, the whole page scrolls 82 px at every size, so there are two layers of scroll, and the wheel moves the page when the pointer isn't over an inner scroll area.

### Root cause

`ReviewQueuePage.tsx` L67–75: the screen-reader heading uses `visuallyHidden = { position: 'absolute', width: 1, height: 1, … }` in `sx`. **In MUI `sx`, a number in (0, 1] for `width`/`height` is a fraction, so `1` means `100%`.** The "hidden" `<h1>` is as large as its containing block: in Chromium at 1440×900 its box runs from y=82 to y=982. It is clipped, so invisible, but it still makes the document 82 px taller than the window. It is the only such use in the dashboard (`grep` for `width: 1,` / `height: 1,` finds nothing else).

Check: setting that `<h1>` to `1px × 1px` in the browser makes the page scroll 0 px at 1280×720, 1440×900 and 1920×1080, on the queue and on the full-screen lead page (`/leads/:id`).

### Secondary findings

1. **The top bar is 57 px, but `MAIN_FILL_HEIGHT` assumes 64 px** (`Layout.tsx` L22: `calc(100vh - 64px - 48px)`). The `Toolbar` sets `minHeight: { xs: 56 }` and the AppBar adds a 1 px `hairline` bottom border from the theme. The queue is 7 px shorter than the space it has. This is harmless, but the constant is wrong.
2. **The `minHeight: { lg: 560 }` floor** on the queue (L287) and on `LeadRoute` (L54) is taller than the space a 600 px-tall window leaves (600 − 57 − 48 = 495). At 1280×600 the page still scrolls 65 px after the heading fix, and the action bar starts below the fold.

## Changes

1. **Heading:** in `ReviewQueuePage.tsx`, the `visuallyHidden` object uses `width: '1px', height: '1px', margin: '-1px', padding: 0, border: 0` (strings, the usual visually-hidden pattern). Export it so the test can check it. Its comment says why the values are strings: MUI reads a number ≤ 1 as a percentage.
2. **Top bar height:** in `TopBar.tsx`, `export const TOP_BAR_HEIGHT = 56;` and the `Toolbar` uses `minHeight: TOP_BAR_HEIGHT` at every breakpoint (`{ xs: TOP_BAR_HEIGHT, sm: TOP_BAR_HEIGHT }`, so MUI's 64 px `sm` mixin cannot win). In `Layout.tsx`, `MAIN_FILL_HEIGHT = \`calc(100vh - ${TOP_BAR_HEIGHT + 1}px - 48px)\``. The `+ 1` is the AppBar's hairline border, with a comment saying so. `Layout` importing from `TopBar` is fine, because `Layout` already renders `TopBar`.
3. **Floor:** add `export const MAIN_MIN_HEIGHT = 480;` in `Layout.tsx` and use it for the queue and `LeadRoute` instead of the two literal `560`s. With the 57 px bar, a 600 px-tall window leaves 495 px, so 1280×600 fits. Below about 585 px of window height the page scrolls as one unit, which is acceptable for such a small window.
4. No change to `LeadReview` or the action bar: the action bar stays outside the step scroll area and is in view at every tested size once the page no longer overflows.

## Steps (each test fails first)

1. `pages/__tests__/ReviewQueueLayout.spec.ts` (happy-dom, `createElement`, rendered the way the existing ReviewQueuePage specs render it; copy their setup):
   * the queue's `<h1>` computes to `width: 1px` and `height: 1px` (`getComputedStyle`, as `PrototypeStepLayout.spec.ts` does), not `100%`. This fails today;
   * `visuallyHidden.width` / `.height` are strings ending in `px`, a cheap guard against the number form coming back;
   * `#queue-list` computes `overflow-y: auto` and `min-height: 0px`; the review `section` has `min-width: 0px`. These already pass and pin the scroll containers.
2. `components/__tests__/Layout.spec.ts` (or extend an existing Layout/TopBar spec): `MAIN_FILL_HEIGHT` equals `calc(100vh - 57px - 48px)`, and the `Toolbar` computes `min-height: 56px` at a desktop width. Fails today (64).
3. Make changes 1–3. Use `MAIN_MIN_HEIGHT` in both pages.
4. Run `npx vitest run apps/dashboard` from the worktree root.

## Gates and checks

* `npm run build:packages`, `npm run typecheck`, `npm run lint` (0 errors, no new warnings), `npm test`, `npm run build`.
* Browser (the caller does it, with the same Playwright probe as the reproduction): on the queue with the card open and on `/leads/:id`, at 1280×720, 1440×900, 1920×1080 and 1280×600:
  * the page scroll is 0;
  * the action bar is fully in view;
  * the wheel over the card scrolls the card, not the page;
  * the arrow-key shortcuts keep the selected row visible in the list;
  * no regression at 375 px: the mobile layout still stacks.
  Screenshots before and after go in the ticket.

## Docs

* `apps/dashboard/AGENTS.md`, "Styling" section: add one line saying that in `sx`, `width`/`height` numbers ≤ 1 are percentages, so a pixel size of 1 must be written `'1px'`. Also name `MAIN_FILL_HEIGHT`, `MAIN_MIN_HEIGHT` and `TOP_BAR_HEIGHT` as the only source of the page-fill height.
* `../Revamp-docs`: nothing beyond a ticket comment, unless `frontend-expertise.md` §9 (adaptivity) mentions the queue's heights; check and update it if so.

## Out of scope

The card's step area is small at 1280×720 (287 px between the card header with its tabs and the action bar). Making the card header more compact is a design change for its own ticket, if wanted.
