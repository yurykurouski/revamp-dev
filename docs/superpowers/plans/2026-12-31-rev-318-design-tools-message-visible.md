# Design Tools Message Visibility Implementation Plan (REV-318)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The operator sees the result of every Design tools change without scrolling.

**Architecture:** The panel's content box already scrolls. When a result message appears, it asks the panel to scroll just far enough to show it. The message finds the panel's scrolling element from its own place in the page; a small pure function works out the new position. (Planned as a React context, but a parent's ref is not attached yet when a message mounts together with the panel's content.)

**Tech Stack:** React, MUI, Vitest with happy-dom, Playwright. No new dependency.

**Spec:** [REV-318](https://linear.app/revamp-proect/issue/REV-318)

## Global Constraints

- Set `scrollTop` of the panel's content box only. Do not use `scrollIntoView`: it also scrolls the page and the lead review.
- No focus change, no animation, no new text, no change to the panel's size, position or element order.
- Gap between the message and the edge of the visible area: 8 px.
- `data-testid="mvp-page-outcome"` and `mvp-page-error` stay on the alerts.

## Approaches

| Approach | Why, or why not |
|---|---|
| **Scroll the panel to the message** (chosen) | Smallest change, and it keeps the layout |
| Pin the message under the scrolling part | Always visible, but at 1280×720 the scrolling part is under 100 px high, so a three-line error would cover almost all of the tools |
| Show a snackbar | Moves the message away from the tools and changes how it is closed |

## Review Focus

1. The panel is shorter than the message: its start is shown, not its end (Task 1).
2. A restore: the operator is below the message, so the panel scrolls up (Tasks 1, 2).
3. The same error twice: `run()` clears the answer first, so the message mounts again and is shown again (Task 2).
4. The panel was collapsed while the change ran: the message is shown when it is opened (Task 2).
5. A successful described change empties the prompt above the message and adds a version: the message is still in view afterwards (Task 3).

## Files

| File | Change |
|---|---|
| `apps/dashboard/src/utils/floatingPanel.ts` | `scrollTopToReveal` |
| `apps/dashboard/src/components/leadReview/FloatingToolsPanel.tsx` | `data-testid="mvp-tools-content"` on the content box, and the function that scrolls it |
| `apps/dashboard/src/components/leadReview/MvpToolsMessage.tsx` | New: an `Alert` that shows itself when it mounts |
| `apps/dashboard/src/components/leadReview/MvpDesignTools.tsx` | Both alerts use it |
| `e2e/demo/04-review.demo.ts` | Checks that both messages of act 4 are in view |
| `apps/dashboard/AGENTS.md` | The rule, in one sentence |
| `utils/__tests__/floatingPanel.spec.ts`, `components/__tests__/MvpDesignTools.spec.ts` | Tests |

---

### Task 1: Work out the scroll position

**Produces**, in `utils/floatingPanel.ts`:

```ts
export const PANEL_REVEAL_GAP = 8;

/** The scroll position that shows an item of a scrolling box: unchanged when it is already in view */
export function scrollTopToReveal(box: {
  scrollTop: number;
  viewHeight: number;
  /** The item's top and height, measured from the start of the box's content */
  itemTop: number;
  itemHeight: number;
}): number;
```

- [x] **Step 1: Write the failing tests** in `floatingPanel.spec.ts`:

| Case | `scrollTop, viewHeight, itemTop, itemHeight` | Result |
|---|---|---|
| already in view | 0, 200, 50, 40 | 0 |
| below | 0, 100, 300, 40 | 248 (`300 + 40 + 8 - 100`) |
| above | 400, 100, 300, 40 | 292 (`300 - 8`) |
| taller than the view | 0, 80, 300, 120 | 292 |
| above, at the very top | 50, 100, 4, 40 | 0, never negative |

- [x] **Step 2:** Run `npx vitest run apps/dashboard/src/utils/__tests__/floatingPanel.spec.ts`. Expected: the new tests fail.
- [x] **Step 3:** Implement it. An item that does not fit with both gaps is aligned to its top.
- [x] **Step 4:** Run the same command. Expected: all pass.
- [x] **Step 5:** Commit `feat(REV-318): the scroll position that shows an item of the tools panel`.

### Task 2: The message shows itself

**Produces:**

```ts
// FloatingToolsPanel.tsx: scrolls only the panel's content; does nothing outside a panel
export function useRevealInToolsPanel(): (item: HTMLElement) => void;

// MvpToolsMessage.tsx: an Alert that calls it once, in a layout effect on mount
export const MvpToolsMessage: React.FC<
  Pick<AlertProps, 'severity' | 'onClose' | 'children'> & { 'data-testid': string }
>;
```

`itemTop` is `item.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop`. The returned function is stable between renders. Both alerts in `MvpDesignTools` become `MvpToolsMessage` with the same props and `sx`.

- [x] **Step 1: Write the failing tests** in `MvpDesignTools.spec.ts`. happy-dom has no layout, so stub `getBoundingClientRect` and `clientHeight` for the content box (top 0, height 100) and the message (top 300, height 40, less the box's `scrollTop`):

| Test | Asserts |
|---|---|
| shows the result of a color change | `scrollTop` of `mvp-tools-content` is 248 |
| shows an error | `updateMvpTokens` rejects: 248 |
| scrolls up to the result of a restore | `scrollTop` 400 before the click: 292 |
| shows the same error again | after the first error, set `scrollTop` to 0 and apply again: 248 |
| leaves focus and the page alone | `document.activeElement` is unchanged by the message, and a spy on `Element.prototype.scrollIntoView` was not called |
| shows it when a collapsed panel is opened | collapse during the request, resolve, expand: 248 |

- [x] **Step 2:** Run `npx vitest run apps/dashboard/src/components/__tests__/MvpDesignTools.spec.ts apps/dashboard/src/components/__tests__/FloatingToolsPanel.spec.ts`. Expected: the new tests fail.
- [x] **Step 3:** Implement.
- [x] **Step 4:** Run the same command. Expected: all pass.
- [x] **Step 5:** Commit `fix(REV-318): the result of a design change is shown in the visible part of the panel`.

### Task 3: Real layout, docs and gates

The demo rehearsal runs at 1280×720, the size where the bug was seen, and act 4 already applies colors and restores a version.

- [x] **Step 1:** In `e2e/demo/04-review.demo.ts`, after each of the two `toContainText` checks on `outcome`, add `await expect(outcome).toBeInViewport({ ratio: 1 })`. It takes the clipping of the panel into account.
- [x] **Step 2: Prove that the check catches the bug.** Run `npm run demo:rehearse` with the dashboard code of Task 2 set back to `main` in a temporary commit. Expected: act 4 fails on the new line. Undo that commit and run it again. Expected: 6 passed. If it passes without the fix, report it and do not claim that the act guards this bug.
- [x] **Step 3: Check the other cases** with a temporary, uncommitted act `e2e/demo/zz-message.demo.ts` that answers the change requests with `page.route`, so no model is needed:

| Case | Where |
|---|---|
| Error of a color change, with the long 503 text | Lead review, 1280×720 |
| Font change | Lead review, 1280×720 |
| Described change, success | Lead review, 1280×720 |
| Error and success of a color change | Full-page preview `/leads/:id/preview`, 1280×720 |
| Error of a color change | Docked panel, 375×812, opened first |

For each: the message is in view (`ratio: 1`, or its first line when it is taller than the panel), the scroll positions of the window and of every scrolling ancestor of the panel are unchanged, and there are no page or console errors other than the browser's own line for a routed 503. Take one screenshot per case, then delete the act.

- [x] **Step 4:** Add to the review and design tools part of `apps/dashboard/AGENTS.md`: a message inside the Design tools panel is an `MvpToolsMessage`, which scrolls only the panel's content (REV-318); never `scrollIntoView` there.
- [x] **Step 5:** Gates. Those on one line do not depend on each other, so run them together:
  - `npm run build:packages`
  - `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm audit --audit-level=high`
  - `npm test`
  - `npm run build`
  - `npm run test:e2e`
- [x] **Step 6:** Commit `test(REV-318): the rehearsal checks that design results are in view`.

`../Revamp-docs` needs no change: no route, schema or documented behavior changes.

## Self-review

- Criteria and tasks: messages in view at 1280×720 (2, 3), all four kinds of change (2, 3), the three places (3), only the panel scrolls (2, 3), focus and closing (2; closing keeps its existing handler), a repeated error (2), tests and browser check (1–3), gates (3).
- Not covered by CI: the rehearsal is run by hand. CI runs the tests of Tasks 1 and 2.
