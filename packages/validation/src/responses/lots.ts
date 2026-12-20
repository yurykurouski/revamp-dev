import { z } from 'zod';
import { ObjectIdWireSchema, dateTime, integer, lines } from './common.js';
import { NicheWireSchema } from './leads.js';

export const LotStatusWireSchema = z
  .enum(['DRAFT', 'OPEN', 'RESERVED', 'SOLD', 'WITHDRAWN'])
  .describe(
    lines(
      '`DRAFT` to `OPEN` or `WITHDRAWN`; `OPEN` to `RESERVED` or `WITHDRAWN`; `RESERVED` to `OPEN`, `SOLD` or',
      '`WITHDRAWN`; `SOLD` and `WITHDRAWN` are final (`LOT_TRANSITIONS`)',
    ),
  );

export const LotWireSchema = z
  .object({
    _id: ObjectIdWireSchema,
    businessId: ObjectIdWireSchema,
    auditId: ObjectIdWireSchema,
    niche: NicheWireSchema,
    city: z.string().max(100),
    priceCents: integer()
      .min(0)
      .describe('The audit price in minor units of `currency`, fixed when the lot is made'),
    currentPriceCents: integer()
      .min(0)
      .describe(
        'Only in `GET /admin/lots`, only for `OPEN` lots with `releaseAt` passed (REV-242): the audit price lowered once per release slot since `releaseAt`',
      )
      .optional(),
    currency: z.string().meta({ example: 'EUR' }),
    band: z.enum(['A', 'B', 'C', 'D']).describe('A is the strongest case for a redesign'),
    need: z.number().min(0).max(1),
    priceSignals: z.array(
      z.object({
        signal: z.string(),
        value: z.number(),
        need: z.number(),
        weight: z.number(),
      }),
    ),
    status: LotStatusWireSchema,
    releaseAt: dateTime().optional(),
    withdrawnAt: dateTime().optional(),
    withdrawReason: z
      .enum([
        'admin',
        'claimed_by_studio',
        'opted_out',
        'invalid_business',
        'superseded_by_inbound',
      ])
      .optional(),
    origin: z
      .enum(['PLATFORM', 'INBOUND'])
      .describe(
        "REV-257: `INBOUND` for a lot made from an owner's consent; absent on lots made before it (read as `PLATFORM`)",
      )
      .optional(),
    ownerRequestId: ObjectIdWireSchema.describe(
      "REV-257: the owner's request an `INBOUND` lot was made from",
    ).optional(),
    live: z
      .boolean()
      .describe(
        'True while the lot is `DRAFT`, `OPEN` or `RESERVED`; absent after `SOLD` or `WITHDRAWN`',
      )
      .optional(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  })
  .describe(
    '`ILot` in `@revamp/shared-types`. A priced offer of one business and its audit; the platform owns it until a studio buys it.',
  );

export const MaskedLotWireSchema = z
  .object({
    id: ObjectIdWireSchema,
    niche: NicheWireSchema,
    city: z.string().max(100),
    band: z.enum(['A', 'B', 'C', 'D']),
    priceCents: integer()
      .min(0)
      .describe(
        'The current price (REV-242): the audit price lowered by `LOT_PRICE_DECAY_PERCENT` per release slot since `releaseAt`, rounded to `LOT_PRICE_STEP_CENTS`',
      ),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .meta({ example: 'EUR' }),
    releaseAt: dateTime().describe('Truncated to the minute'),
    signals: z
      .array(
        z
          .object({
            signal: z.enum(['siteEra', 'accessibility', 'standards', 'lcp']),
            level: z.enum(['low', 'medium', 'high']),
          })
          .strict(),
      )
      .max(4),
    verifiedOwnerRequest: z
      .boolean()
      .describe(
        'REV-257: the owner asked to be contacted; says nothing that identifies the business',
      ),
    offer: z
      .enum(['redesign', 'standards'])
      .describe(
        'REV-124: what the buyer gets, `standards` (SEO and web-standards fixes, no prototype) for a lot whose audit classed the site `COMPLEX`, else `redesign`; the class and its reasons are never listed',
      ),
  })
  .strict()
  .describe(
    '`IMaskedLot` in `@revamp/shared-types`. The only shape of a listed lot (strict `MaskedLotSchema`): no business, audit, name, domain, contact or exact measurement.',
  );

export const ReleaseScheduleWireSchema = z
  .object({
    hoursUtc: z.array(integer().min(0).max(23)).meta({ example: [9, 17] }),
    next: z.array(dateTime()).describe('The next 6 slots, ascending'),
  })
  .describe(
    '`IReleaseSchedule` in `@revamp/shared-types`. The fixed UTC hours lots open at and the next slots.',
  );

export const InterestWireSchema = z
  .object({
    id: ObjectIdWireSchema,
    niche: NicheWireSchema,
    city: z.string().min(1).max(100).describe('The spelling the studio typed'),
    createdAt: dateTime(),
  })
  .describe(
    "`IInterest` in `@revamp/shared-types`. A studio's private interest in a niche and a city.",
  );

export const InterestDemandWireSchema = z
  .object({
    niche: NicheWireSchema,
    city: z.string().describe("The oldest spelling stored (one studio's text)"),
    studios: integer().min(1),
  })
  .describe(
    '`IInterestDemand`. Studios interested in a niche and a city, each counted once; names none.',
  );

export const ReservationCreatedWireSchema = z
  .object({
    reservationId: ObjectIdWireSchema,
    clientSecret: z
      .string()
      .describe('The PaymentIntent client secret; confirm the payment with Stripe.js'),
    publishableKey: z.string().describe('Stripe publishable key (when configured)').optional(),
    expiresAt: dateTime().describe('When the reservation ends if unpaid'),
    amountCents: integer()
      .min(0)
      .describe('The current price of the lot (REV-242): the amount of the PaymentIntent'),
    currency: z.string().meta({ example: 'EUR' }),
  })
  .describe(
    '`IReserveLotResponse` in `@revamp/shared-types`. The client secret is shown once and never stored.',
  );

export const ReservationWireSchema = z
  .object({
    id: ObjectIdWireSchema,
    lotId: ObjectIdWireSchema,
    status: z.enum([
      'PENDING',
      'PAID',
      'SUCCEEDED',
      'EXPIRED',
      'CANCELED',
      'REFUNDING',
      'REFUNDED',
    ]),
    expiresAt: dateTime(),
    amountCents: integer().min(0),
    currency: z.string().meta({ example: 'EUR' }),
    leadId: ObjectIdWireSchema.describe("The studio's lead").optional(),
    refundReason: z
      .enum([
        'expired',
        'canceled',
        'lot_unavailable',
        'right_refused',
        'opted_out',
        'invalid_business',
        'verification_failed',
      ])
      .describe('Why the payment was refunded instead of granting a right')
      .optional(),
    invalidReason: z
      .enum(['unreachable', 'closed', 'redesigned', 'blocked'])
      .describe(
        'With `refundReason: invalid_business`: why the re-check judged the business invalid',
      )
      .optional(),
    mvpQueued: z
      .boolean()
      .describe('Only when `SUCCEEDED`: whether MVP generation was queued for the bought lead')
      .optional(),
    clientSecret: z
      .string()
      .describe('Only to an owner or operator, while `PENDING` and not over')
      .optional(),
  })
  .describe(
    lines(
      '`IReservationView` in `@revamp/shared-types`. `PENDING` to `PAID`, `EXPIRED` or `CANCELED`; `PAID` (payment',
      "received, the business's site is being re-checked, no right yet) to `SUCCEEDED` or `REFUNDING`; `EXPIRED` and",
      '`CANCELED` to `REFUNDING` when a payment still arrives; `REFUNDING` to `REFUNDED`.',
    ),
  );
