# Revamp

[![CI](https://github.com/yurykurouski/Revamp-dev/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/yurykurouski/Revamp-dev/actions/workflows/ci.yml?query=branch%3Amain) ![Line coverage 90.8%](https://img.shields.io/badge/line_coverage-90.8%25-brightgreen) (REV-179)

Line coverage 90.8 % (branches 84.5 %, measured 2026-12-02 with `npm run test:coverage`; the CI run publishes the current figures per workspace in its job summary). The badge is static: update it with the figure when it moves noticeably.

Revamp finds local businesses with dated websites, audits each site, builds a modern one-page MVP from the site's own content, and prepares a personalised outreach email. A human operator reviews everything in the dashboard. Nothing is sent until they approve it.

```
Maps search ─┐
             ├─► Audit ─► MVP page (model) ─► checks, publish + completeness ─► Operator review (HITL) ─► Email ─► Tracking
Manual URL ──┘
```

- **Discovery:** searches OpenStreetMap (no key needed) or Google Places by niche and city, pre-assesses each site (simple or not, redesign signs), and the operator picks which businesses become leads. "Search again, skip checked" repeats a search without the businesses it (and the searches before it) already offered, so the next batch is new ones.
- **Audit:** Playwright captures above-the-fold and full-page screenshots (cookie banners dismissed first), then runs axe-core (WCAG 2.1 AA, violations kept on the audit), measures LCP and CLS in the page (`webVitals`; no Lighthouse run), checks web standards and SEO (HTTPS, viewport, title, meta description, a single h1, favicon, Schema.org, OpenGraph) and runs a Vision LLM design critique. It also extracts the brand palette, logo, contacts and the site's own text. A site that cannot be audited (unresolvable domain, invalid certificate, repeated browser crashes) moves the lead to `AUDIT_FAILED` with a one-line reason; the operator can retry the audit or reject the lead.
- **MVP:** a model designs and writes the whole page (HTML and CSS) from what the audit verified: the business's name, niche, city and language, its services and main copy, brand colors, logo, images and the desktop screenshot. Contacts appear only as placeholders that code fills from verified data, the page may show only the original's own images, and facts the original site does not support are flagged for the operator to check (REV-136 – REV-140). Its `<head>` gets a meta description, OpenGraph tags and Schema.org `LocalBusiness` JSON-LD built by code from verified data. Every publish re-checks the page with the audit's standards checks and measures its LCP and CLS on the audit's phone profile, where it is hosted. The Before / After banner attached to the email shows only measured values: the original's LCP, accessibility issues and standards score, and the prototype's standards score (REV-126). The earlier section rebuild, modernized look and Bento templates were removed in REV-141; REV-142 documents the generator in full. A site the audit classes `COMPLEX` (a shop, accounts, a web app or many pages) is not redesigned automatically (REV-124): the lead gets an SEO and web-standards offer built by code from the audit (the failed checks, a verified `<head>` fix for each where the data allows, the score before and after, no model call) and waits for review as usual; the second review step then reads "SEO & standards" and offers "Generate redesign anyway", the queue and the market show an "SEO & standards" chip, and the default email lists the failed checks.
- **Dashboard:** a review-queue layout with an icon rail and client-side routes (`/` review queue: tabs for the Needs you, In progress, Outreach and Closed buckets with counts, a list of the bucket's leads next to the selected lead's review, quick filters by status and score band (Filter next to the list caption; they reset when the bucket changes), the next lead selected after an approve or reject while a lead a worker or a regeneration moves to another bucket stays selected, J / K / Enter to move and open, and an open-full-screen button in the selected lead's header; `/leads` all leads as a table or board filtered by bucket, niche and site type, `/leads/:id` a lead's review, `/leads/:id/preview` the lead's MVP full-window with the same Design tools (opened in a new tab from the Prototype step, with a link to the published page the lead receives), `/market` the lots released to every studio with masked fields only (niche, city, band, price, release time, signal levels), filters kept in the URL, the next release times, the studio's interests (matching lots are marked) and a buy flow through Stripe's Payment Element with a live reservation countdown that ends with the new lead or a refund and its reason (viewers can look but not buy), `/analytics` (REV-196, every member, read only) the studio's four numbers from `GET /api/v1/analytics/overview`, total leads, open rate, click rate and the average audit score, with a funnel bar per lead status; a rate with no sent email, and the average with no scored lead, shows "—" instead of 0 %, and the sent count is the simulated one ("Simulated – not delivered"), `/admin` for platform admins only (demand per niche and city, scans, lots: open at the next release slot or withdraw), `/settings` theme, language, the studio sender (the owner edits it) and the default LLM), a lead review in three steps (1 Audit: original-site screenshots, metrics with a line on what each one means and which values are good, the MVP data check, flaws and quick wins; 2 Prototype: the sandboxed MVP with breakpoints, regeneration with a choice of LLM provider and model, and a Design tools panel floating over the preview (drag it by its handle or move it with the arrow keys, Home or reset position puts it back in the top-right corner, collapse it to its header; its place lasts for the browser session) holding a "Describe a change" field where the operator asks for a change in their own words (the model writes the page again without adding facts, and says why when nothing was published), the page's five colors with the original's brand colors offered first and the text contrast checked as they pick (AA on the background and the surface, or Apply stays off), a font pairing menu, the page's versions with Restore, and Regenerate; an MVP made by the previous generator offers Regenerate only. Every change re-publishes the page, so the page opened in a new tab and sent to the lead matches it, and the tools lock once the lead leaves review. Under the preview, facts the original site does not support are listed for the operator to check, each with "Show in preview" (a chip on the Prototype tab counts them), and "What changed" shows measured values only: standards, the original's accessibility issues, LCP and CLS of both pages with the prototype's host, and the business data kept (REV-140), then "Design changes": the page model's own list of what it changed against the original site and why, written in the dashboard language the lead was added in (Regenerate and a described change use the current one), kept per version so Restore shows that version's list, with a note when the operator's colors or fonts replace the model's, and absent when the model gave no valid list (REV-162); 3 Email: the email editor with an inbox preview; the draft is saved on the lead one second after the last edit through `PUT /api/v1/outreach/:id/draft` (REV-196: the template text with its `{{variables}}`, only while the lead awaits approval, only for roles that can write, never on opening a lead, flushed when the review closes, shown as Saving… / Draft saved / Draft not saved), so leaving and coming back shows it again; saving sends nothing and approval still sends what the editor shows) and a bottom action bar where Approve & send exists only on the email step and Reject on every step. Keyboard shortcuts (REV-47), listed in an overlay opened with `?` or the keyboard button on the rail: `1` / `2` / `3` / `4` / `5` go to the review queue, all leads, settings, the market and analytics, `D` opens Find businesses, `N` Add lead, `/` focuses the lead search, J / K / Enter move through and open the queue, Esc closes a dialog or drawer, and ⌘ + Enter (Ctrl + Enter off macOS) approves on the email step through the Approve button's usual checks and confirmations. Shortcuts are off while typing in a field or working in a dialog, and plain shortcuts never fire with a modifier held, so browser shortcuts keep working. The elements show their keys (REV-97): a `/` key cap in the empty search field, and the key in the tooltips of the rail entries, Find businesses, Add lead and Approve & send. The UI is available in English, Russian, Belarusian, Polish and Lithuanian, with a Hyperliquid-inspired dark theme (the default target) and a matching light theme.

## Quick start

### Run it (only Docker needed)

With [Docker Desktop](https://www.docker.com/products/docker-desktop) (or Docker Engine with Compose 2.24 or newer) and Git, nothing else:

```bash
git clone https://github.com/yurykurouski/Revamp-dev.git
cd Revamp-dev
docker compose up -d --build --wait   # the first build takes a few minutes
```

Then open the dashboard at http://localhost:8080 (the API health check is at http://localhost:4000/api/v1/health) and register a studio. No `.env` is needed: the secrets are generated on the first start (see [Containers](#containers)). Without LLM keys in `.env` the audit and generation steps show their errors, and nothing is mocked. `docker compose down` stops the stack and keeps the data; `docker compose down -v` deletes the data and the secrets. The ports are `STACK_DASHBOARD_PORT` and `STACK_API_PORT`.

### Develop (Node 20+ and Docker)

You need three things installed:

- [Node.js](https://nodejs.org) 20 or newer (`node -v` to check)
- [Docker Desktop](https://www.docker.com/products/docker-desktop), running (it provides MongoDB, Redis and MinIO)
- Git

Then, from the cloned folder:

```bash
npm run setup   # once: dependencies, Chromium, .env, databases, shared packages
npm run dev     # every time: starts everything, then open http://localhost:5173
```

`npm run setup` checks Node and Docker, runs `npm install`, downloads the Chromium build Playwright uses for site audits, creates `.env` from `.env.example` (an existing `.env` is never overwritten), starts MongoDB, Redis and MinIO in Docker and waits until they are healthy, sets up the MongoDB users (see [MongoDB users](#mongodb-users)), creates the MinIO buckets and builds the shared packages. It is safe to run again, for example after pulling changes that add dependencies.

`npm run dev` starts the Docker services if they are not running, rebuilds a shared package only when its sources changed, then runs the API, the workers and the dashboard in one terminal. Every line is tagged with the app it came from (`[api      ]`, `[workers  ]`, `[dashboard]`). If one app crashes the others stop too, so the error stays at the bottom of the output.

| Address | What |
|---|---|
| http://localhost:5173 | Dashboard |
| http://localhost:4000/api/v1 | API |
| http://localhost:9001 | MinIO console (`minioadmin` / `minioadmin`), where the generated MVPs are stored |

### Sign in

The dashboard and the API need an account (REV-206). Open http://localhost:5173/register to create a studio: you become its owner and are signed in at once. After `npm run db:seed` you can also sign in as the demo owner, `demo-owner@revamp-demo.test` with the password `demo-owner-password` (a local test account; the seed refuses any database that is not on this machine). Sessions are JWTs signed with `JWT_SECRET` (at least 32 characters; `npm run setup` and `npm run dev` generate it into `.env`, and the production preflight `npm run verify:env` checks it) and last 7 days. The API reads the token from `Authorization: Bearer <token>`; only `/health`, `/auth/register`, `/auth/login`, `GET /invitations/:token` and `POST /invitations/:token/join` (an invitation link, whose token is the secret), `/track/*` (email recipients and MVP pages) and `GET /mvp/preview/:slug` (loaded in an iframe) are public. Registration is open by default. On a deployment reachable from the internet set `REGISTRATION_MODE=invite` (REV-211): `POST /auth/register` then answers `403 REGISTRATION_CLOSED` unless the body carries an invitation token, the first studio is made with `npm run create-owner` (see [Production](#production)), and further members join through invitations. Sign-in and sign-up are also limited per IP (`AUTH_LOGIN_RATE_LIMIT`, `AUTH_REGISTER_RATE_LIMIT`, `429 RATE_LIMITED` over the limit). The sign-up limit fails closed: while Redis is down sign-up answers `503 AUTH_UNAVAILABLE`. The sign-in limit fails open (it logs a warning and lets the request through): Redis also holds the queues, and an outage must not lock every operator out of the dashboard; nginx's own per-IP limit on `/api/v1/auth/` still applies. The whole API has a per-IP ceiling too (REV-195, `API_RATE_LIMIT`, default 600 a minute) and `/track/*` has its own per-IP and per-token limits (see the settings table); all three fail open while Redis is down. `deploy/deploy.sh` refuses to deploy while `JWT_SECRET` in `.env.production` is missing or shorter than 32 characters; add it on the server first.

### Roles and invitations

Every member of a studio has one role (REV-207). A **viewer** reads everything and changes nothing; an **operator** also adds leads, runs discovery and audits, generates and edits MVPs, and approves, rejects and test-sends email; an **owner** also manages the team. The API refuses a viewer's write with `403 FORBIDDEN` and a non-owner's team request the same way (a malformed id answers `400 INVALID_ID`), and the dashboard hides what the role cannot use. The role is read from the database on every request, so a role change or a removal applies at once.

An owner opens **Team** in the rail (owners only), types an address and a role, and gets a one-time link to send (the platform sends no invitation email). The invited person opens it, creates an account with **that address** or, if the account exists (also after being removed from the studio), enters its password, and joins the studio with the invited role. There is no email verification: whoever holds the link can register the invited address, so treat the link as a secret and send it privately. A link works once and expires after 7 days; creating a new invitation for the same address replaces the older one. The last owner of a studio cannot be removed or demoted. A person who belongs to two studios signs into the older one; there is no switcher yet.

Press **Ctrl+C** to stop the apps. The Docker containers keep running so the next start is fast; `npm run docker:down` stops them (your data stays in Docker volumes).

### Add an LLM provider

The app starts without one, but audits and MVP generation need an LLM, and nothing is faked when it is missing. Pick one:

- Put `ANTHROPIC_API_KEY` (or `OPENAI_API_KEY`) in `.env`, then restart `npm run dev`.
- Or install the [Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code), log in (`claude`) and set `MVP_LLM_PROVIDER=claude-cli` in `.env`. It uses the account the CLI is logged into, so no API key is needed.

`npm run setup` ends by listing the providers it found and warns about anything still missing. [LLM providers](#llm-providers) covers every option. Discovery (OpenStreetMap) works with no key; outreach email is simulated and needs no provider: each studio sets its sender in Settings (see [Email](#email)).

### Troubleshooting

| Message | Fix |
|---|---|
| `Docker is installed but not running.` | Start Docker Desktop and wait until it reports it is running. |
| `Port 5173 (dashboard) is already in use.` (or 4000) | Another copy of the app is running, maybe in another terminal. Stop it, or find it with `lsof -i :5173`. |
| `npm run dev` or `npm run docker:up` fails with a port error | Another MongoDB (27017), Redis (6379) or MinIO (9000/9001) is running on your machine. Stop it, then run `npm run dev` again. |
| `docker compose up` fails with a port error | Ports 4000 or 8080 are taken: set `STACK_API_PORT` / `STACK_DASHBOARD_PORT`. |
| `mongo-init` exits 2 ("MongoDB already has users ...") after a plain `docker compose up` | This stack's MongoDB volume was set up by `npm run stack:up` with the passwords of `.env`: run `docker compose down`, `docker volume rm revamp-stack_stack_secrets` (only the secrets; the data stays), then `npm run stack:up`, which seeds the secrets from `.env` (see [Containers](#containers)). |
| `unauthorized` or `no such manifest` when pulling the MinIO image (REV-244) | The MinIO image is `cgr.dev/chainguard/minio`, pinned by digest, and needs no login. If the digest is no longer served, refresh the pin as described under "S3 image" in Containers, or report it. `docker logout cgr.dev` rules out a stale login. |
| `The project is not set up yet.` | Run `npm run setup` first. |
| `MongoDB already has users, and MONGO_ROOT_PASSWORD in .env does not log in as revamp_root.` | Your MongoDB volume was set up with another `.env` (for example, `.env` was deleted). Put the old `MONGO_ROOT_PASSWORD` back, or start over with `docker compose -f docker-compose.dev.yml down -v`, which deletes all local data. |
| `N lead(s) belong to no studio yet (REV-209)` at API or worker startup | Records predate the studios; no studio sees them until the migration ran. Run `npm run migrate:tenants --workspace=@revamp/api`, read the dry run (it names the organization that takes the leads: the oldest, or `-- --organization <id>`), then add `-- --apply`. |
| `N lead(s) have no shared business yet (REV-208)` at API or worker startup | Leads predate the shared business. Run `npm run migrate:businesses --workspace=@revamp/api`, read the dry run, then add `-- --apply`. |
| `N business(es) with a studio lead have no contact right yet (REV-224)` at API or worker startup | Leads predate the contact registry; nothing stops two studios from pitching one business until the migration ran. Run `npm run migrate:contact-rights --workspace=@revamp/api`, read the dry run, then add `-- --apply`. |
| `leadId is not unique yet (REV-201)` at API or worker startup | The database predates the unique `leadId` index. Run `npm run migrate:unique-lead-children --workspace=@revamp/api`, read the dry run, then add `-- --apply`. |
| An audit fails at the design critique | No LLM provider is configured, see above. |

## Repository layout

```
apps/
  api/          Express REST API (/api/v1), BullMQ producers
  workers/      BullMQ workers: discovery, audit, AI page generation, deploy, MVP page changes, email
  dashboard/    Operator UI: React, Vite, MUI v9, TanStack Query, Zustand, i18next
packages/
  shared-types/ Types, enums, DTOs and queue names shared across the monorepo
  validation/   Zod schemas for HTTP payloads and LLM output
  db/           Mongoose models shared by the API and the workers
deploy/         Production Docker, Nginx and deploy script
docker/         Shared base image (base/) and the data-service definitions the compose files extend (compose/)
.github/        GitHub Actions CI/CD workflow (gates on every PR, deploy from main)
scripts/        setup / dev launchers, maintenance and live-crawl scripts; e2e.ts runs the browser specs
e2e/            Playwright specs (*.e2e.ts): sign-in, lead review and the mobile layout guard, run by npm run test:e2e
  demo/         the demo acts (*.demo.ts) that write, run by npm run demo:rehearse
```

## Local development

See [Quick start](#quick-start) to get the app running. The pieces behind `npm run setup` and `npm run dev`, if you want to run them yourself:

```bash
npm install
npx playwright install chromium
cp .env.example .env
npm run docker:up        # MongoDB :27017 (+ users), Redis :6379, MinIO :9000 (console :9001)
npm run build:packages   # the apps typecheck against the packages' compiled dist
npm run dev:api          # http://localhost:4000/api/v1
npm run dev:workers
npm run dev:dashboard    # http://localhost:5173
```

The `minio-init` container creates the `revamp-assets` and `revamp-demos` buckets. The API and workers read the root `.env`. Use `npm run docker:up` rather than `docker compose -f docker-compose.dev.yml up`: only the former creates the MongoDB users and the replica set. A plain `docker compose up` starts the whole system instead ([Containers](#containers)).

### MongoDB users

MongoDB runs with access control as a single-node replica set (`rs0`), so the app never connects as a superuser and can use transactions (REV-198). `npm run setup`, `npm run dev` and `npm run docker:up` generate the passwords into `.env` (existing values are kept), point the default `MONGODB_URI` at `revamp_app`, initiate the replica set and create or update these users in the `admin` database:

| User | Roles | Used by |
|---|---|---|
| `revamp_app` | `readWrite` on `revamp` | API, workers, migration and backfill scripts (`MONGODB_URI`) |
| `revamp_read` | `read` on `revamp` | Inspection and reporting |
| `revamp_admin` | `dbAdmin`, `userAdmin` on `revamp` | Index and user maintenance |
| `revamp_root` | `root` | Only to create the users above |

`readWrite` lets the app create indexes (Mongoose builds them at startup), but not drop the database or manage users. `npm run db:check-roles` logs in as each user and checks these rights against the running MongoDB.

The first `npm run dev` after this change upgrades an existing data volume in place: your data stays. The keyFile the replica set needs is generated inside the `mongo_config` volume and never leaves it. The apps log the MongoDB URI with the password replaced by `***`.

**Upgrading a shared dev stack.** That first start recreates the `revamp-mongo` container with access control. API and worker processes that were already running keep the old URI without a user and fail until you restart them. Another checkout or worktree that uses the same containers needs the `MONGODB_URI` and `MONGO_*_PASSWORD` lines from the `.env` that ran the upgrade, so copy them over. An `.env` without them would generate new passwords that the existing users don't have, and setup stops with the root-password message.

**Adding a lead is atomic (REV-202).** The lead and its first audit are inserted in one transaction, so a failed audit insert leaves no lead; this is why MongoDB must be a replica set (a standalone `mongod` answers every Add lead with "Transaction numbers are only allowed on a replica set member": run `npm run docker:up`). The audit job is queued after the commit with a 5 s limit. If Redis fails or does not answer, the lead moves to `AUDIT_FAILED` with the reason, the API answers `503 AUDIT_QUEUE_UNAVAILABLE`, and Retry audit recovers it; a discovery import stops creating leads at that point and reports the rest as failed. Leads stranded in `QUEUED` before this change are found by `npm run repair:queued-leads` (see [Scripts](#scripts)).

**Approving outreach is atomic (REV-203).** The lead's move to `SCHEDULED` and its approved campaign are written in one transaction, then the send is queued with a 5 s limit. If Redis fails or does not answer, both go back to `NEEDS_APPROVAL` (the approval stamps are cleared), the API answers `503 EMAIL_QUEUE_UNAVAILABLE`, and the operator approves again; nothing is sent, because the email worker only sends to a `SCHEDULED` lead. Leads stranded in `SCHEDULED` before this change are found by `npm run repair:scheduled-leads`.

**One business per site, one lead per studio (REV-208).** The company and its site are a shared `Business` (one per domain); a lead is one studio's pursuit of it. When another studio already audited the site, adding it gives your studio an `AUDITED` lead with that audit at once (and queues the MVP generation) instead of a second audit; adding a site your studio already has answers `409 LEAD_ALREADY_EXISTS`. Leads made before this have no business: the API and workers print a warning at startup until `npm run migrate:businesses --workspace=@revamp/api -- --apply` has run once (dry run by default; see [Scripts](#scripts)). **A studio sees only its own data (REV-209, REV-210).** Leads, MVPs, campaigns and events carry the studio's `tenantId`; every API read and write goes through one scope layer (`apps/api/src/data/tenant-scope.ts`), and another studio's record answers the same `404` as a missing one. The public tracking, unsubscribe and preview links take the studio from the secret they carry. Every queue job carries the studio and a worker refuses a job whose studio is not its lead's, writing nothing. Records made before the studios have none and are invisible until `npm run migrate:tenants --workspace=@revamp/api -- --apply` has run once; run it before starting the workers of this version, since jobs queued earlier fail and leave their leads in a working status: drain the audit, ai-generation, deploy and email queues (let them finish) before deploying.

**One MVP and one campaign per lead (REV-201).** `leadId` is unique on `mvpprojects` and `emailcampaigns`. A database created before this has a plain `leadId_1` index that Mongoose cannot turn unique, so the API and workers print a warning at startup until `npm run migrate:unique-lead-children --workspace=@revamp/api -- --apply` has run once (see [Scripts](#scripts)). On Atlas, run the dry run first with the production `MONGODB_URI`, check the duplicates it lists, then stop the workers and apply.

**Production (MongoDB Atlas).** The production database is the one in the production `MONGODB_URI` (`revamp_prod` in `.env.production.example`), so give the roles on that database. In Atlas (Database Access), create `revamp_app` with `readWrite@revamp_prod` for the API and workers, `revamp_read` with `read@revamp_prod` and, for index maintenance, `revamp_admin` with `dbAdmin@revamp_prod`. Atlas manages users itself, so there is no `userAdmin` role and no root user there. Set the `MONGODB_URI` secret in the GitHub `production` environment to the `revamp_app` user, never an Atlas admin. `ENV_FILE=<file with the production URI and passwords> npm run db:check-roles` checks the same rights against Atlas; it reads the database name from the URI.

### LLM providers

All LLM settings live in `.env`. Nothing is faked when a provider is missing: without a Vision provider (an `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, or the local Claude Code CLI) audits fail at the design critique, and without an MVP provider generation fails with an error the dashboard shows. The page has no stand-in either: without a model, or when its answer fails the checks twice, nothing is published and the dashboard says why (REV-138). Deterministic copy and critique are only used as a fallback after a configured LLM fails every retry (the result is marked `aiFallbackUsed`). A templated design critique is not scored: the total leaves the design pillar out, and the Audit step says the critique is a template. The workers log a warning at startup for each missing provider.

| Variable | Purpose |
|---|---|
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` | Enable the matching API provider |
| `MVP_LLM_PROVIDER` | Default provider: `anthropic`, `openai`, `gemini` or `claude-cli`. When empty, the first provider with a key is used |
| `CLAUDE_CLI_PATH`, `CLAUDE_CLI_MODEL`, `CLAUDE_CLI_TIMEOUT_MS` | `claude-cli` runs the local Claude Code CLI with the account it is logged into, so it needs no API key |
| `VISION_LLM_PROVIDER` | Vision provider for the design critique and for the model that designs the MVP page (REV-137): `anthropic`, `openai` or `claude-cli`. When empty, the critique uses the Anthropic key, then the OpenAI key, then the CLI if `CLAUDE_CLI_PATH` is found; the page uses `MVP_LLM_PROVIDER`, then the first provider with a key, then the CLI. The CLI receives the screenshots as images and uses `CLAUDE_CLI_MODEL`. With an API key, the critique uses the provider's default model from `LLM_PROVIDER_CATALOG`, like the page (REV-311) |
| `MVP_COMPLETENESS_LLM` | `true` lets the LLM judge the MVP completeness check (every verdict is verified in code); `false` uses the code-only check |
| `MVP_PAGE_SELF_REVIEW` | `true` renders each newly generated MVP page at 1440 and 390 px and lets the model revise it once from the captures; a revision that fails the page checks is dropped (REV-143). Off by default |

The operator can override the provider and model for each generation from the dashboard.

A change in the operator's own words (`POST /mvp/:id/edit`, "Describe a change" in the Design tools), colors and fonts (`PATCH /mvp/:id/tokens`) and a restore of an earlier version (`POST /mvp/:id/versions/:n/restore`) run on `mvp-page-queue`, one at a time; the API waits for the re-published page and answers with what changed or why nothing did (REV-139).

### Email

**Delivery is simulated (REV-221).** No email leaves the platform: there is no email provider, SMTP setting or API key. Each studio sets its own sender (a name and an address, `PUT /organization/sender` by the owner under Settings; `GET /outreach/sender` for every role). An approved email is rendered exactly as it would be sent, From that studio's sender as of send time, with the unsubscribe headers, footer and open pixel, and recorded in the campaign's outbox (`EmailCampaign.outbox`, `deliveryMode: 'SIMULATED'`); the campaign becomes `DELIVERED` and the lead `SENT`. At send time every link to the lead's prototype in the HTML and the text becomes `<PUBLIC_API_URL>/track/click/{token}` (the address shown is the one opened), so a recipient's click moves the lead to `CLICKED` and the visit can move it to `ENGAGED`; the page carries no token and reads it from the address the redirect adds. The stored draft and the dashboard's preview keep the direct link, and a test send keeps it too. The dashboard labels every such email "Simulated – not delivered" and shows it under "View sent email" (`GET /outreach/:id/outbox`) in a frame with an empty sandbox and a CSP that loads nothing, so viewing it is never an open or a click. This is the one written exception to the "no mock providers" rule (REV-45), limited to email delivery and always labelled. A studio without a sender cannot approve or test outreach (`409 SENDER_NOT_CONFIGURED`, nothing queued). The sender address is not verified, because nothing is delivered. Connecting a studio mailbox (Gmail through Google OAuth, or SMTP) is future work (US18).

A lead can be added without a contact email; the audit then fills it in from the email published on the site. Outreach cannot be approved for a lead that still has no email (409). Outreach can be approved only while the lead awaits review (`NEEDS_APPROVAL`), and a lead can be rejected only until its outreach is approved; otherwise the API answers `409 LEAD_NOT_AWAITING_APPROVAL` or `409 LEAD_NOT_REJECTABLE` and the dashboard disables the action. The dashboard approves the draft exactly as its preview shows it, with every `{{variable}}` substituted; the API stores the plain-text draft as `bodyPlainText` and as escaped HTML that keeps its paragraphs and line breaks (`draftToHtml` in `@revamp/shared-types`), the same conversion the test send uses.

**Country rules for marketing email (REV-298).** Every lead has an optional `countryCode` (ISO 3166-1 alpha-2), set by deterministic code only, never by a model, in this order: the discovery result's country (OSM `addr:country`, else the country of an OSM area search, never of an around-a-point search; Google's country component; a listing's address that names the country or has a postal format only one country uses counts as the same step), the address the audit extracted from the site, then the domain's country-code TLD (`.pl`, `.lt`; generic TLDs such as `.com`, `.io` or `.eu` name nothing). The rule table is one place, `packages/validation/src/email-marketing-rules.ts`: Poland needs the owner's prior consent (art. 398 of the Electronic Communications Law); Lithuania needs it or the operator's confirmation that the business is a company, not a sole trader (art. 81); every other or unknown country is allowed on legitimate interest. Owner consent means the studio's active contact right on the business carries an `ownerRequestId` (REV-257: the inbound sale's right, or the holder's right the consent was linked to). Approve checks the rule after the contact right and before the transaction: Poland without consent answers `409 MARKETING_CONSENT_REQUIRED`, Lithuania without consent and without `recipientIsLegalPerson: true` in the body answers `409 LEGAL_PERSON_CONFIRMATION_REQUIRED` (both with `details.country`); nothing is written or queued. The approved campaign stores `legalBasis` (`{ rule, country?, recipientIsLegalPerson?, consentRequestId? }`). A lead with no stored country is read by its domain's TLD at approval, so a `.pl` lead is not let through before the backfill. The test send goes to the operator and is not gated. The review shows the rule next to Approve (Poland: Approve disabled with the reason; Lithuania: a required "This business is a company, not a sole trader" checkbox; other: a quiet note, and "country not checked" when none was found).

"Send a test to myself" simulates sending the current draft, exactly as the preview shows it, to the operator's address (`POST /outreach/:id/test`). The API queues it on `email-test-queue` and waits up to 30 s for the result `{ to, from, subject, simulated: true }`: the test has `[Test]` in the subject, no open-tracking pixel, is stored nowhere, never changes the lead or its campaign, and the dashboard says "Test email simulated – not delivered". A studio without a sender gets `409 SENDER_NOT_CONFIGURED`; if the job fails the API returns `502 EMAIL_SEND_FAILED`, and if no worker picks it up in time `504 EMAIL_TEST_TIMEOUT` and drops the job.

### Discovery

OpenStreetMap works with no configuration. Google Places needs `GOOGLE_PLACES_API_KEY`. Set `DISCOVERY_USER_AGENT` to something that identifies you: the Nominatim and Overpass usage policies require it.

Discovery opens in a side drawer with three steps: **Where** (the search form), **Review** (progress, then the businesses found) and **Import** (what was imported). Closing the drawer keeps the search and its step, so reopening it lands where the operator left off.

A search can keep running in the background after the operator closes the drawer. When it finishes, the dashboard shows a notification on any page: the number of new businesses to review, "nothing new", or a failure. Clicking the notification opens the results. The drawer never opens by itself.

Before the Review step, the worker checks the home page of each new business with one plain HTTP request (no browser, no LLM). It reports whether the site is simple (at most 10 internal pages, no shop, no customer accounts, no client-side app framework) and which redesign signs it shows: no HTTPS or a bad certificate, no `viewport` meta, table or frame layout, Flash, old jQuery, `<font>`/`<center>` tags, no title or meta description, a copyright year 3 or more years old, a response over 3 s, or HTML over 500 KB. From these it rates the business a good candidate, maybe, or poor candidate. No HTTPS, a bad certificate, no `viewport`, table or frame layout and Flash score 2, other signs 1. A simple site needs a score of 2 to be a good candidate. A complex site needs 3 to be a maybe and is never rated good. Each row says why it got its verdict, with the score and the score it needed, for example "too big or complex for a one-page MVP, and its redesign signs score only 1 of the 3 a complex site needs". A site it cannot reach shows "Could not assess" with the reason, never a verdict. The Review step shows the verdict and signs on each row, filters and sorts by verdict, and leaves poor candidates unselected. The operator still decides what to import. `DISCOVERY_ASSESS_TIMEOUT_MS` (default 8000) limits each check and `DISCOVERY_ASSESS_CONCURRENCY` (default 6) limits how many run at once. The check never requests localhost, private IPv4 addresses or IPv6 literals, including through redirects.

### Public owner check (REV-254)

A business owner without an account can check their own site. `POST /api/v1/public/checks` takes `{ url, niche, city, captchaToken }` (a Cloudflare Turnstile token), starts or reuses the shared platform audit of the site's domain (a completed audit is reused only when an earlier owner check used it, so a repeat check never audits again, and a studio's own audit is never shown) and answers `201` with the request's `status`, a deterministic audit summary and a private `viewToken`, returned once. `GET /api/v1/public/checks/:viewToken` returns the same view: the status (`AUDITING`, `AUDITED`, `FAILED`, `EXPIRED`, ...), the scores, web vitals and measurement errors of the audit, and a fixed failure message when the audit failed (the stored error is never shown); an unknown or expired token is `404 OWNER_REQUEST_NOT_FOUND`. The API stores only the SHA-256 of the token. The URL must name a public site: no `localhost`, IP address, bare name, user info or port other than 80 and 443, and a name that resolves to a private, loopback or link-local address, or does not resolve, is a `400`. Only the origin (`scheme://host/`) is stored. Limits are per IP and per domain (`429 RATE_LIMITED`); the settings are in the environment table above. Nothing in a response says whether a studio holds the contact right for the business.

**Owner address confirmation (REV-255).** On an `AUDITED` check the owner picks an address of the business: one the audit found on the site, or any address at the business domain or a subdomain (`isOwnerAddressAllowed`, `@revamp/validation`; `evil-example.com` is not `example.com`), else `400 OWNER_ADDRESS_NOT_ALLOWED`. `POST /api/v1/public/checks/:viewToken/confirmations` with `{ email }` stores a hashed single-use token (valid `OWNER_CONFIRMATION_HOURS`), moves the check to `CONFIRMATION_SENT` and records the email in the platform outbox with `deliveryMode: 'SIMULATED'`; nothing is sent. It is limited per check, per address and per IP (`OWNER_CONFIRM_RATE_LIMIT`). A second send replaces the token, so the first link stops working. `POST /api/v1/public/confirm` with `{ token }` moves the check to `CONFIRMED`; an unknown, expired or used token answers `400 OWNER_CONFIRMATION_INVALID`. The platform admin reads the messages (and copies the link) on the admin page, Outbox tab (`GET /api/v1/admin/platform-emails`), where each row reads "Simulated – not delivered".

**Owner prototype (REV-256).** When the address is confirmed, the platform designs a prototype page for the owner's site from the shared audit, with no studio, lead or tracker involved. The confirmation (`POST /public/confirm`) still answers `200 { status: 'CONFIRMED' }` and queues the `owner-preview` job (`owner-preview-queue`); the view (`GET /public/checks/:viewToken`) then carries `preview`: `status` (`QUEUED`, `WAITING`, `GENERATING`, `READY`, `FAILED`, `DELETED`), `url` (only while `READY`), `offer` (only while `READY` on a complex site, REV-302: the code-built SEO and web-standards offer, `reasons` and `standards`, instead of a page and a `url`; no model call, no daily slot), `waitingUntil`, `attempts`, `canRetry` and a fixed `message`, never the stored error. The workers use the same page generator and checks as a studio's MVP (no self-review and no completeness judge) and publish the page to `revamp-demos/owner-previews/<requestId>/<nonce>/index.html`; nothing is published unless the checks accepted the page. At most `OWNER_PREVIEW_DAILY_LIMIT` pages are designed per UTC day across all owners (every run that reaches the model counts, also a failed one); past it the request shows `WAITING` with `waitingUntil` and is made after 00:00 UTC, and no stand-in page is shown. A failed prototype shows `FAILED`; `POST /api/v1/public/checks/:viewToken/preview/retry` queues it again (`202`), at most 3 generations per request (`409 OWNER_PREVIEW_RETRY_LIMIT`; `409 OWNER_PREVIEW_NOT_RETRYABLE` when it is not failed; `503 OWNER_PREVIEW_QUEUE_UNAVAILABLE`). A later request of the same business within `OWNER_REQUEST_REPEAT_DAYS` gets a copy of the ready page and no model call. A request that expires has its prototype deleted from storage by an hourly sweep of the workers; a `CONSENTED` request (below) never expires, so its prototype keeps being made and kept. The page is shown only through the view link and only from `CONFIRMED` on; a dashboard embeds it in `<iframe sandbox="allow-scripts allow-same-origin">`. A business that has a seeded demo lead (`demo-seed`) is never queued. Deploy the workers before the API.

**Owner consent and the inbound lot (REV-257).** From `CONFIRMED` on (a ready prototype is not required) the view carries `canConsent` and `consentOffer { textVersion, language, text }`, the consent text with the confirmed address in it, in the language of the optional `?lang=` query (`en`, `ru`, `be`, `pl`, `lt`; `en` by default, an unknown one is `400`). `POST /api/v1/public/checks/:viewToken/consent` with `{ accepted: true, textVersion, language? }` (`language` defaults to `en`) records the consent (the exact text, the version, the language, the time, the confirmed address and an HMAC of the IP, never the IP), moves the check to `CONSENTED` and answers `200` with the same view whatever it caused; a repeat answers the same `200` and writes nothing. Other states answer `409 OWNER_CONSENT_NOT_ALLOWED`, an old text `409 OWNER_CONSENT_TEXT_OUTDATED`, an audit with no measured price signal `409 OWNER_CONSENT_UNAVAILABLE`. The text is final since REV-176: the current version is `v3`, in the five dashboard languages (the translations were reviewed by native speakers and a lawyer on 2026-12-19, REV-300; a wording change is a new version, never an edit of `v3`), and it says Revamp processes the data as described in its privacy notice; `v1` and `v2` (English drafts) stay valid for consents already stored, and a `v1` or `v2` POST is `409 OWNER_CONSENT_TEXT_OUTDATED`. The privacy notice is `docs/legal/privacy-notice.md`, shown by the dashboard at the public page `/privacy` (bundled with it, English only) and linked from the public owner pages, the sign-in and invitation pages, the consent panel and the footers of the owner confirmation email and the outreach email; the data processing agreement for studios is `docs/legal/dpa.md`. The view's `consent` carries the exact stored `text`. Only the consent creates an inbound lot: it lifts a business's opt-out and the confirmed address's suppression, then in one transaction (a) links the consent to the right of the studio that already holds the business, (b) joins an inbound lot that already exists, (c) waits when a platform lot is being paid for and is placed when that reservation ends, or (d) withdraws a platform lot still on offer (`superseded_by_inbound`) and creates an `INBOUND` lot at `INBOUND_LOT_PRICE_CENTS`, open at the next release slot (after the cooldown when the business is in one). The lot is bought through the unchanged flow (reserve, pay, site re-check, grant); its buyer gets an `INBOUND` right and a lead with the confirmed address and an "Owner consented" chip. The market lists an inbound lot below the k threshold (`verifiedOwnerRequest: true`, no other change), Add lead and the discovery import of a business with a live inbound lot answer `409 CONTACT_RIGHT_HELD` without a date, and no email is sent: the studio's operator still approves it.

**Owner withdrawal and partial refunds (REV-258).** The confirmation email carries a second private link, `/check/withdraw#<token>` (a token of its own that never expires; a resend replaces it). The request page does not withdraw (the check's starter may not be the owner): its view carries `canWithdraw` so the request page points the owner to the emailed link. `POST /api/v1/public/withdrawals/lookup` and `POST /api/v1/public/withdrawals` take `{ token }`: a `CONSENTED` request moves to `WITHDRAWN` in one transaction with the opt-out for every studio (the confirmed address suppressed, the business opted out, the right ended, leads and open campaigns closed, live lots withdrawn), the owner's prototype is deleted by the hourly sweep, and a repeat answers the same `200`. Before consent the POST answers `409 OWNER_WITHDRAWAL_NOT_ALLOWED`; an unknown or replaced token `400 OWNER_WITHDRAWAL_INVALID`. The answer never says whether a studio held a right, and the dashboard page `/check/withdraw` is public. When the right that ends was bought (`PURCHASE` or `INBOUND`), by a withdrawal **or by any unsubscribe click**, the studio gets back the unused part of the price, `floor(price × unused time / total time)`, as a partial Stripe refund (test mode): a `RightRefund` row is written in the opt-out transaction, a worker job makes the Stripe call after the commit (a sweep queues rows left behind), and the webhook finishes it with `PARTIAL_REFUND_*` ledger entries; a refused refund stays visible as a `FAILED` row, a ledger entry and a log line with ids. Nothing is sent to anyone.

**Failed refunds (REV-241).** A full refund (an invalid business, a payment after the reservation expired) that Stripe reports `failed` or `canceled` stays `REFUNDING` and is retried by the workers' 60 s sweep: at most 3 retries, each at least an hour after the last failure, each with its own Stripe idempotency key (`refund-<reservationId>-<n>`) and its own ledger entry (`REFUND_RETRY_CREATED` with `attempt` 1 to 3, or `REFUND_FAILED` with the `attempt` when Stripe refuses the request). A connection error, a rate limit or a 5xx counts as no attempt and is tried again with the same key. After the third failed retry the workers log `refund of reservation <id> exhausted after 3 retries` and `GET /api/v1/admin/refunds/failed` (platform admins only) lists it with the reservation, studio and lot ids, amount, retries made, the last failure's reason, its time and the PaymentIntent id (no card data): refund it in the Stripe dashboard and the `refund.updated` event finishes the reservation and drops it from the list. Once the first refund is recorded the API never calls Stripe for that reservation again.

**Data-subject requests (REV-295).** A platform admin answers an access, portability or erasure request on the admin page, Privacy tab, or through `POST /api/v1/admin/privacy/lookup`, `/export` and `/erase` (`requirePlatformAdmin`; each takes exactly one of `email` or `domain`, `/erase` also `confirm`, the same value typed again; any case, and a domain with or without `www.` or a scheme). Lookup lists, per collection, the records that hold the subject (accounts, memberships, invitations, studio senders, businesses, leads, audits, MVP pages, campaigns, tracking events, owner requests, platform emails, the opt-out entry as a count) and, apart, the accounting and consent records an erasure keeps. Export answers the personal fields as JSON (an attachment named after the request), without password hashes, token hashes, the links in platform emails or payment secrets. Erase deletes leads with their audits, MVP pages, campaigns (with outbox) and tracking events, owner requests with their platform emails and prototype, and invitations, and removes the screenshots, pages (every version) and banners from the `revamp-assets` and `revamp-demos` buckets afterwards; accounts are anonymised (email `erased-<id>@invalid.local`, no name, no password hash, no memberships), so sign-in and old tokens stop working. It never deletes ledger entries, lot reservations, partial refunds, contact rights, lots, the opt-out list or the shared `Business`. A lead that a right or reservation names stays as a closed shell with its personal data removed; an audit that a lot, reservation or owner request names stays without contacts or screenshot links; an owner request whose consent a right or lot in force depends on stays with both addresses replaced by `erased:<SHA-256>` and the hash on the opt-out list. An account that is the only owner of a studio with other members, has a payment in flight, or is the admin's own is refused (`409 PRIVACY_ERASE_BLOCKED`, `details.blockers`) and nothing changes. A second erase of the same subject changes nothing and tries again the files an earlier one could not delete. Every call writes one `privacyrequests` record (HMAC of the subject under a key derived from `JWT_SECRET`, never the value; the actor, counts, the ids erased).

**Retention (REV-294).** The periods of the privacy notice (section 5) are enforced by code, with no model call and no email. Three are MongoDB TTL indexes, built by the registry migration `2026-12-19-retention-ttl-indexes` (a new database gets them from `createIndexes`; the migration also converts a plain `analyticsevents.timestamp_1`): `analyticsevents.timestamp` 365 days, `platformemails.createdAt` 90 days (the owner confirmation messages hold an address and a token link) and `privacyrequests.createdAt` 3 years. An index cannot read the environment, so these are constants (`packages/db/src/retention-periods.ts`); changing one needs a new migration that runs `collMod` on the index. The first run of the migration deletes at once what is already past its period. The rest is the daily `retention-sweep` of the workers (queue `retention-queue`, 03:00 UTC, one repeating job with the stable scheduler id `retention-sweep`; `applyRetention`, `packages/db/src/privacy/retention.ts`, calling the REV-295 erase functions): an owner request nobody consented to, 30 days after its `expiresAt` (never a request with a consent, a scrubbed one, or a `CONSENTED` or `WITHDRAWN` one); a request with a consent, 3 years after the consent ended (the withdrawal time, else the end of the right it made, else the consent time; a request that a right or lot in force still names is anonymised, not deleted); a lead and everything it owns, 24 months after its last activity (the latest of the lead's `updatedAt`, its campaign's `updatedAt` and its newest analytics event; never a lead tagged `demo-seed` or `privacy-erased`). At most 500 records of each kind per run; the next day continues, a failure on one record is logged with its id and the run goes on, and a stored object that could not be deleted is counted in the log line. The log carries counts only. The ledger, reservations, refunds, lots and contact rights are never deleted by code (`scripts/__tests__/retention-guard.spec.ts` fails on a delete call on those models); the suppression list is kept.

**Owner pages in the dashboard (REV-259).** The owner flow has four public pages, with no sign-in, no rail and no link to a studio page: `/check` (the form: site, niche, city and the Turnstile widget; the site key comes from `GET /api/v1/public/captcha`), `/check/r#<viewToken>` (the private request page: the audit, the address confirmation, the prototype in a `sandbox="allow-scripts allow-same-origin"` frame, the consent with the exact stored text and its version, and the pointer to the emailed withdrawal link), `/check/confirm#<token>` (the emailed confirmation link) and `/check/withdraw#<token>` (the withdrawal, now with a confirmation step). Tokens travel only in the URL fragment; the request page keeps its fragment (it is the owner's way back, with a Copy link button), the other two remove theirs. The browser that started a check remembers it for 30 days (`revamp_owner_check` in local storage) so `/check` and the confirmation page can lead back; a confirmation opened on another device cannot reach the prototype (the view token lives only in the starting browser). The request page polls the view slowly (10 s while auditing, 15 s while the prototype is made, 60 s while it waits for the confirmation, 5 min while capped), stops after 20 minutes in one state ("Still waiting? Check again") and handles a `429` once, to stay inside `PUBLIC_VIEW_RATE_LIMIT`. Email delivery stays simulated: every place that mentions the confirmation message says "Simulated – not delivered". The consent screen is one neutral text for every outcome and names no studio. Studios see a "Verified owner request" chip on inbound lots in the market and in the Buy dialog.

### MVP telemetry

**Visitor IPs (REV-296).** A tracking event stores the IP only as a 32-character HMAC-SHA-256 keyed from `JWT_SECRET` (no extra setting, no default key), never the address. Rotating `JWT_SECRET` makes new hashes incomparable with the stored ones, which keep their old values.

Generated MVPs are served from the `revamp-demos` bucket, not the API, so the page loads `revamp-tracker.js` from the absolute `PUBLIC_API_URL` (e.g. `http://localhost:4000/api/v1`) and posts pageview, dwell time, scroll and CTA events to `<PUBLIC_API_URL>/track/mvp-event`. The API accepts these cross-origin calls on `/track/*` only, from the `S3_ENDPOINT` origin (local MinIO) and `https://PREVIEW_DOMAIN`. Set `PUBLIC_API_URL` to the address visitors can reach before generating MVPs. It is written into each page when the page is generated, so after changing it, regenerate existing MVPs.

## Scripts

| Command | What it does |
|---|---|
| `npm run setup` | First-time setup, safe to re-run (see [Quick start](#quick-start)) |
| `npm run dev` | Docker services + API, workers and dashboard in one terminal |
| `npm run dev:api` / `dev:workers` / `dev:dashboard` | One app on its own |
| `npm run build` | Builds the packages, then every app |
| `npm run typecheck` | Type-checks every workspace and, since REV-213, the browser specs and their runner (`npm run typecheck:e2e`, `e2e/tsconfig.json`) |
| `npm run lint` | ESLint |
| `npm run lint:ci` | REV-273: ESLint with the JSON formatter; writes `reports/eslint.json` (git-ignored) and exits 1 on an error, as `npm run lint` does. CI runs it in place of `npm run lint` |
| `npm run lint:summary` | REV-273: prints the lint result from `reports/eslint.json` (errors, warnings, top rules, one line per problem); in CI it also goes to the job summary |
| `npm run format` | REV-272: Prettier, rewrites the files it changes (`.prettierignore` leaves out Markdown, fixtures, snapshots, the lockfile and build output) |
| `npm run format:check` | REV-272: Prettier check without writing, the CI gate; `npm run format` fixes what it reports |
| `npm test` | Vitest, all workspaces |
| `npm run screenshots` | REV-214: the layout guard only, saving every page state at 375 and 1440 px as PNG into `reports/screenshots/` (same requirements as `test:e2e`) |
| `npm run test:e2e` | REV-213: the browser specs in `e2e/` against a throw-away system (in-memory MongoDB with the demo data, the production dashboard build, the API on free ports); see [Browser e2e tests](#browser-e2e-tests-rev-213). Needs Redis (`npm run docker:up`) and Chromium (`npm run setup`) |
| `npm run demo:rehearse` | REV-315: plays the repeatable demo acts in a browser on a throw-away system with workers and no provider; `-- --video` records them; see [Demo rehearsal](#demo-rehearsal-rev-315). Needs Redis and Chromium; not a gate, not run by CI |
| `npm run test:load` | REV-216: a manual load test of the leads list, lead detail, sign-in and Add lead (autocannon) against a throw-away API on the demo data; see [Load test](#load-test-rev-216). Needs Redis only (`npm run docker:up`); not a gate, not run by CI |
| `npm run test:coverage` | REV-179: the same tests measured with v8; prints a text summary, writes the JSON test report `reports/vitest.json` (REV-273, git-ignored), writes the HTML report to `coverage/index.html` and fails below 70 % lines, branches, functions or statements, globally or in any one workspace. `npm run coverage:summary` then prints the per-workspace table |
| `npm run test:summary` | REV-273: prints the test count, the failed tests and the five slowest files from `reports/vitest.json`; in CI it also goes to the job summary |
| `npm run docker:up` / `docker:down` / `docker:logs` | Local infrastructure; `docker:up` also sets up the MongoDB users and replica set |
| `npm run stack:up` / `stack:down` / `stack:logs` | REV-218: the whole system in containers (`docker-compose.yml`); `stack:up` also prepares `.env` |
| `npm run stack:test` | REV-268: the test environment. Builds the whole system under a throw-away project (`revamp-test-<random>`, images `revamp-*:test`) with generated credentials and no model key, waits until it is healthy, runs the smoke container (health, sign-up, demo data, sign-in, a served demo page, the dashboard) and removes containers, volumes and the temp directory, also when a step fails or you press Ctrl+C. Exit code 0 only if every step passed. About 4 minutes the first time on a laptop (10 Dec 2026, under load), about 80 seconds once the images are cached; CI runs it as the `Stack test` job. See [Environments: dev, test, prod](#environments-dev-test-prod) |
| `npm run stack:metrics` | REV-265: measures the container stack and prints the Markdown of the Metrics tables: cold and warm build time and size of each app image (each on a fresh buildx builder, plus the image as built before REV-217), the cold start from empty volumes, and memory and CPU of every container idle and during one audit (`docker stats`). Runs `HEAD` as committed under its own project `revamp-metrics-<random>` with the test override, so it never touches `revamp-stack`, `revamp-mongo`, the dev data, the `:local` / `:test` images or the default builder, and always removes what it created, also on Ctrl+C. Flags: `--no-before`, `--no-builds`, `--audit-url <url>`, `--keep-images`. About 17 minutes on a laptop (12 Dec 2026) |
| `npm run docker:size` | Check the app images against their size budgets (REV-305); `-- --tag <tag>`, default `local` |
| `npm run docker:scan` | REV-267: scans the app images (`--tag`, default `local`) and every pinned third-party image for known CVEs with Trivy; fails on a HIGH or CRITICAL finding that has a fixed version and no valid entry in `security/image-scan-ignore.yml`; `--third-party warn` (REV-288) only warns about third-party images. Needs Docker, about 2 GB for the DB cache volume. See Security: image scanning |
| `npm run docker:base` / `docker:build` / `docker:prune` | REV-266: builds or reuses the shared base images (`revamp-node-base`), builds the full stack's images from them, and removes superseded project images (keeps the newest two per repository and flavor and every image a container uses); see [Layer caching and clean-up](#layer-caching-and-clean-up) |
| `npm run db:check-roles` | Logs in as each MongoDB user and checks its rights (`ENV_FILE=<path>` to use another `.env`) |
| `npm run db:seed` | REV-199: loads the demo dataset (see [Demo data](#demo-data-and-database-export)) into the local database and its MVP pages into MinIO. `-- --reset` puts the demo documents back to their seeded state |
| `npm run db:dump` / `db:restore -- <file> [--drop]` | REV-199: exports the database to `backups/<db>-<time>.archive.gz` (gitignored) and imports an archive, through `mongodump` / `mongorestore` in the `revamp-mongo` container |
| `npm run docs:check-dictionary [-- <file>]` | REV-200, REV-180: three checks against `../Revamp-docs/database-expertise.md` (or the file given): `[Dictionary]` lists every `@revamp/db` model field (nested ones too) the collection's section does not name, `[Indexes]` lists every index a schema declares that no §6 table row of its collection shows (as a backtick `{ key }`, in key order), and `[ER diagram]` lists every model that is no entity of the §5 Mermaid diagram and every `ref` field without a labeled relationship line; exits 1 when any check finds something. Run it with a schema change (CI does not, the dictionary is in the docs repository) |
| `npm run docs:openapi [-- <dir>]` | REV-178: writes the OpenAPI 3.0 reference of the API as `openapi.yaml` (default `../Revamp-docs/api-docs/reference/`, or `<dir>`), with a "generated, do not edit" header. The document is built from code: the operation registry in `apps/api/src/openapi/` (summaries, prose, examples, status codes), the request schemas and the response schemas of `@revamp/validation` (`packages/validation/src/responses/`, tied to the `@revamp/shared-types` interfaces at compile time). The API serves the same document, public, at `GET /api/v1/openapi.json`, and CI checks it on every PR (OpenAPI 3.0 validity, one operation per route and one route per operation, `security: []` exactly for the public routes, error codes, every example against its schema). Run it after a route, schema or operation change, then lint, bundle and build the reference in the docs repository (`cd ../Revamp-docs/api-docs/reference && npx @redocly/cli@1 lint openapi.yaml`, `bundle`, `build-docs`); never edit the generated `openapi.yaml` |
| `npm run docs:index [-- <dir>]` / `docs:check-index` | REV-205: writes (or checks) `../Revamp-docs/INDEX.md`, every h2/h3 heading of the large docs with its line range, so agents read one section instead of a whole document. Run it after editing the docs (CI does not) |
| `npx tsx scripts/generate_mvp_page.ts [--self-review] [--record <dir>] [--provider <id>] [--model <id>] [--operator-locale <en\|ru\|be\|pl\|lt>] <out-dir> <url...>` | Dev tool (REV-137): audits each URL read-only, asks the model for a page, checks and finishes it, and writes `<host>.raw.html`, `<host>.html` and the grounding flags; no database, storage or queue writes. `--record` saves the brief and answers for the recorded-answer tests; `--self-review` adds the REV-143 revision pass and prints standards, axe violations and horizontal scroll at 360 px for the first and the kept page; `--operator-locale` asks for the model's design changes in that language and prints them with the page's `lang` (REV-162) |
| `npm run verify:env` | Checks production dependencies (MongoDB, Redis, S3, API keys) and the single-server settings (host names, public storage address, Redis password, invitation-only sign-up). A missing model key is a warning |
| `npm run create-owner -- --email <e> --organization <name> [--name <n>]` | REV-211: creates the first studio and its owner while sign-up is closed; the password is read from standard input (`printf '%s' "$PASSWORD" \| npm run create-owner -- ...`), never from an argument, and is never printed. An existing email is refused. In production run `node apps/api/dist/scripts/create-owner.js` in the `revamp-prod-api` container (see [Production](#production)) |
| `deploy/deploy.sh` / `init-cert.sh` / `server-setup.sh` / `backup.sh` / `restore.sh` | REV-211, REV-299: production scripts; see [Production](#production) |
| `npm run backfill:stuck-audits --workspace=@revamp/api` | One-off: moves leads left in `AUDITING` after a failed audit to `AUDIT_FAILED` (`-- --dry-run` to preview) |
| `npm run backfill:lead-countries --workspace=@revamp/api` | REV-298: sets `countryCode` on leads that have none (the audit's extracted address, then the domain's country-code TLD); dry run by default, `-- --apply` writes, only `countryCode` and only where it is missing, safe to repeat |
| `npm run migrate --workspace=@revamp/api` | REV-276: the registry migrations of `@revamp/db` (`MIGRATIONS`): lists the pending ones; `-- --apply [--release <tag>]` runs them in order and records each in `schemamigrations`. CD runs it before every switch (`node apps/api/dist/scripts/migrate.js --apply --release <tag>`); expand-only and idempotent entries only |
| `npm run migrate:lead-statuses --workspace=@revamp/api` | One-off (REV-62): moves leads stored with a removed status (`PENDING`, `MVP_READY`, `AWAITING_APPROVAL`, `APPROVED`, `DISPATCHED`, `REPLIED`) to the status that replaces it (`-- --dry-run` to preview) |
| `npm run migrate:audit-vitals --workspace=@revamp/api` | One-off (REV-105, REV-102): removes `lighthouseMetrics.speedIndex` and `lighthouseMetrics.fidOrInp` from stored audits (they were never measured), then renames `lighthouseMetrics` to `webVitals` (`-- --dry-run` to preview) |
| `npm run migrate:tenants --workspace=@revamp/api` | REV-209: gives every lead that has no studio to one organization (the oldest, or `-- --organization <id>`) and every MVP, campaign and event the studio of its lead. Dry run by default, `-- --apply` writes; safe to repeat. |
| `npm run migrate:contact-rights --workspace=@revamp/api` | REV-224: gives the oldest studio lead of each business without a contact right a right (granted now, for `CONTACT_RIGHT_DAYS`), opts out a business with an `UNSUBSCRIBED` lead (address stored as a SHA-256 hash) and lists other studios' leads of a claimed business as conflicts without changing them. Dry run by default, `-- --apply` writes; safe to repeat. |
| `npm run migrate:businesses --workspace=@revamp/api` | REV-208: gives every lead made before the shared business a `Business` (leads that share a domain share one, created from the oldest) and every audit the business of its lead. Dry run by default, `-- --apply` writes; safe to repeat, and it assigns no studio. |
| `npm run migrate:unique-lead-children --workspace=@revamp/api` | REV-201: makes `leadId` unique on `mvpprojects` and `emailcampaigns`. It removes duplicates first, keeping the MVP the lead's `previewUrl` points at (else the newest) and the campaign furthest along (`UNSUBSCRIBED` first, else the newest), then rebuilds the `leadId_1` index. Dry run by default (unlike the migrations above), `-- --apply` writes; run it with the workers stopped. The dry run lists every record with its status, slug and date, and warns about removed campaigns whose email already went out (their tracking links stop working). Removed MVPs' storage folders are listed, not deleted |
| `npm run repair:queued-leads --workspace=@revamp/api` | REV-202: moves leads stranded in `QUEUED` (no audit, or no audit job in the queue, unchanged for 10 minutes) to `AUDIT_FAILED`, so Retry audit recovers them. Dry run by default, `-- --apply` writes |
| `npm run repair:scheduled-leads --workspace=@revamp/api` | REV-203: returns to review the leads stranded in `SCHEDULED` by an approval whose send was never queued (no campaign, or an approved campaign with no email job, unchanged for 10 minutes), so the operator can approve again. Dry run by default, `-- --apply` writes |
| `npm run simulate:market --workspace=@revamp/api -- [--seed 42] [--lots 600] [--studios 20] [--releases 60] [--out report.md] [--json report.json]` | REV-239: the seeded market simulation comparing the audit-based, flat and falling price rules (revenue, unsold share, buyer concentration, overpayment, share of buying turns cut short by the rights limit, with stated assumptions and sixteen sensitivity scenarios (rights limit 10 or none x mean studio budget EUR 25 or 75 x valueSigma x maskSigma), contact rights that expire after 28 release slots, rows with fewer than 30 sales or one buyer flagged thin). Synthetic, no database, no model; the same seed gives the same bytes. The script prices with `DEFAULT_LOT_PRICE_SETTINGS`; the admin route prices with the API's `LOT_PRICE_*` environment (`lotPriceSettings`), so a report from the Admin page can differ from the committed one when those are changed. The Admin page has the same run (Simulation tab). The seed-42 report is `docs/simulation/2026-11-29-market-simulation-seed42.md`. |

### Demo data and database export

`npm run db:seed` loads a fixed demo dataset for demos and grading, so a fresh clone has data on every dashboard screen without running audits or calling a model. It is test data that lives in a script (`packages/db/src/seed/demo-dataset.ts`); the app itself never makes data up (REV-45). The demo lead awaiting approval (Demo Fitness Club, Poland) carries an owner consent in the seed, so Approve is enabled for it under the Polish rule (REV-298); an older seeded database gets it after `npm run db:seed -- --reset`.

| Lead | Status | What it shows |
|---|---|---|
| Demo Dental Studio | `QUEUED` | A queued audit |
| Demo Auto Repair | `AUDIT_FAILED` | The failure reason and Retry audit |
| Demo Law Office | `AUDITED` | A performance measurement that failed and the template design critique, both left unscored |
| Demo Beauty Salon | `AUDITED` | No contact email |
| Demo Fitness Club | `NEEDS_APPROVAL` | An MVP and an email waiting for review |
| Demo Bistro, Demo Builders, Demo Clinic, Demo Realty | `SENT`, `OPENED`, `CLICKED`, `ENGAGED` | Sent campaigns and their tracking events |
| Demo Florist | `UNSUBSCRIBED` | An unsubscribe |

It also creates a demo studio with three accounts, one per role, all with the password `demo-owner-password`: `demo-owner@revamp-demo.test` (owner), `demo-operator@revamp-demo.test` (operator) and `demo-viewer@revamp-demo.test` (viewer); see [Sign in](#sign-in).

- Every domain and email ends in `.test`, a reserved name that never resolves, so the email worker's MX check bounces anything sent to it. Each lead is tagged `demo-seed`.
- The workers' startup recovery, which queues MVP generation for every lead left in `AUDITED`, skips leads tagged `demo-seed` (REV-204) and logs how many it skipped. So starting the workers on a seeded database makes no model calls, and the two `AUDITED` demo leads keep the state the seed shows. Generate MVP still works on them by hand.
- The documents have fixed ids and are written through the `@revamp/db` models in one transaction, so schema validation applies and a failure leaves nothing behind. A plain run adds the demo documents that are missing and keeps the ones you changed; `--reset` restores them and removes whatever the demo leads gained since (a retried audit, a generated MVP or campaign, tracking events). Documents of other leads are never read, changed or deleted, so it is safe next to real leads.
- Demo Dental Studio stays `QUEUED`: it has no audit job, so no worker picks it up, and `repair:queued-leads -- --apply` would move it to `AUDIT_FAILED` (`--reset` brings it back).
- The MVP pages are uploaded to `S3_BUCKET_DEMOS` first; when MinIO is down the script stops before writing to the database.
- It refuses `NODE_ENV=production`, `mongodb+srv` URIs and any host other than `localhost`, `127.0.0.1`, `::1` or `mongo`. Settings come from the environment, else `.env` (`ENV_FILE=<path>` for another file).

`npm run db:dump` writes the whole database (the one in `MONGODB_URI`) to a gzip archive, and `npm run db:restore -- <file>` loads one back: without `--drop` documents whose ids already exist are skipped, with `--drop` each collection in the archive is replaced. Both run the MongoDB tools inside the container as the `MONGODB_URI` user, with the password passed through the environment, never the command line. Without `MONGO_CONTAINER=<name>` they use `revamp-mongo`, and refuse a `MONGODB_URI` on any port but 27017, so a check database on another port is never confused with the shared one.

Production deployment uses `.env.production.example`, `docker-compose.prod.yml` and `deploy/deploy.sh`.

**Images (REV-217).** Each app has its own multi-stage Dockerfile and all three run as a non-root user: the API and workers as `node`, the dashboard as the unprivileged `nginx` user on port 8080 (the production nginx proxies to `dashboard:8080`). The workers image is `node:22-bookworm-slim` plus the one Playwright headless Chromium build for the installed `playwright` version (751 MB on arm64 since REV-309, 789 MB after REV-305, 1.02 GB in the 12 Dec measurement; the API is 216 MB, the dashboard 84.6 MB, see the table under Containers and [Image size budgets](#image-size-budgets-rev-305)). The workers listen on no port, so their `HEALTHCHECK` reads a heartbeat file (`/tmp/revamp-workers-heartbeat`) that the process refreshes every 15 s while MongoDB and Redis are connected. Since REV-266 the three builds start from one shared base image, `revamp-node-base` (`docker/base/Dockerfile`): the whole npm workspace installed with `npm ci` (with a BuildKit cache mount, `RUN --mount=type=cache,target=/root/.npm`) and the shared packages (`@revamp/shared-types`, `@revamp/validation`, `@revamp/db`) compiled. It exists in two flavors, one per C library, because `sharp` and `msgpackr-extract` install native builds per libc: `alpine` (`node:22-alpine`, for the API and the dashboard's Node builder) and `bookworm` (`node:22-bookworm-slim`, for the workers, whose Chromium needs glibc). That is two dependency installs per cold build instead of three, and none while the base is unchanged. An app Dockerfile starts `FROM base`, copies only its own source and compiles it; the API and the workers prune to their own production dependencies in a `prod-deps` stage that does not read the app source. The dashboard keeps its own runner (unprivileged nginx); only its Node builder uses the base. The base is a build stage: it is never run and never ships in an app image. Compose passes it as the named build context `base` (`service:base-<variant>` in `docker-compose.yml`, `docker-image://$REVAMP_BASE_<VARIANT>` in `docker-compose.prod.yml`, so the server, which only pulls, never sees a base service). `.dockerignore` keeps `node_modules`, build output, `.env*` files, tests and documents out of the build context. `deploy.sh` tags the images `revamp-<app>:<commit>` through `IMAGE_TAG`, and the MinIO and certbot images are pinned, so no service uses `latest`.

**S3 image (REV-244).** MinIO stopped publishing its free images (the pinned `quay.io/minio` digests answer `no such manifest`, Docker Hub `unauthorized`), so a clean machine could not run `npm run setup`. `minio`, `minio-volume` and `minio-init` now use one image anyone can pull without a registry login, `cgr.dev/chainguard/minio` pinned by digest (the same MinIO server and S3 API; it ships `mc`, so the bucket init uses the client of the same build). It runs as uid 65532, while the old image ran as root, so the one-shot `minio-volume` service (root, no network) runs `chown -R 65532:65532 /data` on the `minio_data` volume before the server starts; existing volumes keep their objects. Risk: Chainguard's free tier publishes only the `latest` tag, so an old digest may stop being served one day. Refresh the pin in its one place, `docker/compose/data-services.yml` (REV-268; all three services, a test keeps them on one digest), with `docker pull cgr.dev/chainguard/minio:latest && docker image inspect --format '{{index .RepoDigests 0}}' cgr.dev/chainguard/minio:latest`, run `npm run docker:up` and `npm test`, then commit. If that registry is gone too, the fallback is building MinIO from its AGPL source at a release tag (`docker build`) and pointing the three services at that image, or another S3-compatible server.

**The whole system in containers (REV-218, REV-304).** `docker compose up -d --build --wait` in the repository root starts MongoDB, Redis, MinIO, the API, the workers and the dashboard from `docker-compose.yml`, with only Docker on the host. No `.env` and no Node are needed: the one-shot `secrets-init` service generates every secret on the first start, and `.env` is read only if it exists (LLM keys and other settings). `npm run stack:up` is the helper for a machine with Node: it makes sure `.env` holds the MongoDB passwords, `JWT_SECRET` and the MinIO credentials of the stack (`STACK_S3_ACCESS_KEY` / `STACK_S3_SECRET_KEY`, separate from the `S3_*` values `npm run dev` uses), writes them to `.stack-secrets/` as the seed of `secrets-init`, builds and waits until every service is healthy. Then open the dashboard at `http://localhost:8080` (API: `http://localhost:4000/api/v1`; change the ports with `STACK_DASHBOARD_PORT` / `STACK_API_PORT`). `docker compose down` (or `npm run stack:down`) stops it and keeps the data in Docker volumes; `docker compose logs -f` follows the logs.

* It is its own compose project, `revamp-stack`, with its own containers and volumes: it never touches the `npm run dev` infrastructure or the shared `revamp-mongo`, so both can run side by side (use other host ports if 4000 or 8080 are taken).
* Two networks: `frontend` (dashboard, API) and `backend` (API, workers, MongoDB, Redis, MinIO). MongoDB, Redis and MinIO publish no host port; the API and dashboard publish theirs on `127.0.0.1` only.
* Start order: `mongo` and `minio` become healthy (`minio-volume` fixes the volume owner before `minio` starts), the one-shot `mongo-init` creates the users and the `rs0` replica set (the same `scripts/mongo/ensure-ready.js` that `npm run docker:up` uses) and `minio-init` creates the buckets, then the API starts, and the workers and dashboard wait for a healthy API. A failure in any init stops the stack with the reason.
* Limits (memory / CPU): API 512 MB / 1, workers 2 GB / 2, dashboard 128 MB / 0.5, MongoDB 1 GB / 1, MinIO 512 MB / 0.5, Redis 256 MB / 0.5; every service restarts `unless-stopped` and logs to stdout with rotation.
* Measured (22 Nov 2026, Docker Desktop on an M-series Mac): `stack:up` with a warm Docker layer cache (the base images pulled, the dependency layers cached) took 123 s including the three builds; starting from empty volumes with the images present took 31 s. Idle, the stack uses about 390 MB of memory (workers 125 MB, MongoDB 125 MB, MinIO 73 MB, API 41 MB).
* Not in the stack: LLM keys and discovery settings come from `.env` like in development. The preview links of generated MVPs use MinIO's address inside the stack (`http://minio:9000`), so open them through the dashboard only after pointing `S3_ENDPOINT` at an address the browser can reach; a public MinIO endpoint is part of the production setup.

## Property-based and contract tests (REV-215)

Both run in `npm test`, with no model call, no email, no Stripe and no shared database.

* **Property tests** (fast-check, `packages/validation/__tests__/*.property.spec.ts`): the lead, lot and partial-refund state tables (the sources of a target are exactly the statuses that move to it, nothing leaves a final status, every status is reachable from the start, no way back after `SENT` except the inbound grant) and the `.strict()` schemas and the add-lead body (valid input round-trips, an extra key is rejected or stripped, values outside the bounds are rejected). Each property draws 100 cases with a random seed; a failure prints the seed and the shrunk counterexample.
* **Contract test** (`apps/api/src/openapi/__tests__/contract.spec.ts`): the real `createApp()` on an in-memory MongoDB replica set seeded with the demo data; a user signs in through `POST /auth/login`, every operation of the registry is called, and each answer is checked with ajv against `buildOpenApiDocument()`: the status is documented, the body fits the schema of that status, and no object carries a property the schema does not name. Redis, the queues, Stripe, the captcha, DNS and the geocoding service are test doubles at their boundary. A new operation needs a call there, or an entry with a reason in `NO_SUCCESS_CASE`.

## Load test (REV-216)

`npm run test:load` measures how the API answers under load and prints the numbers; it is a manual measurement, not a gate, and CI does not run it. It needs only Redis (`npm run docker:up`).

It starts, and at the end stops, its own copy of the system, built like the one of `npm run test:e2e`: an in-memory MongoDB replica set with the demo data and the API on a free port, started with an environment built from scratch (no `.env`, no model, payment, captcha or admin setting). It starts no worker, so Add lead only writes the lead and queues its audit job; nothing crawls a site, calls a model or sends an email, and the generated URLs (`https://loadtest-<run>-<n>.example/`) are never fetched. It never touches `revamp-mongo`, the dev ports or Redis database 0.

Redis is shared, so the API gets a spare database index (default 13, `--redis-db <n>`, never 0). The run refuses to start when that index holds any key and, at the end, runs `FLUSHDB` on that index only (never `FLUSHALL`), so queued jobs and rate-limit counters stay out of the dev workers and do not pile up.

Four scenarios run one after another, all signed in as the demo owner:

| Scenario | Request | Default load |
|---|---|---|
| `leads-list` | `GET /api/v1/leads?page=1&limit=20` | 20 connections, 20 s |
| `lead-detail` | `GET /api/v1/leads/{id}` over the seeded leads | 20 connections, 20 s |
| `login` | `POST /api/v1/auth/login` | 10 connections, 400 requests (below the per-IP login limit; a 429 counts as an error) |
| `add-lead` | `POST /api/v1/leads` with a unique URL each | 2 req/s, 20 s (about 40 leads) |

Flags: `--quick` (3 s per scenario, 50 sign-ins, 6 leads: a smoke run), `--duration <s>`, `--connections <n>`, `--redis-db <n>`, `--out <file>`. The latency of every answer is recorded and p50, p95, p99 and max are computed by `scripts/lib/load-test.ts` (tested in `scripts/__tests__/load-test.spec.ts`). The output is a Markdown table (requests, requests per second, percentiles, errors) with the machine (CPU, memory, OS, Node, 1-minute load average at start and end: other work on the machine is part of the result) and the audit queue's job counts, and the JSON report goes to `reports/load-test/<timestamp>.json` (git-ignored). The leads created and the queued jobs can exceed the `add-lead` request count by one or two: autocannon drops the requests still in flight when its time is up and the API finishes them. The exit code is 1 when a scenario's error rate is above 1 %.

## Browser e2e tests (REV-213)

`npm run test:e2e` runs real-browser specs (Playwright, Chromium) against the built dashboard and the real API, and nothing else of yours. The specs are `e2e/*.e2e.ts` (never `.spec.ts`, so Vitest does not collect them); today two scenarios: an owner signs in and reads the seeded `NEEDS_APPROVAL` lead through the Audit, Prototype and Email steps, and a viewer sees the same lead read-only (the notice, Approve, Send test and Reject disabled, no Add lead and no Find businesses).

**What it starts (`scripts/e2e.ts`), all on free ports and all stopped at the end:**

- an in-memory MongoDB replica set (`mongodb-memory-server`, binary 7.0.14), seeded in the same process with the demo dataset (`buildDemoDataset` / `seedDemoDataset` of `@revamp/db`: the demo owner, operator and viewer, ten leads). There is no MinIO, so the seeded prototype frames stay empty;
- the production build of the dashboard in a temp directory (`VITE_API_URL` points at the API below), served by `vite preview`;
- the API (`tsx apps/api/src/index.ts`) with an environment built from scratch (`buildApiEnv`, `scripts/lib/e2e-stack.ts`): no `--env-file`, no root `.env`, no payment, captcha, model or admin setting, a random JWT secret, high rate limits. No worker runs, so nothing is audited, generated or sent.

**What it needs:** Redis on `127.0.0.1:6379` (`npm run docker:up`; `E2E_REDIS_HOST` and `E2E_REDIS_PORT` override it) and Chromium (`npm run setup`, or `npx playwright install chromium`). It stops with that hint when Redis does not answer. The API keeps only its rate-limit counters in Redis, and the specs call no route that queues a job.

**What it never touches:** the `revamp-mongo` container and the dev database, the dev ports (4000, 5173) and the ports other checks use (4100, 5174), the root `.env`, MinIO, any model or payment provider. The specs only read: they never click Approve, Send test, Regenerate, Reject, Retry or Add lead. Teardown (also on failure and on Ctrl+C) stops only the processes the script started, then the database, then deletes the temp directory.

**Reports:** the HTML report, and for a failed spec its trace and screenshot, land in `reports/playwright/` (git-ignored): `npx playwright show-report reports/playwright/html`, `npx playwright show-trace <trace.zip>`. In CI it runs as the `E2E` job, which `Gates` waits for, with Redis as a service container on the image `docker/compose/data-services.yml` pins; the report is uploaded as `playwright-report` when it fails (one retry in CI, none locally).

**Mobile layout guard (REV-214):** `e2e/mobile-layout.e2e.ts` (helpers in `e2e/layout.ts`) walks every page state of the dashboard (sign-in, register, invite, owner check, the queue and a lead's three steps, All leads as board and table, the lead page, the preview with the Design tools, market, settings, team, the Discovery drawer and the Add lead dialog) at 375x812 as a touch phone (`isMobile`, `hasTouch`, so `pointer: coarse` matches) and at 1440x900. It fails when the page scrolls sideways, when an element is cut off by the box that clips it or by the viewport edge (a box that scrolls sideways on purpose, like the Kanban board, the table or scrollable tabs, is fine), and, on the phone, when a visible enabled control is under 44x44 px (a link inside a sentence is exempt). It only opens and closes dialogs and never submits. `npm run screenshots` runs just this spec and saves a full-page screenshot of every state, `<state>-375.png` and `<state>-1440.png`, into `reports/screenshots/` (or the directory after `--screenshots`, or `E2E_SCREENSHOTS_DIR`).

**Writing a spec:** read the page through roles and visible English text or an existing `data-testid` (no CSS selectors); keep the specs read-only; sign in through the form (`e2e/sign-in.ts`) and fail on uncaught page errors (`trackPageErrors`).

## Demo rehearsal (REV-315)

`npm run demo:rehearse` plays the repeatable acts of the demo scenario in a real browser, in order, on a throw-away copy of the system, and stops at the first failure with a non-zero exit code. It is for the day before a demo; it is not a gate and CI does not run it. A run takes about a minute and a half.

| Act | Plays |
|---|---|
| 1. Sign in and look around | Queue, buckets, shortcuts, filters, table and board, search, theme and language |
| 4. Review a lead | Audit, a refused and an applied color change, restore of a version, data check, saved draft, test email |
| 5. Approve and track | Approval, the simulated email, its tracked link, a 30 s visit, open and click hits, unsubscribe |
| 6. When things do not fit | A retried failed audit, an unmeasured value, a lead with no email, a complex site, the country rule |
| 7. Team, roles and analytics | Invitation, a viewer made operator and removed, studio sender, funnel counts |
| 10. Platform admin | Simulation run twice, a data-subject lookup and export (the erasure is cancelled), API reference and metrics |

Not covered, because they need a model, the map, a payment or the captcha: adding a live site (2), discovery (3), the owner's public check (8), the market (9) and the demand, scans and lots of act 10. It never clicks Describe a change, Regenerate MVP, Generate redesign anyway, a scan, a search or Buy.

**What it starts** (the `--demo` mode of `scripts/e2e.ts`): what [`test:e2e`](#browser-e2e-tests-rev-213) starts, plus the real workers with an environment built from scratch (no model, payment, captcha or map setting, whatever your shell or `.env` holds), an in-memory object storage that serves the seeded prototypes, and one Redis database. The demo owner is the platform admin of this stack. Two things differ from production: a `.test` mail domain gets a supplied MX answer (`scripts/lib/demo-mx.mjs`; delivery is simulated as always), and the act 5 email is sent at once instead of after its random 15 to 45 s delay.

**What it needs:** Redis (`npm run docker:up`), Chromium (`npm run setup`) and built packages (`npm run build:packages`).

**What it never touches:** `revamp-mongo`, MinIO, the dev ports (4000, 5173, 4100, 5174) and Redis database 0. It uses database 15 (`E2E_DEMO_REDIS_DB` picks another from 1 to 15), refuses to start when that one holds any key, and clears only the database it claimed, after the API and workers have stopped (also after a failure or Ctrl+C).

**Reports:** `reports/demo/results/` (git-ignored) gets the trace and screenshot of a failed act (`npx playwright show-trace <trace.zip>`). `npm run demo:rehearse -- --video` also saves a video of each act there. Each run empties the folder first.

## Containers

How the system is packaged (REV-217, REV-218, REV-219, REV-304). Start it with `docker compose up -d --build --wait`, or `npm run stack:up` (see [Local development](#local-development)); production uses `docker-compose.prod.yml` and `deploy/deploy.sh` (see [CI/CD](#cicd)).

### Architecture

```mermaid
flowchart LR
  browser([Browser]) -->|127.0.0.1:8080| dashboard
  browser -->|127.0.0.1:4000| api
  subgraph frontend [network: frontend]
    dashboard["dashboard<br/>nginx, :8080"]
    api["api<br/>Express, :4000"]
  end
  subgraph backend [network: backend]
    secrets_init["secrets-init (one-shot, no network)"] -.->|secrets volume| api
    workers["workers<br/>BullMQ + Chromium"]
    mongo[("mongo<br/>rs0")]
    redis[("redis")]
    minio[("minio<br/>S3")]
    minio_volume["minio-volume (one-shot)"] -.->|volume owner| minio
  end
  api --- mongo
  api --- redis
  api --- minio
  workers --- mongo
  workers --- redis
  workers --- minio
  mongo_init["mongo-init (one-shot)"] -.->|users and rs0| mongo
  minio_init["minio-init (one-shot)"] -.->|buckets| minio
  subgraph monitoring [profile: monitoring, REV-269]
    prometheus["prometheus"]
    grafana["grafana<br/>127.0.0.1:3000"]
    loki[("loki")]
    alloy["alloy"]
    cadvisor["cadvisor"]
    proxy["docker-socket-proxy<br/>GET only"]
  end
  browser -->|127.0.0.1:3000| grafana
  grafana --- prometheus
  grafana --- loki
  prometheus -->|scrapes| api
  prometheus -->|scrapes| workers
  prometheus -->|scrapes| cadvisor
  alloy -->|logs| loki
  alloy -->|containers, logs| proxy
  cadvisor -->|container names| proxy
  proxy -.->|"/var/run/docker.sock (read-only API)"| docker[(Docker)]
```

Volumes: `mongo_data`, `mongo_config` (the replica set keyFile), `redis_data`, `minio_data`, `stack_secrets` (every secret of the stack), and in the `monitoring` profile `prometheus_data`, `loki_data`, `grafana_data`. Production (REV-211, [Production stack](#production-stack-rev-211)) runs the same data services on one server, on an internal network, with nginx and certbot in front of the apps.

**The secrets volume.** `secrets-init` writes `stack_secrets` once: `app/` (JWT secret, MongoDB URI, S3 keys; uid 1000), `mongo/` (the four user passwords; root), `minio/` (the S3 root keys; 65532) and `grafana/` (the admin password; 472), files mode 0400 in directories mode 0500, so each service reads only its own directory. A value comes from the seed directory when it holds one, otherwise it is generated. A complete volume is never rewritten (the log says `kept`): a later change of `.env` or of the seed is ignored, because MongoDB and MinIO already use the old values. `docker compose down -v` deletes the secrets with the data. A stack whose MongoDB volume was set up with the `.env` passwords (before REV-304) and is started with a plain `docker compose up` ends in the exit-2 message of `mongo-init`, because new passwords were generated. Remove that secrets volume (`docker compose down`, then `docker volume rm revamp-stack_stack_secrets`; the data volumes stay) and run `npm run stack:up` once, which seeds the new one from `.env`. Running `npm run stack:up` before the first plain start avoids this. Read the Grafana password with `docker compose exec grafana cat /run/stack-secrets/grafana/admin_password` (it is the password of a fresh `grafana_data` only, see [Logs and metrics in Grafana](#logs-and-metrics-in-grafana-rev-269)).

### Images

| Image | Purpose | Base and why | Size | User, port | Healthcheck |
| --- | --- | --- | --- | --- | --- |
| `revamp-node-base` (`docker/base/Dockerfile`) | Shared build stage: installed workspace and compiled shared packages (REV-266) | `node:22.24.0-alpine` and `node:22.24.0-bookworm-slim` flavors, tagged `<flavor>-<content hash>`; build stage only, never run | 518 MB (alpine), 601 MB (bookworm) | none | none |
| `revamp-api` (`apps/api/Dockerfile`) | REST API, validation, queue producer | `node:22.24.0-alpine` plus `apk upgrade` (REV-291), built `FROM` the base, `npm prune --omit=dev` in a `prod-deps` stage: small, no compiler in the runner | 216 MB | `node`, 4000 | `GET /api/v1/health` through Node; 503 while MongoDB or Redis is down |
| `revamp-workers` (`apps/workers/Dockerfile`) | Audit (Playwright), AI generation, publishing, email | `node:22.24.0-bookworm-slim` plus one headless-shell Chromium of the installed Playwright version: Chromium needs glibc, so not Alpine | 751 MB (arm64) | `node`, none | heartbeat file refreshed every 15 s while MongoDB and Redis are connected |
| `revamp-dashboard` (`apps/dashboard/Dockerfile`) | Static React app | `nginxinc/nginx-unprivileged:1.30.6-alpine` (plus `apk upgrade`), Vite build in a Node stage `FROM` the base | 84.6 MB | `nginx` (101), 8080 | `wget` on `/` |
| `mongo` | Data (replica set `rs0`, access control) | official `mongo:7.0.50` | n/a | | `mongosh` ping |
| `redis` | BullMQ queues and tokens | official `redis:7.2.17-alpine` | n/a | | `redis-cli ping` |
| `revamp-loki` (`docker/loki/Dockerfile`, profile `monitoring`, REV-269) | Log storage and query | `grafana/loki:3.7.11` plus a static `busybox:1.37.0-musl` binary: the Loki image holds only the `loki` binary, no shell and no `wget`, so a healthcheck had nothing to run | 153 MB | `10001`, 3100 | `busybox wget` on `/ready` |
| `grafana/alloy` (profile `monitoring`) | Log shipper: Docker API to Loki (Promtail is end of life, Alloy is its successor) | official `grafana/alloy:v1.23.0` (Ubuntu 24.04, has `bash` for the healthcheck) | 586 MB | `alloy` (473), 12345 inside | `bash` `/dev/tcp` request to `/-/ready` |
| `ghcr.io/google/cadvisor` (profile `monitoring`) | Per-container CPU, memory, network, start time | official `cadvisor:v0.61.1`, the reference exporter for container cgroups | 63.5 MB | root, 8080 | `wget` on `/healthz` |
| `grafana/grafana` (profile `monitoring`) | Dashboards over Prometheus and Loki | official `grafana/grafana:13.3.3` | 1.38 GB | `grafana` (472), 3000 | `wget` on `/api/health` |
| `tecnativa/docker-socket-proxy` (profile `monitoring`) | The only reader of `docker.sock`: a read-only Docker API for Alloy and cAdvisor | official `v0.5.0` (HAProxy on Alpine, 44 MB) | 44.2 MB | root, 2375 inside | `wget` on `/version` |
| `minio`, `minio-volume`, `minio-init` | S3 storage, volume ownership, bucket creation | `cgr.dev/chainguard/minio` pinned by digest (MinIO's own images are no longer published, REV-244) | n/a | | `mc ready` |

Sizes are the bytes `docker image inspect` reports (the figure `docker images` shows), measured by `npm run stack:metrics` on 12 Dec 2026 (see [Metrics](#metrics-rev-265)), except the workers figure, which is from 26 Dec 2026, after REV-305; the base adds nothing to an app image; the figures of 22 Nov were 192 MB, 958 MB and 57.6 MB; the image as built at `ece9e8f` (before REV-217) measured 198 MB, 3.27 GB and 57.6 MB. The dashboard image is larger after, 84.6 MB against 57.6 MB, from security updates and a bigger app, not from a regression of the optimization: `docker history` of the built image shows the `nginxinc/nginx-unprivileged:1.30.6-alpine` base at 60.0 MB, the `apk upgrade` layer (the CVE fixes of REV-267) at 14.5 MB and the built app (`dist`) at 10.1 MB; the old image was `nginx:1.27-alpine` plus its `dist`. The API grew from 198 to 216 MB; its production `node_modules` layer is 50.5 MB now, but the old image was not kept to compare, so the cause (dependency updates since 22 Nov, a newer Node and Alpine base) is not isolated. Every app image is built in two stages (compile with dev dependencies, copy only `dist` and production `node_modules` into the runner), runs as a non-root user, holds no secret (settings arrive as environment variables at run time) and logs to stdout and stderr.

#### Image size budgets (REV-305)

Each app image has a size budget, kept in one place: `IMAGE_SIZE_BUDGETS_MB` in `scripts/lib/docker-size.mjs`. A budget is for the apparent size of the files in the image, in decimal MB (1 MB = 1,000,000 bytes).

| Image | Budget |
| --- | --- |
| `revamp-api` | 300 MB |
| `revamp-workers` | 1000 MB |
| `revamp-dashboard` | 100 MB |

`npm run docker:size` creates a container from each image (never started, removed again), adds up the sizes of the regular files in its `docker export`, prints the method, the storage driver and the table, fails when an image is over its budget or missing, and warns when less than 10 % of a budget is left. `-- --tag <tag>` picks the images (default `local`, built by `npm run docker:build`). In CI the job `Stack test` runs `npm run docker:size -- --tag test` right after `npm run stack:test`, on the images that run built; CI builds amd64 and adds the table to the job summary. **What is measured, and why.** The export is the image's final filesystem: a hard-linked file counts once, a file replaced or deleted by a later layer not at all, and directories and symlinks add nothing. That is the same number on the classic `overlay2` store and on the containerd image store (the CI runner's), so local and CI figures are comparable (amd64 and arm64 builds still differ by their binaries). It is smaller than what `docker image ls` shows. The engine's own figures are not comparable: with the containerd store `docker image inspect` reports the compressed size, and `docker history` counts disk blocks, which grows an image of many small files by a quarter. The export takes a few seconds per image (11 s for the workers on the machine below). To raise a budget on purpose, change `IMAGE_SIZE_BUDGETS_MB`, say why in the PR and update this table.

**The workers image, before and after.** Measured 26 Dec 2026 on arm64 (Apple M1 Pro), both images built from the same source on the same day. In CI (amd64, the architecture production runs; run of 26 Dec 2026) `npm run docker:size` reported api 222.2 MB, workers 927.1 MB and dashboard 64.5 MB, against 209, 773 and 64 MB on arm64: the amd64 headless shell and system libraries are larger. The workers image is within 10 % of its budget there, so the check warns; a new system package or dependency in the workers needs a look at that job summary. REV-309 (below) removed two more packages; in CI (amd64) the workers image then measured 888.2 MB (−38.9 MB, 111.8 MB of headroom, no warning); api and dashboard unchanged.

| Part (layer in `docker history`) | Before | After REV-305 | After REV-309 |
| --- | --- | --- | --- |
| Node base image | 246 MB | 246 MB | 246 MB |
| Playwright, the headless shell and its system packages | 593 MB | 431 MB | 392 MB |
| Production `node_modules` | 137 MB | 108 MB | 108 MB |
| Shared packages and workers `dist` | 3 MB | 3 MB | 3 MB |
| **Total (`docker image ls`)** | **979 MB** | **789 MB** | **751 MB** |
| **Total as `npm run docker:size` measures it** | **963 MB** | **773 MB** | **734 MB** |

The `revamp-workers:test` image built on 17 Dec 2026 was 1.02 GB although it lists the same Debian packages as the rebuild of 26 Dec; the 43 MB sit in the Playwright layer and their cause was not isolated. An image can therefore move by tens of MB without a change here, and the budget is what keeps the total from drifting back over.

**What was removed, and why it is safe.** The headless shell draws with its own ANGLE and SwiftShader (in `/ms-playwright`), not with the system's OpenGL, so Playwright's system dependencies include drivers it never loads:

* Mesa's software OpenGL (`libgl1-mesa-dri`, about 23 MiB), the compiler it uses (`libllvm15`, 107 MiB; `libz3-4`, 21 MiB) and the packages only those need (`libedit2`, `libelf1`, `libsensors5`, `libsensors-config`, `libdrm-amdgpu1`, `libdrm-nouveau2`, `libdrm-radeon1`), purged with `dpkg --purge --force-depends` in the layer that installs them. No binary or native module in the image links them; `libglx-mesa0` stays and names a dependency that is gone, so never run `apt-get` after the purge.
* `libicu72` (about 35 MiB, Unicode data) and `libxml2` (about 2 MiB, XML parser), REV-309, in the same `dpkg --purge` command: `libxml2` was there only for `libllvm15`, `libicu72` only for `libxml2`. Node and the headless shell carry their own ICU.
* Playwright's ffmpeg (4 MB), used only to record video.
* The `sharp` builds for musl and WebAssembly (29 MB), never loaded on glibc.

Checked in the built image against the image without the removals: the desktop and mobile screenshots of a page with Latin, Cyrillic, CJK, Hebrew, Arabic, Thai and emoji text are byte-identical, axe reports the same violations, the largest contentful paint is read, a WebGL canvas draws its triangle, no GPU process error appears, `sharp` loads and encodes, and `npm run docker:scan` passes. REV-309 was checked the same way; `Intl` dates, numbers and word segmentation in `ru`, `de`, `ja` and `ar` are also identical.

**Not done.** The CJK fonts (`fonts-wqy-zenhei` and `fonts-ipafont-gothic`, about 29 MB) and `fonts-unifont` (15 MB) could go too. Sites in those scripts would then be drawn with fallback glyphs or boxes in the audit screenshots, so they stay.

### Containers (full stack and production)

| Container | Role | Published | Volumes | Limits (memory / CPU) | Restart | Key environment | Healthcheck (command; interval / start period) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `api` | REST API | 127.0.0.1:4000 | none | 512 MB / 1 | unless-stopped | `NODE_ENV`, `LOG_FORMAT`, `PORT`, `REDIS_HOST`, `S3_ENDPOINT`, `JWT_SECRET_FILE`, `MONGODB_URI_FILE`, `S3_SECRET_KEY_FILE`, `S3_ACCESS_KEY_FILE` (full stack); the rest from `.env` / `.env.production`, see [Environment variables](#environment-variables) | `GET /api/v1/health` through Node; full 15s / 20s, prod 15s / 40s |
| `workers` | Background jobs, Chromium audits | none | none | 2 GB / 2 | unless-stopped | `NODE_ENV`, `LOG_FORMAT`, `METRICS_PORT`, `REDIS_HOST`, `S3_ENDPOINT`, `JWT_SECRET_FILE`, `MONGODB_URI_FILE`, `S3_SECRET_KEY_FILE`, `S3_ACCESS_KEY_FILE` (full stack), `WORKERS_SHUTDOWN_TIMEOUT_MS` (default 50 s); the rest from `.env` / `.env.production`, see [Environment variables](#environment-variables) | heartbeat file refreshed while MongoDB and Redis are connected (Dockerfile); 30s / 90s |
| `dashboard` | Operator UI | 127.0.0.1:8080 | none | 128 MB / 0.5 | unless-stopped | none at run time (`VITE_API_URL` is a build argument) | `wget` on `/` (Dockerfile); 15s, no start period |
| `secrets-init` | Writes every secret of the stack into `stack_secrets`, from the seed directory or generated (REV-304) | none | `stack_secrets`; `./scripts` and the seed directory, read-only | 64 MB / 0.25 | no | `STACK_SECRETS_SEED` (the seed directory; default `docker/compose/no-seed`, empty) | none, one-shot: dependants wait for exit 0 (`service_completed_successfully`) |
| `mongo` | Database | none | `mongo_data`, `mongo_config` | 1 GB / 1 | unless-stopped | none (access control and replica set `rs0` come from the command line, the keyFile lives in `mongo_config`; the users are created by `mongo-init`) | `mongosh` ping; full 10s / 20s, prod 10s / 30s |
| `mongo-init` | Creates the users, initiates replica set `rs0` | none | none | none | no | `MONGO_ROOT_PASSWORD`, `MONGO_APP_PASSWORD`, `MONGO_READ_PASSWORD`, `MONGO_ADMIN_PASSWORD` (exported from secret files) | none, one-shot: dependants wait for exit 0 (`service_completed_successfully`) |
| `redis` | Queues | none | `redis_data` | 256 MB / 0.5 | unless-stopped | none (prod: `requirepass` from `redis_password`, `REDISCLI_AUTH` in the healthcheck) | `redis-cli ping`; full 5s / 2s, prod 10s / 5s |
| `minio-volume` | Hands the data volume to the MinIO user | none | `minio_data` | 64 MB / 0.25 | no | none | none, one-shot: dependants wait for exit 0 (`service_completed_successfully`) |
| `minio` | Object storage | none | `minio_data` | 512 MB / 0.5 | unless-stopped | `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD` (exported from secret files; prod also `MINIO_BROWSER=off`) | `mc ready local`; full 5s / 5s, prod 10s / 10s |
| `minio-init` | Creates the buckets and their read policy | none | none | none | no | none in the environment (the keys are read from secret files) | none, one-shot: dependants wait for exit 0 (`service_completed_successfully`) |
| `prometheus` (profile `monitoring`) | Scrapes `/metrics` of the API, the workers and cAdvisor | 127.0.0.1:9090 | `prometheus_data` | 256 MB / 0.5 | unless-stopped | `COMPOSE_PROJECT_NAME` (substituted into the scrape config) | `wget` on `/-/healthy`; 15s / 15s |
| `docker-socket-proxy` (`monitoring`, REV-269) | Read-only Docker API (`GET` containers, info, version, events, networks; `POST=0`); the only container that mounts `docker.sock` | none | the socket, read-only | 64 MB / 0.1 | unless-stopped | `CONTAINERS`, `INFO`, `VERSION`, `EVENTS`, `NETWORKS` = 1, `POST` = 0 | `wget` on `/version`; 15s / 5s |
| `cadvisor` (`monitoring`) | CPU, memory against the limit, network and start time per container | none | `/`, `/sys`, `/var/lib/docker`, all read-only | 192 MiB / 0.25 | unless-stopped | none (flags on the command line) | `wget` on `/healthz`; 15s / 15s |
| `loki` (`monitoring`) | Logs of this project's containers, 72 h retention | none | `loki_data` | 256 MB / 0.5 | unless-stopped | none (config file) | `busybox wget` on `/ready`; 15s / 30s |
| `alloy` (`monitoring`) | Reads the logs through the proxy and pushes them to Loki | none | none (config read-only; storage path is a tmpfs) | 192 MiB / 0.25 | unless-stopped | `COMPOSE_PROJECT_NAME` | `bash` `/dev/tcp` request to `/-/ready`; 15s / 20s |
| `grafana` (`monitoring`) | Dashboards `Containers` and `Logs`; data sources Prometheus and Loki | 127.0.0.1:3000 (`STACK_GRAFANA_PORT`) | `grafana_data` | 512 MB / 0.5 | unless-stopped | `GF_SECURITY_ADMIN_PASSWORD__FILE` and six `GF_*` switches (no anonymous access, no sign-up, no analytics, no news, no plugin download, console log) | `wget` on `/api/health`; 15s / 30s |
| `nginx` (production only) | TLS and reverse proxy | 80, 443 | `certs`, `certbot-challenge` | none | always | `DASHBOARD_HOST`, `FILES_HOST`, `NGINX_ENVSUBST_FILTER` | `nginx -t` and `wget` on `/healthz`; 15s / 20s |
| `certbot` (production only) | Certificate renewal | none | `certs`, `certbot-challenge` | none | always; loops `renew` every 12 h itself | none | heartbeat file younger than 780 minutes; 15m / 120s |

The healthcheck column shows the interval and start period of the full stack and, where production differs, of production; a one-shot has no healthcheck and its dependants wait for it to exit 0. `base-alpine` and `base-bookworm` are build-only (`scale: 0`) and never run. Secrets arrive as files (`*_FILE`), never as values.

Production is described in [Production stack](#production-stack-rev-211); it also rotates `json-file` logs (10 to 20 MB, 3 to 5 files) on every container.

#### Metrics (REV-265)

Measured 12 Dec 2026 on Apple M1 Pro, 16 GB, Darwin 27.2.0; Docker 29.7.2 (8 CPUs and 7.65 GiB given to Docker), Compose 5.4.0. Command: `npm run stack:metrics` at commit `6b6d9f2c22d5` (HEAD of the REV-265 branch); "before" is `ece9e8f`, the commit before REV-217.

| Image | Size before | Size after | Cold build before | Cold build | Warm build |
|---|---|---|---|---|---|
| revamp-api | 198 MB | 216 MB | 62 s | 116 s | 12.4 s |
| revamp-workers | 3.27 GB | 1.02 GB | 241 s | 165 s | 20.7 s |
| revamp-dashboard | 57.6 MB | 84.6 MB | 76 s | 116 s | 25.4 s |

Cold start from empty volumes (images built, `up -d --wait` until every service is healthy): 29.8 s.

| Container | Idle memory | Idle CPU | Memory during the audit (peak) | CPU during the audit (peak) | Limit |
|---|---|---|---|---|---|
| api | 158 MiB | 1.1 % | 189 MiB | 16.6 % | 512 MiB |
| dashboard | 9 MiB | 0.0 % | 10 MiB | 0.9 % | 128 MiB |
| minio | 184 MiB | 0.8 % | 195 MiB | 11.3 % | 512 MiB |
| mongo | 727 MiB | 9.5 % | 886 MiB | 51.7 % | 1024 MiB |
| redis | 40 MiB | 0.6 % | 40 MiB | 2.8 % | 256 MiB |
| workers | 248 MiB | 2.2 % | 957 MiB | 160.1 % | 2048 MiB |
| **Total** | 1365 MiB | 14.2 % | 2278 MiB | 243.4 % | |

Audit: https://www.w3.org/, 67 s from adding the lead until it left AUDITING, final status AUDIT_FAILED.

Cold means an empty builder cache (a fresh buildx builder per image) and includes the base flavor and the pull of the Node image, so the API and dashboard cold builds (116 s, against 62 s and 76 s before) are slower than before REV-217: a cold build now also builds the shared base (the whole workspace's `npm ci` plus the shared packages). The gain is in warm builds (12 to 25 s) and in every build whose base is already built or pulled, as in CI; the workers build got faster (241 to 165 s) because Chromium is installed once; warm means one comment line added to the app's entry file after the cold build. "Size before" is the image built from `ece9e8f` with its own Dockerfile. The volumes of the cold start were the empty tmpfs volumes of `docker-compose.test.yml`. The audit ran without a model key, so Chromium, sharp and the uploads ran in full and the design critique did not; the lead therefore ended `AUDIT_FAILED`, and the memory and CPU figures during the audit are those of the browser part. All figures come from one run on a laptop with other work going on, so expect them to move by 10 to 20 %. `npm run stack:metrics` takes about 17 minutes (the full run above took 1021 s).

#### Runtime restrictions and shutdown (REV-270)

Every container, one-shots included, runs with `security_opt: no-new-privileges:true` and `cap_drop: [ALL]`; none is `privileged`. The data services get this from `docker/compose/data-services.yml`, the others from an `x-hardening` anchor in their compose file. A capability is added back only where removing it broke a start (found by taking each one away on a fresh volume and on a volume an older start had written); the reason sits next to the `cap_add` in the compose file.

| Container | Runs as / why | Added capabilities (what breaks without them) | File system |
| --- | --- | --- | --- |
| `api` | `node` | none | read-only, `/tmp` tmpfs |
| `workers` | `node` | none | read-only, `/tmp` and `/home/node` tmpfs |
| `dashboard` | `nginx` (101) | none | read-only, `/tmp` tmpfs |
| `mongo` | root at start, then `mongodb` (the entrypoint hands the volumes over and `gosu` drops) | `CHOWN` (a root-owned file in the volume crash-loops the entrypoint), `SETUID` and `SETGID` (`gosu`), `DAC_OVERRIDE` (writes the keyFile into the `mongodb`-owned `/data/configdb` on a fresh volume) | read-only, `/tmp` tmpfs |
| `redis` | root at start, then `redis` (`su-exec`); production runs its wrapper as root | dev and full: `CHOWN` (a volume whose mount point is root-owned, as in the tmpfs volumes of `npm run stack:test`: "chown: .: Operation not permitted"), `SETUID`, `SETGID` (`su-exec`), `DAC_READ_SEARCH` (the entrypoint's `find` cannot read `appendonlydir` otherwise); production: `DAC_OVERRIDE` (root creates `appendonlydir` in the `redis`-owned `/data`) | read-only, `/tmp` tmpfs |
| `minio` | `65532` | none | read-only, `/tmp` and `/home/nonroot` tmpfs |
| `minio-volume` (one-shot) | root: hands the volume to `65532` and exits | `CHOWN` (the chown), `DAC_READ_SEARCH` (walk directories another user owns) | writable |
| `secrets-init` (one-shot) | root: hands each directory of the secrets volume to its reader and exits; no network | `CHOWN` (hand the directories over), `DAC_OVERRIDE` (read the host seed directory, mode 700 and owned by the host user, and clear an incomplete volume whose directories other users own), `FOWNER` (to clear an incomplete volume: give the mode `0500` directories that other users own their write bit back) | read-only, writes only to `stack_secrets` |
| `mongo-init`, `minio-init` (one-shots) | root, `mc` as `65532` | none | writable |
| `prometheus` | image user (`nobody`) | none | read-only (data in `prometheus_data`, the rendered config in a `/tmp` tmpfs) |
| `docker-socket-proxy` | root: the image has no other user and the socket belongs to root; root owns it, so `cap_drop: ALL` still works | none (it starts without any) | read-only, `/tmp` and `/run` tmpfs (HAProxy's config and pid file) |
| `cadvisor` | root: it reads `/var/lib/docker`, which only root may open; as `65534` it answers "failed to identify the read-write layer" for every container and reports none of them | none; not `privileged` | read-only |
| `loki` | `10001` | none | read-only, `/tmp` tmpfs, data in `loki_data` |
| `alloy` | `alloy` (473): `/var/lib/alloy` is `alloy`-only (770), so root without `DAC_OVERRIDE` cannot open it | none | read-only, `/tmp` and `/var/lib/alloy/data` tmpfs |
| `grafana` | `grafana` (472) | none | read-only, `/tmp` tmpfs, data in `grafana_data` |
| `nginx` (production) | root master (binds 80 and 443, reads the certificates), workers as `nginx` | `CHOWN` (cache directories), `SETUID` and `SETGID` (workers), `NET_BIND_SERVICE` (kept for engines older than Docker 20.10; newer ones let a container bind ports below 1024, and it was not needed in the check) | read-only, `/var/cache/nginx`, `/var/run`, `/etc/nginx/conf.d` tmpfs |
| `certbot` (production) | root: owns the certificate volume | `DAC_OVERRIDE`, `FOWNER` (kept for rewriting the certificate files in place; a renewal needs a real CA, so it cannot be run in a check) | writable (`/var/log/letsencrypt`) |

Healthchecks: every command, interval and start period is in the table above; `nginx` asks a health server that listens only on `127.0.0.1:8081` (no compose file publishes it), and `certbot`'s heartbeat file is touched after every renewal attempt, successful or not (a failed renewal shows in the logs).

**Stop grace periods (REV-306).** On a stop Docker sends the container its stop signal (SIGTERM, unless the image names another), waits `stop_grace_period` and then sends SIGKILL. The default is 10 s, and no long-running service relies on it: each one sets its own value, in its compose file or, for MongoDB, Redis and MinIO, in `docker/compose/data-services.yml`. One-shots and the build-only base images have none. `deploy/__tests__/deployment.spec.ts` fails on a long-running service without a value, and `deploy/__tests__/container-docs.spec.ts` on a row of this table that differs from the compose files.

| Service | Stop grace period (`stop_grace_period`) | What it does on the stop signal | Measured stop, exit code |
| --- | --- | --- | --- |
| `api` | `15s` | SIGTERM: closes the server, the queues, Redis and MongoDB; its own shutdown gives up after 8 s | 0.3 s, exit 0 |
| `workers` | `60s` | SIGTERM: waits for the active jobs for `WORKERS_SHUTDOWN_TIMEOUT_MS` (50 s); the other 10 s close Chromium, Redis and MongoDB | 0.3 s, exit 0 (idle; a running job is measured below) |
| `dashboard` | `10s` | SIGQUIT (set by the image): nginx finishes the open requests; static files only | 0.3 s, exit 0 |
| `mongo` | `30s` | SIGTERM: `mongod` flushes its journal and shuts down (`mongod shutdown complete` in the log) | 1.2 s, exit 0 |
| `redis` | `15s` | SIGTERM: saves the final snapshot and closes the append-only file | 0.3 s, exit 0 |
| `minio` | `15s` | SIGTERM: stops the server (`Exiting on signal: TERMINATED`) | 0.3 s, exit 0 |
| `prometheus` | `30s` | SIGTERM: closes the TSDB head block and the write-ahead log (`TSDB stopped`) | 0.2 s, exit 0 |
| `loki` | `30s` | SIGTERM: stops the ingester; chunks not yet written stay in the write-ahead log and are replayed at the next start | 0.8 s, exit 0 |
| `alloy` | `15s` | SIGTERM: stops the log tailers and its HTTP server; the read positions are on a tmpfs | 0.2 s, exit 0 |
| `grafana` | `15s` | SIGTERM: stops its modules and closes its SQLite database | 0.6 s, exit 0 |
| `cadvisor` | `10s` | SIGTERM: exits; keeps no state | 0.2 s, exit 0 |
| `docker-socket-proxy` | `10s` | SIGUSR1 (set by the image): HAProxy's soft stop; keeps no state | 0.2 s, exit 0 |
| `nginx` | `15s` | Production only. SIGQUIT (set by the image): finishes the open requests | 0.3 s, exit 0 |
| `certbot` | `10s` | Production only. SIGTERM: `trap exit TERM` ends the 12 h sleep at once; a renewal cut off is retried by the next loop | 0.2 s, exit 143 (128 + SIGTERM, what the trap's `exit` returns) |

The measured stop is the slowest of three runs of `docker compose stop <service>` on an idle stack, one service at a time (it includes the Compose client's own time), on 2026-12-26 with Docker Desktop on a busy machine (load average 12 to 17). Production's `nginx` and `certbot` ran from their production definitions with a self-signed certificate, no published ports and no certificate to renew; production's `dashboard` was not run separately (same image and value as the full stack's).

**Graceful shutdown.** On SIGTERM the workers stop taking jobs and wait for the active ones for at most `WORKERS_SHUTDOWN_TIMEOUT_MS` (default 50000). A job still running then is force-closed and the process exits 0 at once, without closing Chromium or the connections under it: BullMQ's stalled check returns the job to the queue after its lock expires (about a minute, `owner-preview` fails it as `stalled` by design). A deploy therefore never kills a job half-way unless it runs longer than the deadline. Playwright's own SIGTERM handler is switched off (`handleSIGTERM: false`), because it closed the browser under a running job and failed it. Measured on a check project: an audit with a 20 s page load, `docker stop` 5 s in, stopped after 22.4 s with exit code 0 and the job finished by its normal path; with `WORKERS_SHUTDOWN_TIMEOUT_MS=5000` it stopped after 5.2 s, logged the forced queue, exited 0, and after `docker start` the job ran again about 75 s later and ended by its normal path.

#### Image versions and bumping (REV-270)

No third-party image follows a moving tag. Each is pinned to the patch tag whose digest was the digest of the floating tag it replaced on 11 Dec 2026, so pinning changed nothing at run time.

| Image | Was | Pinned tag | Digest | Where |
| --- | --- | --- | --- | --- |
| `mongo` | `7.0` | `7.0.50` | `sha256:2e7d41a1f44c2298ee549ab9be485f1e09fc80864b39d55b2a738d7bd8651208` (tag rebuilt upstream 2026-12-16) | `docker/compose/data-services.yml`, `deploy/backup.sh` |
| `redis` | `7.0-alpine`, then `7.0.15-alpine` | `7.2.17-alpine` | `sha256:2f66de68111e64c3927859f158f8e666066dae2b97d9f82770a6f37a5aa1c335` | `docker/compose/data-services.yml` |
| `nginx` | `1.27-alpine`, then `1.27.5-alpine` | `1.30.9-alpine` | `sha256:f4d899d80aace5e118306956588eb256be0a1bcac97058d98e4788cd1c9082d5` | `docker-compose.prod.yml` |
| `nginxinc/nginx-unprivileged` | `1.27-alpine`, then `1.27.5-alpine` | `1.30.6-alpine` | `sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03` | `apps/dashboard/Dockerfile` |
| `node` (alpine) | `22-alpine` | `22.24.0-alpine` | `sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498` | `BASE_VARIANTS`, `docker/base/Dockerfile`, `docker-compose.yml`, `apps/api/Dockerfile` |
| `node` (bookworm) | `22-bookworm-slim` | `22.24.0-bookworm-slim` | `sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070` | `BASE_VARIANTS`, `docker-compose.yml`, `apps/workers/Dockerfile` |
| `prom/prometheus` | `v3.16.0` | `v3.17.0` | `sha256:a6f2ddb4d32d78318cb4b13444db5bc15121785be19b74599ae1067a9a20761c` | `docker-compose.yml` |
| `certbot/certbot` | `v5.10.0` | `v5.11.0` | `sha256:4f127fb6dd85678252f90895a50ff724508d0623f159c8c846fb4203a012b430` | `docker-compose.prod.yml`, `deploy/init-cert.sh` |
| `grafana/loki` (base of `revamp-loki`) | none (new, REV-269) | `3.7.11` | `sha256:4c86f2ad5003304c8da84d29da2279b04eb999d716f8089c88e4fa4a44b0781e` | `docker/loki/Dockerfile` |
| `busybox` (stage of `revamp-loki`) | none (new, REV-269) | `1.37.0-musl` | `sha256:f6a95d611e0a8780fabdb2aec43e31275b2720dfefa3e41b16835bfc42454478` | `docker/loki/Dockerfile` |
| `grafana/alloy` | `v1.22.1` | `v1.23.0` | `sha256:b209f37fad4426ba7ce4bc9911a5b4db3d369502543558845c7d3699fd48fb74` | `docker-compose.yml` |
| `ghcr.io/google/cadvisor` | none (new, REV-269) | `v0.61.1` | `sha256:4929b70e82079d001d0028b85d6a4dd25ad4666b719455c9542b983489963916` | `docker-compose.yml` |
| `grafana/grafana` | none (new, REV-269) | `13.3.3` | `sha256:0446304a3080a17bd1a795e37471547791d04ca3a72f40279013202e04a61e64` | `docker-compose.yml` |
| `tecnativa/docker-socket-proxy` | none (new, REV-269) | `v0.5.0` | `sha256:1f5038b54f06c3e18422902cf00ba21803d1c97805aae032e5e6673d532d3459` | `docker-compose.yml` |
| `cgr.dev/chainguard/minio` | digest | digest (REV-308, 26 Dec 2026, MinIO RELEASE.2026-12-21T00-09-29Z) | `sha256:c993248207127cc1e7d551822093bfc1c23b11b23fa27dea9b97544de95571b7` | `docker/compose/data-services.yml` |
| `aquasec/trivy` (the image scan, REV-267) | none (new) | `0.77.0` | `sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36` | `scripts/lib/docker-scan.mjs` |

To bump one: look up the new patch tag, compare `docker buildx imagetools inspect <tag>` with the digest you expect, change it in the one place named above (the Node image in `BASE_VARIANTS` in `scripts/lib/docker-images.mjs` and its three mirrors, which a test keeps in step), add the new digest to this table, then run `npm run stack:test` and a production check on a separate project (`deploy/deploy.sh` is never the first place a new image runs). A Node bump changes the base image hash once: CI rebuilds the base. **Redis cannot go back after 7.2:** since REV-267 a Redis 7.2 server writes RDB files in format version 11, which Redis 7.0 refuses to load ("Can't handle RDB format version 11", checked with `redis:7.0.15-alpine` on a file written by `7.2.17-alpine`), so returning to 7.0 after a deploy means starting from an empty `redis_data` volume (queues and tokens are lost). `deploy.sh`'s rollback changes only the app images, so it never does this. `deploy/__tests__/deployment.spec.ts` fails on a third-party image without a patch tag or a digest.

#### Security: image scanning (REV-267)

`npm run docker:scan` scans for known CVEs, with Trivy (`aquasec/trivy:0.77.0`, run as a container, no Docker socket mounted), the three app images and every third-party image the repository runs: each service of the compose files (profiles and `extends` followed) and the base of `docker/loki/Dockerfile`. The Node bases are scanned inside the app images. App images go to Trivy as a `docker save` tarball; third-party images are pulled by Trivy from their registry by the pinned reference. The local run reads `revamp-*:local` (build them with `npm run stack:up` or `npm run docker:build`); `--tag <tag>` scans another tag, `--only <image or repository>` one image, `--cache-dir <dir>` keeps Trivy's vulnerability DB in a host directory instead of the volume `revamp-trivy-cache` (CI does). The DB is about 2 GB: the first run downloads it (from GHCR, then `public.ecr.aws` as the fallback), later runs reuse it (all 15 images took 43 s to 2 minutes with a warm DB).

**The fail rule, exactly:** the severity is HIGH or CRITICAL, **and** a fixed version exists, **and** no valid entry of `security/image-scan-ignore.yml` covers it. Unfixed findings and MEDIUM or lower never fail; unfixed HIGH and CRITICAL ones are listed in the summary. A Trivy error (the DB or an image cannot be downloaded, the output is not a report, a disk is full) is a failed scan, retried three times, and never "0 findings".

**Two modes for third-party images (REV-288).** `--third-party fail` (the default, so a local run stays strict and checks an image bump) fails on a finding or scan error in any image. `--third-party warn` does that only for our own images (`revamp-api`, `revamp-workers`, `revamp-dashboard`): a finding or scan error of a third-party image becomes a `::warning` annotation and a section `Third-party findings (not blocking on this run)` in the job summary, and the exit code stays 0, because only an upstream rebuild can fix it. CI passes `warn` on pull requests, pushes to `main` and manual runs, and `fail` in the weekly scheduled run, so a finding that nobody fixes still turns the Monday run red. When it does: bump the image to a patched tag (and run `npm run docker:scan` locally), or add a reviewed, expiring entry to `security/image-scan-ignore.yml`.

**The ignore file** (`security/image-scan-ignore.yml`) holds reviewed exceptions. Each entry names one exact CVE or GHSA id (no wildcards; `image` and `package` narrow it), a `reason` of at least 20 characters (why it is not exploitable here, or why no fix can be applied yet), the date it was `added` and an `expires` date at most 180 days later. An expired entry suppresses nothing: the finding fails again and the scan names the entry. There is no ignore by severity or for a whole image, and the scan never uses `--ignore-unfixed` in place of the rule. A test rejects an entry that breaks any of this. To resolve a finding, in this order: bump the pinned tag (see above), remove what is not needed (npm from the runner images), upgrade the dependency, and only then add an entry.

**In CI** the last step of the `Stack test` job (`Scan images for known CVEs`) scans the `revamp-*:test` images that `stack:test` just built, with no second build, and writes the findings (failing, ignored, unfixed, expired entries, scan errors) to the job summary. The Trivy DB is cached by date. A schedule (`0 5 * * 1`, Mondays 05:00 UTC) runs the workflow on `main`, so a new CVE in an image nobody touched still shows up; only Gates and Stack test run on it.

**What the first scan found (11 Dec 2026), and what was done.** 15 images, 430 fixable HIGH or CRITICAL findings (35 in the API image, 51 workers, 78 dashboard, 83 Redis, 80 nginx, 39 MongoDB, 18 cAdvisor, 16 docker-socket-proxy, 14 certbot, 10 Grafana, 2 each Alloy, MinIO and Prometheus, none in Loki and busybox). Resolved by a bump: Redis `7.0.15` to `7.2.17` (7.0 is end of life, no newer 7.0 image; 7.2 keeps the BSD licence), nginx `1.27.5` to `1.30.9`, nginx-unprivileged `1.27.5` to `1.30.6`, certbot `v5.10.0` to `v5.11.0`, Prometheus `v3.16.0` to `v3.17.0` and a newer MinIO digest. The API and workers runners lost npm, npx and corepack (all their findings sat in npm's own bundled dependencies, and the runtime only runs `node`); the workers runner applies Debian security updates and the dashboard and API runners Alpine ones at build time (`apt-get upgrade`, `apk upgrade`; the API runner since REV-291, when BusyBox CVE-2026-124747 appeared in `node:22.24.0-alpine` before a new Node image), which means those three images are not bit-for-bit reproducible from the pinned tag alone. What is left has an entry with its reason and a 90-day expiry (first review 12 Dec 2026): the base-package findings of images no newer tag fixes yet (BusyBox, OpenSSL's QUIC code), the Go standard library in MongoDB's `gosu` and tools, the dashboard's nginx findings that need a mail, HTTP/2, HTTP/3, SSL or proxy configuration it does not have, and the monitoring images, which exist only in the `monitoring` profile. When an entry expires, bump the image and delete it, or review it again.

### Production stack (REV-211)

`docker-compose.prod.yml` runs everything on one server (2 vCPU, 3.8 GB RAM, plus the 2 GB swap `deploy/server-setup.sh` adds). The memory limits add up to 3.2 GB.

**CPU limits (REV-310).** Every service has a `cpus` limit and none is above 1.5 of the 2 vCPUs, so no container can take both: `workers` 1.5 (an audit's Chromium peaks around 1.6 CPUs, so half a vCPU always stays for the API, nginx and MongoDB), `mongo` 1.0, `api` 0.75, `minio`, `nginx` and the one-shots 0.5, `redis`, `dashboard` and `certbot` 0.25. Each limit caps one container; their sum is not a reservation. Measured 26 Dec 2026 on a throw-away copy of the full stack (no nginx or certbot), pinned to 2 CPUs on an Apple M1 Pro with a load average of 30 to 45 from other work, one audit of `https://www.w3.org/` without a model key: with the workers at 1.5 the audit ended `AUDIT_FAILED` (expected without a key) after its three attempts in 69.2 s, `/api/v1/health` answered at p50 4.0 ms and p95 10.8 ms (137 requests) and the workers peaked at 150 % CPU; with no workers limit the figures were 68.8 s, 3.6 ms, 11.3 ms and 146 %. So the limit made no measurable difference in this run: the audit hardly reached it, and the figures say nothing about a busier server.

| Container | Role | Networks | Published | Memory | Restart |
| --- | --- | --- | --- | --- | --- |
| `nginx` | TLS and edge for two host names, see below | `revamp-prod-net`, `data` | 80, 443 | 64 MB | always |
| `certbot` | Renews the certificate (webroot) every 12 h | `revamp-prod-net` | none | 64 MB | always |
| `dashboard` | Operator UI | `revamp-prod-net` | none | 64 MB | always |
| `api` | REST API | `revamp-prod-net`, `data` | none | 384 MB | always |
| `workers` | Background jobs, Chromium audits (they need the internet and the data network) | `revamp-prod-net`, `data` | none | 1.5 GB | always |
| `mongo`, `mongo-init` | Database `rs0` with access control (cache capped at 0.25 GB), one-shot user setup | `data` | none | 768 MB | always, one-shot |
| `redis` | Queues, password required | `data` | none | 128 MB | always |
| `minio`, `minio-volume`, `minio-init` | S3 storage, volume ownership, buckets with a download-only policy | `data` | none | 256 MB | always, one-shot |

* **Networks.** `data` is `internal: true`: no route out, nothing published. `revamp-prod-net` is the edge and the way out. Only nginx publishes ports. Mongo connects with `directConnection=true` to `mongo:27017`, exactly like the full stack (the replica set member is `localhost:27017`).
* **Two host names.** `DASHBOARD_HOST` serves the dashboard and the API (`/api/v1`, with 450 s of read timeout for `/api/v1/mvp/` because an edit may wait 420 s, a tighter per-IP limit on `/api/v1/auth/`; `/metrics` is not forwarded). `FILES_HOST` serves the buckets read-only under `/storage/<bucket>/<key>`: GET and HEAD, only `revamp-assets` and `revamp-demos`, only an object (never a bucket listing), no query string, and only the dashboard may frame it. Prototype pages are model-written HTML, so they live on another origin than the dashboard; the dashboard host never serves storage. Any other host name, and any request by IP address, is refused (`444` on port 80, no certificate on 443). `S3_PUBLIC_URL` (`https://<FILES_HOST>/storage`) prefixes the object links stored in the database; the workers read pages back through it, and the API allows its origin to call the tracking routes.
* **Images.** CI builds `ghcr.io/yurykurouski/revamp-<api|workers|dashboard>:<first 12 characters of the commit>` and pushes them; `deploy.sh` pulls them and never builds. It keeps the release running and the one before it (`.release/current`, `.release/previous`), removes older images, and rolls back to the previous release when the new one fails its health probe.
* **Secrets.** Every password and key is a Docker secret file (`deploy/prepare-secrets.sh`): the apps read them through `*_FILE`, MongoDB, Redis and MinIO read theirs in their start-up commands (Redis through a config file, never the command line), so the environment of `api` and `workers` holds none.

### Logs, metrics, secrets and debugging (REV-220)

* **Structured logs.** In production (and with `LOG_FORMAT=json`) the API and the workers write one JSON object per line: `time`, `level`, `service`, `msg`, plus `component` for the `[Tag]` prefix of the existing log calls. `warn` and `error` go to stderr, the rest to stdout, so `docker logs` output feeds any log collector (the containers use the `json-file` driver with rotation). Every API request gets an id (a safe incoming `X-Request-Id` is kept, otherwise a UUID; it is echoed in the response header) and writes one `request` line with `requestId`, `method`, `path` (without the query string, which can hold tokens), the matched `route`, `status` and `durationMs`; the Docker health probe and the metrics scrape are not logged. `LOG_FORMAT=text` gives readable lines for a terminal (the default outside production).
* **Metrics.** `GET /metrics` on the API (port 4000, outside the `/api/v1` prefix, so the production nginx never forwards it) and on the workers (`METRICS_PORT`, default 9101, no host port) serves the Prometheus text format: `revamp_http_requests_total{method,route,status}`, `revamp_http_request_duration_seconds` (histogram), `revamp_queue_jobs{queue,state}` (BullMQ queue depth, read at scrape time), `revamp_jobs_total{queue,status}` and `revamp_job_duration_seconds` (workers), and per service `revamp_process_*` (uptime, resident and heap memory, CPU seconds) and `revamp_eventloop_delay_p99_seconds`. The registry is a small module in `@revamp/db` (`packages/db/src/observability`, shared by the API and the workers; the dashboard never imports it), not `prom-client`, so no image grows. `npm run stack:up -- --monitoring` also starts Prometheus (`deploy/prometheus/prometheus.yml`, `http://localhost:9090`, `STACK_PROMETHEUS_PORT`). There is no Grafana and no central log store in the repository.
* **Docker secrets.** Any variable `NAME_FILE=/run/secrets/x` fills `NAME` from that file when `NAME` is empty (`loadFileSecrets`, used by the API and the workers). The full stack reads them from the `stack_secrets` volume that `secrets-init` writes (see [Architecture](#architecture)): the apps get the JWT secret, the MongoDB URI (it holds the password) and the S3 keys, and MongoDB, MinIO and Grafana read their passwords the same way. `stack:up` writes `.stack-secrets/` from `.env` (git-ignored; directory mode 700) only as the seed of that volume. Production does the same for `JWT_SECRET`, `MONGODB_URI`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `REDIS_URL`, `REDIS_PASSWORD` and, since REV-211, the four `MONGO_*_PASSWORD` values: `deploy/deploy.sh` runs `deploy/prepare-secrets.sh`, which writes them to `.secrets/` and hands compose an env file (`.env.production.runtime`) without those lines, so `docker inspect` shows no value. Run production through `deploy.sh`, not a bare `docker compose up`.
* **Compose files.** `docker-compose.dev.yml` (development infrastructure for `npm run dev`), `docker-compose.yml` (the default file: the whole system, `docker compose up` or `npm run stack:up`), `docker-compose.debug.yml` (override for the full stack), `docker-compose.test.yml` (REV-268: override for the full stack that makes it the throw-away test environment, `npm run stack:test`) and `docker-compose.prod.yml` (production). `docker/compose/data-services.yml` is not run by itself: dev, full and prod each `extend` it for MongoDB, Redis and MinIO. See [Environments: dev, test, prod](#environments-dev-test-prod). The unit tests (`npm test`) need no containers.
* **Debug mode.** `npm run stack:up -- --debug`, or `docker compose -f docker-compose.yml -f docker-compose.debug.yml up -d`, starts the API and the workers with the Node inspector (`127.0.0.1:9229` and `127.0.0.1:9230`, attach from VS Code or `chrome://inspect`), switches logs to text and publishes MongoDB, Redis and MinIO on 127.0.0.1 (ports 27018, 6380, 9100) for a GUI client. Everything binds to the loopback interface. The client's credentials are files of the secrets volume: `docker compose exec api cat /run/stack-secrets/app/mongodb_uri` (replace `mongo:27017` with `127.0.0.1:27018`), and for MinIO `docker compose exec minio cat /run/stack-secrets/minio/root_user` and `docker compose exec minio cat /run/stack-secrets/minio/root_password`.

### Logs and metrics in Grafana (REV-269)

`npm run stack:up -- --monitoring` starts Prometheus, Loki, Alloy, cAdvisor, Grafana and the Docker API proxy (profile `monitoring`; `stack:down` stops them too).

* **Open Grafana:** `http://localhost:3000` (`STACK_GRAFANA_PORT`), user `admin`, password from `docker compose exec grafana cat /run/stack-secrets/grafana/admin_password` (generated on the first start, or `STACK_GRAFANA_ADMIN_PASSWORD` of `.env` through `stack:up`; Grafana reads it as a file of the secrets volume; no password is in the repo or in a provisioning file). The file is the admin password of a fresh `grafana_data` volume only: Grafana applies it when it first creates its database. Anonymous access and sign-up are off. Both data sources (Prometheus, Loki) and both dashboards are provisioned from `deploy/grafana`.
* **Dashboard `Containers`:** per service CPU (cores), memory working set with the limit as a dashed line, memory used of the limit, network rx/tx, and restarts in the last hour (`changes(container_start_time_seconds[1h])`: cAdvisor has no restart counter, a new start time is a restart).
* **Dashboard `Logs`:** errors by service over 5 minutes, API requests by status, and the log lines filtered by `service` and `level`.
* **Only this project's containers.** The machine may also run `revamp-mongo`, other stacks and other applications. Alloy collects only containers that carry this compose project's label (`COMPOSE_PROJECT_NAME`, passed from Compose, so `stack:test` and check projects use their own name), and Prometheus keeps only cAdvisor series with that project label (`metric_relabel_configs`, the project name is substituted into the config before Prometheus starts). Through the proxy Alloy and cAdvisor can still list every container of the host; they only read.
* **Docker API access.** Only `docker-socket-proxy` mounts `/var/run/docker.sock` (a read-only mount does not limit the API, which is why the proxy exists). It answers `GET` on containers, info, version, events and networks and `403` on everything else, and every `POST` (create, exec, start, delete) is refused (`POST=0`). It sits alone with Alloy and cAdvisor on the `internal` network `monitoring-docker`. Never mount the socket in another service. cAdvisor additionally mounts `/`, `/sys` and `/var/lib/docker` read-only, runs as root without `privileged` and without any capability.
* **Labels in Loki:** `project`, `service` (the compose service), `container`, and for the JSON lines of the API and workers `level` and `component`. Redis and MinIO write plain text: they have `service` and `container` and no `level`. Retention is 72 hours.

LogQL examples (Explore, data source Loki):

```
{service="api"}
{service="api", level="error"}
{component="audit"}
```

PromQL example (memory against the limit, Prometheus or Explore): `sum by (container_label_com_docker_compose_service) (container_memory_working_set_bytes{container_label_com_docker_compose_project="revamp-stack"}) / sum by (container_label_com_docker_compose_service) (container_spec_memory_limit_bytes{container_label_com_docker_compose_project="revamp-stack"} > 0)`.

On Docker Desktop (macOS, Windows) cAdvisor sees the cgroups of the Linux VM; the container metrics above were measured there. Linux is the reference. **Production does not run this profile** (REV-211): the 4 GB server has no room for it (the five services add about 0.6 GB in use and 1.2 GB of limits on top of the 3.2 GB the production limits already add up to). To try it there anyway, copy the five services and `monitoring-docker` from `docker-compose.yml` into a compose override and raise the swap; it is not part of `deploy/deploy.sh`.

### Environments: dev, test, prod

REV-268. Three environments, each with its own compose file or files, project and start command. The container stack (`docker-compose.yml`, `docker compose up` or `npm run stack:up`) is what a developer runs to try the whole system; the **test** environment is that file plus an override, never a copy.

| | dev | test | prod |
| --- | --- | --- | --- |
| Compose files | `docker-compose.dev.yml` | `docker-compose.yml` + `docker-compose.test.yml` | `docker-compose.prod.yml` |
| Project | folder name; fixed container names `revamp-mongo`, `revamp-redis`, `revamp-minio` | `revamp-test-<random>`, one per run | `revamp-prod` |
| Start | `npm run dev` / `npm run docker:up` | `npm run stack:test` (also the CI job `Stack test`) | `deploy/deploy.sh`, from the `Deploy` job |
| What runs | MongoDB, Redis, MinIO; the apps run from source on the host | the whole system plus the one-shot `smoke` container | the whole system, nginx and certbot |
| Published ports | MongoDB 27017, Redis 6379, MinIO 9000 and 9001, on all interfaces | the API and the dashboard, on free ports of 127.0.0.1 the script picks | nginx 80 and 443 only |
| Volumes | named, kept | tmpfs (the `stack_secrets` volume is an ordinary one, because a tmpfs one is emptied when `secrets-init` exits): every run starts empty, `down -v` removes all | named with fixed names (`revamp-prod-*`), kept and backed up by `deploy/backup.sh` |
| Secrets | `.env` (MinIO keeps its `minioadmin` fallbacks for development) | generated per run into a seed temp directory that is deleted at the end; the root `.env` and `.stack-secrets/` are never read | Docker secret files written from `.env.production` by `deploy/prepare-secrets.sh` |
| LLM keys | from `.env` | none: `env_file` is reset and the smoke run adds no lead, so no model is called | from `.env.production` |
| Images | none built; the data services are pulled | built here as `revamp-*:test` (never replaces the `:local` images of `stack:up`) | pulled from GHCR as `<commit>` tags, never built on the server |
| Limits | none | CPU and memory, as in the full stack | memory and CPU, sized for a 2 vCPU, 4 GB server |
| Restart | `unless-stopped` | `unless-stopped` (removed at the end) | `always` |
| Logging | Docker default | `json-file`, 20 MB x 5 | `json-file` with rotation |

**What `npm run stack:test` checks.** After `up --build --wait` (every service healthy) the `smoke` container, which runs on the workers image with `scripts/stack-smoke.mjs` mounted, goes through eight steps and stops at the first failure with its name: `health` (API answers 200), `register` (a new studio signs up), `isolation` (that studio sees no lead, before and after the demo data is loaded), `seed` (the demo dataset and its pages are loaded, at least one lead inserted), `login` (the demo owner signs in and sees every seeded lead), `demo-page` (a demo page is served from MinIO as `text/html`, so the bucket policy works) and `dashboard` (the page with `<div id="root">` is served). On a failure the last 200 log lines of every container are printed; either way `down -v --remove-orphans` runs and the temp directory is deleted. Two runs at once do not collide: each has its own project name and ports.

**Why the data services are shared through `extends`, and what is not.** The image, the MongoDB start-up command (access control, replica set `rs0`, keyFile), the healthcheck commands of Redis and MinIO, the `minio-volume` chown and the data-volume mounts are the same in every environment, so `docker/compose/data-services.yml` defines them once; a pinned patch release or a new MinIO digest is a one-place change, and a test fails when an environment names one of these images again. Everything that differs stays in the environment's own file: container names, ports, networks, secrets, limits, restart policy, logging, `depends_on`, `network_mode: service:...` and every relative path (a path in the shared file would resolve against `docker/compose/`, not against the file that extends it). `include` would share more, but cannot be overridden per environment, so `extends` it is. `docker compose config` of dev, full, full with debug and prod renders the same before and after the change.

### Resource requirements

* Idle, the whole stack uses about 1.4 GiB of memory (`npm run stack:metrics`, 12 Dec 2026, 30 s after every service was healthy: MongoDB 727 MiB, workers 248 MiB, MinIO 184 MiB, API 158 MiB, Redis 40 MiB, dashboard 9 MiB). The earlier figure of about 390 MB was taken on a warm dev stack with named volumes; the measuring run uses the tmpfs volumes of the test override, whose data counts as container memory, and MongoDB's cache (`--wiredTigerCacheSizeGB`) fills up after the first writes. During one audit (the browser part: Chromium, axe, sharp, uploads) the stack peaked at about 2.2 GiB, of which the workers 957 MiB and up to 160 % CPU. With `--monitoring` (REV-269) add about 0.6 GB: Prometheus 45 MB, Grafana 240 to 320 MB (grows with open dashboards), Loki 85 to 120 MB, Alloy 75 to 90 MB, cAdvisor 17 to 22 MB, the proxy 22 MB (`docker stats` on 10 Dec 2026; Grafana's 322 MB peak was measured under a 384 MiB limit and the limit was then raised to 512 MiB for headroom without a new measurement; limits 512, 256, 192, 192 and 64 MB), and the profile's limits add 1.5 GB to the 4.4 GB below.
* Minimum for the full stack: 2 CPUs and 4 GB of RAM given to Docker (the limits add up to about 4.4 GB when every service peaks at once, which a normal run does not), and roughly 3 GB of disk for the images and empty volumes.
* Time: with the images built, the stack starts from empty (tmpfs) volumes in about 30 s (29.8 s measured on 12 Dec 2026); the first `stack:up` with three builds took about 2 min on a warm layer cache. A cold build of the three app images (empty builder cache) takes about 3 min on Docker Desktop (see the table under [Layer caching and clean-up](#layer-caching-and-clean-up)).

### Layer caching and clean-up

**Order of layers in the base** (`docker/base/Dockerfile`): the manifests first (`package.json`, `package-lock.json`, `tsconfig.base.json` and one `package.json` per workspace, listed one by one because a glob would flatten the directories), then `npm ci` with the npm download cache mounted, then the `packages/` source and the build of the three shared packages. A source change in an app therefore touches no base layer, and a change in a shared package rebuilds only the last two base layers.

**Conditional rebuild.** The base is tagged `<flavor>-<hash>`, where the hash is the first 12 hex characters of a sha256 over the lockfile, the manifests, `tsconfig.base.json`, the sources of `packages/` (without tests and build output, as `.dockerignore` drops them), the base Dockerfile and the digests of the two Node images (`scripts/lib/docker-images.mjs`; without a reachable registry the image name stands in and the script warns). `npm run docker:base` builds a flavor only when that tag does not exist: the first run logs `building`, the second `up to date` for both flavors. A changed lockfile or shared package changes the tag, so the base is rebuilt once; a new Node patch release changes the digest, so the tag changes too. `npm run docker:base` and CI build the base with `--pull`, so its content is the image that digest names; `npm run stack:up` and a plain `docker compose up --build` build it through compose with the Node image already on the machine, so run `npm run docker:base` to refresh it. Every flavor is also tagged `revamp-node-base:<flavor>-local`. In CI the same script runs with `--push`: it asks GHCR for the tag, reuses it when it is there and otherwise builds and pushes it, and prints `REVAMP_BASE_ALPINE` and `REVAMP_BASE_BOOKWORM` for the production compose file.

**What a source-only change rebuilds.** Only the app's compile stage (`COPY apps/<app>` and the build) and its runner copies. The `base-*` steps, the `prod-deps` stages and the workers' Playwright layer are `CACHED` (checked in `--progress=plain` output).

**Commands.**

* `npm run docker:base`: builds or reuses the two base flavors (needed before a manual `docker build` of an app, with `--build-context base=docker-image://revamp-node-base:<flavor>-local`).
* `npm run docker:build`: builds the three images of the full stack from the base, then runs the clean-up.
* `npm run docker:prune`: removes superseded images of this project (`revamp-node-base`, `revamp-api`, `revamp-workers`, `revamp-dashboard`) without `-f`, so an image a container uses is never removed. Per repository and flavor it keeps the newest two images (the current and the previous one) with all their tags, then removes dangling images and build cache older than a week. `-- --repositories a,b` limits it to those repositories and skips the cache prune. `npm run stack:up` tags the stack's base images with the content hash.
* On the server `deploy.sh` removes the images older than the previous release and prunes the rest older than a day. In GHCR the `Image retention` job keeps the last 30 versions of each app image and 12 of `revamp-node-base` (3x the 10 releases and 4 base tags it means to keep, because older tags are three package versions each, which keeps the newest 10 releases and 4 base tags whole (an older tag may lose a child until a later run deletes it); every image is pushed with `--provenance=false`, the base included, so a tag is one version).

`.dockerignore` keeps `node_modules`, build output, `.env*` files and tests out of the context, so an edit to a test never invalidates a layer.

**Measured** (10 Dec 2026, Docker Desktop on macOS, a separate buildx builder per run, `docker compose build api workers dashboard`; "before" is `main` at 114ce8a, "after" the REV-266 branch). Cold: empty builder cache. Warm: one line changed in `apps/api/src/index.ts`.

| Build | Before (`main`) | After (REV-266) |
| --- | --- | --- |
| cold, three app images | 191 s | 187 s (includes both base flavors) |
| warm, source change in the API | 60 s | 19.5 s |
| `revamp-api` / `revamp-workers` / `revamp-dashboard` | 216 MB / 979 MB / 59.8 MB | 216 MB / 979 MB / 59.8 MB |

The API image holds neither `react`, `playwright` nor `vitest`; the workers image holds `playwright` and `sharp` and no `react`.

### Environment variables

Settings reach every container as environment variables: `npm run dev` reads the root `.env`, the full stack reads `.env` and overrides the connection settings for its own network, and production reads `.env.production` (template: `.env.production.example`). Nothing is hardcoded in an image. "Stack" means `docker-compose.yml`, "prod" means `docker-compose.prod.yml`.

| Variable | Used by | Meaning |
| --- | --- | --- |
| `PORT` | api | API listen port (4000) |
| `NODE_ENV` | api, workers | `production` in the stack and in production |
| `CORS_ORIGIN` | api | Allowed dashboard origin(s), comma separated |
| `API_PREFIX` | api | URL prefix of the API (`/api/v1`) |
| `CONTACT_RIGHT_DAYS` / `CONTACT_COOLDOWN_DAYS` | api | REV-224: days a studio holds the exclusive right to contact a business (default 14) and the cooldown after it that blocks every studio (default 30) |
| `LOT_PRICE_FLOOR_CENTS` / `LOT_PRICE_CAP_CENTS` / `LOT_CURRENCY` | api | REV-231: lot price floor and cap in integer minor units (defaults 1500 and 9900) and the ISO 4217 currency (default `EUR`); the cap must be at least the floor, a bad value stops startup |
| `LOT_PRICE_STEP_CENTS` | api | REV-233: lot prices are rounded to a multiple of this many minor units (default 500, 1 to 10000) so the exact price does not reveal the audit; the floor and cap still clamp the result |
| `INBOUND_LOT_PRICE_CENTS` | api | REV-257: the fixed price in integer minor units of an inbound lot, one made from an owner's consent (default 14900, from the price step to 1 000 000; it need not be a multiple of the step). It is never rounded or lowered by the decay below, and a bad value stops startup |
| `LOT_PRICE_DECAY_PERCENT` | api | REV-242: an OPEN lot that stays unsold loses this percent of its price at each release slot after its release, rounded to the step and never below the floor or one price step (default 15, integer 0 to 90, 0 turns it off); the listing shows and a reservation charges the current price, `Lot.priceCents` stays the audit price |
| `LOT_PRICE_WEIGHT_SITE_ERA` / `LOT_PRICE_WEIGHT_ACCESSIBILITY` / `LOT_PRICE_WEIGHT_STANDARDS` / `LOT_PRICE_WEIGHT_LCP` | api | REV-231: relative weights of the four audit signals in the lot price (defaults 35, 25, 20, 20); renormalized over the signals that were measured, 0 leaves one out, not all may be 0 |
| `LOT_LISTING_MIN_GROUP` | api | REV-233: k, the smallest number of open released lots a (niche, city, band) group needs before `GET /lots` shows it (default 3) |
| `LOT_LISTING_RATE_LIMIT` / `LOT_LISTING_RATE_WINDOW_SECONDS` | api | REV-233: requests per studio per fixed window on `GET /lots` (defaults 30 and 60); over it the API answers `429 RATE_LIMITED`, and `503 LISTINGS_UNAVAILABLE` when Redis is not ready |
| `PLATFORM_ADMIN_EMAILS` | api | REV-232: comma-separated emails of platform admins (case and spaces do not matter); only they reach `/admin/*` (platform audits and lots), other users get 403. Empty (default) = nobody is an admin |
| `STRIPE_SECRET_KEY` / `STRIPE_PUBLISHABLE_KEY` / `STRIPE_WEBHOOK_SECRET` | api, workers (secret key) | REV-234: Stripe test-mode keys for buying a lot. Without the secret key `POST /lots/:id/reserve` answers `503 PAYMENTS_NOT_CONFIGURED` (no stand-in payment) and the workers expire a reservation without canceling its PaymentIntent; the publishable key goes to the browser with the reservation; the webhook secret verifies the signature of `POST /payments/webhook` (without it: 503). Never commit them |
| `TURNSTILE_SITE_KEY` | api | REV-259: the browser's Turnstile key, served at run time by `GET /public/captcha` (public configuration, no `VITE_` variable and no rebuild: the images are built in CI). The route answers `503 CAPTCHA_NOT_CONFIGURED` when this or `TURNSTILE_SECRET_KEY` is missing, and then `/check` shows "Checks are not available right now" and no form (the captcha is never skipped). Cloudflare's test site key `1x00000000000000000000AA` always passes (pair it with the test secret `1x0000000000000000000000000000000AA`), `2x00000000000000000000AB` always blocks. Production: register the dashboard's host name for a real widget in Cloudflare and set both keys in `.env.production` |
| `TURNSTILE_SECRET_KEY` | api | REV-254: Cloudflare Turnstile secret that verifies the captcha of the public owner check. Without it `POST /public/checks` answers `503 CAPTCHA_NOT_CONFIGURED` (the captcha is never skipped); Turnstile unreachable is `503 CAPTCHA_UNAVAILABLE`. Cloudflare's test secrets `1x0000000000000000000000000000000AA` (passes) and `2x0000000000000000000000000000000AA` (fails) serve local runs. Never commit a real one |
| `PUBLIC_CHECK_RATE_LIMIT` / `PUBLIC_CHECK_RATE_WINDOW_SECONDS` | api | REV-254: public checks per IP per fixed window, an IPv6 caller counted by its /64 (1 to 1000, default 5; window 60 to 86400, default 3600); over it `429 RATE_LIMITED`, and `503 CHECKS_UNAVAILABLE` when Redis is not ready |
| `PUBLIC_VIEW_RATE_LIMIT` | api | REV-254: reads of a check (`GET /public/checks/:viewToken`) per IP per `PUBLIC_CHECK_RATE_WINDOW_SECONDS` (1 to 10000, default 120) |
| `PUBLIC_CHECK_DOMAIN_RATE_LIMIT` / `PUBLIC_CHECK_DOMAIN_RATE_WINDOW_SECONDS` | api | REV-254: public checks per registrable domain (eTLD+1, public suffix list via `tldts`, private section included, so `a.example.com` and `b.example.com` share one budget) per fixed window, from any IP (1 to 100, default 3; window 60 to 604800, default 86400) |
| `OWNER_REQUEST_REPEAT_DAYS` | api, workers | REV-254: days an owner's check request lives, then its link answers 404 (1 to 90, default 30); REV-256: the workers reuse a ready prototype of the same business within this many days |
| `PUBLIC_APP_URL` / `PLATFORM_EMAIL_FROM` | api (`PUBLIC_APP_URL` also workers, REV-176) | REV-255: the dashboard origin the confirmation link points to (`<PUBLIC_APP_URL>/check/confirm#<token>`, default `http://localhost:5173`); REV-176: the API's confirmation email and the workers' outreach footer also link `<PUBLIC_APP_URL>/privacy` and the platform's sender (default `Revamp <no-reply@revampdemo.com>`); the message is only recorded in the simulated outbox |
| `OWNER_CONFIRM_RATE_LIMIT` / `OWNER_CONFIRM_RATE_WINDOW_SECONDS` | api | REV-255: confirmation emails per check and per address per fixed window (1 to 20, default 3; window 3600 to 604800 s, default 86400) |
| `OWNER_CONFIRMATION_HOURS` | api | REV-255: hours a confirmation link works, once (1 to 72, default 24) |
| `OWNER_PREVIEW_DAILY_LIMIT` | workers | REV-256: owner prototypes the platform designs per UTC day, all owners together (1 to 1000, default 20; `.env.production.example` sets 5). At the limit a request waits until 00:00 UTC |
| `RETENTION_UNCONFIRMED_REQUEST_DAYS` / `RETENTION_CONSENT_YEARS` / `RETENTION_LEAD_INACTIVE_MONTHS` | workers | REV-294: days after its expiry that an owner request nobody consented to is deleted (7 to 365, default 30), years after the end of a consent that its request is deleted (1 to 10, default 3), and months after a lead's last activity that the lead is deleted (6 to 120, default 24). The minimums keep a typo from erasing live data; the TTL periods (events 365 days, platform emails 90 days, privacy requests 3 years) are not settings |
| `TRUST_PROXY_HOPS` | api | REV-254: proxies in front of the API whose `X-Forwarded-For` is trusted, so the per-IP limit sees the client and not nginx (0 to 5, default 0; `docker-compose.prod.yml` sets 1) |
| `LOT_RESERVATION_MINUTES` / `MAX_PURCHASED_RIGHTS_PER_STUDIO` | api | REV-234: minutes an unpaid reservation holds a lot (2 to 60, default 10) and how many purchased rights plus pending reservations one studio may have at once (1 to 1000, default 10); a bad value stops startup |
| `SCAN_DEMAND_THRESHOLD` / `SCAN_REPEAT_DAYS` / `SCAN_MAX_BUSINESSES` / `SCAN_PROVIDER` | api, workers | REV-237: distinct studios that queue a scan of a niche and city (1 to 100, default 3), days before the same area may be scanned again (1 to 90, default 7; an admin scan ignores it), businesses one scan audits at most (1 to 100, default 10; each audit is one Vision call) and the discovery provider (`osm` or `google`, default `osm`); a bad value stops startup |
| `SCAN_STALE_MINUTES` | api | REV-237: minutes after which a QUEUED or RUNNING scan that has not moved is failed (`The scan stopped before it finished`) by the area's next request (10 to 1440, default 60) |
| `SCAN_FAILED_BACKOFF_HOURS` | api | REV-237: hours a demand scan of an area waits after its last scan failed for its own reasons (1 to 168, default 24; a failure to queue the job does not count, an admin scan ignores it) |
| `LOT_RELEASE_HOURS_UTC` / `LOT_RELEASE_MIN_LEAD_MINUTES` | api, workers | REV-237: the fixed UTC hours lots open at, a comma list of distinct hours 0 to 23 (default `9,17`), and the minutes a scan lot's release slot must be ahead (0 to 1440, default 60). The next slots are published by `GET /lots/releases`; a bad value stops startup |
| `REGISTRATION_MODE` | api | REV-211: `open` (default, anyone may create a studio) or `invite` (`POST /auth/register` needs an invitation token, otherwise `403 REGISTRATION_CLOSED`); production uses `invite` |
| `AUTH_LOGIN_RATE_LIMIT` / `AUTH_LOGIN_RATE_WINDOW_SECONDS` | api | REV-211: sign-in requests per IP per fixed window (1 to 1000, default 20; window 10 to 86400, default 300); over it `429 RATE_LIMITED`. Fails open when Redis is down (logged) |
| `AUTH_REGISTER_RATE_LIMIT` / `AUTH_REGISTER_RATE_WINDOW_SECONDS` | api | REV-211: sign-up requests per IP per fixed window (1 to 1000, default 5; window 10 to 86400, default 3600); over it `429 RATE_LIMITED`, and `503 AUTH_UNAVAILABLE` when Redis is not ready |
| `API_RATE_LIMIT` / `API_RATE_WINDOW_SECONDS` | api | REV-195: requests per client IP over the whole API per fixed window (1 to 100000, default 600; window 1 to 3600, default 60); over it `429 RATE_LIMITED` with `Retry-After`. `/health` and `POST /payments/webhook` (Stripe, signed) are exempt. Fails open when Redis is down (one warning a minute) |
| `TRACK_IP_RATE_LIMIT` / `TRACK_RATE_WINDOW_SECONDS` | api | REV-195: requests per IP on `/track/open`, `/track/click` and `POST /track/mvp-event` (1 to 100000, default 300; window 1 to 3600, default 60). Loose on purpose: mail providers' image proxies fetch the open pixel for many recipients from shared IPs. Unsubscribe is not counted per IP. Fails open |
| `TRACK_TOKEN_RATE_LIMIT` / `TRACK_TOKEN_RATE_WINDOW_SECONDS` | api | REV-195: requests per campaign token on every `/track` route, unsubscribe GET and POST included (1 to 10000, default 30; window 10 to 86400, default 600); one recipient or leaked link cannot write unbounded events. Fails open |
| `JWT_SECRET` | api | Signs sign-in tokens, 32+ characters; generated by `npm run setup` / `stack:up` |
| `MONGODB_URI` | api, workers | MongoDB connection string; the stack builds it for the `revamp_app` user |
| `MONGO_ROOT_PASSWORD`, `MONGO_APP_PASSWORD`, `MONGO_READ_PASSWORD`, `MONGO_ADMIN_PASSWORD` | mongo-init | Passwords of the four MongoDB users; generated for the stack, set by hand in `.env.production` (the apps connect as `revamp_app`; the `MONGODB_URI` must carry the same password) |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD` | api, workers | Redis address and password |
| `REDIS_URL`, `REDIS_TLS` | api, workers | Redis URI (production: `redis://:<REDIS_PASSWORD>@redis:6379`; a `rediss://` URI of a managed Redis also works) and the TLS switch |
| `LOG_FORMAT` | api, workers | `json` or `text`; empty means JSON when `NODE_ENV=production`, text otherwise |
| `METRICS_PORT` | workers | Port of the workers' `GET /metrics` (9101); `0` switches it off |
| `WORKERS_SHUTDOWN_TIMEOUT_MS` | workers | How long a stop (SIGTERM) waits for active jobs before force-closing the workers (50000, range 5000-600000); the unfinished jobs go back to the queue (REV-270). Keep it 10 s below the container's `stop_grace_period` (60s) |
| `STACK_PROMETHEUS_PORT` | stack | Host port of Prometheus in the `monitoring` profile (9090) |
| `STACK_GRAFANA_PORT` | stack | Host port of Grafana in the `monitoring` profile (3000) |
| `STACK_GRAFANA_ADMIN_PASSWORD` | stack | Grafana admin password; optional, generated by `stack:up` or `secrets-init`, read by Grafana from the secrets volume |
| `JWT_SECRET_FILE`, `MONGODB_URI_FILE`, `S3_ACCESS_KEY_FILE`, `S3_SECRET_KEY_FILE`, `REDIS_URL_FILE`, `REDIS_PASSWORD_FILE` | api, workers | Path of a Docker secret file that fills the variable without the `_FILE` suffix when that is empty (set by the compose files) |
| `SECRETS_DIR` | prod | Directory of the Docker secret files that `deploy.sh` writes (`./.secrets`) |
| `S3_ENDPOINT`, `S3_REGION`, `S3_FORCE_PATH_STYLE` | api, workers | S3 or MinIO endpoint, region, path-style addressing |
| `S3_PUBLIC_URL` | api, workers | REV-211: the address browsers and the workers' page checks reach the buckets at, when it differs from `S3_ENDPOINT` (production: `https://<FILES_HOST>/storage`); it prefixes stored object links (`<S3_PUBLIC_URL>/<bucket>/<key>`) and its origin may call the tracking routes. Unset or blank = `S3_ENDPOINT` |
| `AUDIT_CONCURRENCY` / `AI_CONCURRENCY` / `DEPLOY_CONCURRENCY` | workers | REV-211: jobs one worker runs at once (1 to 20; defaults 2, 5 and 5, the long-standing values); production sets 1 |
| `DASHBOARD_HOST` / `FILES_HOST` | prod (nginx, deploy scripts) | REV-211: the two host names nginx serves (dashboard and API; generated pages and screenshots); they must differ. `deploy.sh` exports them, nginx renders its config from them |
| `CERTBOT_EMAIL` | prod (`deploy/init-cert.sh`) | REV-211: contact address for the first Let's Encrypt certificate; needed until it exists. `CERTBOT_STAGING=1` requests a test certificate |
| `IMAGE_REGISTRY` | prod | REV-211: registry path of the images (`ghcr.io/yurykurouski`) |
| `ENV_FILE` | prod | The env file compose reads for `api` and `workers`; `deploy.sh` sets it to `.env.production.runtime` (without the secret lines) |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY` | api, workers, dev MinIO | S3 credentials; also the dev MinIO root user |
| `S3_BUCKET_ASSETS`, `S3_BUCKET_DEMOS` | api, workers | Bucket names for assets and generated MVPs |
| `PREVIEW_DOMAIN` | api | Domain that serves generated MVPs (CORS) |
| `PUBLIC_API_URL` | api, workers | Public API address used by MVP telemetry and email links |
| `STACK_SECRETS_SEED` | stack | REV-304: the directory `secrets-init` takes secret values from; `npm run stack:up` sets `./.stack-secrets` and `npm run stack:test` a temp directory, default `docker/compose/no-seed` (empty: every secret is generated). Not a `.env` setting |
| `STACK_S3_ACCESS_KEY`, `STACK_S3_SECRET_KEY` | stack | MinIO root credentials of the stack; optional, generated by `stack:up` or `secrets-init` |
| `STACK_API_PORT`, `STACK_DASHBOARD_PORT` | stack | Host ports of the API (4000) and the dashboard (8080) |
| `IMAGE_TAG` | stack, prod | Version tag of the images (`revamp-<app>:<tag>`); in production the first 12 characters of the commit CI pushed (`deploy.sh` reads it from `git`, or the environment), default `local` |
| `REVAMP_BASE_HASH` | stack | REV-266: content hash in the tag of the full stack's base images (`revamp-node-base:<flavor>-<hash>`); set by `npm run stack:up` and `npm run docker:build`, default `local`. Not a `.env` setting |
| `REVAMP_BASE_ALPINE`, `REVAMP_BASE_BOOKWORM` | prod | REV-266: the base image refs `docker-compose.prod.yml` builds the apps from (`docker-image://`); printed by `node scripts/docker-images.mjs base` and set by CI, default `revamp-node-base:<flavor>-local` (run `npm run docker:base` first for a local build). Not `.env` settings |
| `VITE_API_URL` | dashboard build | API address compiled into the dashboard (a build argument; production builds `/api/v1`) |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` | workers | LLM provider keys; at least one (or the Claude CLI) is needed for audits |
| `MVP_LLM_PROVIDER`, `VISION_LLM_PROVIDER` | workers | Provider for text and for vision calls |
| `CLAUDE_CLI_PATH`, `CLAUDE_CLI_MODEL`, `CLAUDE_CLI_TIMEOUT_MS` | workers | Local Claude Code CLI settings (not available inside the images) |
| `MVP_COMPLETENESS_LLM`, `MVP_COMPLETENESS_LLM_TIMEOUT_MS`, `MVP_PAGE_SELF_REVIEW` | workers | MVP completeness judge and visual self-review switches |
| `OPERATOR_NOTIFY_EMAIL` | none | In `.env.example` only; no code reads it today (approval is manual in the dashboard) |
| `GOOGLE_PLACES_API_KEY`, `OVERPASS_URL`, `NOMINATIM_URL`, `NOMINATIM_REVERSE_URL`, `DISCOVERY_USER_AGENT` | workers (reverse geocoding: api) | Business discovery providers |
| `DISCOVERY_MAX_REQUESTS`, `DISCOVERY_ASSESS_TIMEOUT_MS`, `DISCOVERY_ASSESS_CONCURRENCY` | workers | Discovery paging and pre-assessment limits |

### Criterion traceability (Containers)

Directions claimed: all four of the maximum level (advanced optimization, production-ready features, extended configuration, monitoring and debugging), each row with its own status. The pipeline rubric has its own table: [Criterion traceability (CI/CD)](#criterion-traceability-cicd).

| Criterion | Status | Where | How to verify |
|---|---|---|---|
| Dockerfile per service | Done | `apps/api/Dockerfile`, `apps/workers/Dockerfile`, `apps/dashboard/Dockerfile`, `docker/base/Dockerfile`, `docker/loki/Dockerfile`; [Images](#images) | `ls apps/*/Dockerfile docker/*/Dockerfile` |
| Layer order | Done | `docker/base/Dockerfile`, `apps/workers/Dockerfile`; [Layer caching and clean-up](#layer-caching-and-clean-up) | `docker history revamp-api:local` (the dependencies sit below the application layers); `grep -n '^COPY\|^RUN' docker/base/Dockerfile` (manifests, then `npm ci`, then the package sources) |
| .dockerignore | Done | `.dockerignore` | `cat .dockerignore` |
| ENV variables for all settings | Done | `apps/api/src/config/env.ts`, `.env.example`, `.env.production.example`; [Environment variables](#environment-variables) | `docker image inspect -f '{{.Config.Env}}' revamp-api:local` lists only `NODE_ENV`, `PORT` and the Node image's own variables |
| Volumes for persistent data | Done | `docker-compose.yml`, `docker-compose.prod.yml`, `docker/compose/data-services.yml`; [Architecture](#architecture) | `docker compose -f docker-compose.yml config --volumes` |
| EXPOSE ports | Done | `apps/api/Dockerfile` (4000), `apps/dashboard/Dockerfile` (8080), `apps/workers/Dockerfile` (9101, the Prometheus metrics port) | `docker image inspect -f '{{.Config.ExposedPorts}}' revamp-workers:local` |
| Image size limits | Done | `scripts/lib/docker-size.mjs`, `.github/workflows/ci.yml`; [Image size budgets](#image-size-budgets-rev-305), [Images](#images) | `npm run docker:size` (CI: the `Stack test` job) |
| Package manager cache removed | Done | `apps/workers/Dockerfile`, `apps/dashboard/Dockerfile`, `docker/base/Dockerfile` | `docker run --rm --entrypoint sh revamp-workers:local -c 'ls /var/lib/apt/lists \| wc -l'` prints `0` |
| No unnecessary tools | Done | `apps/api/Dockerfile`, `apps/workers/Dockerfile`; [Security: image scanning (REV-267)](#security-image-scanning-rev-267) | `docker run --rm --entrypoint sh revamp-api:local -c 'command -v npm \|\| echo none'` prints `none` |
| Multi-stage build | Done | `apps/api/Dockerfile`, `apps/workers/Dockerfile`, `apps/dashboard/Dockerfile` | `grep -c '^FROM' apps/api/Dockerfile apps/workers/Dockerfile apps/dashboard/Dockerfile` (every count is above 1) |
| No sensitive data in images | Done | `.dockerignore`, `deploy/__tests__/deployment.spec.ts`; [Images](#images) | `docker image inspect -f '{{.Config.Env}}' revamp-api:local` shows no password or key; `npx vitest run deploy/__tests__/deployment.spec.ts` |
| Non-root USER | Done | `apps/api/Dockerfile`, `apps/workers/Dockerfile`, `apps/dashboard/Dockerfile`; [Runtime restrictions and shutdown (REV-270)](#runtime-restrictions-and-shutdown-rev-270) | `docker image inspect -f '{{.Config.User}}' revamp-api:local` prints `node` |
| Versioned images | Done | `docker-compose.prod.yml`, `scripts/lib/docker-images.mjs`; [Image versions and bumping (REV-270)](#image-versions-and-bumping-rev-270) | `npx vitest run deploy/__tests__/deployment.spec.ts` fails on a third-party image without a patch tag or a digest |
| docker-compose.yml for local deployment | Done | `docker-compose.yml`, `docker-compose.dev.yml`; [Environments: dev, test, prod](#environments-dev-test-prod) | `docker compose up -d --build --wait` in the root; `docker compose config --services` |
| All services start with one command | Done | `docker-compose.yml`, `scripts/stack-secrets-init.mjs`, `scripts/stack-up.mjs` | `docker compose up -d --build --wait` on a clean clone, then `docker compose ps` |
| depends_on | Done | `docker-compose.yml`, `docker-compose.prod.yml` | `grep -n 'service_healthy\|service_completed_successfully' docker-compose.yml` |
| Isolated networks | Done | `docker-compose.yml`, `docker-compose.prod.yml`; [Architecture](#architecture) | `docker compose -f docker-compose.yml --profile monitoring config \| grep -B2 'internal: true'` |
| Volumes for the database and uploads | Done | `docker-compose.yml`, `docker/compose/data-services.yml` | `docker compose -f docker-compose.yml config --volumes` lists `mongo_data` and `minio_data` (uploads live in MinIO) |
| Environment through .env | Done | `docker-compose.yml`, `scripts/stack-up.mjs` | `grep -n 'env_file' docker-compose.yml` |
| .env.example | Done | `.env.example`, `.env.production.example` | `git ls-files '.env*'` lists exactly the two example files |
| README with launch instructions | Done | `README.md`; [Containers](#containers), [Quick start](#quick-start) | Open [Quick start](#quick-start); `docker compose up -d --build --wait` is the first command |
| Description of each image | Done | `README.md`; [Images](#images) | Read the [Images](#images) table (one row per image) |
| List of ENV variables | Done | `README.md`, `.env.example`; [Environment variables](#environment-variables) | `npx vitest run deploy/__tests__/container-docs.spec.ts` fails when a key of the examples is absent from the section |
| Container architecture diagram | Done | `README.md`; [Architecture](#architecture) | Open [Architecture](#architecture) on GitHub: the Mermaid diagram renders |
| Resource requirements | Done | `README.md`; [Resource requirements](#resource-requirements) | Read [Resource requirements](#resource-requirements); the figures come from `npm run stack:metrics` |
| Custom base image | Done | `docker/base/Dockerfile`, `scripts/lib/docker-images.mjs` | `docker image ls revamp-node-base` |
| Conditional caching | Done | `scripts/lib/docker-images.mjs`, `scripts/docker-images.mjs`; [Layer caching and clean-up](#layer-caching-and-clean-up) | `npm run docker:base` twice: the second run logs `up to date` for both flavors; `npx vitest run scripts/__tests__/docker-images.spec.ts` |
| Build pipeline with image clean-up | Done | `scripts/lib/docker-images.mjs`, `.github/workflows/ci.yml`, `deploy/deploy.sh` | `npx vitest run scripts/__tests__/docker-images.spec.ts`; the CI job `Image retention` |
| Distroless or Alpine | Partly: the API and the dashboard are Alpine; the workers are Debian slim because Chromium needs glibc | `apps/api/Dockerfile`, `apps/dashboard/Dockerfile`, `apps/workers/Dockerfile`; [Images](#images) | `docker run --rm --entrypoint cat revamp-api:local /etc/alpine-release`; `docker run --rm --entrypoint cat revamp-workers:local /etc/debian_version` |
| Layer caching strategy documented | Done | `README.md`; [Layer caching and clean-up](#layer-caching-and-clean-up) | Read [Layer caching and clean-up](#layer-caching-and-clean-up); the measured warm build is in its last table |
| Healthcheck for each container | Done | `apps/api/Dockerfile`, `apps/workers/Dockerfile`, `apps/dashboard/Dockerfile`, `docker-compose.yml`; [Containers (full stack and production)](#containers-full-stack-and-production) | `docker image inspect -f '{{.Config.Healthcheck.Test}}' revamp-workers:local` (the apps' checks live in their Dockerfiles), `grep -c 'healthcheck:' docker-compose.yml` (the rest); one-shots have none and are waited for until exit 0 |
| Resource limits | Done | `docker-compose.yml`, `docker-compose.prod.yml` | `docker compose -f docker-compose.yml config \| grep -E 'memory:\|cpus:'`; `docker compose -f docker-compose.prod.yml config --no-interpolate \| grep -E 'memory:\|cpus:'` |
| Graceful shutdown | Done | `apps/workers/src/shutdown.ts`, `apps/api/src/index.ts`; [Runtime restrictions and shutdown (REV-270)](#runtime-restrictions-and-shutdown-rev-270) | `grep -n 'stop_grace_period' docker-compose.yml docker-compose.prod.yml docker/compose/data-services.yml`; the measured stops are in the section |
| Restart policies | Done | `docker-compose.yml`, `docker-compose.prod.yml` | `grep -n 'restart:' docker-compose.yml docker-compose.prod.yml` |
| JSON logging | Done | `packages/db/src/observability/logging.ts`, `docker-compose.prod.yml`; [Logs, metrics, secrets and debugging (REV-220)](#logs-metrics-secrets-and-debugging-rev-220) | `grep -n 'LOG_FORMAT' docker-compose.yml`; production logs JSON because the images set `NODE_ENV=production` (`docker image inspect -f '{{.Config.Env}}' revamp-api:local`) |
| Compose files per environment | Done | `docker-compose.dev.yml`, `docker-compose.yml`, `docker-compose.test.yml`, `docker-compose.prod.yml`; [Environments: dev, test, prod](#environments-dev-test-prod) | `ls docker-compose*.yml` |
| Override files | Done | `docker-compose.debug.yml`, `docker-compose.test.yml` | `docker compose -f docker-compose.yml -f docker-compose.debug.yml config \| grep 9229` |
| Secrets management | Done | `deploy/prepare-secrets.sh`, `docker-compose.prod.yml`, `docker-compose.yml`, `scripts/stack-secrets-init.mjs`, `packages/db/src/observability/secrets.ts`; [Logs, metrics, secrets and debugging (REV-220)](#logs-metrics-secrets-and-debugging-rev-220) | `docker compose config \| grep -c 'run/stack-secrets'`; `docker inspect -f '{{.Config.Env}}' <api container>` shows no value of a secret |
| Network policies | Partly: internal networks (`data` in production, `monitoring-docker`) have no route out, but Docker has no per-port rule and the full stack's `backend` network lets its members reach every port of each other | `docker-compose.prod.yml`, `docker-compose.yml`; [Production stack (REV-211)](#production-stack-rev-211) | `docker compose -f docker-compose.yml --profile monitoring config \| grep -B2 'internal: true'` |
| Prometheus metrics | Done | `packages/db/src/observability/metrics.ts`, `deploy/prometheus/prometheus.yml`; [Logs, metrics, secrets and debugging (REV-220)](#logs-metrics-secrets-and-debugging-rev-220) | `curl -s localhost:4000/metrics \| head` on a running stack; `npx vitest run packages/db/__tests__/metrics.spec.ts` |
| Centralized logging | Done | `deploy/loki/loki.yml`, `deploy/alloy/config.alloy`, `docker/loki/Dockerfile`; [Logs and metrics in Grafana (REV-269)](#logs-and-metrics-in-grafana-rev-269) | `npm run stack:up -- --monitoring`, then open `http://localhost:3000` and the `Logs` dashboard |
| Debug mode | Done | `docker-compose.debug.yml`; [Logs, metrics, secrets and debugging (REV-220)](#logs-metrics-secrets-and-debugging-rev-220) | `npm run stack:up -- --debug`, then attach to `127.0.0.1:9229` |
| Container performance metrics | Done | `deploy/grafana`, `docker-compose.yml`, `scripts/stack-metrics.mjs`; [Metrics (REV-265)](#metrics-rev-265) | Open the `Containers` dashboard of Grafana (CPU, memory against the limit, network); `npm run stack:metrics` |
| No secrets in Dockerfile, images or commits | Done | `.dockerignore`, `.env.example`, `deploy/__tests__/deployment.spec.ts` | `git ls-files \| grep -E '^\.env'` lists only the two example files |
| No --privileged | Done | `docker-compose.yml`, `docker-compose.prod.yml`, `deploy/__tests__/deployment.spec.ts`; [Runtime restrictions and shutdown (REV-270)](#runtime-restrictions-and-shutdown-rev-270) | `docker compose -f docker-compose.yml --profile monitoring config \| grep -c 'privileged: true'` prints `0` |
| No default passwords | Partly: the development `docker-compose.dev.yml` falls back to `minioadmin` for MinIO when `S3_ACCESS_KEY` and `S3_SECRET_KEY` are unset; the full stack, test and production generate or require their own | `docker-compose.dev.yml`, `docker-compose.yml`, `deploy/prepare-secrets.sh` | `grep -n 'minioadmin' docker-compose*.yml docker/compose/data-services.yml` lists `docker-compose.dev.yml` only |
| No private images in public registries | Done | `.github/workflows/ci.yml`, `.dockerignore` | The repository and the `revamp-*` packages are public and hold no secret: open the repository's Packages on GitHub (visibility Public) and `.dockerignore` keeps `.env*` out of every build |
| No root without justification | Done | `docker-compose.yml`, `docker-compose.prod.yml`; [Runtime restrictions and shutdown (REV-270)](#runtime-restrictions-and-shutdown-rev-270) | Read the "Runs as / why" column of [Runtime restrictions and shutdown (REV-270)](#runtime-restrictions-and-shutdown-rev-270); `docker image inspect -f '{{.Config.User}}' revamp-dashboard:local` prints `nginx` |
| No latest in production | Done | `docker-compose.prod.yml`, `deploy/deploy.sh`, `deploy/__tests__/deployment.spec.ts` | `grep -n ':latest' docker-compose*.yml docker/compose/data-services.yml apps/*/Dockerfile docker/*/Dockerfile` prints nothing |
| No hardcoded paths, URLs or configuration | Done | `apps/api/src/config/env.ts`, `.env.example`, `.env.production.example`; [Environment variables](#environment-variables) | Every setting is read from the environment; the `localhost` values of `env.ts` are development defaults the production template overrides: `grep -n 'localhost' apps/api/src/config/env.ts` |
| No stateful containers without volumes | Done | `docker-compose.yml`, `docker-compose.prod.yml`, `docker/compose/data-services.yml` | `docker compose -f docker-compose.yml config --volumes` |
| No fat container | Done | `apps/workers/Dockerfile`, `apps/api/Dockerfile`; [Images](#images) | `docker image ls revamp-workers` shows 751 MB with Chromium (arm64), the rest are 220 MB or less; see [Metrics (REV-265)](#metrics-rev-265) |
| No node_modules, venv or .git in the image | Done | `.dockerignore`, `apps/api/Dockerfile` | `docker run --rm --entrypoint sh revamp-api:local -c 'ls -d /app/.git /app/node_modules/vitest 2>&1'` reports both absent (only production `node_modules` are installed) |
| Layer order respected | Done | `docker/base/Dockerfile`; [Layer caching and clean-up](#layer-caching-and-clean-up) | `grep -n '^COPY\|^RUN' docker/base/Dockerfile` lists the manifests, `npm ci`, the package sources and their build, in that order |
| No packages installed at runtime | Done | `apps/api/Dockerfile`, `apps/workers/Dockerfile`, `apps/dashboard/Dockerfile` | `docker image inspect -f '{{.Config.Cmd}}' revamp-workers:local` prints only `node apps/workers/dist/index.js` |
| Package manager cache cleared | Done | `apps/workers/Dockerfile`, `apps/dashboard/Dockerfile`, `docker/base/Dockerfile` | `grep -n 'rm -rf /var/lib/apt/lists\|apk upgrade --no-cache\|type=cache' apps/*/Dockerfile docker/base/Dockerfile` |
| No images with known CVEs | Done | `security/image-scan-ignore.yml`, `scripts/lib/docker-scan.mjs`, `.github/workflows/ci.yml`; [Security: image scanning (REV-267)](#security-image-scanning-rev-267) | `npm run docker:scan` fails on a fixable HIGH or CRITICAL finding (in CI a third-party image's finding only warns, except in the weekly run, REV-288); the reviewed exceptions expire (`security/image-scan-ignore.yml`); `npx vitest run scripts/__tests__/docker-scan.spec.ts` |
| .dockerignore present | Done | `.dockerignore` | `git ls-files .dockerignore` |
| Exit codes and OS signals handled | Done | `apps/workers/src/shutdown.ts`, `apps/api/src/index.ts`; [Runtime restrictions and shutdown (REV-270)](#runtime-restrictions-and-shutdown-rev-270) | `docker stop` a running `workers` container: the exit code is `0` (`docker inspect -f '{{.State.ExitCode}}' <container>`) |
| Logs to stdout/stderr | Done | `packages/db/src/observability/logging.ts`; [Logs, metrics, secrets and debugging (REV-220)](#logs-metrics-secrets-and-debugging-rev-220) | `docker compose -f docker-compose.yml logs api` |
| No unfiltered COPY . . | Done | `apps/api/Dockerfile`, `apps/workers/Dockerfile`, `apps/dashboard/Dockerfile`, `docker/base/Dockerfile` | `grep -rnE '^COPY +(--[^ ]+ +)*\. ' apps docker --include=Dockerfile` prints nothing |
| One process per container | Done | `docker-compose.yml`; [Containers (full stack and production)](#containers-full-stack-and-production) | `docker top <container>` (one service process; the workers' Chromium children belong to that process) |
| Compose file with comments | Done | `docker-compose.yml`, `docker-compose.prod.yml`, `docker/compose/data-services.yml` | `grep -c '^ *#' docker-compose.yml` |
| Build pipeline and service diagram | Done | `README.md`; [Architecture](#architecture), [Pipeline](#pipeline) | Open [Architecture](#architecture) and [Pipeline](#pipeline) on GitHub: the Mermaid diagrams render |
| Image descriptions | Done | `README.md`; [Images](#images) | Read the [Images](#images) table |
| Container descriptions | Done | `README.md`; [Containers (full stack and production)](#containers-full-stack-and-production) | Read the [Containers](#containers-full-stack-and-production) table (role, volumes, limits, restart, healthcheck) |
| Metrics: build time | Done | `scripts/stack-metrics.mjs`; [Metrics (REV-265)](#metrics-rev-265) | `npm run stack:metrics` (about 17 minutes) repeats the cold and warm builds |
| Metrics: sizes before and after | Done | `scripts/stack-metrics.mjs`; [Metrics (REV-265)](#metrics-rev-265) | `docker image ls revamp-api` against the table |
| Metrics: cold start | Done | `scripts/stack-metrics.mjs`; [Metrics (REV-265)](#metrics-rev-265) | `npm run stack:metrics` prints the cold start time |
| Metrics: runtime usage | Done | `scripts/stack-metrics.mjs`, `deploy/grafana`; [Metrics (REV-265)](#metrics-rev-265) | `docker stats --no-stream` on a running stack; `npm run stack:metrics` |

Commands that use `docker-compose.yml` need no `.env`; commands that name `revamp-*:local` use the images `stack:up` builds (`npm run stack:test` builds `revamp-*:test` instead).

## CI/CD

GitHub Actions (`.github/workflows/ci.yml`, REV-177) runs on every pull request, every push to `main`, on manual dispatch and, since REV-267, every Monday at 05:00 UTC on `main` (only Gates and Stack test run on the schedule).

### Why GitHub Actions

The code, the pull requests, the container registry (GHCR) and the protected environment that holds the deploy secrets are all on GitHub, so the pipeline needs no extra service: the checks show on the pull request, the `GITHUB_TOKEN` is scoped per job (only `Images` and `Image retention` may write packages), and it costs nothing for this repository. A self-hosted Jenkins or a GitLab runner would be one more server to run and patch, on a showcase deployment that has a single 4 GB machine.

### Pipeline

```mermaid
flowchart LR
  PR([pull request]) --> Checks
  PR --> Test
  PR --> Build
  PR --> E2E
  PR --> Stack
  Push([push to main]) --> Checks
  Push --> Test
  Push --> Build
  Push --> E2E
  Push --> Stack
  Manual([manual run]) --> Checks
  Manual --> Test
  Manual --> Build
  Manual --> E2E
  Manual --> Stack
  Cron([weekly schedule]) --> Checks
  Cron --> Test
  Cron --> Build
  Cron --> E2E
  Cron --> Stack
  subgraph Checks["Audit, format, lint, typecheck"]
    direction LR
    c1["audit"] --> c2["format"] --> c3["build:packages"] --> c4["typecheck"] --> c5["lint"]
  end
  subgraph Test["Test"]
    direction LR
    t1["build:packages"] --> t2["test:coverage"]
  end
  subgraph Build["Build"]
    direction LR
    b1["build:packages"] --> b2["build"] --> b3["build-output artifact"]
  end
  subgraph E2E["E2E"]
    direction LR
    e1["build:packages"] --> e2["test:e2e"]
  end
  Checks --> Gates["Gates (collects the four results)"]
  Test --> Gates
  Build --> Gates
  E2E --> Gates
  subgraph Stack["Stack test"]
    direction LR
    s1["stack:test"] --> s2["docker:scan"]
  end
  Gates -->|fails| Stop(["stop: nothing is built or deployed"])
  Stack -->|fails| Stop
  Gates -->|passes| Images
  Stack -->|passes| Images
  Images["Images (GHCR), main only"] --> Retention["Image retention"]
  Images --> Deploy
  subgraph Deploy["Deploy (SSH)"]
    direction LR
    d1["deploy.sh: pull"] --> d1b["migrate"] --> d2["up"] --> d3{"health probe"}
    d3 -->|ok| d4["release is current"]
    d3 -->|fails| d5["rollback to previous"]
    d4 --> d6{"public smoke check"}
    d6 --> d7["deploy summary"]
  end
```

### Stages: what is automated and why

- **Audit, format, lint, typecheck** (REV-274; job name `Audit, format, lint, typecheck`): `npm ci`, `npm audit --audit-level=high` (REV-262: any high or critical advisory fails the job), `npm run format:check` (REV-272: Prettier; `.prettierignore` leaves out Markdown, test fixtures, snapshots, the lockfile and build output), `npm run build:packages`, `npm run typecheck`, `npm run lint:ci` (REV-273: ESLint once, JSON report in `reports/eslint.json`, uploaded as the `lint-report` artifact also when the run fails; an error still fails the job) and a `Lint` section (errors, warnings, top rules) on the run page. Why a separate job: the static checks take about two minutes and need neither Chromium nor the MongoDB binary, so they run beside the tests, and a type or lint error shows as this named box on the pull request. The audit and the format check stay here because each takes seconds and a job of its own would cost another `npm ci`.
- **Test** (REV-274; job name `Test`): `npm ci`, Playwright Chromium, `npm run build:packages`, then `npm run test:coverage` (the tests of `npm test` with the REV-179 coverage floor of 70 %, globally and per workspace). The run page shows a `Tests` section (count, failed test names, slowest files) and the per-workspace coverage table; the `test-report` and `coverage-report` (HTML) artifacts are uploaded also when the run fails (REV-273). Why a separate job: the tests are the longest stage, so the wall time of a pull request is about this job's length, and a failing test is visible by name. Only this job restores the MongoDB test binary cache and installs Chromium.
- **Build** (REV-274; job name `Build`): `npm ci`, `npm run build:packages`, `npm run build` (the production build of the API, the workers and the dashboard), then uploads `apps/api/dist`, `apps/workers/dist` and `apps/dashboard/dist` as the `build-output` artifact (the job fails if one is empty). Why a separate job: a build error shows by name, and the built output is kept for inspection; the deploy does not use it (the images are built from source inside Docker).
- **E2E** (REV-213; job name `E2E`): `npm ci`, Playwright Chromium, `npm run build:packages`, then `npm run test:e2e` (see [Browser e2e tests](#browser-e2e-tests-rev-213)): real-browser specs of the sign-in and the lead review against an in-memory MongoDB seeded with the demo data, the production dashboard build and the API, with Redis as a service container on the image `docker/compose/data-services.yml` pins. It restores the same MongoDB binary cache as `Test`. On a failure the HTML report, traces and screenshots are uploaded as the `playwright-report` artifact. Why a separate job and a required one: the unit tests run in happy-dom and never load the built app, so a broken bundle, a wrong API address or a sign-in that only fails in a browser would pass them; the two scenarios read a seeded throw-away database, so they are deterministic, and a retry (one in CI) plus the trace show the cause of a rare flake.
- **Gates** (REV-274; job name `Gates`): collects the results of the four jobs above with `node scripts/gate-results.mjs` and passes only when all four succeeded; its summary lists each job. It is the one required check named `Gates`, so the ruleset did not change when the job was split. It runs with `if: always()` because, without it, a failed job would make `Gates` skipped, and GitHub counts a skipped required check as passing, so a pull request with a failing test could merge. It automates what a developer runs before pushing, because then a pull request cannot merge with a vulnerable dependency, a type error, a lint error, a failing test or coverage below 70 %.
- **Stack test** (REV-268; job name `Stack test`, same triggers as the gate jobs): `npm run stack:test` on the runner's Docker. It builds the images, starts the whole system under a throw-away project, runs the smoke container (health, sign-up, demo data, sign-in, a served demo page, the dashboard) and removes everything. It needs no secret, has no write access and calls no model. It exists because the unit tests never start the containers, so a broken Dockerfile or compose file would otherwise first fail on the server. After it, the step `Scan images for known CVEs` (REV-267) runs `npm run docker:scan -- --tag test` over the images it built, with a date-keyed cache of Trivy's DB, and fails on a fixable HIGH or CRITICAL finding in one of our own images; in a third-party image the finding is only a warning on this run and fails the weekly scheduled run (REV-288, see Security: image scanning). The Images job needs it too, so `main` builds and deploys only a commit whose stack passed.
- **Images** (REV-211; push to `main` or manual dispatch on `main`, only after Gates and Stack test pass): with `Image retention`, one of the two jobs with `packages: write`. It first builds or reuses the shared base images (`node scripts/docker-images.mjs base --push`: a base whose content hash is already in GHCR is pulled, not rebuilt), then builds the production images with Buildx bake and pushes them to GHCR with `provenance: false` (one manifest per tag, so one GHCR package version each) as `ghcr.io/yurykurouski/revamp-<app>:<first 12 characters of the commit>`. Why: the server never builds, it pulls exactly the images the gates passed, and a commit tag tells which code runs. REV-274: `docker compose build` uses the default Docker driver, which cannot write the Actions cache, so the job uses `docker/bake-action` with a `docker-container` builder (`setup-buildx-action` with `use: false`, so the base step keeps the default builder) and the `gha` layer cache, one scope per image so the three do not overwrite each other. Why: a second run reuses the unchanged layers; the Actions cache holds 10 GB per repository and evicts the oldest entries first.
- **Image retention** (REV-266; after Images, `continue-on-error`, not a dependency of Deploy): `actions/delete-package-versions` keeps the last 30 versions of each app package and 12 of `revamp-node-base` (3x the tag count so the newest 10 releases and 4 base tags stay whole while older three-version tags exist; the base is pushed with `--provenance=false` too). Because GHCR storage is not unlimited and nobody should clean it by hand; a failure leaves old versions in place and never blocks a release.
- **Deploy** (after Images, one at a time; GitHub environment `production`): connects to the server over SSH, fast-forwards its checkout to the gated commit and runs `./deploy/deploy.sh --skip-pull --registry-login-stdin` there. `deploy.sh` pulls the images (it never builds), runs the database migrations of the new release (below), starts the stack, probes `/api/v1/health` inside the API container and rolls back to the previous release when the probe fails. REV-276: after it the job checks the site from outside, through nginx and TLS (`Public smoke check`: `node scripts/smoke-check.mjs https://<host>/api/v1/health <commit>`, up to 12 tries 5 s apart, `SMOKE_RETRIES` and `SMOKE_DELAY_MS`; it passes only on HTTP 200, `status: ok` and a `release` equal to the first 12 characters of the commit, which the API reports from `RELEASE`, set from `IMAGE_TAG`), so a deploy whose public URL is down fails the job. The step `Deploy summary` (also after a failure) writes a table with the release, the previous release, the migrations, the outcome and the public check to the run page, built from the `DEPLOY_RESULT key=value` lines of `deploy.sh` (`outcome` is `deployed`, `rolled_back`, `rollback_failed`, `failed_no_previous` or `failed_before_switch`, one per run) and the check's result; the outcome has a plain sentence below it, such as `Rolled back: release <previous> is running again.` It is automated because a manual deploy is how a server drifts from `main` and how a failed release stays up. The job's `GITHUB_TOKEN` (`packages: read`) travels over the SSH connection's standard input so the server can pull a private package; it is never on a command line and `deploy.sh` keeps it only in a throwaway Docker config for the pull. The server's deploy key is bound to `deploy/ssh-gate.sh` and can run that one command only. If the deploy settings are not set, the Deploy job skips the SSH steps with a warning (the images are still pushed).

- **Database migrations in CD** (REV-276): between the pull and `up`, `deploy.sh` runs `docker compose run --rm --no-TTY api node apps/api/dist/scripts/migrate.js --apply --release <tag>` with the **new** image, while the old release still serves. The migrations are an ordered registry in `@revamp/db` (`packages/db/src/migrations.ts`, recorded in the collection `schemamigrations`: id, `appliedAt`, release), so each runs once. The first one, `2026-12-13-create-indexes`, builds every missing index before the switch instead of leaving that to the apps' background `autoIndex`. A failed migration stops the deploy before anything is switched (`migrations=failed`, outcome `failed_before_switch`) and the old release keeps running. `DEPLOY_RESULT migrations=` is `applied:<n>` (the step's last line `[Migrate] applied <n>`, with n above 0), `none` or `failed`. A registry migration must be expand-only (it adds fields, indexes or collections and never removes or renames what the running release reads, because a rollback returns the old code to the migrated data), idempotent, and never needs judgment; removals wait for a later release ([packages/db/AGENTS.md](packages/db/AGENTS.md)). REV-285: the removal came one release later as `2026-12-15-drop-unread-indexes`, which drops the 20 indexes no query reads (never one a model still declares) and ends its note with a comparison of every collection's indexes with the models; the `Migrate` step of the Deploy log reads `indexes match the models` or lists `extra:` and `missing:` indexes. The older `migrate:*`, `backfill:*` and `repair:*` scripts are not in the registry on purpose: each converts a database made before a given ticket, runs as a dry run first or needs a decision (`migrate:tenants` picks an organization, `migrate:unique-lead-children` needs the workers stopped), and production was created on 2026-12-02 with the current schema, after all of them. Not covered: zero-downtime and blue/green deploys (`deploy.sh` recreates the containers in place, with a short gap), and the job does not show the certificate's first-run steps.

### Artifacts

| Artifact | Produced by | Where it is kept | Retention |
|---|---|---|---|
| `coverage-report` (HTML, JSON summary) | `Test` | Actions artifact of the run | 14 days, also uploaded when the run fails |
| `test-report` (`reports/vitest.json`) | `Test` | Actions artifact of the run | 14 days, also uploaded when the run fails (REV-273) |
| `playwright-report` (`reports/playwright/`: HTML report, traces, screenshots) | `E2E` | Actions artifact of the run | 14 days, uploaded only when the run fails (REV-213) |
| `lint-report` (`reports/eslint.json`) | `Audit, format, lint, typecheck` | Actions artifact of the run | 14 days, also uploaded when the run fails (REV-273) |
| `ghcr.io/yurykurouski/revamp-api`, `revamp-workers`, `revamp-dashboard`, tag `<12-char commit sha>` | `Images` | GHCR packages | last 30 versions of each (`Image retention`) |
| `revamp-node-base:<flavor>-<content hash>` | `Images` | GHCR package | last 12 versions |
| Job summaries (lint, tests, coverage, gate results, image scan findings) | `Audit, format, lint, typecheck`, `Test`, `Gates`, `Stack test` | the run page | as long as the run |
| `.release/current` and `.release/previous` (commit tags) | `deploy/deploy.sh` | on the server, next to the checkout | the running and the previous release; older images are removed |
| `build-output` (`apps/api/dist`, `apps/workers/dist`, `apps/dashboard/dist`) | `Build` | Actions artifact of the run (REV-274) | 14 days |

### Environments

| Environment | Where it runs | Started by | Data |
|---|---|---|---|
| dev | the developer's machine; MongoDB, Redis and MinIO in `docker-compose.dev.yml`, the apps from source | `npm run dev` | shared, kept dev data and the demo seed |
| test | the CI runner (`Stack test`) or the same command locally: `docker-compose.yml` + `docker-compose.test.yml`, a throw-away project | `npm run stack:test` | none: tmpfs data volumes and an ordinary `stack_secrets` volume that `down -v` removes, generated credentials, no model key |
| production | the one server, `docker-compose.prod.yml` | the `Deploy` job through `deploy/deploy.sh` | named volumes, backed up daily by `deploy/backup.sh` |

A change moves on like this: a branch and a pull request (the required checks `Gates` and `Stack test` run on it), a merge to `main`, then `Images` builds and pushes the commit's images, then `Deploy` puts them on the server and rolls back by itself when the health probe fails. The full comparison (ports, volumes, secrets, images, limits) is in [Environments: dev, test, prod](#environments-dev-test-prod).

### Secrets and settings

The deploy reads its credentials from the GitHub environment **production** (Settings → Environments → production); nothing secret is in the repository, and `.env.production` stays on the server:

| Name | Kind | Value |
|---|---|---|
| `DEPLOY_HOST` | secret | Server host name or IP |
| `DEPLOY_USER` | variable | SSH user allowed to run Docker (`deploy`, made by `server-setup.sh`); a variable, not a secret (REV-274), because GitHub masks a secret value in the logs and `deployed` printed as `***ed` |
| `DEPLOY_SSH_KEY` | secret | Private key of a deploy-only key pair; `deploy/server-setup.sh` installs the public key bound to `deploy/ssh-gate.sh` |
| `DEPLOY_KNOWN_HOSTS` | secret | The server's host key line(s), from `ssh-keyscan -p <port> <host>` checked against the server |
| `DEPLOY_PATH` | variable | Absolute path of the repository checkout on the server (it must be able to `git fetch origin main`) |
| `DEPLOY_PORT` | variable | SSH port, optional (default `22`) |

**Rules on `main` (REV-275).** The ruleset in `.github/rulesets/main.json` is the source of truth and replaces the classic branch protection. It enforces a pull request, the required checks `Gates` and `Stack test` passing on a branch that is up to date with `main`, merge commits only (a squash or rebase would rewrite the hashes that `.git-blame-ignore-revs` lists), no force pushes, no deletion and no bypass, the owner included. No review is required, because there is one maintainer (decision 2026-12-13); `.github/CODEOWNERS` names the owner. In an emergency the owner edits the ruleset in Settings. To apply or check it:

- create: `gh api -X POST repos/yurykurouski/revamp-dev/rulesets --input .github/rulesets/main.json`
- update: `gh api -X PUT repos/yurykurouski/revamp-dev/rulesets/<id> --input .github/rulesets/main.json`
- check the live state: `gh api repos/yurykurouski/revamp-dev/rules/branches/main`

Notifications are GitHub's own: the check status on pull requests and commits, and GitHub's e-mail for a failed workflow run, which lists the failed jobs (Settings, Notifications, Actions). There is no chat channel and no webhook (decision 2026-12-13).

### Criterion traceability (CI/CD)

Directions claimed: Direction 2 (containerization) and Direction 4 (quality gates); Direction 1 (advanced CD) in part: rollback, automatic database migration, public smoke check and deploy summary (REV-276); no zero-downtime or blue/green deploy.

| Criterion | Status | Where | How to verify |
|---|---|---|---|
| Pipeline diagram | Done | `README.md` (Pipeline) | Open this section on GitHub: the Mermaid diagram renders |
| Tool description | Done | `README.md` (Why GitHub Actions) | Read the section "Why GitHub Actions" |
| What is automated and why | Done | `README.md` (Stages) | Read "Stages: what is automated and why"; `npx vitest run deploy/__tests__/cicd-docs.spec.ts` |
| List of artifacts | Done | `README.md` (Artifacts) | Read the Artifacts table; open a run page and its Artifacts list |
| Environments | Done | `README.md` (Environments) | Read the Environments table and [Environments: dev, test, prod](#environments-dev-test-prod) |
| CI: lint | Done | `.github/workflows/ci.yml`, `eslint.config.js` | `npm run lint`; the `Lint` step of `Audit, format, lint, typecheck` |
| CI: format check | Done | `.github/workflows/ci.yml`, `.prettierrc`, `.prettierignore`, `package.json` | `npm run format:check`; the `Format check` step of `Audit, format, lint, typecheck` |
| CI: build | Done | `.github/workflows/ci.yml`, `package.json` | `npm run build`; the `Build` job |
| CI: unit tests | Done | `vitest.config.ts`, `vitest.browser-specs.ts` | `npm run test:coverage`; the `Test with coverage` step |
| CI: e2e / integration tests | Done | `e2e/playwright.config.ts`, `scripts/e2e.ts`, `scripts/stack-smoke.mjs`, `scripts/stack-test.mjs`, `docker-compose.test.yml` | `npm run test:e2e` (browser specs; needs Redis and Chromium); `npm run stack:test` (needs Docker); the `E2E` and `Stack test` jobs |
| CD: deploy | Done | `deploy/deploy.sh`, `deploy/ssh-gate.sh`, `docker-compose.prod.yml` | The `Deploy` job of a run on `main`; `docker compose -f docker-compose.prod.yml config` |
| Starts on push, pull request and manually | Done | `.github/workflows/ci.yml` | The `on:` block of the workflow: `pull_request`, `push` to `main`, `workflow_dispatch`, `schedule`; `gh workflow run CI` |
| Dependency caching | Done | `.github/workflows/ci.yml` | The `cache: npm` of `setup-node`, the MongoDB binary and Trivy DB `actions/cache` steps; a second run restores them |
| Produces artifacts | Done | `.github/workflows/ci.yml`, `docker-compose.prod.yml` | The Artifacts list of a run page and the GHCR packages of the repository |
| Form of deployment | Done | `deploy/deploy.sh`, `docker-compose.prod.yml` | SSH to the server, `deploy.sh` pulls the commit-tagged images and runs Docker Compose; read the `Deploy` job log |
| Fails on build or test errors | Done | `.github/workflows/ci.yml` | The failed run on `main` linked below: a failing step stops the job and `Images` and `Deploy` do not run |
| Readable stage logs | Done | `.github/workflows/ci.yml`, `deploy/deploy.sh` | Every step has a name; `Deploy` prints a warning when it is not configured; `deploy.sh` logs each step; open any run |
| Reports the number of tests and linter results | Done | `scripts/test-summary.mjs`, `scripts/lint-summary.mjs`, `.github/workflows/ci.yml` | Open the summary of a run: the `Tests` and `Lint` sections |
| Cancels deployment on a failed build | Done | `.github/workflows/ci.yml` | `needs: [gates, stack-test]` on `Images` and `needs: images` on `Deploy`; the failed run linked below |
| Checks that the server started | Done | `deploy/deploy.sh`, `scripts/smoke-check.mjs`, `scripts/deploy-summary.mjs`, `.github/workflows/ci.yml` | The health probe of `/api/v1/health` in the `Deploy` log; it rolls back when it fails. The `Public smoke check` step checks the public URL and the release (a down URL fails the job), and the `Deploy` run page shows release, previous release, migrations, outcome and public check |
| Secrets in secure storage | Done | `.github/workflows/ci.yml`, `deploy/prepare-secrets.sh` | Settings → Environments → production lists the secret names; the server keeps `.env.production` |
| No secrets in code or YAML | Done | `.gitignore`, `.env.production.example`, `deploy/__tests__/ci-workflow.spec.ts` | `git ls-files | grep -E "^\.env"` lists templates only; `npx vitest run deploy/__tests__/ci-workflow.spec.ts` |
| Static security analysis | Partly: dependencies and images are scanned, no source-code analyzer | `security/image-scan-ignore.yml`, `scripts/docker-scan.mjs` | `npm audit --audit-level=high`; `npm run docker:scan` |
| No manual artifact upload | Done | `.github/workflows/ci.yml` | Images are pushed by the `Images` job and pulled by the server; nobody copies files by hand |
| Not one command in one job | Done | `.github/workflows/ci.yml` | Nine jobs with named steps: `Audit, format, lint, typecheck`, `Test`, `Build`, `E2E`, `Gates`, `Stack test`, `Images`, `Image retention`, `Deploy` |
| Not fully manual deployment | Done | `.github/workflows/ci.yml` | A push to `main` deploys with no human step; the successful run linked below |
| Rollback mechanism | Done | `deploy/deploy.sh` | The probe failure path in `deploy.sh` restarts `.release/previous` and prints `DEPLOY_RESULT outcome=rolled_back` (or `rollback_failed`), which the deploy summary shows; by hand `IMAGE_TAG=$(cat .release/previous) ./deploy/deploy.sh --skip-pull` |
| Zero downtime deploy | Not done | `docker-compose.prod.yml` | `deploy.sh` recreates the containers of the new release in place, so there is a short gap; no rolling update |
| Blue/Green or canary | Not done | `docker-compose.prod.yml` | One production stack only |
| Automatic database migration in CD | Done | `deploy/deploy.sh`, `packages/db/src/migrations.ts` | `DEPLOY_RESULT migrations=` in the `Deploy` log and summary; `npm run migrate --workspace=@revamp/api` is the dry run. The older one-time `migrate:*` scripts stay hand-run (see the Stages) |
| Docker multi-stage build | Done | `apps/api/Dockerfile`, `apps/workers/Dockerfile`, `apps/dashboard/Dockerfile`, `docker/base/Dockerfile` | `grep -n "^FROM" apps/api/Dockerfile`: `base`, `prod-deps`, `builder`, `runner` stages |
| Docker Compose with multiple services | Done | `docker-compose.yml`, `docker-compose.prod.yml`, `docker/compose/data-services.yml` | `docker compose -f docker-compose.prod.yml config --services` |
| Kubernetes | Not done | `docker-compose.prod.yml` | The server runs Docker Compose; no manifests |
| Prometheus and Grafana | Partly: the `monitoring` profile of the full stack, not in production | `deploy/prometheus/prometheus.yml`, `deploy/grafana`, `docker-compose.yml` | `npm run stack:up -- --monitoring` |
| Auto-tagging images with versions | Done | `.github/workflows/ci.yml` | The tag is `<first 12 characters of the commit>`; `docker compose -f docker-compose.prod.yml config` shows `IMAGE_TAG` |
| Pipeline notifications | Partly: GitHub's own (REV-275) | `.github/workflows/ci.yml` | Check status on PRs and commits and GitHub's failed-run e-mail naming the failed jobs; no Slack, Teams or Discord (decision 2026-12-13) |
| CI/CD logs in separate storage | Not done | `.github/workflows/ci.yml` | Run logs stay in GitHub Actions; Loki holds container logs, not pipeline logs |
| Test coverage above 70 % | Done | `vitest.config.ts` | `npm run test:coverage` fails below 70 % lines, branches, functions or statements |
| Vulnerability analysis | Done | `scripts/docker-scan.mjs`, `security/image-scan-ignore.yml`, `docker-compose.test.yml` | `npm audit --audit-level=high` in `Audit, format, lint, typecheck`; `npm run docker:scan` in `Stack test` |
| SonarQube or SonarCloud | Not done | `.github/workflows/ci.yml` | No Sonar step in the workflow |
| Successful pipeline required | Done | `.github/rulesets/main.json` | `gh api repos/yurykurouski/revamp-dev/rules/branches/main`: `pull_request` and `required_status_checks` (`Gates`, `Stack test`, strict) |
| Code review required | Not done: decision, one maintainer (REV-275) | `.github/rulesets/main.json`, `.github/CODEOWNERS` | `required_approving_review_count` is `0` |
| Infrastructure as code | Partly: the server is provisioned by a script, no Terraform or Ansible | `deploy/server-setup.sh`, `docker-compose.prod.yml` | Read `deploy/server-setup.sh`; it is safe to run again |

Runs to look at:

- Successful run (push to `main`, the merge of #190; every job green, `Deploy` included): https://github.com/yurykurouski/revamp-dev/actions/runs/48971686558
- Failed run on `main` (push, merge of #188; `Stack test` failed on a Docker Hub 504, so `Images`, `Image retention` and `Deploy` were skipped): https://github.com/yurykurouski/revamp-dev/actions/runs/48866470808
- Failed run on a pull request (#190; the CVE scan stopped it at "Scan images for known CVEs"): https://github.com/yurykurouski/revamp-dev/actions/runs/48968702968

## Production

REV-211: one Ubuntu server runs the whole stack in containers ([Production stack](#production-stack-rev-211)). Nothing secret is in the repository; the owner types the values into `.env.production` on the server.

1. **Prepare the server (once, as root).** Point two host names at its IP (with only an IP address, sslip.io names such as `203-0-113-7.sslip.io` and `files.203-0-113-7.sslip.io` work), then run `DEPLOY_PUBLIC_KEY="ssh-ed25519 AAAA... ci-deploy" deploy/server-setup.sh` from a checkout. It installs Docker, a 2 GB swap file, the `deploy` user (its key can run the deployment and nothing else), the checkout in `/opt/revamp`, ufw (22, 80, 443), SSH with keys only (it refuses to turn passwords off when no key could log in), unattended security upgrades, a rule that drops container traffic to the cloud metadata address `169.254.169.254` (kept by the `revamp-block-metadata` unit), and cron for the daily backup and an nginx reload. Safe to run again.
2. **Write `.env.production`** from `.env.production.example`: the host names, `CERTBOT_EMAIL`, and generated values (`openssl rand -hex 32`) for `JWT_SECRET`, the four `MONGO_*_PASSWORD`, `REDIS_PASSWORD`, `S3_ACCESS_KEY` and `S3_SECRET_KEY`, with the same passwords inside `MONGODB_URI` and `REDIS_URL`. No model key is needed to start: without one the audits and page generation fail with a clear error (never made-up output) and `deploy.sh` and `npm run verify:env` only warn; add `ANTHROPIC_API_KEY` later and run `deploy.sh` again. The public owner check (`/check`, REV-259) stays closed on a deployment until `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` hold the keys of a real Cloudflare Turnstile widget created for the dashboard's host name: until then the page says "Checks are not available right now" and shows no form (the captcha is never skipped, and Cloudflare's test keys do not belong on a server). Set both in `.env.production` and run `deploy.sh` again.
3. **Deploy.** CI does it on every push to `main` once its settings exist (see [CI/CD](#cicd)); by hand, `./deploy/deploy.sh` on the server (add `--registry-login-stdin` and pipe a token in when the packages are private). The first run asks Let's Encrypt for one certificate covering both names (`deploy/init-cert.sh`; port 80 must be free and both names must resolve to the server) and then starts everything.
4. **Make the first studio.** Sign-up is closed (`REGISTRATION_MODE=invite`), so on the server: `printf '%s' "$PASSWORD" | docker exec -i revamp-prod-api node apps/api/dist/scripts/create-owner.js --email you@example.com --organization "Studio name"` (in a checkout with dependencies the same is `npm run create-owner -- --email ... --organization ...`). The password comes from standard input, never an argument, and is never printed or logged; an existing email is refused. The owner then invites the team from **Team**.
5. **Roll back.** A release that fails its health probe is rolled back automatically. To go back by hand, `IMAGE_TAG=$(cat .release/previous) ./deploy/deploy.sh --skip-pull`.
6. **Backups and restore (REV-299).** `deploy/backup.sh` runs daily at 03:15 and keeps seven: `mongo-<time>.archive.gz` (`mongodump` of the database as `revamp_app`) and `storage-<time>.tar.gz` (the MinIO volume) in `/var/backups/revamp`, then overwrites the oldest, so personal data deleted today is gone from the backups after 7 days (the privacy notice and the DPA say so). **No copy leaves the server, on purpose** (decision of REV-299): an off-site target needs an account and key handling nobody has chosen yet, so losing the server loses the backups too; an encrypted copy (for example `restic` to a storage box) is a later ticket. Restore with `deploy/restore.sh --yes <mongo-archive> [<storage-archive>]` (as the deploy user, on the server): it refuses without `--yes` or an archive named like `backup.sh` names it, exports from the **live** database the erasures (`privacyrequests`), suppression entries and opt-outs recorded after the backup's time (a failed export stops it before anything changes; `--without-erasures` skips this only when the live database cannot be read), takes a fresh backup without rotation so the restore can be undone, stops workers and API (and MinIO when files are restored), runs `mongorestore --drop` as `revamp_app` (the password is read inside the container from its secret file into a mode-600 config file, never a command line), restores the MinIO volume when a storage archive is given, starts the API and runs `privacy-reapply --apply` (`apps/api/src/scripts/privacy-reapply.ts`, `npm run privacy:reapply --workspace=@revamp/api -- --apply <file>` outside Docker): every recorded erasure is run again, suppressions are inserted again and opted-out businesses are flagged again, idempotently; then it starts the workers. If the re-apply fails the workers stay stopped and the script prints the command to repeat. Opt-outs are replayed as the flag and the suppression hash only, so refunds or lots of an opt-out after the backup are reconciled with Stripe by hand; a collection that did not exist in the backup is not dropped.
7. **Check.** `npm run verify:env` (with the production values in the environment) checks MongoDB, Redis, S3, the model keys, the sign-in secret and these production settings; `docker compose -f docker-compose.prod.yml ps` and `docker logs revamp-prod-api` show the running state.

**The audit browser cannot reach internal addresses (REV-260).** Every browser context of a lead audit, a platform audit and an owner check is created with its own local proxy (the egress guard, `apps/workers/src/services/egress-guard.ts`). The proxy resolves each host itself, refuses it when no address is found or any address is in a blocked range (loopback, private, link-local including `169.254.169.254`, CGNAT, unique-local, multicast, unspecified, and the IPv4-mapped, NAT64 and 6to4 forms of them; the one list is `isBlockedAddress` in `@revamp/validation`), and connects to the address it just checked, so a redirect, a subresource, a worker or a DNS answer that changes cannot get through. A page that points to an internal address fails the audit at once with `BLOCKED_ADDRESS: the site or a redirect points to an internal network address` (no retries); a subresource that is refused is only left out. Only our own storage origin is let through unchecked, for the published-page vitals and the HTML screenshots, never for a third-party audit, and no setting turns the guard off. The discovery check resolves every hop with the same range list before it fetches. The metadata block and the data network's passwords above stay as defence in depth, and sign-up stays closed.

## Engineering rules

- **Human in the loop:** workers stop at `NEEDS_APPROVAL`. Emails go out only after an operator approves them in the dashboard.
- **Strict grounding:** metrics and contact data come from deterministic code, never from an LLM. The MVP shows only data found on the original site.
- **No mock data at runtime:** the dashboard shows only what the API returns. When the API is unreachable or a request fails, it shows an error or an empty state, and a value the audit did not measure is shown as missing (`—`). Mocks live only in test files.
- **Zod everywhere:** HTTP payloads and LLM responses are validated with `@revamp/validation` before they are processed or stored.
- **Sandboxed previews:** MVPs are static bundles in the `revamp-demos` bucket, embedded with `<iframe sandbox="allow-scripts allow-same-origin">`.
- **Tests:** every change ships with Vitest tests, and `npm test` must pass with 0 failures. Coverage must stay at 70 % or more (`npm run test:coverage`); every source file counts, only tests, type declarations and `packages/db/src/testing` are excluded.

## Contributing

Work is tracked in the [Linear REV team](https://linear.app/revamp-proect/team/REV/overview). Every bug fix and feature follows the same pipeline: ticket → branch → tests and local gates → PR → merge → close ticket. See [AGENTS.md](./AGENTS.md) for the engineering rules (area rules live in `apps/*/AGENTS.md` and `packages/db/AGENTS.md`) and [docs/agents/ticket-pipeline.md](./docs/agents/ticket-pipeline.md) for branch and commit conventions and the full checklist.

Code is formatted with Prettier: `npm run format` fixes it, `npm run format:check` is the CI gate (REV-272). The one-time reformat is listed in `.git-blame-ignore-revs`; GitHub reads it on its own, locally run `git config blame.ignoreRevsFile .git-blame-ignore-revs`. A branch made before the reformat needs `npm run format` after merging `main`.

## Documentation

The architecture, requirements, ADRs, agent prompts and roadmap live in [revamp-docs](https://github.com/yurykurouski/revamp-docs), checked out next to this repo as `../Revamp-docs`:

- `blueprint.md`: architecture, data model, REST API, queues
- `spec.md`: requirements
- `research.md`: ADRs and edge cases
- `AGENTS.md`: in-app AI agent prompts and schemas
- `milestones.md`: roadmap and ticket status
