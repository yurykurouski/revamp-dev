import { z } from 'zod';
import {
  ErrorResponseWireSchema,
  MvpProjectWireSchema,
  ObjectIdWireSchema,
  wire,
} from '@revamp/validation';
import { lines } from './define.js';
import type { ParameterDef, ResponseDef, HeaderDef } from './types.js';

/** `components.headers`: referenced by name from the rate limit answers */
export const NAMED_HEADERS: Record<string, HeaderDef> = {
  RateLimitLimit: {
    description:
      'Requests allowed per key in the window (the studio on `/lots`, the client address on public and auth routes)',
    schema: wire.integer(),
  },
  RateLimitRemaining: {
    description: 'Requests left in the current window',
    schema: wire.integer(),
  },
};

/** `components.parameters`: path parameters several operations share */
export const NAMED_PARAMETERS: Record<string, ParameterDef> = {
  ObjectIdPath: {
    name: 'id',
    in: 'path',
    required: true,
    description: '24-character hexadecimal MongoDB ObjectId',
    schema: ObjectIdWireSchema,
  },
  MvpIdPath: {
    name: 'id',
    in: 'path',
    required: true,
    description: "The MVP project's `_id`",
    schema: ObjectIdWireSchema,
  },
  InvitationToken: {
    name: 'token',
    in: 'path',
    required: true,
    description: 'The one-time invitation token from the join link',
    schema: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  },
  DiscoveryJobId: {
    name: 'jobId',
    in: 'path',
    required: true,
    description: 'BullMQ job id returned by `POST /discovery`',
    schema: z.string(),
  },
  ViewToken: {
    name: 'viewToken',
    in: 'path',
    required: true,
    description:
      "The owner's view token, returned once by `POST /public/checks` (32 random bytes as base64url, 43 characters)",
    schema: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  },
  TrackingToken: {
    name: 'token',
    in: 'path',
    required: true,
    description: "The campaign's tracking token (32 hexadecimal characters)",
    schema: z.string(),
  },
};

/** `components.responses`: answers several operations share, referenced by name from an operation's `responses` */
export const NAMED_RESPONSES: Record<string, ResponseDef> = {
  Ok: {
    description: 'Done',
    content: {
      'application/json': {
        schema: z.object({
          success: z.literal(true),
        }),
      },
    },
  },
  ValidationError: {
    description:
      '`VALIDATION_ERROR` (Zod: `message` is the first issue, `details.issues` all of them), `INVALID_JSON`, or `INVALID_ID`',
    content: {
      'application/json': {
        schema: ErrorResponseWireSchema,
        example: {
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'password: String must contain at least 10 character(s)',
            details: {
              issues: [
                {
                  code: 'too_small',
                  minimum: 10,
                  type: 'string',
                  inclusive: true,
                  message: 'String must contain at least 10 character(s)',
                  path: ['password'],
                },
              ],
            },
          },
        },
      },
    },
  },
  InvalidId: {
    description: '`INVALID_ID`: not a 24-character hexadecimal ObjectId',
    content: {
      'application/json': {
        schema: ErrorResponseWireSchema,
        example: {
          success: false,
          error: {
            code: 'INVALID_ID',
            message: 'A valid 24-character hexadecimal ObjectId is required',
          },
        },
      },
    },
  },
  Unauthenticated: {
    description:
      '`UNAUTHENTICATED`: no bearer token, a wrong or expired token, or the membership no longer exists',
    content: {
      'application/json': {
        schema: ErrorResponseWireSchema,
        example: {
          success: false,
          error: { code: 'UNAUTHENTICATED', message: 'Sign in to use the API' },
        },
      },
    },
  },
  Forbidden: {
    description:
      '`FORBIDDEN`: a viewer tried to change data, a non-owner called `/organization/*`, or a user who is not a platform administrator called `/admin/*`',
    content: {
      'application/json': {
        schema: ErrorResponseWireSchema,
        example: {
          success: false,
          error: { code: 'FORBIDDEN', message: 'Your role can read but not change data' },
        },
      },
    },
  },
  LeadNotFound: {
    description: '`LEAD_NOT_FOUND` (also for a lead of another studio)',
    content: {
      'application/json': {
        schema: ErrorResponseWireSchema,
        example: { success: false, error: { code: 'LEAD_NOT_FOUND', message: 'Lead not found' } },
      },
    },
  },
  MvpNotFound: {
    description: '`MVP_NOT_FOUND`',
    content: { 'application/json': { schema: ErrorResponseWireSchema } },
  },
  MvpOrLeadNotFound: {
    description: '`MVP_NOT_FOUND` or `LEAD_NOT_FOUND`',
    content: { 'application/json': { schema: ErrorResponseWireSchema } },
  },
  MvpNotChangeable: {
    description: lines(
      '`MVP_PREVIOUS_GENERATOR` (made by the previous generator: only a regeneration applies) or `MVP_EDIT_NOT_ALLOWED`',
      '(the lead is not in `NEEDS_APPROVAL`; `details.status`)',
    ),
    content: { 'application/json': { schema: ErrorResponseWireSchema } },
  },
  MvpEditFailed: {
    description: lines(
      '`MVP_EDIT_FAILED`: nothing was published. `details.reason` is `not_configured`, `call_failed` or `invalid_page`;',
      '`details.problems` lists failed page checks.',
    ),
    content: {
      'application/json': {
        schema: ErrorResponseWireSchema,
        example: {
          success: false,
          error: {
            code: 'MVP_EDIT_FAILED',
            message:
              'The change was not applied: the page writes a phone number instead of {{phone}}',
            details: {
              reason: 'invalid_page',
              problems: [
                {
                  code: 'page:contact',
                  message: 'the page writes a phone number instead of {{phone}}',
                },
              ],
            },
          },
        },
      },
    },
  },
  MvpEditTimeout: {
    description:
      '`MVP_EDIT_TIMEOUT`: the worker did not finish in time; `message` says whether the change may still be published',
    content: { 'application/json': { schema: ErrorResponseWireSchema } },
  },
  MvpPageResult: {
    description: 'The result of the change and the MVP as saved after it',
    content: {
      'application/json': {
        schema: z.object({
          success: z.literal(true),
          message: z.string().optional(),
          data: z.object({
            applied: z.boolean(),
            version: wire
              .integer()
              .describe('The version published (absent for colors and fonts)')
              .optional(),
            reason: z.enum(['unchanged']).optional(),
            mvp: MvpProjectWireSchema,
          }),
        }),
        example: {
          success: true,
          message: 'Change applied; the published MVP was re-published',
          data: {
            applied: true,
            version: 3,
            mvp: {
              _id: '6740a5119d4e5a0012ab35e1',
              auditId: '6740a1f09d4e5a0012ab35ab',
              leadId: '6740a1f09d4e5a0012ab35aa',
              previewSlug: 'smile-dental-k3v9',
              fullPreviewUrl: 'http://localhost:9000/revamp-demos/v/smile-dental-k3v9/index.html',
              storageHtmlPath: 'v/smile-dental-k3v9/index.html',
              isPublished: true,
              createdAt: '2026-11-22T10:31:00.000Z',
              updatedAt: '2026-11-22T11:02:00.000Z',
            },
          },
        },
      },
    },
  },
  AuditQueueUnavailable: {
    description:
      '`AUDIT_QUEUE_UNAVAILABLE`: the lead was saved but its audit was not queued within 5 s; the lead is `AUDIT_FAILED`; `details.leadId`',
    content: { 'application/json': { schema: ErrorResponseWireSchema } },
  },
  QueueUnavailable: {
    description:
      '`QUEUE_UNAVAILABLE`: the queue (Redis) is down or did not answer within 5 s; `message` says whether the change may still be published',
    content: { 'application/json': { schema: ErrorResponseWireSchema } },
  },
  InvitationNotFound: {
    description: '`INVITATION_NOT_FOUND`',
    content: { 'application/json': { schema: ErrorResponseWireSchema } },
  },
  InvitationExpired: {
    description: '`INVITATION_EXPIRED`: expired, already used or revoked',
    content: { 'application/json': { schema: ErrorResponseWireSchema } },
  },
  InvitationEmailMismatch: {
    description: '`INVITATION_EMAIL_MISMATCH`: the invitation is for another address',
    content: { 'application/json': { schema: ErrorResponseWireSchema } },
  },
  MemberNotFound: {
    description: '`MEMBER_NOT_FOUND`',
    content: { 'application/json': { schema: ErrorResponseWireSchema } },
  },
  LastOwner: {
    description: '`LAST_OWNER`: the studio would be left without an owner',
    content: { 'application/json': { schema: ErrorResponseWireSchema } },
  },
  DiscoveryJobNotFound: {
    description: '`DISCOVERY_JOB_NOT_FOUND` (also for a job of another studio)',
    content: { 'application/json': { schema: ErrorResponseWireSchema } },
  },
  PublicRateLimited: {
    description: lines(
      '`RATE_LIMITED`: the client address (or, for a confirmation, the request or the address) used its requests for this',
      'window; `details.retryAfterSeconds`. Every answer a limiter lets through also carries `RateLimit-Limit` and',
      '`RateLimit-Remaining`.',
    ),
    headers: {
      'Retry-After': { description: 'Seconds until the window ends', schema: wire.integer() },
      'RateLimit-Limit': { ref: 'RateLimitLimit' },
      'RateLimit-Remaining': { ref: 'RateLimitRemaining' },
    },
    content: {
      'application/json': {
        schema: ErrorResponseWireSchema,
        example: {
          success: false,
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many requests, try again later',
            details: { retryAfterSeconds: 1800 },
          },
        },
      },
    },
  },
  TrackRateLimited: {
    description: lines(
      '`RATE_LIMITED` (REV-195): the campaign token (30 per 600 s) or, except on unsubscribe, the client address (300',
      'per 60 s) used its requests for this window; `details.retryAfterSeconds`. The answer is JSON, also on the pixel and',
      'the HTML routes. Every answer a limiter lets through carries `RateLimit-Limit` and `RateLimit-Remaining`.',
    ),
    headers: {
      'Retry-After': { description: 'Seconds until the window ends', schema: wire.integer() },
      'RateLimit-Limit': { ref: 'RateLimitLimit' },
      'RateLimit-Remaining': { ref: 'RateLimitRemaining' },
    },
    content: {
      'application/json': {
        schema: ErrorResponseWireSchema,
        example: {
          success: false,
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many requests, try again later',
            details: { retryAfterSeconds: 420 },
          },
        },
      },
    },
  },
  ChecksUnavailable: {
    description:
      '`CHECKS_UNAVAILABLE`: the limit store (Redis) is not ready or did not answer in 500 ms; the request is refused, not let through',
    content: {
      'application/json': {
        schema: ErrorResponseWireSchema,
        example: {
          success: false,
          error: { code: 'CHECKS_UNAVAILABLE', message: 'Checks are temporarily unavailable' },
        },
      },
    },
  },
  OwnerRequestNotFound: {
    description:
      '`OWNER_REQUEST_NOT_FOUND`: an unknown token and an expired request get the same answer',
    content: {
      'application/json': {
        schema: ErrorResponseWireSchema,
        example: {
          success: false,
          error: { code: 'OWNER_REQUEST_NOT_FOUND', message: 'Check not found' },
        },
      },
    },
  },
  OwnerWithdrawalInvalid: {
    description: lines(
      '`VALIDATION_ERROR`, or `OWNER_WITHDRAWAL_INVALID`: an unknown or replaced withdrawal token (one answer for both).',
      'The view token is not a withdrawal token and gets the same answer.',
    ),
    content: {
      'application/json': {
        schema: ErrorResponseWireSchema,
        example: {
          success: false,
          error: { code: 'OWNER_WITHDRAWAL_INVALID', message: 'This withdrawal link is not valid' },
        },
      },
    },
  },
};
