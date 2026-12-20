import { z } from 'zod';
import {
  ConfirmOwnerAddressSchema,
  CreateOwnerCheckSchema,
  CreateOwnerConfirmationSchema,
  ErrorResponseWireSchema,
  OwnerCaptchaConfigWireSchema,
  OwnerCheckCreatedWireSchema,
  OwnerCheckViewWireSchema,
  OwnerConfirmationRecordedWireSchema,
  OwnerCheckQuerySchema,
  OwnerConsentSchema,
  OwnerPreviewViewWireSchema,
  OwnerWithdrawalTokenSchema,
  OwnerWithdrawalViewWireSchema,
  wire,
} from '@revamp/validation';
import { lines, queryParameters } from '../define.js';
import type { OperationDef } from '../types.js';

export const ownerCheckOperations: OperationDef[] = [
  {
    method: 'post',
    path: '/public/checks',
    tag: 'Owner check',
    operationId: 'createOwnerCheck',
    summary: "Start a check of the owner's own site",
    description: lines(
      'Public (REV-254): no account; the Cloudflare Turnstile `captchaToken` in the body is the credential. Starts or',
      "reuses the platform audit of the site and records the owner's request. The raw `viewToken` is returned **once**",
      '(only its hash is stored); it is the credential of every later `/public/checks/{viewToken}` call.',
      '',
      'Order of steps: the body is validated, then the per-IP limit (`public-check-ip`, `PUBLIC_CHECK_RATE_LIMIT`, 5 per',
      '`PUBLIC_CHECK_RATE_WINDOW_SECONDS`, 3600 s), then the captcha, then the per-domain limit (`public-check-domain`,',
      '`PUBLIC_CHECK_DOMAIN_RATE_LIMIT`, 3 per `PUBLIC_CHECK_DOMAIN_RATE_WINDOW_SECONDS`, 86400 s, counted per registrable',
      'domain since REV-261, so `a.example.com` and `b.example.com` share one budget), then the service. A `400`',
      'therefore uses no budget when the body fails Zod validation. A refusal after the per-IP limiter does count against',
      'the per-IP budget: `CAPTCHA_FAILED` and the service\'s `VALIDATION_ERROR` ("The URL is not valid", "The site address',
      'could not be found"); the latter also counts against the per-domain budget once the captcha passed. The per-IP',
      'budget is shared with the confirmation, retry and consent calls.',
      '',
      "Only the site's origin is kept. The port must be 80, 443 or none, user info is refused, and the host name must",
      'resolve only to public addresses. When the limiter store is down the route answers `503 CHECKS_UNAVAILABLE` (it',
      'fails closed). The captcha is never skipped: without `TURNSTILE_SECRET_KEY` the route answers',
      '`503 CAPTCHA_NOT_CONFIGURED`.',
    ),
    public: true,
    body: {
      required: true,
      schema: CreateOwnerCheckSchema,
      example: {
        url: 'https://smile-dental.example',
        niche: 'dental',
        city: 'Vilnius',
        captchaToken: '0.Zk3f9Wm1qT8vXb2nLpR5sYc7dHjA4uEgKoNi6wQ',
      },
    },
    responses: {
      '201': {
        description: 'The request is recorded; `data.viewToken` is shown once',
        headers: {
          'RateLimit-Limit': { ref: 'RateLimitLimit' },
          'RateLimit-Remaining': { ref: 'RateLimitRemaining' },
        },
        content: {
          'application/json': {
            schema: wire.envelope(OwnerCheckCreatedWireSchema),
            example: {
              success: true,
              data: {
                viewToken: 'q3Vb8kX0aZ1yW2cD4eF5gH6iJ7kL8mN9oP0qR1sT2uV',
                status: 'AUDITING',
                domain: 'smile-dental.example',
                niche: 'dental',
                city: 'Vilnius',
                expiresAt: '2026-12-17T10:15:00.000Z',
                audit: { status: 'QUEUED', measurementErrors: [] },
              },
            },
          },
        },
      },
      '400': {
        description: lines(
          '`VALIDATION_ERROR` (a Zod failure, "The URL is not valid", or "The site address could not be found" when the',
          'name did not resolve) or `CAPTCHA_FAILED` ("The captcha could not be verified")',
        ),
        content: {
          'application/json': {
            schema: ErrorResponseWireSchema,
            examples: {
              validation: {
                summary: 'The address is not valid',
                value: {
                  success: false,
                  error: { code: 'VALIDATION_ERROR', message: 'The URL is not valid' },
                },
              },
              notFound: {
                summary: 'The name did not resolve',
                value: {
                  success: false,
                  error: {
                    code: 'VALIDATION_ERROR',
                    message: 'The site address could not be found',
                  },
                },
              },
              captcha: {
                summary: 'Turnstile refused the token',
                value: {
                  success: false,
                  error: { code: 'CAPTCHA_FAILED', message: 'The captcha could not be verified' },
                },
              },
            },
          },
        },
      },
      '429': 'PublicRateLimited',
      '503': {
        description: lines(
          '`CHECKS_UNAVAILABLE` (the limiter store is down), `CAPTCHA_NOT_CONFIGURED` (no `TURNSTILE_SECRET_KEY`),',
          '`CAPTCHA_UNAVAILABLE` (Turnstile could not be reached) or `AUDIT_QUEUE_UNAVAILABLE` (no request is written and',
          'the audit id is not in `details`)',
        ),
        content: {
          'application/json': {
            schema: ErrorResponseWireSchema,
            examples: {
              limiter: {
                summary: 'The limiter store is down',
                value: {
                  success: false,
                  error: {
                    code: 'CHECKS_UNAVAILABLE',
                    message: 'Checks are temporarily unavailable',
                  },
                },
              },
              notConfigured: {
                summary: 'No captcha secret',
                value: {
                  success: false,
                  error: {
                    code: 'CAPTCHA_NOT_CONFIGURED',
                    message: 'The check is not available: the captcha is not configured',
                  },
                },
              },
              captchaDown: {
                summary: 'Turnstile is unreachable',
                value: {
                  success: false,
                  error: {
                    code: 'CAPTCHA_UNAVAILABLE',
                    message: 'The captcha could not be verified; try again',
                  },
                },
              },
              queue: {
                summary: 'The audit was not queued',
                value: {
                  success: false,
                  error: {
                    code: 'AUDIT_QUEUE_UNAVAILABLE',
                    message: 'The audit could not be queued; try again',
                  },
                },
              },
            },
          },
        },
      },
    },
  },
  {
    method: 'get',
    path: '/public/captcha',
    tag: 'Owner check',
    operationId: 'getOwnerCaptchaConfig',
    summary: 'The Turnstile site key for the check form',
    description: lines(
      'Public (REV-259). The key is read at run time, so the web images do not carry it. Uses the view limiter',
      '(`public-view-ip`, `PUBLIC_VIEW_RATE_LIMIT`, 120 per `PUBLIC_CHECK_RATE_WINDOW_SECONDS`, 3600 s). Without the site key **or** the secret the check',
      'cannot work, so the route answers `503 CAPTCHA_NOT_CONFIGURED`; the captcha is never skipped.',
    ),
    public: true,
    responses: {
      '200': {
        description: "The widget's site key",
        headers: {
          'RateLimit-Limit': { ref: 'RateLimitLimit' },
          'RateLimit-Remaining': { ref: 'RateLimitRemaining' },
        },
        content: {
          'application/json': {
            schema: wire.envelope(OwnerCaptchaConfigWireSchema),
            example: { success: true, data: { siteKey: '0x4AAAAAAAexample0SiteKey' } },
          },
        },
      },
      '429': 'PublicRateLimited',
      '503': {
        description:
          '`CAPTCHA_NOT_CONFIGURED` (the site key or the secret is missing) or `CHECKS_UNAVAILABLE` (the limiter store is down)',
        content: {
          'application/json': {
            schema: ErrorResponseWireSchema,
            examples: {
              notConfigured: {
                summary: 'No site key or secret',
                value: {
                  success: false,
                  error: { code: 'CAPTCHA_NOT_CONFIGURED', message: 'Checks are not available' },
                },
              },
              limiter: {
                summary: 'The limiter store is down',
                value: {
                  success: false,
                  error: {
                    code: 'CHECKS_UNAVAILABLE',
                    message: 'Checks are temporarily unavailable',
                  },
                },
              },
            },
          },
        },
      },
    },
  },
  {
    method: 'get',
    path: '/public/checks/{viewToken}',
    tag: 'Owner check',
    operationId: 'getOwnerCheck',
    summary: "Read the owner's request",
    description: lines(
      'Public (REV-254 to REV-259). The view token is the credential: whoever holds the link sees the request, so it is',
      'shown to the person who made the check and nobody else. Uses the view limiter (`public-view-ip`,',
      '`PUBLIC_VIEW_RATE_LIMIT`, 120 per `PUBLIC_CHECK_RATE_WINDOW_SECONDS`, 3600 s). The answer never names a studio, a right, a lot or a refund.',
    ),
    public: true,
    parameters: [
      'ViewToken',
      ...queryParameters(OwnerCheckQuerySchema, {
        lang: 'REV-176: the language of `consentOffer.text` (`en`, `ru`, `be`, `pl` or `lt`); `en` when missing',
      }),
    ],
    responses: {
      '200': {
        description: 'The request as the owner sees it',
        headers: {
          'RateLimit-Limit': { ref: 'RateLimitLimit' },
          'RateLimit-Remaining': { ref: 'RateLimitRemaining' },
        },
        content: {
          'application/json': {
            schema: wire.envelope(OwnerCheckViewWireSchema),
            example: {
              success: true,
              data: {
                status: 'AUDITED',
                domain: 'smile-dental.example',
                niche: 'dental',
                city: 'Vilnius',
                expiresAt: '2026-12-17T10:15:00.000Z',
                audit: {
                  status: 'COMPLETED',
                  scores: {
                    total: 54,
                    performance: 41,
                    accessibility: 63,
                    standards: 58,
                    design: 52,
                  },
                  webVitals: { lcp: 4180, cls: 0.21 },
                  measurementErrors: [],
                  completedAt: '2026-12-10T10:17:40.000Z',
                },
                contactOptions: {
                  siteEmail: 'info@smile-dental.example',
                  domain: 'smile-dental.example',
                },
              },
            },
          },
        },
      },
      '400': 'ValidationError',
      '404': 'OwnerRequestNotFound',
      '429': 'PublicRateLimited',
      '503': 'ChecksUnavailable',
    },
  },
  {
    method: 'post',
    path: '/public/checks/{viewToken}/confirmations',
    tag: 'Owner check',
    operationId: 'requestOwnerConfirmation',
    summary: 'Ask for the confirmation email',
    description: lines(
      'Public (REV-255). The view token is the credential. The address is trimmed, lowercased and its domain converted to',
      'punycode; anything that is not a plain address is a `400`. It must belong to the business: the address found on the',
      'site, or an address at the business domain or a subdomain of it. A free-mail domain never counts as the business',
      'domain.',
      '',
      'Order: params, body, per-IP limit (`public-check-ip`, shared with the other check calls), then the state check and',
      'the address rule, then the per-request and per-address limits (`owner-confirm-req`, `owner-confirm-addr`,',
      '`OWNER_CONFIRM_RATE_LIMIT`, 3 per `OWNER_CONFIRM_RATE_WINDOW_SECONDS`, 86400 s), then the write. The last two count',
      'only attempts that passed the state check and the address rule, so a refused attempt cannot use up another',
      "owner's budget.",
      '',
      'The message is **recorded in the simulated platform outbox, not delivered** (REV-221 exception); the platform',
      'administrator reads it at `GET /admin/platform-emails`. A repeat from `CONFIRMATION_SENT` is a resend: a new token',
      'replaces the old one. The link in the message carries the single-use token that `POST /public/confirm` takes.',
    ),
    public: true,
    parameters: ['ViewToken'],
    body: {
      required: true,
      schema: CreateOwnerConfirmationSchema,
      example: { email: 'info@smile-dental.example' },
    },
    responses: {
      '201': {
        description: 'The confirmation message is recorded in the simulated outbox',
        headers: {
          'RateLimit-Limit': { ref: 'RateLimitLimit' },
          'RateLimit-Remaining': { ref: 'RateLimitRemaining' },
        },
        content: {
          'application/json': {
            schema: wire.envelope(OwnerConfirmationRecordedWireSchema),
            example: {
              success: true,
              data: {
                status: 'CONFIRMATION_SENT',
                confirmation: {
                  email: 'info@smile-dental.example',
                  expiresAt: '2026-12-11T10:20:00.000Z',
                },
              },
            },
          },
        },
      },
      '400': {
        description:
          '`VALIDATION_ERROR` (a bad body or token) or `OWNER_ADDRESS_NOT_ALLOWED` ("This address does not belong to the business")',
        content: {
          'application/json': {
            schema: ErrorResponseWireSchema,
            examples: {
              address: {
                summary: "The address is not the business's",
                value: {
                  success: false,
                  error: {
                    code: 'OWNER_ADDRESS_NOT_ALLOWED',
                    message: 'This address does not belong to the business',
                  },
                },
              },
              validation: {
                summary: 'Not a plain address',
                value: {
                  success: false,
                  error: { code: 'VALIDATION_ERROR', message: 'email: Invalid email address' },
                },
              },
            },
          },
        },
      },
      '404': 'OwnerRequestNotFound',
      '409': {
        description:
          '`OWNER_REQUEST_WRONG_STATE`: a confirmation is taken only from `AUDITED` and `CONFIRMATION_SENT`; `details.status`',
        content: {
          'application/json': {
            schema: ErrorResponseWireSchema,
            example: {
              success: false,
              error: {
                code: 'OWNER_REQUEST_WRONG_STATE',
                message: 'This check cannot take a confirmation now',
                details: { status: 'AUDITING' },
              },
            },
          },
        },
      },
      '429': 'PublicRateLimited',
      '503': 'ChecksUnavailable',
    },
  },
  {
    method: 'post',
    path: '/public/checks/{viewToken}/preview/retry',
    tag: 'Owner check',
    operationId: 'retryOwnerPreview',
    summary: 'Retry a failed prototype',
    description: lines(
      'Public (REV-256). The view token is the credential; there is no body. Uses the per-IP limit (`public-check-ip`,',
      'shared with the other check calls). Only a `FAILED` preview is retried, never one that failed on `demo_data` or `offer_invalid`,',
      'and at most `OWNER_PREVIEW_MAX_ATTEMPTS` (3) generations are made for one request. A second call while the preview',
      'is `QUEUED` is also a `409`.',
    ),
    public: true,
    parameters: ['ViewToken'],
    responses: {
      '202': {
        description: 'The prototype is queued again',
        headers: {
          'RateLimit-Limit': { ref: 'RateLimitLimit' },
          'RateLimit-Remaining': { ref: 'RateLimitRemaining' },
        },
        content: {
          'application/json': {
            schema: wire.envelope(OwnerPreviewViewWireSchema),
            example: { success: true, data: { status: 'QUEUED', attempts: 1, canRetry: false } },
          },
        },
      },
      '400': 'ValidationError',
      '404': 'OwnerRequestNotFound',
      '409': {
        description: lines(
          '`OWNER_PREVIEW_RETRY_LIMIT` (`details.attempts`) or `OWNER_PREVIEW_NOT_RETRYABLE` (`details.status`; there are',
          'no `details` when the request is `WITHDRAWN`)',
        ),
        content: {
          'application/json': {
            schema: ErrorResponseWireSchema,
            examples: {
              limit: {
                summary: 'Three generations were used',
                value: {
                  success: false,
                  error: {
                    code: 'OWNER_PREVIEW_RETRY_LIMIT',
                    message: 'The prototype was already tried the most times allowed',
                    details: { attempts: 3 },
                  },
                },
              },
              notRetryable: {
                summary: 'The preview is not FAILED',
                value: {
                  success: false,
                  error: {
                    code: 'OWNER_PREVIEW_NOT_RETRYABLE',
                    message: 'The prototype cannot be retried now',
                    details: { status: 'QUEUED' },
                  },
                },
              },
            },
          },
        },
      },
      '429': 'PublicRateLimited',
      '503': {
        description:
          '`OWNER_PREVIEW_QUEUE_UNAVAILABLE` (the attempt is not counted) or `CHECKS_UNAVAILABLE` (the limiter store is down)',
        content: {
          'application/json': {
            schema: ErrorResponseWireSchema,
            examples: {
              queue: {
                summary: 'The prototype was not queued',
                value: {
                  success: false,
                  error: {
                    code: 'OWNER_PREVIEW_QUEUE_UNAVAILABLE',
                    message: 'The prototype could not be queued. Try again in a moment.',
                  },
                },
              },
              limiter: {
                summary: 'The limiter store is down',
                value: {
                  success: false,
                  error: {
                    code: 'CHECKS_UNAVAILABLE',
                    message: 'Checks are temporarily unavailable',
                  },
                },
              },
            },
          },
        },
      },
    },
  },
  {
    method: 'post',
    path: '/public/checks/{viewToken}/consent',
    tag: 'Owner check',
    operationId: 'consentToOwnerCheck',
    summary: 'Consent to one studio contacting the owner',
    description: lines(
      'Public (REV-257; text `v2` since REV-259, final `v3` in five languages since REV-176). The view token is the credential; no captcha. Uses the per-IP limit',
      '(`public-check-ip`, shared with the other check calls). Consent is allowed only from `CONFIRMED`. The body must name',
      'the current consent text (`textVersion`), which `consentOffer` of `GET /public/checks/{viewToken}` shows, and',
      'the `language` it was shown in (default `en`); the stored consent keeps the exact rendered text and the language.',
      '',
      "The answer is the owner's view whatever the consent did, and never names a lot, a right or a studio. A repeat on",
      '`CONSENTED` is the same `200`. Consent sends no email: the withdrawal link is in the confirmation email recorded',
      'earlier for the confirmed address (see `POST /public/withdrawals`).',
    ),
    public: true,
    parameters: ['ViewToken'],
    body: {
      required: true,
      schema: OwnerConsentSchema,
      example: { accepted: true, textVersion: 'v3', language: 'pl' },
    },
    responses: {
      '200': {
        description: 'The request after the consent',
        headers: {
          'RateLimit-Limit': { ref: 'RateLimitLimit' },
          'RateLimit-Remaining': { ref: 'RateLimitRemaining' },
        },
        content: {
          'application/json': {
            schema: wire.envelope(OwnerCheckViewWireSchema),
            example: {
              success: true,
              data: {
                status: 'CONSENTED',
                domain: 'smile-dental.example',
                niche: 'dental',
                city: 'Vilnius',
                expiresAt: '2026-12-17T10:15:00.000Z',
                audit: {
                  status: 'COMPLETED',
                  scores: { total: 54 },
                  measurementErrors: [],
                  completedAt: '2026-12-10T10:17:40.000Z',
                },
                consent: {
                  at: '2026-12-10T10:40:00.000Z',
                  textVersion: 'v2',
                  email: 'info@smile-dental.example',
                  text: "I speak for this business and I ask Revamp to pass my request to one web design studio. Exactly one studio will be able to contact me, only at info@smile-dental.example, about a new website. The studio will give its name in its first email. I can withdraw this consent at any time with the withdrawal link in Revamp's confirmation email to that address; after that no studio will contact me through Revamp.",
                },
                canWithdraw: true,
              },
            },
          },
        },
      },
      '400': 'ValidationError',
      '404': 'OwnerRequestNotFound',
      '409': {
        description: lines(
          '`OWNER_CONSENT_NOT_ALLOWED` (`details.status`), `OWNER_CONSENT_TEXT_OUTDATED` (`details.textVersion` is the',
          'current version) or `OWNER_CONSENT_UNAVAILABLE` (the check cannot be offered to a studio)',
        ),
        content: {
          'application/json': {
            schema: ErrorResponseWireSchema,
            examples: {
              notAllowed: {
                summary: 'The address is not confirmed yet',
                value: {
                  success: false,
                  error: {
                    code: 'OWNER_CONSENT_NOT_ALLOWED',
                    message: 'This request cannot take a consent now',
                    details: { status: 'AUDITED' },
                  },
                },
              },
              outdated: {
                summary: 'The text changed',
                value: {
                  success: false,
                  error: {
                    code: 'OWNER_CONSENT_TEXT_OUTDATED',
                    message: 'The consent text changed; read the current one',
                    details: { textVersion: 'v2' },
                  },
                },
              },
              unavailable: {
                summary: 'Nothing to offer',
                value: {
                  success: false,
                  error: {
                    code: 'OWNER_CONSENT_UNAVAILABLE',
                    message: 'This check cannot be offered to a studio',
                  },
                },
              },
            },
          },
        },
      },
      '429': 'PublicRateLimited',
      '503': 'ChecksUnavailable',
    },
  },
  {
    method: 'post',
    path: '/public/withdrawals/lookup',
    tag: 'Owner check',
    operationId: 'lookupOwnerWithdrawal',
    summary: 'Show the state of a consent behind a withdrawal link',
    description: lines(
      'Public (REV-258). The withdrawal token from the emailed link (`/check/withdraw#<token>`) is the credential. It goes',
      'in the **body**, never the path, so it never reaches an access log (REV-259). **The view token cannot withdraw**: it',
      'is refused here, because its holder may not be the owner. Uses the withdrawal limiter (`owner-withdrawal-ip`,',
      '`PUBLIC_VIEW_RATE_LIMIT`, 120 per `PUBLIC_CHECK_RATE_WINDOW_SECONDS`, 3600 s; a separate budget, so a link keeps working for an owner who used up the',
      'check budget). Changes nothing.',
    ),
    public: true,
    body: {
      required: true,
      schema: OwnerWithdrawalTokenSchema,
      example: { token: 'Hn4Wc7yT1uQ9dB3zK6mR0xJ5pL8vE2aGfS1oN4iU7tY' },
    },
    responses: {
      '200': {
        description: 'The state of the consent',
        headers: {
          'RateLimit-Limit': { ref: 'RateLimitLimit' },
          'RateLimit-Remaining': { ref: 'RateLimitRemaining' },
        },
        content: {
          'application/json': {
            schema: wire.envelope(OwnerWithdrawalViewWireSchema),
            example: {
              success: true,
              data: {
                state: 'CONSENTED',
                domain: 'smile-dental.example',
                consentedAt: '2026-12-10T10:40:00.000Z',
              },
            },
          },
        },
      },
      '400': 'OwnerWithdrawalInvalid',
      '429': 'PublicRateLimited',
      '503': 'ChecksUnavailable',
    },
  },
  {
    method: 'post',
    path: '/public/withdrawals',
    tag: 'Owner check',
    operationId: 'withdrawOwnerConsent',
    summary: 'Withdraw the consent',
    description: lines(
      'Public (REV-258). Same credential, body and limiter as `POST /public/withdrawals/lookup`: only the token of the',
      'emailed link, in the body. After a withdrawal no studio contacts the owner through Revamp. A repeat is the same',
      '`200` and writes nothing.',
      '',
      'The answer never says whether a right ended, a refund was written or a lot was withdrawn.',
    ),
    public: true,
    body: {
      required: true,
      schema: OwnerWithdrawalTokenSchema,
      example: { token: 'Hn4Wc7yT1uQ9dB3zK6mR0xJ5pL8vE2aGfS1oN4iU7tY' },
    },
    responses: {
      '200': {
        description: 'The consent is withdrawn',
        headers: {
          'RateLimit-Limit': { ref: 'RateLimitLimit' },
          'RateLimit-Remaining': { ref: 'RateLimitRemaining' },
        },
        content: {
          'application/json': {
            schema: wire.envelope(OwnerWithdrawalViewWireSchema),
            example: {
              success: true,
              data: {
                state: 'WITHDRAWN',
                domain: 'smile-dental.example',
                consentedAt: '2026-12-10T10:40:00.000Z',
                withdrawnAt: '2026-12-11T08:05:00.000Z',
              },
            },
          },
        },
      },
      '400': 'OwnerWithdrawalInvalid',
      '409': {
        description:
          '`OWNER_WITHDRAWAL_NOT_ALLOWED`: the request has no consent to withdraw; `details.status`',
        content: {
          'application/json': {
            schema: ErrorResponseWireSchema,
            example: {
              success: false,
              error: {
                code: 'OWNER_WITHDRAWAL_NOT_ALLOWED',
                message: 'This request has no consent to withdraw',
                details: { status: 'CONFIRMED' },
              },
            },
          },
        },
      },
      '429': 'PublicRateLimited',
      '503': 'ChecksUnavailable',
    },
  },
  {
    method: 'post',
    path: '/public/confirm',
    tag: 'Owner check',
    operationId: 'confirmOwnerAddress',
    summary: "Confirm the owner's address",
    description: lines(
      'Public (REV-255). The single-use confirmation token from the emailed link is the credential; it goes in the body.',
      'Uses the view limiter (`public-view-ip`, `PUBLIC_VIEW_RATE_LIMIT`, 120 per `PUBLIC_CHECK_RATE_WINDOW_SECONDS`, 3600 s). The request moves to',
      "`CONFIRMED` and the owner's prototype is queued; a queue failure never fails the confirmation (the owner can",
      'retry the prototype with `POST /public/checks/{viewToken}/preview/retry`).',
    ),
    public: true,
    body: {
      required: true,
      schema: ConfirmOwnerAddressSchema,
      example: { token: 'Vm2Xb9rD5tK1cY7nQ3eW8uJ4hL0pA6sGzF1oI2iU5tE' },
    },
    responses: {
      '200': {
        description: 'The address is confirmed',
        headers: {
          'RateLimit-Limit': { ref: 'RateLimitLimit' },
          'RateLimit-Remaining': { ref: 'RateLimitRemaining' },
        },
        content: {
          'application/json': {
            schema: wire.envelope(
              z.object({
                status: z.enum(['CONFIRMED']),
              }),
            ),
            example: { success: true, data: { status: 'CONFIRMED' } },
          },
        },
      },
      '400': {
        description: lines(
          '`VALIDATION_ERROR`, or `OWNER_CONFIRMATION_INVALID`: the link is unknown, expired, already used or in the wrong',
          'state (one answer for all of them, so the link reveals nothing)',
        ),
        content: {
          'application/json': {
            schema: ErrorResponseWireSchema,
            examples: {
              invalid: {
                summary: 'The link is not valid',
                value: {
                  success: false,
                  error: {
                    code: 'OWNER_CONFIRMATION_INVALID',
                    message: 'This confirmation link is not valid',
                  },
                },
              },
            },
          },
        },
      },
      '429': 'PublicRateLimited',
      '503': 'ChecksUnavailable',
    },
  },
];
