# REV-287: stop sending Mongoose's version key `__v` in API responses

- **Ticket:** [REV-287](https://linear.app/revamp-proect/issue/REV-287/api-stop-sending-mongooses-version-key-v-in-lot-and-platform-scan) (Bug), a follow-up of REV-215.
- **Branch:** `ymorpheus/rev-287-strip-version-key`.
- **Worktree:** `../Revamp-dev-rev287`.

## Problem

- **The leak.** The lot routes and the platform scan routes send Mongoose's version key `__v` to clients.
- **Why only those models.** The `Lead`, `Audit`, `MvpProject` and `AnalyticsEvent` models remove `__v` in a `toJSON` transform. `Lot` and `PlatformScan` have no such transform.
- **A transform wouldn't be enough.** Many reads use `lean()`, and a transform never runs on a lean read. That includes:
  - `listLots`, `openLot` and `withdrawLot` in `apps/api/src/services/lot.service.ts`;
  - `listScans` in `apps/api/src/services/scan.service.ts`;
  - `createLot` and `transitionLot` in `@revamp/db`.
  So `__v` reaches clients through both documents and lean reads.
- **What REV-215 did.** It documented the key as optional (`versionKey()` in `packages/validation/src/responses/common.ts`, used by `LotWireSchema` and `PlatformScanWireSchema`). That keeps the contract test green but leaves a storage detail in the public contract.

## Decisions

1. **Strip `__v` once, at the response boundary.**
   - In `createApp()`, set `app.set('json replacer', omitVersionKey)`.
   - Express passes this replacer to `JSON.stringify` on every `res.json()`, so it covers:
     - documents;
     - lean reads;
     - nested objects;
     - the error handler;
     - any route added later.
   - All JSON the API sends goes through `res.json`. The only other writers send HTML, a GIF, a script and the Prometheus text, and none of them is JSON.
2. **Rejected alternatives.**
   - **A `toJSON` transform on `Lot` and `PlatformScan`:** misses lean reads.
   - **`.select('-__v')` on every lean read:** scattered, and the next read forgets it.
   - **`versionKey: false` on the schemas:** changes storage, and `organization-members.ts` uses `__v` as an optimistic lock.
   - Storage doesn't change.
3. **The replacer.**
   - Module: `apps/api/src/http/json-replacer.ts`, a new folder, or `middlewares/` if a folder for it would look odd. Note which you chose.
   - Code: `export const omitVersionKey = (key: string, value: unknown) => (key === '__v' ? undefined : value);`
   - It drops every `__v` key at any depth. No field of ours is named `__v`. Raw summaries such as `anyObject()` that held a `__v` lose it too, which is wanted.
   - Comment one line on why: it covers lean reads.
4. **Close the contract again.**
   - Delete `versionKey()` from `common.ts`, with its doc comment.
   - Remove the `__v` lines from `LotWireSchema` (`lots.ts`) and `PlatformScanWireSchema` (`platform.ts`), and their imports.
   - In `shared-types-link.ts`:
     - drop `'__v'` from the `Lot` and `PlatformScan` `SameExcept` lists;
     - fix their comments: Lot keeps only `live`; PlatformScan keeps `cityKey` and `requestedBy`.
   - With the schemas closed, the contract test (`apps/api/src/openapi/__tests__/contract.spec.ts`) fails on any `__v`, which is the regression guard.
5. **OpenAPI.**
   - Bump `OPENAPI_VERSION` in `apps/api/src/openapi/info.ts` from `2.15.1` to `2.15.2`. It's a patch: it only removes a property that was documented as "do not rely on it".
   - Update any test that pins the version string.
6. **Tests.**
   - **Unit:** `json-replacer.spec.ts` next to the module. Check, with `JSON.stringify(x, omitVersionKey)`:
     - a top-level `__v` is dropped;
     - a nested one is dropped, in an object and in an array of objects;
     - other keys are kept, including `_v`, `v` and `__version`;
     - `0` and `null` values stay.
   - **Wiring, in the existing in-memory route specs:**
     - `lot.routes.spec.ts` — `POST /admin/lots`, a document from `createLot`, and `GET /admin/lots`, a lean list: the body text contains no `"__v"`. Check the raw `res.text` and not the parsed object, so it doesn't depend on the schemas.
     - `scan.routes.spec.ts` — `POST`, which uses `toObject()`, and the list (lean): same check.
     - If one of those specs mocks the services instead of using real MongoDB, make the mock return an object with `__v: 0` and assert it is gone. That still proves the wiring.
   - **App:** one test that `createApp().get('json replacer') === omitVersionKey`. Optional if the route tests already prove it.
7. **No dashboard change.** The dashboard never reads `__v`. Check this with `grep -rn "__v" apps/dashboard/src` and report the result.

## Docs

- **`apps/api/AGENTS.md`, implementer:** one bullet near the OpenAPI and response-schema rules:
  > Responses never carry Mongoose's `__v`: `createApp()` sets a JSON replacer (`omitVersionKey`, REV-287) that drops it from every `res.json`, lean reads included. Don't add `__v` to a response schema, and don't bypass `res.json` for JSON.
- **Root `AGENTS.md`:** nothing.
- **`README.md`:** nothing, unless it mentions `__v`. Check.
- **`../Revamp-docs`, Opus, after the merge:**
  - `npm run docs:openapi`, then the Redocly lint, bundle and build-docs;
  - `api-docs/CHANGELOG.md`, or wherever 2.15.1 is recorded: a 2.15.2 entry;
  - `npm run docs:index`;
  - commit `docs(REV-287): …`.

## Steps for the implementer (Sonnet)

1. **Read first:**
   - this plan;
   - `apps/api/AGENTS.md`;
   - `apps/api/src/app.ts`;
   - `packages/validation/src/responses/{common,lots,platform,shared-types-link}.ts`;
   - `apps/api/src/openapi/info.ts` and the tests that pin the version;
   - `apps/api/src/routes/__tests__/{lot,scan}.routes.spec.ts`;
   - `apps/api/src/openapi/__tests__/contract.spec.ts`.
2. **Install:** run `npm install` in the worktree.
3. **Commit:** one commit, `fix(REV-287): strip Mongoose's __v from every JSON response`, with the Sonnet co-author line. Don't push.
4. **Gates:**
   - `npm audit --audit-level=high`;
   - `npm run format:check`;
   - `npm run build:packages`;
   - `npm run typecheck`;
   - `npm run lint`: 0 errors, and still 9 warnings;
   - `npm test`;
   - `npm run build`.
   Also:
   - run the contract suite alone 3 times;
   - check `npm run docs:openapi -- --check`, or whatever the API's OpenAPI CI test runs, and that the generated document has no `__v` (`grep -c "__v"` on its output, or a check against `buildOpenApiDocument()`).
5. **Rules:**
   - Use foreground or background Bash only, never Monitor. Kill only your own PIDs.
   - No `git stash`. No `npm ci` in the main checkout.
   - Never touch `revamp-mongo` or the dev data. Never read `.env`.
   - Don't use ports 4000, 5173, 4100 or 5174.
   - No change to `packages/db` schemas or storage.
   - Report every deviation.

**Report:**
- the commit;
- the gate numbers, including the test count before and after;
- where the replacer module went;
- each file changed;
- the dashboard grep result;
- how the route specs prove the wiring, with real MongoDB or a mock.
