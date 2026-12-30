# REV-314: the prototype link in outreach emails is tracked — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** In an approved outreach email, every link to the lead's prototype goes through `/track/click/{trackingToken}`, so a recipient's click moves the lead to `CLICKED` and the visit can move it to `ENGAGED`.

**Architecture:** `renderOutreachMessage` (`@revamp/shared-types`) gets an optional `previewUrl`. When it is given, the function replaces that address in the HTML and the text with the tracked one, in the same place where it adds the footer and the pixel. The email worker passes `lead.previewUrl`, and the demo seed passes its own preview address. The stored draft is not touched, and test sends do not pass the field.

**Tech Stack:** TypeScript, Vitest. No new dependency, schema, status, route or environment variable.

**Spec:** Linear [REV-314](https://linear.app/revamp-proect/issue/REV-314); `../Revamp-docs/spec.md` 3.3.3.2 and 3.3.2.6.

## What is already there (checked on `fa78607e`)

| Step | State |
|---|---|
| Draft contains `{{demoUrl}}`, which the dashboard renders as `lead.previewUrl` (`useEmailDraft.ts`) | works; the address is plain text, not an `<a>` |
| Approval stores `bodyHtml = draftToHtml(body)` and `bodyPlainText = body` | works; must not change (REV-61) |
| Rendering adds the click address | **missing: this ticket** |
| `GET /track/click/:token` records, sets `CLICKED`, redirects to `fullPreviewUrl?token=…` (`tracking.service.ts`) | works |
| `revamp-tracker.js` reads `?token=` when `data-token` is empty | works (tried in a scratch script while planning); no test covers it (Task 3) |
| `POST /track/mvp-event` sets `ENGAGED` at 30 s, on a call to action or on a booking | works |

Do not add a token to published pages. The page is shared by everyone who opens it, the operator included, so a token inside it would count the operator's own visits.

## Decisions

1. **Replace at render time, not at approval.** The stored text stays what the operator approved, and jobs already queued get the fix too.
2. **The visible address is the tracked address.** Showing one address and opening another looks like phishing to mail filters and to people. The cost is a less readable address (`…/track/click/<32 characters>`).
3. **Test sends keep the direct link.** Their token `test-send` has no campaign, so the redirect would go to a placeholder host.
4. **No dashboard change.** The email step keeps showing the direct prototype link, as it already leaves out other things added at send time. The README says so.

## Global Constraints

- Branch `ymorpheus/rev-314-tracked-email-links` from an up-to-date `main` (local `main` was behind at the time of writing). Commits `fix(REV-314): …`, each ending with the session's attribution line.
- `outreach-message.ts` stays pure and free of Node APIs.
- Human in the loop is unchanged: no email is added, and nothing is sent without approval. Delivery stays simulated.
- Never approve a real lead and never verify on the shared `revamp-mongo`.
- `@revamp/shared-types` is consumed from `dist`: run `npm run build:packages` before the worker and seed tests.
- Run Vitest from the repository root. Run independent commands side by side; use foreground or background Bash, never Monitor; stop only processes you started.

## Review Focus

1. The operator wraps the link in quotes or brackets, or ends a sentence with it: the punctuation stays, the link is tracked.
2. The operator pastes the address from the dashboard with `?v=…`: still tracked, no leftover `?v=…`.
3. The link appears twice, or also in the hidden preheader: every occurrence is tracked.
4. The lead has no `previewUrl` (a standards offer): the message is the same as today, and nothing throws.
5. An address that continues with a longer path is another page and stays as it is.

All five are pinned in Task 1.

---

### Task 1: Rendering tracks the prototype link

**Files:**
- Modify: `packages/shared-types/src/outreach-message.ts`
- Test: `packages/shared-types/__tests__/outreach-message.spec.ts`

**Interfaces:**
- Produces: `IRenderOutreachMessageInput.previewUrl?: string`, documented as "REV-314: the lead's prototype address. When given, its links in the message go through `/track/click/{token}`; left out for test sends". `simulateDelivery` accepts it without a change, because its input type is derived from this one.

- [ ] **Step 1: Write the failing tests**

```ts
describe('tracked prototype link (REV-314)', () => {
  const previewUrl = 'http://localhost:9000/revamp-demos/v/dr-smile/index.html';
  const click = 'http://localhost:4000/api/v1/track/click/token-abc-123';
  const link = `<a href="${click}">${click}</a>`;
  const render = (body: string, over = {}) =>
    renderOutreachMessage({ ...base, html: draftToHtml(body), text: body, previewUrl, ...over });

  it('replaces the link in the html and the text, and makes it pressable', () => {
    const m = render(`See it:\n👉 ${previewUrl}`);
    expect(m.html).toContain(`<p>See it:<br>👉 ${link}</p>`);
    expect(m.text.startsWith(`See it:\n👉 ${click}`)).toBe(true);
    expect(m.html + m.text).not.toContain(previewUrl);
  });

  it('keeps quotes, brackets and punctuation around the link', () => {
    const m = render(`"${previewUrl}" (${previewUrl}). ${previewUrl}?`);
    expect(m.html).toContain(`<p>&quot;${link}&quot; (${link}). ${link}?</p>`);
    expect(m.text.startsWith(`"${click}" (${click}). ${click}?`)).toBe(true);
  });

  it('tracks the address with a query or a fragment and leaves none of it behind', () => {
    const m = render(`${previewUrl}?v=12&b=1#top.`);
    expect(m.html).toContain(`<p>${link}.</p>`);
    expect(m.text.startsWith(`${click}.`)).toBe(true);
  });

  it('tracks every occurrence, the preheader included', () => {
    const html = draftToHtml(`${previewUrl} and ${previewUrl}`, `Look: ${previewUrl}`);
    const m = renderOutreachMessage({ ...base, html, previewUrl });
    expect(m.html.split(`href="${click}"`)).toHaveLength(4);
    expect(m.html).not.toContain(previewUrl);
  });

  it('changes only the href of an existing link and never nests links', () => {
    const named = renderOutreachMessage({
      ...base, previewUrl, html: `<a href="${previewUrl}">See the preview</a>`,
    });
    expect(named.html).toContain(`<a href="${click}">See the preview</a>`);
    const bare = renderOutreachMessage({
      ...base, previewUrl, html: `<a href="${previewUrl}">${previewUrl}</a>`,
    });
    expect(bare.html.startsWith(`${link}\n`)).toBe(true);
  });

  it.each([`${previewUrl}.bak`, `${previewUrl}/more`, `${previewUrl}x`, 'https://dr-smile.lt'])(
    'leaves another address alone: %s',
    (other) => {
      const m = render(other);
      expect(m.html).toContain(`<p>${other}</p>`);
      expect(m.html + m.text).not.toContain('/track/click/');
    },
  );

  it('adds no link when the draft has none', () => {
    const m = render('Hello!');
    expect(m.html + m.text).not.toContain('/track/click/');
  });

  it('keeps the direct link without previewUrl', () => {
    const m = render(previewUrl, { previewUrl: undefined });
    expect(m.html).toContain(`<p>${previewUrl}</p>`);
    expect(m.html + m.text).not.toContain('/track/click/');
  });
});
```

Import `draftToHtml` from `../src/index.js`.

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run packages/shared-types/__tests__/outreach-message.spec.ts`
Expected: the tests that expect `click` fail; the existing tests pass.

- [ ] **Step 3: Implement**

Add a private `trackPreviewLinks(html: string, text: string, previewUrl: string, clickUrl: string): { html: string; text: string }` and call it before the footer is added. `clickUrl` is `${publicUrl}/track/click/${input.trackingToken}`. The matching rule was tried on the cases above, and takes under 1 ms on a 20,000-character draft (the approval limit):

```ts
/** The prototype's address with any query or fragment; one that goes on with a longer path is another page */
const addressPattern = (url: string, inHtml: boolean): string => {
  const queryChar = inHtml ? `&amp;|[^\\s"'<>&]` : `[^\\s"'<>]`;
  return `${escapeRegExp(inHtml ? escapeAttribute(url) : url)}(?:[?#](?:${queryChar})*\\w|(?![\\w/%-]|\\.\\w))`;
};
```

- Text: replace every match with `clickUrl`.
- HTML: one pass over `<a\b[^>]*>[\s\S]*?</a>|<[^>]+>|<address>` (flags `gi`). Inside an existing link, replace the address with the escaped click address; leave any other tag as it is; turn a bare address into `<a href="…">…</a>`.
- Use replacer functions, not replacement strings, so a `$` in an address is safe.
- Move the existing local `escapeAttribute` to module level to share it.
- Extend the file's header comment: the message also has the tracked prototype link.

- [ ] **Step 4: Run the tests again.** Expected: all pass.
- [ ] **Step 5: Commit** `fix(REV-314): rendering sends the prototype link through click tracking`

### Task 2: The worker and the demo seed use it

**Files:**
- Modify: `apps/workers/src/workers/email.worker.ts` (the `simulateDelivery` call, step 6), `packages/db/src/seed/demo-dataset.ts` (the `renderOutreachMessage` call)
- Test: `apps/workers/src/workers/__tests__/email.worker.spec.ts`, `apps/workers/src/workers/__tests__/email-test.worker.spec.ts`, `packages/db/src/__tests__/demo-dataset.spec.ts`

**Interfaces:**
- Consumes: `previewUrl?: string` from Task 1.

- [ ] **Step 1: Write the failing tests**
  - `email.worker.spec.ts`, in the existing "should validate MX, record a simulated delivery…" test: give `mockLead` `previewUrl: 'https://files.test/v/listonosz/index.html'` and expect `simulateDelivery` to be called with an object containing that `previewUrl`. The existing assertion that `html` and `text` are the approved ones stays: it proves the stored draft is passed on unchanged.
  - `demo-dataset.spec.ts`, in the REV-221 block:

```ts
it('links the prototype through click tracking in every sent demo email (REV-314)', () => {
  for (const c of ds.emailCampaigns.filter((c) => c.outbox)) {
    const click = `/track/click/${c.trackingToken}`;
    expect(c.outbox?.html).toContain(click);
    expect(c.outbox?.text).toContain(click);
    expect(c.outbox?.html).not.toContain('/index.html');
    expect(c.outbox?.text).not.toContain('/index.html');
    expect(c.bodyHtml).toContain('/index.html');
  }
});
```

  - `email-test.worker.spec.ts`: a guard that passes before and after. The file uses the real `simulateDelivery`, so wrap it in the existing `email.service.js` mock (`vi.fn(actual.simulateDelivery)`), run `processEmailTestJob(data)`, and expect the call's input to have no `previewUrl` property.

- [ ] **Step 2: Build and run**

Run: `npm run build:packages && npx vitest run apps/workers/src/workers/__tests__/email.worker.spec.ts apps/workers/src/workers/__tests__/email-test.worker.spec.ts packages/db/src/__tests__/demo-dataset.spec.ts`
Expected: the worker and seed tests fail; the test-send guard passes.

- [ ] **Step 3: Implement.** Worker: `previewUrl: lead.previewUrl`. Seed: `previewUrl: fullPreviewUrl`. `email-test.worker.ts` gets only a comment saying why it passes none.
- [ ] **Step 4: Run the command from Step 2 again.** Expected: all pass.
- [ ] **Step 5: Commit** `fix(REV-314): approved emails and the demo seed carry the tracked link`

### Task 3: Pin the token hand-over to the page

The whole fix depends on the tracker reading `?token=`, and no test covers that.

**Files:**
- Test (create): `apps/api/src/services/__tests__/tracker-script.spec.ts`

- [ ] **Step 1: Write the tests.** Run `getTrackerScript()` with `vm.runInNewContext` (`node:vm`) and small stubs: `window` (`location.search`, `addEventListener`), `document` (`currentScript.getAttribute` answering `data-token=""` and `data-api="http://localhost:4000"`, `visibilityState: 'visible'`, `addEventListener`), `navigator.sendBeacon` returning `true`, `setInterval` doing nothing, `fetch`, `URLSearchParams` and `Blob`. Don't use happy-dom: `@revamp/api` does not depend on it.
  - `takes the token from the address when data-token is empty`: `location.search` is `?token=tok-1`; one beacon to `http://localhost:4000/api/v1/track/mvp-event`, whose JSON has `token: 'tok-1'` and `eventType: 'pageview'`.
  - `sends nothing without a token`: `location.search` is empty; no beacon and no `fetch`. This protects the operator's own previews from being counted.
- [ ] **Step 2: Run it.** `npx vitest run apps/api/src/services/__tests__/tracker-script.spec.ts`. Expected: both pass with no product change. If the first one fails, stop and report: the plan's assumption is wrong.
- [ ] **Step 3: Commit** `test(REV-314): the tracker takes its token from the address`

### Task 4: End-to-end check, docs and gates

**Files:**
- Modify: `README.md` (the "Delivery is simulated" paragraph), `apps/workers/AGENTS.md` ("Simulated email delivery")
- After the merge, in `../Revamp-docs`: `spec.md` 3.3.3.2, `blueprint.md` (the outreach sequence diagram), then `npm run docs:index` from this repository

- [ ] **Step 1: Check the whole path on a throw-away stack.** In-memory MongoDB replica set, a spare Redis database that is empty at the start, the API and only the email worker on free ports. No model is called.
  1. Insert a `NEEDS_APPROVAL` lead with a studio sender and an active contact right. Its contact address needs a domain with real MX records; nothing is delivered. Its country must allow the email (not Poland or Lithuania).
  2. Make its prototype with `finishMvpPage` from the recorded fixture used in `e2e-20-sites.spec.ts`, with `publicApiUrl` set to the test API. Serve the file on a local port, start the API with `S3_PUBLIC_URL` set to that origin (its CORS list accepts it, `apps/api/src/config/cors.ts`), and store the address as `Lead.previewUrl` and `MvpProject.fullPreviewUrl`.
  3. Approve in the dashboard. Expect the lead `SENT`, and in the outbox the tracked link in the HTML and the text, with no direct link. `bodyHtml` still has the direct one.
  4. Open the link from the outbox text in Chrome. Expect the prototype to open and the lead to be `CLICKED`.
  5. Stay 30 seconds. Expect `ENGAGED`, and no new console errors.
  6. Open "View sent email" for the lead. Expect no new event: viewing is never a click.
  7. Stop only what you started, and clear only the Redis database you used.
- [ ] **Step 2: Docs.** README and `apps/workers/AGENTS.md`: at send time the prototype link becomes `/track/click/{token}` in both parts; the stored draft and the dashboard's preview keep the direct link; test sends keep it too; a page carries no token and gets it from the address. `docs/legal/privacy-notice.md` already says emails contain tracked links and needs no change.
- [ ] **Step 3: Demo scenario.** If `docs/demo/full-demo-scenario.md` is in the repository by then, remove its "Known gap" note in Act 5 and let the presenter open the link from the sent email's text. It is an untracked file in the main checkout today: do not commit it with this ticket unless the user asks.
- [ ] **Step 4: Gates.** Start with `npm run build:packages`. Then run the independent ones side by side: `npm audit --audit-level=high`, `npm run format:check`, `npm run typecheck`, `npm run lint`. Then `npm test`, `npm run build` and `npm run test:e2e` (the seed changed), one after another, because each uses the whole machine.
- [ ] **Step 5: Commit** `docs(REV-314): tracked prototype links`, then PR, merge, documentation repository and closing the ticket as in `docs/agents/ticket-pipeline.md` §4.3.

## Release notes

No migration. Emails already in an outbox keep their direct link; emails approved but not yet processed get the tracked one. Existing demo databases need `npm run db:seed` again to show it. Published prototypes do not need publishing again.
