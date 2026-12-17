# REV-215: property-based tests for the state machines and Zod schemas, and an API contract test against the OpenAPI document

Ticket: [REV-215](https://linear.app/revamp-proect/issue/REV-215/tests-property-based-tests-for-the-lead-state-machine-and-an-api) (Improvement). Branch `ymorpheus/rev-215-property-and-contract-tests`, worktree `../Revamp-dev-rev215`.

## Where we are

- **Example-based tests only.** The repository has no property-based, mutation, snapshot or contract tests (`../Revamp-docs/testing-expertise.md` §8).
- **The state machines.** All three live in `@revamp/validation`:
  - leads: `lead-status.ts` (`LEAD_TRANSITIONS`, `canTransition`, `leadStatusesInto`);
  - lots: `lot-status.ts`;
  - partial refunds: `right-refund-status.ts`.
  They are tested with hand-picked edges.
- **The OpenAPI document** is generated from code since REV-178: `buildOpenApiDocument()` in `apps/api/src/openapi/`. CI checks it against itself, but never against a real response. The 58 response wire schemas in `@revamp/validation/src/responses/` are linked to the `shared-types` interfaces only at compile time.
  - `api-docs/README.md` › Known gaps says: "No contract test runs the spec against the live API".
- **The route suites** (`apps/api/src/routes/__tests__/`, 19 files with supertest):
  - Some run on a real in-memory replica set (`lot`, `public`, `purchase`, `scan`, `sender`, `interest`, `tenant-isolation`, …).
  - Others mock services and models (`api.routes.spec.ts` mocks `LeadService`).
  - Responses built from those mocks are hand-made fixtures, often partial. Validating them would test the fixtures, not the code.
- **Neither tool is installed:** no `fast-check`, and no `ajv` 8 (only ajv 6 as an ESLint dependency).

## Decisions

### Property-based tests

1. **Library:** `fast-check`, the current 4.x as a root dev dependency, pinned exactly. It must pass `npm audit --audit-level=high`.
2. **State machines.** File: `packages/validation/src/__tests__/state-machines.property.spec.ts`.
   - **Shared properties,** written once as a helper over `(statuses, table, canX, xStatusesInto)` and run for all three tables (lead, lot, right refund):
     - `xStatusesInto(to)` equals exactly the set of `from` with `canX(from, to)`; with `includeSelf` it is that set plus `to` (where the function has the option).
     - `canX` is false for any string that isn't a status, and for `null`/`undefined` (`fc.string()`, `fc.constantFrom(null, undefined)`).
     - No status lists itself as a next status.
     - Every status in the table is a known status, and every known status has a row.
   - **Lead-specific properties:**
     - Every status is reachable from `QUEUED` by allowed moves.
     - From any status reached by a random walk of allowed moves (`fc.array(fc.nat())` picks the edges), `UNSUBSCRIBED` is one move away.
     - **Terminals, as they really are (deviation from the ticket's example).** The ticket says "terminal statuses have no exits", but REV-257 added `UNSUBSCRIBED → AUDITED`. The properties are:
       - `ENGAGED` and `REJECTED` leave only to `UNSUBSCRIBED`;
       - `UNSUBSCRIBED` leaves only to `AUDITED`, and that edge is exactly `INBOUND_GRANT_REOPENABLE`.
     - **No way back after sending:** a random walk that has reached `SENT` never reaches a status before `SENT` (`QUEUED` … `SCHEDULED`) unless it passes through `UNSUBSCRIBED → AUDITED`.
     - `OUTREACH_APPROVABLE_STATUSES` and `OUTREACH_REJECTABLE_STATUSES` agree with the table, for random statuses.
   - **Lot and refund properties:** reachability from their start status, their terminal statuses, and whatever the module comments state as rules. Read each module and turn its stated rules into properties.
3. **Zod schemas.** File: `packages/validation/src/__tests__/schemas.property.spec.ts`.
   - **The five `.strict()` schemas** (`lot-price`, `owner-request` ×2, `simulation`, `responses/lots`). For each, a hand-written fast-check arbitrary of valid input, then:
     - **round trip:** `parse(x)` succeeds and deep-equals `x` (or its documented transform);
     - **extra keys:** `x` plus a random key that isn't in the shape is rejected, with a `unrecognized_keys` issue.
   - **One plain (stripping) request schema,** the add-lead body:
     - valid input parses;
     - extra keys are stripped, not rejected;
     - strings over the length limit and values outside the bounds are rejected, the bounds read from the schema.
   - **Write the arbitraries by hand.** No `zod-fast-check` or similar converter: they lag behind zod 4.
4. **Determinism.**
   - fast-check's default random seed, 100 runs per property (the default). On failure fast-check prints the seed and the shrunk counterexample, so a failure can be reproduced.
   - No global seed: random seeds are the point.
   - The suite must take under 5 s.

### Contract test

5. **What a contract test means here:** real responses of the real app checked against the OpenAPI document that is published. That document is `buildOpenApiDocument()`; `openapi.bundled.yaml` in Revamp-docs is generated from it.
   - **Deviation from the ticket's wording:** we validate against the builder's output, not the bundled YAML file. That file lives in another repository, which CI doesn't check out.
   - A test also asserts that the document the contract uses is the one `/openapi.json` serves.
6. **One dedicated suite,** not hooks into the 19 existing suites (their mocked responses are fixtures). File: `apps/api/src/openapi/__tests__/contract.spec.ts`.
   - **The app:** the real `createApp()` with a memory rate-limit store (`RoutesDeps.store`).
   - **The data:** a `MongoMemoryReplSet` seeded with the demo dataset (`buildDemoDataset`, `seedDemoDataset`, as `scripts/e2e.ts` does).
   - **Signing in:** through the real `POST /auth/login` with `DEMO_OWNER_EMAIL` / `DEMO_OWNER_PASSWORD`. A second studio, and a platform admin where an operation needs one, are created with `createOrganizationWithOwner`.
   - **Redis:** mocked the way the route suites already do (`queues/connection.js`).
   - **Boundaries:** the queue `add…Job` functions and anything that would reach Stripe, the model, email or a live site are replaced with test doubles at that boundary. What they return goes back through the real route and service code.
7. **The checker.** A `contract(res, method, path)` helper, or a wrapper around supertest that every call goes through. It:
   - finds the operation by method and path template (reuse the matcher of `openapi-operations.ts`);
   - **fails on an undocumented status code;**
   - validates the JSON body against the response schema for that status, with **ajv 8** (+ `ajv-formats` for `date-time`, `email`, `uri`).
     - Add both as exact-pinned dev dependencies, unless `@seriousme/openapi-schema-validator` already brings a usable ajv 8; then pin it at the root anyway.
     - ajv understands OpenAPI's `nullable`; confirm it, and if it doesn't, rewrite `nullable` to a `type` array in the test's copy of the document.
     - The schemas compile once from `components.schemas`, so the `$ref`s resolve.
   - **fails on undocumented properties.**
     - The test compiles a strict copy: every object schema that declares `properties` and has no `additionalProperties` gets `additionalProperties: false`.
     - Free-form objects (`additionalProperties: true` or a schema, records, `metadata`) stay open.
     - If zod's output already carries `additionalProperties: false` for `z.object`, use that; don't inject it.
     - A field the code returns but the schema doesn't name is a real gap, which the type link of REV-178 can't see. This is the most valuable check; keep it.
   - On failure it prints the operation, status, ajv's `instancePath` and message, and the offending value.
8. **Coverage of the operations.**
   - Every operation in the registry is called at least once and its response checked.
   - Every operation that can succeed without a paid or external call is checked on a 2xx.
   - Error responses are checked as well (they're part of the contract): at least one 401, one 400 validation error, one 404 and one 409 across the suite.
   - **An operation never reached on 2xx** goes in an explicit `NO_SUCCESS_CASE` map with its reason (for example "needs a Stripe-signed webhook payload"). It is still called on an error path.
   - **Coverage tests, after all the calls run:**
     - every operation is in the set of checked responses;
     - every 2xx-less operation is in `NO_SUCCESS_CASE`;
     - no operation in `NO_SUCCESS_CASE` was reached on a 2xx, so the map can't go stale.
   - A new operation without a contract call therefore fails CI.
9. **What a failure means.** A mismatch is either a gap in the document or a bug in the route.
   - **Gap in the document:** fix the response schema in `@revamp/validation`. Changing the document is in scope: bump `OPENAPI_VERSION` to 2.15.1, and Opus adds the CHANGELOG entry.
   - **Bug in the route:** don't change the route. Report it with the evidence, and Opus decides. Runtime behaviour stays unchanged unless approved.
   - Never loosen a schema or mark an object open just to pass.
10. **Limits.** It runs in `npm test`, with no paid model calls, no email, no Stripe, no live sites and no shared `revamp-mongo` data. It isn't a browser spec. Aim for under 20 s.

## Docs

- **This repo:**
  - `AGENTS.md` §3.2.5: one bullet on the techniques. Properties for rules with a large input space (`*.property.spec.ts`, fast-check); the contract suite, which a new operation must join.
  - `apps/api/AGENTS.md`: the new-route checklist gets a call in `contract.spec.ts`, or a `NO_SUCCESS_CASE` entry with a reason.
  - `README.md`: the testing section, one line each.
- **`../Revamp-docs` (Opus):**
  - `testing-expertise.md`: the techniques section and §8 (the REV-215 gap row resolved, the new numbers).
  - `api-docs/README.md`: Known gaps (the contract row removed) and Standards (the contract test).
  - `CHANGELOG.md`: 2.15.1, if schemas changed.
  - Then run `docs:index`.

## Steps for the implementer (Sonnet)

1. **Read first:**
   - this plan;
   - `apps/api/AGENTS.md`;
   - `packages/validation/src/{lead-status,lot-status,right-refund-status}.ts`;
   - the five strict schemas;
   - `apps/api/src/openapi/` (build, operations, the document test);
   - `routes/__tests__/openapi-operations.ts`, `loopback-server.ts`, `lot.routes.spec.ts` (the in-memory pattern);
   - `scripts/e2e.ts` (the seeding).
2. **`npm install`** in the worktree.
3. **Commits, each with the Sonnet co-author line:**
   - pass 1, `feat(REV-215): property-based tests …`, the property suites;
   - pass 2, `feat(REV-215): contract test …`, the contract suite and its schema fixes.
   - Don't push.
4. **Gates after each pass:** `npm audit --audit-level=high`, `format:check`, `build:packages`, `typecheck`, `lint` (0 errors, 9 warnings), `npm test`, `build`.
   - Run `npm run test:coverage` once at the end; the per-workspace floors must still hold.
   - Run each new suite 5 times in a row to show it isn't flaky.
5. **Rules:**
   - Foreground or background Bash only, never Monitor. Kill only your own PIDs.
   - No `git stash`. No `npm ci` in the main checkout.
   - Never touch `revamp-mongo` or the dev data. Never read `.env`.
   - No ports 4000, 5173, 4100 or 5174.
   - No runtime change to any route (see decision 9).
   - Report every deviation.

**Report:**
- each commit and the gate numbers;
- runtimes of the two property suites and of the contract suite;
- the operations reached on 2xx, and the `NO_SUCCESS_CASE` list with reasons;
- every mismatch the contract found, whether it was a document gap or a route bug, and what you did;
- the dependencies added and their versions;
- the doc changes needed in Revamp-docs.

## Verification (Opus)

- **Review:** I read both property suites. I deliberately break the lead table in a scratch copy and check that a property fails, then do the same with an extra field in a route's response and check that the contract fails.
- **Gates** are green, including coverage, and the PR checks pass.

## Out of scope

- Mutation testing (Stryker).
- Schemathesis or another fuzzer against a running API.
- Validating the responses at runtime.
- Changing any endpoint's behaviour.
