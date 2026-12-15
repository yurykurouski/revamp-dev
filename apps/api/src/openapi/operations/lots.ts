import { z } from 'zod';
import {
  ErrorResponseWireSchema,
  LotListingQuerySchema,
  MaskedLotWireSchema,
  ReleaseScheduleWireSchema,
  wire,
} from '@revamp/validation';
import { lines, queryParameters } from '../define.js';
import type { OperationDef } from '../types.js';

export const lotOperations: OperationDef[] = [
  {
    method: 'get',
    path: '/lots',
    tag: 'Lots',
    operationId: 'listMaskedLots',
    summary: 'Open lots as a studio may see them before buying',
    description: lines(
      'Every studio member, viewers included (REV-233). Lists `OPEN` lots whose `releaseAt` has passed, newest first',
      '(`releaseAt` descending, then `_id`). Nothing that identifies the business is returned: an item is parsed',
      'with a strict allow-list schema, and a field outside it would answer `500` instead of being sent. Signals are',
      'levels (`low` below one third of the need, `medium` below two thirds, else `high`), `releaseAt` is cut to',
      'the minute, and the price is rounded to `LOT_PRICE_STEP_CENTS`.',
      '',
      'A group of (`niche`, `city`, `band`) with fewer than `LOT_LISTING_MIN_GROUP` (3) listed lots is withheld.',
      'Groups are case-insensitive by city (`Vilnius` and `vilnius` count together); other spelling differences, such as accents, still form separate groups, which hides the lot (fails safe).',
      '',
      'Requests are limited per studio: `LOT_LISTING_RATE_LIMIT` (30) per `LOT_LISTING_RATE_WINDOW_SECONDS` (60),',
      'a fixed window in Redis. The query is validated first, so a `400` uses no budget. When the limit store does',
      'not answer within 500 ms the request is refused with `503 LISTINGS_UNAVAILABLE`.',
    ),
    parameters: queryParameters(LotListingQuerySchema, {
      city: 'Case-insensitive, matched against the whole city name',
    }),
    responses: {
      '200': {
        description: 'A page of masked lots',
        headers: {
          'RateLimit-Limit': { ref: 'RateLimitLimit' },
          'RateLimit-Remaining': { ref: 'RateLimitRemaining' },
        },
        content: {
          'application/json': {
            schema: wire.envelope(
              z.object({
                items: z.array(MaskedLotWireSchema),
                total: wire
                  .integer()
                  .describe('Listed lots matching the filters; withheld groups are not counted'),
                page: wire.integer(),
                limit: wire.integer(),
              }),
            ),
          },
        },
      },
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '429': {
        description:
          '`RATE_LIMITED`: the studio used its requests for this window; `details.retryAfterSeconds`',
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
                details: { retryAfterSeconds: 12 },
              },
            },
          },
        },
      },
      '503': {
        description:
          '`LISTINGS_UNAVAILABLE`: the limit store (Redis) is not ready or did not answer in 500 ms; the request is refused, not let through',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
    },
  },
  {
    method: 'get',
    path: '/lots/releases',
    tag: 'Lots',
    operationId: 'getReleaseSchedule',
    summary: 'When lots open',
    description: lines(
      'Every studio member, viewers included (REV-237); not rate limited. Lots open for every studio at once, at',
      'fixed hours of the day in UTC (`LOT_RELEASE_HOURS_UTC`, default 9 and 17, minute 0). Returns the hours and the',
      'next 6 slots. A lot is invisible in `GET /lots` and cannot be reserved before its slot.',
    ),
    responses: {
      '200': {
        description: 'The release hours and the next slots',
        content: {
          'application/json': {
            schema: wire.envelope(ReleaseScheduleWireSchema),
            example: {
              success: true,
              data: {
                hoursUtc: [9, 17],
                next: [
                  '2026-11-29T17:00:00.000Z',
                  '2026-11-30T09:00:00.000Z',
                  '2026-11-30T17:00:00.000Z',
                ],
              },
            },
          },
        },
      },
      '401': 'Unauthenticated',
    },
  },
];
