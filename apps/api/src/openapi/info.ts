import { lines } from './define.js';

/** The version of the API reference; bump it when the document changes (minor for new operations, patch for prose) */
export const OPENAPI_VERSION = '2.15.2';

export const OPENAPI_INFO = {
  title: 'Revamp SaaS API',
  version: OPENAPI_VERSION,
  description: lines(
    'Revamp finds local businesses with dated websites, audits each site in a real browser, has a model design a new',
    "home page from the site's own content, and sends the owner a personal email with the prototype **only after an",
    'operator approves it** (Human-in-the-Loop).',
    '',
    'This specification describes the REST API in `apps/api` (Express 4, TypeScript) of the',
    '[Revamp-dev](https://github.com/yurykurouski/revamp-dev) monorepo. Long work (audits, generation, publishing,',
    'email) runs in BullMQ workers; the API stores the request, queues a job and answers at once (`202`), and the',
    'client polls the resource.',
    '',
    '* **Base URL:** `/api/v1` (`API_PREFIX`). Locally `http://localhost:4000/api/v1`.',
    '* **Authentication:** `Authorization: Bearer <JWT>` from `POST /auth/register` or `POST /auth/login`',
    '  (HS256, 7 days, no refresh token). Routes marked *public* need no token. See `guides/authentication.md`.',
    '* **Owner check:** the nine `/public/*` operations (tag *Owner check*, REV-254 to REV-259) are the public check a',
    '  business owner runs on their own site. They need no account: the captcha, the view token, the confirmation token',
    '  and the withdrawal token are the credentials, and every one is rate limited (see `guides/concepts.md`).',
    '* **Rate limits (REV-195):** every operation except `GET /health` and `POST /payments/webhook` counts against a',
    '  per-client-address limit (600 per 60 s, `API_RATE_LIMIT`); over it the answer is `429 RATE_LIMITED` with',
    '  `Retry-After`. Some routes add stricter limits (see `guides/concepts.md`).',
    "* **Studios (tenants):** every lead, MVP, campaign and event belongs to the caller's studio. A record of another",
    '  studio answers the same `404` as a missing one.',
    '* **Roles:** `owner` (everything, plus members), `operator` (reads and writes), `viewer` (reads only; every',
    '  non-GET request answers `403 FORBIDDEN`).',
    '* **Success envelope:** `{ "success": true, "data": … }`, sometimes with `message`, `pagination` or `total`.',
    '* **Error envelope:** `{ "success": false, "error": { "code", "message", "details?" } }`; branch on `code`.',
    '  The codes are listed in `ApiErrorCode` and explained in `guides/errors.md`.',
    '* **Request validation:** every body and query passes a Zod schema of `@revamp/validation` before any work.',
    '  This document is generated from those schemas and from the route registry in `apps/api/src/openapi`, and the API',
    '  serves it at `GET /openapi.json`; response schemas mirror the interfaces of `@revamp/shared-types`.',
  ),
  contact: { name: 'Revamp', url: 'https://github.com/yurykurouski/revamp-dev' },
  license: {
    name: 'Proprietary (diploma project)',
    url: 'https://github.com/yurykurouski/revamp-dev',
  },
};

export const OPENAPI_TAGS = [
  { name: 'Health', description: 'Liveness and dependency status' },
  { name: 'Auth', description: 'Sign-up, sign-in and the current session (REV-206)' },
  {
    name: 'Organization',
    description: "Members and invitations of the caller's studio; owners only (REV-207)",
  },
  { name: 'Invitations', description: 'Public join flow of an invitation link (REV-207)' },
  { name: 'Leads', description: 'Businesses the studio pursues and their pipeline status' },
  {
    name: 'Audits',
    description:
      "Deterministic audit of the lead's site (Playwright, axe-core, web vitals, design critique)",
  },
  { name: 'MVP', description: 'The model-designed prototype page, its changes and versions' },
  { name: 'Outreach', description: 'Human-in-the-Loop approval gate and test sends' },
  {
    name: 'Analytics',
    description: "The studio's lead funnel, email opens and clicks, and mean audit score",
  },
  { name: 'Discovery', description: 'Finding local businesses on OpenStreetMap or Google Places' },
  {
    name: 'Tracking',
    description: 'Public endpoints called by email clients and by the published prototype pages',
  },
  {
    name: 'Purchases',
    description: 'Buying a lot with Stripe, and the signed webhook that grants the right (REV-234)',
  },
  {
    name: 'Interests',
    description: "A studio's private interests in a niche and a city (REV-236)",
  },
  { name: 'Lots', description: 'Masked listing of open lots for every studio member (REV-233)' },
  {
    name: 'Admin',
    description:
      'Platform administrator only (REV-232). Platform audits of businesses no studio owns yet, and lots',
  },
  {
    name: 'Owner check',
    description:
      "A business owner's public check of their own site, address confirmation, consent and withdrawal; no account (REV-254 to REV-259)",
  },
  {
    name: 'Documentation',
    description: 'This OpenAPI document, served by the API itself (REV-178)',
  },
];

export const BEARER_AUTH = {
  type: 'http',
  scheme: 'bearer',
  bearerFormat: 'JWT',
  description: lines(
    'HS256 token from `POST /auth/register`, `POST /auth/login`, `POST /invitations/{token}/join` or',
    '`POST /invitations/{token}/accept`. Claims: `sub` (user id), `org` (studio id), `role` (ignored: the role is',
    'read from the database on every request). Lifetime 7 days; there is no refresh token and no server-side logout.',
  ),
} as const;
