import { z } from 'zod';
import {
  AdminLotsQuerySchema,
  AdminPlatformEmailsQuerySchema,
  AdminScansQuerySchema,
  CreateLotSchema,
  CreatePlatformAuditSchema,
  CreateScanSchema,
  ErrorResponseWireSchema,
  FailedRefundWireSchema,
  InterestDemandQuerySchema,
  InterestDemandWireSchema,
  LotWireSchema,
  OpenLotSchema,
  PaginationWireSchema,
  PlatformAuditRequestWireSchema,
  PlatformAuditWireSchema,
  PlatformEmailWireSchema,
  PlatformScanWireSchema,
  PrivacyEraseResultWireSchema,
  PrivacyEraseSchema,
  PrivacyExportWireSchema,
  PrivacyLookupWireSchema,
  PrivacySubjectSchema,
  SimulationReportWireSchema,
  SimulationRequestSchema,
  wire,
} from '@revamp/validation';
import { lines, queryParameters } from '../define.js';
import type { OperationDef } from '../types.js';

export const adminOperations: OperationDef[] = [
  {
    method: 'post',
    path: '/admin/platform-audits',
    tag: 'Admin',
    operationId: 'requestPlatformAudit',
    summary: 'Audit a business no studio owns yet',
    description: lines(
      'Platform administrators only (`PLATFORM_ADMIN_EMAILS`, REV-232). The business is found or created by the',
      'domain of `url`. A `COMPLETED` audit of the business, or a platform audit still waiting, is returned as it',
      'is (`200`, `queued: false`) and nothing is queued; otherwise a `platform-audit` job is queued on',
      '`audit-queue` (`201`). The audit has no `leadId`, no lead is created and no generation job is queued. A',
      '`QUEUED` or `PROCESSING` platform audit older than 30 minutes is failed and replaced by the new request.',
      'If the job cannot be queued within 5 s the audit is marked `FAILED` and the answer is `503`.',
    ),
    body: {
      required: true,
      schema: CreatePlatformAuditSchema,
      example: {
        url: 'https://smile-dental.example',
        businessName: 'Smile Dental Clinic',
        niche: 'dental',
        city: 'Vilnius',
      },
    },
    responses: {
      '200': {
        description: 'An existing audit is returned; nothing was queued',
        content: { 'application/json': { schema: wire.envelope(PlatformAuditRequestWireSchema) } },
      },
      '201': {
        description: 'A `platform-audit` job was queued',
        content: {
          'application/json': {
            schema: wire.envelope(PlatformAuditRequestWireSchema),
            example: {
              success: true,
              data: {
                auditId: '6740a3449d4e5a0012ab35c0',
                businessId: '6740a1f09d4e5a0012ab35a0',
                status: 'QUEUED',
                queued: true,
              },
            },
          },
        },
      },
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '503': {
        description:
          '`AUDIT_QUEUE_UNAVAILABLE`: the job was not queued within 5 s; the audit is `FAILED`; `details.auditId`',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
    },
  },
  {
    method: 'get',
    path: '/admin/platform-audits/{id}',
    tag: 'Admin',
    operationId: 'getPlatformAudit',
    summary: 'A platform audit by its id',
    description:
      "Platform administrators only. An audit that a studio's lead ran answers the same `404` as an unknown id.",
    parameters: ['ObjectIdPath'],
    responses: {
      '200': {
        description: 'The platform audit',
        content: { 'application/json': { schema: wire.envelope(PlatformAuditWireSchema) } },
      },
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '404': {
        description:
          '`PLATFORM_AUDIT_NOT_FOUND`: no platform audit with this id (also for an invalid id or an audit of a lead)',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
    },
  },
  {
    method: 'get',
    path: '/admin/lots',
    tag: 'Admin',
    operationId: 'listLots',
    summary: 'List lots, newest first',
    description: 'Platform administrators only.',
    parameters: queryParameters(AdminLotsQuerySchema),
    responses: {
      '200': {
        description: 'A page of lots',
        content: {
          'application/json': {
            schema: wire.pagedEnvelope(z.array(LotWireSchema), PaginationWireSchema),
          },
        },
      },
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
    },
  },
  {
    method: 'post',
    path: '/admin/lots',
    tag: 'Admin',
    operationId: 'createLot',
    summary: 'Make a DRAFT lot from the newest completed audit of a business',
    description: lines(
      'Platform administrators only. The price and band are computed by code from the audit (`priceFromAudit`,',
      'REV-231), never by a model. Eligibility (the business has not opted out, no contact right or cooldown is in',
      'force, it has a city) is checked as a write on the business in the same transaction as the insert.',
    ),
    body: {
      required: true,
      schema: CreateLotSchema,
      example: { businessId: '6740a1f09d4e5a0012ab35a0' },
    },
    responses: {
      '201': {
        description: 'The new lot, `DRAFT`',
        content: { 'application/json': { schema: wire.envelope(LotWireSchema) } },
      },
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '409': {
        description: lines(
          '`NO_COMPLETED_PLATFORM_AUDIT` (the business has no completed audit), `LOT_NOT_PRICEABLE` (the audit',
          'measured no price signal), `LOT_NOT_ELIGIBLE` (opted out, held by a studio, in cooldown, or no city) or',
          '`LOT_ALREADY_LIVE` (a `DRAFT`, `OPEN` or `RESERVED` lot exists)',
        ),
        content: {
          'application/json': {
            schema: ErrorResponseWireSchema,
            example: {
              success: false,
              error: { code: 'LOT_ALREADY_LIVE', message: 'The business already has a live lot' },
            },
          },
        },
      },
    },
  },
  {
    method: 'post',
    path: '/admin/lots/{id}/open',
    tag: 'Admin',
    operationId: 'openLot',
    summary: 'Offer a DRAFT lot to studios',
    description: lines(
      'Platform administrators only. `DRAFT` to `OPEN` only. `releaseAt` must be a release slot (a listed UTC hour, minute 0, not in the past; see',
      '`GET /lots/releases`), else `400 RELEASE_TIME_NOT_ALLOWED`; it defaults to the next slot. A business that opted',
      'out, was claimed by a studio or is in cooldown since the lot was made answers `409 LOT_NOT_ELIGIBLE`.',
    ),
    parameters: ['ObjectIdPath'],
    body: { schema: OpenLotSchema, example: { releaseAt: '2026-12-01T09:00:00.000Z' } },
    responses: {
      '200': {
        description: 'The open lot',
        content: { 'application/json': { schema: wire.envelope(LotWireSchema) } },
      },
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '404': {
        description: '`LOT_NOT_FOUND`: no lot with this id (also for an invalid id)',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
      '409': {
        description: '`LOT_TRANSITION_NOT_ALLOWED` (the lot is not `DRAFT`) or `LOT_NOT_ELIGIBLE`',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
    },
  },
  {
    method: 'post',
    path: '/admin/lots/{id}/withdraw',
    tag: 'Admin',
    operationId: 'withdrawLot',
    summary: 'Withdraw a live lot',
    description: lines(
      'Platform administrators only. `DRAFT`, `OPEN` or `RESERVED` to `WITHDRAWN` with `withdrawReason: admin`; the',
      "business's live-lot slot is freed. `SOLD` and `WITHDRAWN` lots cannot change.",
    ),
    parameters: ['ObjectIdPath'],
    responses: {
      '200': {
        description: 'The withdrawn lot',
        content: { 'application/json': { schema: wire.envelope(LotWireSchema) } },
      },
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '404': {
        description: '`LOT_NOT_FOUND`: no lot with this id (also for an invalid id)',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
      '409': {
        description: '`LOT_TRANSITION_NOT_ALLOWED`: the lot is `SOLD` or `WITHDRAWN`',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
    },
  },
  {
    method: 'get',
    path: '/admin/demand',
    tag: 'Admin',
    operationId: 'getInterestDemand',
    summary: 'Demand per niche and city',
    description: lines(
      'Platform administrators only. Counts distinct studios per niche and city. `city` is the oldest spelling',
      "stored, which is one studio's own text, so it is shown to administrators only. No studio, user or interest",
      'id is returned. Sorted by `studios` descending, then `niche`, then `city`.',
    ),
    parameters: queryParameters(InterestDemandQuerySchema),
    responses: {
      '200': {
        description: 'The demand rows',
        content: {
          'application/json': { schema: wire.envelope(z.array(InterestDemandWireSchema)) },
        },
      },
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
    },
  },
  {
    method: 'get',
    path: '/admin/scans',
    tag: 'Admin',
    operationId: 'listScans',
    summary: 'List scans, newest first',
    description: 'Platform administrators only.',
    parameters: queryParameters(AdminScansQuerySchema),
    responses: {
      '200': {
        description: 'A page of scans',
        content: {
          'application/json': {
            schema: wire.pagedEnvelope(z.array(PlatformScanWireSchema), PaginationWireSchema),
          },
        },
      },
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
    },
  },
  {
    method: 'post',
    path: '/admin/scans',
    tag: 'Admin',
    operationId: 'requestScan',
    summary: 'Scan a niche and a city now',
    description: lines(
      'Platform administrators only (REV-237). Queues a `platform-scan` job on the discovery queue: it finds',
      'businesses in the niche and city, keeps at most `SCAN_MAX_BUSINESSES` (10) with a `good` or `maybe` pre-assessment,',
      'skips businesses that opted out, are held or in cooldown, have a live lot, or are demo data, audits each once',
      '(a business with a completed audit is not audited again) and turns the audited ones into lots. A scan lot',
      'opens at the next release slot at least `LOT_RELEASE_MIN_LEAD_MINUTES` (60) ahead.',
      '',
      'No demand threshold is needed, and the repeat window (`SCAN_REPEAT_DAYS`) and the pause after a failed scan',
      'do not apply, but only one scan of a niche and city is active at a time. Scans are also queued automatically',
      'when `SCAN_DEMAND_THRESHOLD` (3) distinct studios want the same niche and city; no studio is told.',
    ),
    body: {
      required: true,
      schema: CreateScanSchema,
      example: { niche: 'dental', city: 'Vilnius' },
    },
    responses: {
      '201': {
        description: 'The scan, `QUEUED`',
        content: { 'application/json': { schema: wire.envelope(PlatformScanWireSchema) } },
      },
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '409': {
        description:
          '`SCAN_ALREADY_ACTIVE`: this niche and city already has a `QUEUED` or `RUNNING` scan',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
      '503': {
        description:
          '`AUDIT_QUEUE_UNAVAILABLE`: the job was not queued; the scan is `FAILED` and the area is free again; `details.scanId`',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
    },
  },
  {
    method: 'get',
    path: '/admin/platform-emails',
    tag: 'Admin',
    operationId: 'listPlatformEmails',
    summary: "List the platform's simulated outbox, newest first",
    description: lines(
      'Platform administrators only (REV-255). The messages the platform itself "sends", today the owner\'s confirmation',
      'email (`OWNER_CONFIRMATION`). Delivery is simulated (REV-221): each message is recorded here with',
      '`deliveryMode: SIMULATED` and nothing is delivered. Text only; no HTML is returned.',
      '',
      '**Known risk:** the raw confirmation and withdrawal links are readable here (spec.md 3.14.10), so the route is',
      'for platform administrators only and the messages are not shown to studios.',
    ),
    parameters: queryParameters(AdminPlatformEmailsQuerySchema),
    responses: {
      '200': {
        description: 'A page of messages',
        content: {
          'application/json': {
            schema: wire.pagedEnvelope(z.array(PlatformEmailWireSchema), PaginationWireSchema),
            example: {
              success: true,
              data: [
                {
                  id: '6757c2d09d4e5a0012ab3601',
                  kind: 'OWNER_CONFIRMATION',
                  deliveryMode: 'SIMULATED',
                  from: 'Revamp <no-reply@revampdemo.com>',
                  to: 'info@smile-dental.example',
                  subject: 'Confirm your address for smile-dental.example',
                  text: 'Revamp checked the website of smile-dental.example.\n\nOpen the link below to confirm that you speak for smile-dental.example. It opens your prototype.\n\nhttps://app.revamp.example/check/confirm#Vm2Xb9rD5tK1cY7nQ3eW8uJ4hL0pA6sGzF1oI2iU5tE\n\nNothing is shared with any studio until you agree on the next page.\n\nThe link works once and expires on 2026-12-11 10:20 UTC.\n\nIf you did not ask for this, ignore this email.\n\nIf you give consent and later change your mind, open this link to withdraw it. It keeps working.\n\nhttps://app.revamp.example/check/withdraw#Hn4Wc7yT1uQ9dB3zK6mR0xJ5pL8vE2aGfS1oN4iU7tY',
                  createdAt: '2026-12-10T10:20:00.000Z',
                },
              ],
              pagination: { total: 1, page: 1, limit: 20, totalPages: 1 },
            },
          },
        },
      },
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
    },
  },
  {
    method: 'get',
    path: '/admin/refunds/failed',
    tag: 'Admin',
    operationId: 'listFailedRefunds',
    summary: 'List full refunds whose three retries failed, newest failure first',
    description: lines(
      'Platform administrators only (REV-241). When Stripe reports a full refund of a reservation failed or canceled,',
      'the workers retry it at most 3 times, at least an hour after the last failure, each attempt with its own',
      'idempotency key (`refund-<reservationId>-<n>`) and ledger entry. A reservation whose third retry failed too stays',
      "`REFUNDING` and is listed here. The admin refunds it in the Stripe dashboard; Stripe's `refund.updated` event with",
      'status `succeeded` then finishes the reservation and it leaves the list. No card data is returned: the',
      'PaymentIntent id is what to look up in Stripe. Unpaginated, because the list stays tiny.',
    ),
    responses: {
      '200': {
        description: 'The exhausted refunds',
        content: {
          'application/json': {
            schema: wire.envelope(z.array(FailedRefundWireSchema)),
            example: {
              success: true,
              data: [
                {
                  reservationId: '6757c2d09d4e5a0012ab3701',
                  tenantId: '6757c2d09d4e5a0012ab3001',
                  lotId: '6757c2d09d4e5a0012ab3501',
                  amountCents: 14900,
                  currency: 'EUR',
                  attempts: 3,
                  reason: 'charge_disputed',
                  lastFailedAt: '2026-12-14T18:00:00.000Z',
                  paymentIntentId: 'pi_3QexampleA1b2C3d4',
                },
              ],
            },
          },
        },
      },
      '401': 'Unauthenticated',
      '403': 'Forbidden',
    },
  },
  {
    method: 'post',
    path: '/admin/simulations',
    tag: 'Admin',
    operationId: 'runSimulation',
    summary: 'Run the synthetic market simulation',
    description: lines(
      'Platform administrators only (REV-239). Runs the pure, seeded model that compares three lot pricing rules',
      '(`audit`, the production formula; `flat`; `declining`, minus 15 % after each unsold release slot) over 16',
      'scenarios (rights limit 10 or none, mean studio budget EUR 25 or 75 per slot, two value spreads, two estimate',
      'noises). The same body gives a byte-identical report. It reads no database, calls no network and no model, and',
      'stores nothing: **synthetic, not market data**. The sizes are bounded so a request stays under about a second.',
      "Prices use the API's lot price settings; the amounts in the report are in cents of `currency`. `assumptions`",
      'and `summary` are written in English.',
      '',
      'The Markdown report is written by `npm run simulate:market` (see the Revamp-dev repository).',
    ),
    body: {
      schema: SimulationRequestSchema,
      example: { seed: 42, lots: 600, studios: 20, releases: 60 },
    },
    responses: {
      '200': {
        description: 'The simulation report',
        content: { 'application/json': { schema: wire.envelope(SimulationReportWireSchema) } },
      },
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
    },
  },
  {
    method: 'post',
    path: '/admin/privacy/lookup',
    tag: 'Admin',
    operationId: 'lookupPrivacySubject',
    summary: 'Find what holds an email address or a business domain',
    description: lines(
      'Platform administrators only (REV-295). Give exactly one of `email` and `domain`. The email is matched in any',
      'case against accounts, invitations, leads, audit contacts, campaign recipients, owner requests, the platform',
      "outbox and a studio's sender; a domain against the shared business, its leads, platform audits and owner",
      'requests. `matches` lists, per collection, the records an erasure would delete or anonymise (at most 50 ids',
      'each); `retained` lists the accounting and consent records an erasure keeps. Each call records one',
      '`privacyrequests` document holding the HMAC of the subject, never the value.',
    ),
    body: {
      required: true,
      schema: PrivacySubjectSchema,
      example: { email: 'info@smile-dental.example' },
    },
    responses: {
      '200': {
        description: 'The records that hold the subject',
        content: {
          'application/json': {
            schema: wire.envelope(PrivacyLookupWireSchema),
            example: {
              success: true,
              data: {
                requestId: '6757c2d09d4e5a0012ab3901',
                subject: { kind: 'email', value: 'info@smile-dental.example' },
                matches: [
                  { collection: 'leads', count: 1, ids: ['6757c2d09d4e5a0012ab3101'] },
                  { collection: 'suppressedaddresses', count: 1, ids: [] },
                ],
                retained: [
                  { collection: 'lotreservations', count: 1, ids: ['6757c2d09d4e5a0012ab3701'] },
                ],
              },
            },
          },
        },
      },
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
    },
  },
  {
    method: 'post',
    path: '/admin/privacy/export',
    tag: 'Admin',
    operationId: 'exportPrivacySubject',
    summary: 'Export the personal data of an email address or a business domain',
    description: lines(
      'Platform administrators only (REV-295), for an access or portability request. Same body as the lookup. The answer',
      'carries `Content-Disposition: attachment`, so a browser saves it as a file. It holds the personal fields of every',
      'match, never a password hash, a token hash, a link of the platform outbox or a payment secret, and at most',
      '10,000 records per collection. Records an erasure would keep (payments, ledger, rights) are under `retained`.',
    ),
    body: {
      required: true,
      schema: PrivacySubjectSchema,
      example: { domain: 'smile-dental.example' },
    },
    responses: {
      '200': {
        description: 'The personal data of the subject',
        headers: {
          'Content-Disposition': {
            description: 'An attachment named after the request',
            schema: z.string(),
          },
        },
        content: {
          'application/json': {
            schema: wire.envelope(PrivacyExportWireSchema),
            example: {
              success: true,
              data: {
                requestId: '6757c2d09d4e5a0012ab3902',
                subject: { kind: 'domain', value: 'smile-dental.example' },
                generatedAt: '2026-12-19T10:00:00.000Z',
                collections: {
                  leads: [
                    {
                      id: '6757c2d09d4e5a0012ab3101',
                      businessName: 'Smile Dental Clinic',
                      contactEmail: 'info@smile-dental.example',
                    },
                  ],
                },
                retained: {},
                notes: [
                  'Credentials are not exported: password hashes, invitation and confirmation tokens.',
                ],
              },
            },
          },
        },
      },
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
    },
  },
  {
    method: 'post',
    path: '/admin/privacy/erase',
    tag: 'Admin',
    operationId: 'erasePrivacySubject',
    summary: 'Erase or anonymise the data of an email address or a business domain',
    description: lines(
      'Platform administrators only (REV-295). The body is the lookup body plus `confirm`, which repeats the email or',
      'the domain. Deletes the leads with their audits, MVP pages, campaigns, outboxes and tracking events, owner',
      'requests with their outbox and prototype, and invitations; anonymises accounts (sign-in and old tokens stop',
      'working) and any lead or owner request that a right or lot still depends on; removes the stored screenshots and',
      'pages afterwards. It never deletes ledger entries, lot reservations, partial refunds, contact rights, the',
      'opt-out list or the shared business. An account that is the only owner of a studio with other members or payments',
      'in flight, has a payment in flight, or is the admin who asks, blocks the whole request (`409`, nothing changed).',
      'Repeating the call finds nothing more and tries again the stored objects an earlier call could not delete.',
    ),
    body: {
      required: true,
      schema: PrivacyEraseSchema,
      example: { email: 'info@smile-dental.example', confirm: 'info@smile-dental.example' },
    },
    responses: {
      '200': {
        description: 'What was deleted, anonymised and kept',
        content: {
          'application/json': {
            schema: wire.envelope(PrivacyEraseResultWireSchema),
            example: {
              success: true,
              data: {
                requestId: '6757c2d09d4e5a0012ab3903',
                subject: { kind: 'email', value: 'info@smile-dental.example' },
                counts: [
                  { collection: 'leads', matched: 1, deleted: 1, anonymised: 0, retained: 0 },
                  {
                    collection: 'lotreservations',
                    matched: 1,
                    deleted: 0,
                    anonymised: 0,
                    retained: 1,
                  },
                ],
                storageFailed: [],
                completedAt: '2026-12-19T10:00:05.000Z',
              },
            },
          },
        },
      },
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '409': {
        description:
          '`PRIVACY_ERASE_BLOCKED`: `details.blockers` lists the accounts (`userId`, `reason`: `sole_owner_with_members`, `live_reservations` or `self`); nothing was changed',
        content: {
          'application/json': {
            schema: ErrorResponseWireSchema,
            example: {
              success: false,
              error: {
                code: 'PRIVACY_ERASE_BLOCKED',
                message: 'Some accounts cannot be erased yet; nothing was changed',
                details: {
                  blockers: [
                    { userId: '6757c2d09d4e5a0012ab3001', reason: 'sole_owner_with_members' },
                  ],
                },
              },
            },
          },
        },
      },
    },
  },
];
