# REV-178: generate the whole OpenAPI 3.0 document from code, serve it, and check it in CI

Ticket: [REV-178](https://linear.app/revamp-proect/issue/REV-178/publish-openapi-30-specification-for-the-api) (Improvement). Branch `ymorpheus/rev-178-openapi-from-zod`, worktree `../Revamp-dev-rev178`. Scope chosen by the user (2026-12-15): **everything from code**.

## Where we are

- **The reference** is `../Revamp-docs/api-docs/reference/openapi.yaml` (OpenAPI 3.0.3, 4,015 lines): 72 operations on 66 paths and 55 `components/schemas`.
- **Generated today:** only the 29 request bodies and queries. `tools/generate-request-schemas.mjs` (in Revamp-docs) converts the `@revamp/validation` Zod schemas with zod 4's `z.toJSONSchema(…, { target: 'openapi-3.0', io: 'input' })` into `schemas/requests.yaml`.
- **Written by hand:**
  - paths, parameters, security, descriptions and examples;
  - every response schema. They mirror the `@revamp/shared-types` interfaces (`ILead` and so on), and no Zod schema exists for them.
- **Checks:**
  - Redocly lint (recommended ruleset; validates the structure and the examples) runs by hand.
  - `npm run docs:check-openapi` (REV-263) compares the Express routes with the reference. It runs only locally, because CI has no checkout of Revamp-docs.
- **Publishing:** the reference is in the docs repository (YAML, a bundle, and a Redoc `index.html`). The API serves no spec.

## Target

**`apps/api/src/openapi/` owns the specification.**
- A typed operation registry describes each operation: method, path, tag, summary, description, security, the request schemas (Zod), the responses (Zod schemas with examples), and the error codes.
- `buildOpenApiDocument()` turns it into one self-contained OpenAPI 3.0.3 document. Every schema comes from Zod: the request ones that exist, plus new response ones.

**The document is used in three places:**
1. **Served** by the API at `GET /api/v1/openapi.json`. It's public, built once per process, with `Cache-Control: public, max-age=300`.
2. **Written to Revamp-docs** by `npm run docs:openapi` as `reference/openapi.yaml`, with a "generated, do not edit" header. `openapi.bundled.yaml` and `index.html` are rebuilt from it with Redocly.
3. **Checked in CI** by Vitest, on every PR:
   - it validates against the OpenAPI 3.0 schema;
   - every Express route has exactly one operation, and every operation has a route;
   - the public and guarded classification matches `route-auth.spec.ts`;
   - every documented error code is in `API_ERROR_CODES`;
   - every example parses with its own Zod schema.

## Decisions

1. **No OpenAPI library for the registry.**
   - zod 4's `z.toJSONSchema` already writes OpenAPI 3.0 schemas; the docs generator uses it.
   - Named components use a zod registry (`.meta({ id })` or a dedicated `z.registry()`), with `$ref`s to `#/components/schemas/<Id>`.
   - The registry and its types are a small in-house module (`operation()` helper, typed `responses` map). This avoids `@asteasolutions/zod-to-openapi` and its zod-version coupling.
   - One dev dependency validates the document against the official OpenAPI 3.0 JSON schema: `@seriousme/openapi-schema-validator` or `@apidevtools/swagger-parser`. Pick the smaller one that passes `npm audit --audit-level=high`, and pin it exactly.
2. **Response schemas are new Zod schemas in `@revamp/validation`** (`src/responses/`, re-exported).
   - Names match today's component names: `Lead`, `LeadListItem`, `Audit`, `MvpProject`, `ErrorResponse`, and so on.
   - They describe the JSON wire format: ids and dates are strings; `Date` becomes an ISO date-time string.
   - **Compile-time link to `shared-types`:** a type-level test asserts, for each schema, that the wire form of the interface is assignable to `z.infer` of the schema and the other way round.
     - It uses a `Wire<T>` mapped type that turns `Date` into `string` and `ObjectId` into `string`.
     - Where the two genuinely differ (a field the API strips, a computed field), the test lists the difference explicitly with a comment. Never use a blanket `any`.
   - **They don't validate responses at runtime.** Using them in route contract tests is REV-215.
   - **Envelopes:** `{ success: true, data }` and `{ success: false, error }` are built by helpers (`envelope(schema)`, `ErrorResponse`), not repeated per operation.
3. **Operations are migrated, not rewritten.**
   - Every one of the 72 operations moves into the registry with its current text: summary, description, parameter descriptions, examples, status codes and error descriptions. `x-` extensions and tag descriptions come along too.
   - The 55 component schemas keep their descriptions.
   - **A one-off comparison script** (in the scratchpad, not committed) diffs the generated document against today's YAML. It compares the operations, status codes per operation, parameter names and locations, component names, and request and response property sets.
     - The implementer reports every remaining difference and why. Expected ones: generated request schemas now inlined as components rather than `requests.yaml` refs; ordering.
4. **The route check runs in CI:**
   - The reference comparison logic (`openapi-operations.ts`, `compareOperations`, `OPERATION_ALIASES`) now compares the Express routes with the registry, not with a file in another repository.
   - `docs:check-openapi` and `REVAMP_OPENAPI_SPEC` go away. Update `package.json` and the docs that name them.
   - Security: an operation with `security: []` must be in `route-auth.spec.ts`'s public list, and every other operation must be guarded (`bearerAuth`).
5. **Serving:**
   - `GET /api/v1/openapi.json` is public. Add it to the public list in `route-auth.spec.ts` and to its own registry entry; the document describes itself.
   - It goes through the API-wide limiter (REV-195).
   - `servers: [{ url: '/api/v1' }]`, relative, so it works locally and in production.
   - No Swagger UI in the API (out of scope). The Redoc site stays in Revamp-docs.
6. **Version:**
   - `info.version` becomes **2.15.0**, held in the registry (`OPENAPI_VERSION`). The API surface doesn't change, only where the document comes from, plus the new `/openapi.json` operation (minor).
   - Opus adds the CHANGELOG entry.
7. **Retired:** the Revamp-docs `tools/generate-request-schemas.mjs` and `schemas/requests.yaml`, removed by Opus in the docs commit. Their job moves into the registry.

## Work order (one branch, one commit per pass)

1. **Pass 1: infrastructure.**
   - The registry types, `buildOpenApiDocument()`, the envelope helpers, the zod component registry, `GET /openapi.json`.
   - The CI tests: OpenAPI 3.0 validation, routes against operations, security against public routes, error codes, examples against schemas.
   - `scripts/openapi.ts` behind `npm run docs:openapi [outDir]`. It writes `openapi.yaml` (js-yaml, already a dependency of the docs generator; check it's in Revamp-dev) to `../Revamp-docs/api-docs/reference/` by default, or to the given directory.
   - Start the registry with a handful of operations (health, auth, one lead route) to prove the pipeline.
   - While the registry is incomplete, the routes-against-operations test lists the not-yet-migrated routes in an explicit `PENDING` set that must be empty at the end of pass 3.
2. **Pass 2: response schemas.** All 55, with the type-level tests against `shared-types`.
3. **Pass 3: operations.** All 72 (plus `/openapi.json`) migrated with their prose and examples. `PENDING` is empty. Run the comparison script and report.

## Docs in this repo

- `README.md`: the API docs section. The spec is generated from code (`apps/api/src/openapi/`), served at `/api/v1/openapi.json`, and written to Revamp-docs by `npm run docs:openapi`. CI checks it. Remove `docs:check-openapi`.
- `AGENTS.md` and `apps/api/AGENTS.md`:
  - a new route needs a registry operation, its request and response Zod schemas, and error codes from `API_ERROR_CODES`, and CI fails without them;
  - a new response shape gets a response schema in `@revamp/validation`, linked to its `shared-types` interface by the type test;
  - never edit the generated `openapi.yaml`.
- `docs/agents/ticket-pipeline.md`: replace the "edit openapi.yaml, run docs:check-openapi" step with `npm run docs:openapi` and the Redocly bundle and build commands.

## Docs in `../Revamp-docs` (Opus)

- Regenerate `reference/openapi.yaml` (`npm run docs:openapi`), then run the Redocly lint, bundle and build (`openapi.bundled.yaml`, `index.html`).
- Remove `tools/generate-request-schemas.mjs` and `schemas/requests.yaml`.
- `api-docs/README.md`: the workflow (generated from code), the layout tree and "How the reference is kept in sync". `CHANGELOG.md`: 2.15.0.
- Any guide that links to `schemas/requests.yaml` is repointed. Then run `docs:index`.

## Steps for the implementer (Sonnet)

1. Read this plan, `apps/api/AGENTS.md`, `packages/validation`, `route-auth.spec.ts`, `openapi-operations.ts`, and the current `../Revamp-docs/api-docs/reference/openapi.yaml` in full. That's the source of every description and example, so read it, never edit it.
2. TDD per pass: the CI tests first, red, then green.
3. Gates after each pass: `npm audit --audit-level=high`, `format:check`, `build:packages`, `typecheck`, `lint` (0 errors, 9 warnings), `npm test`, `build`, and `npm run test:e2e` at the end.
4. Write the final document to `/private/tmp/claude-501/s/294128955918/scratchpad/rev178/openapi.yaml` with `npm run docs:openapi <dir>`. Never write into `../Revamp-docs`.
5. Three commits, `feat(REV-178): …` (pass 1, 2, 3), each with the Sonnet co-author line. Don't push.

**Rules:**
- Foreground or background Bash only, never Monitor. Kill only your own PIDs.
- No `git stash`, and no `npm ci` in the main checkout. Run `npm install` in the worktree.
- Never touch `revamp-mongo` or the dev data.
- Never read `.env`.
- No ports 4000, 5173, 4100 or 5174.
- No change to any route's runtime behaviour except adding `GET /openapi.json`.
- Report every deviation.

**Report:** each commit, the gate numbers, the comparison-script result (differences and reasons), the type-test exceptions with their reasons, the validator dependency chosen, and the doc changes needed in Revamp-docs.

## Verification (Opus)

- All gates are green on the PR, and the new CI tests are part of `Test`.
- I read the generated document myself. Redocly lint (recommended) passes on it in Revamp-docs, and the Redoc site renders.
- In the running worktree API, `GET /api/v1/openapi.json` answers 200 without a token. After the deploy, production answers it too.

## Out of scope

- Runtime validation of responses, and contract tests of the routes against the response schemas (REV-215).
- Swagger UI in the API.
- Changing any endpoint.
