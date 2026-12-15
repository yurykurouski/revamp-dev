import { z } from 'zod';
import {
  ErrorResponseWireSchema,
  ReservationCreatedWireSchema,
  ReservationWireSchema,
  wire,
} from '@revamp/validation';
import { lines } from '../define.js';
import type { OperationDef } from '../types.js';

export const purchaseOperations: OperationDef[] = [
  {
    method: 'post',
    path: '/lots/{id}/reserve',
    tag: 'Purchases',
    operationId: 'reserveLot',
    summary: 'Reserve an open lot and start its payment',
    description: lines(
      'Owner and operator (a viewer gets `403`). In one transaction the lot moves `OPEN` to `RESERVED` and a',
      '`PENDING` reservation is made for `LOT_RESERVATION_MINUTES` (10). A Stripe PaymentIntent is created with the',
      "idempotency key `reserve-<reservationId>`; it accepts cards only (`allowed_payment_method_types: ['card']`, REV-238),",
      "which do 3-D Secure in Stripe's own window, so no return URL is needed. The **client secret is returned once** and is never stored or",
      'logged; confirm the payment in the browser with Stripe.js and the `publishableKey`. The right to contact the',
      'business is granted only by the signed webhook, never by this call. Without Stripe keys the route answers',
      '`503 PAYMENTS_NOT_CONFIGURED` and writes nothing. If Stripe fails, the reservation is canceled and the',
      'answer is `502`.',
      '',
      'A studio holds at most `MAX_PURCHASED_RIGHTS_PER_STUDIO` (10) purchased rights and pending reservations',
      'together. A missing, unreleased, reserved, sold or withdrawn lot, or a business that cannot be bought, all',
      'answer the same `409 LOT_NOT_AVAILABLE`.',
    ),
    parameters: ['ObjectIdPath'],
    responses: {
      '201': {
        description: 'The reservation and the payment to confirm',
        content: { 'application/json': { schema: wire.envelope(ReservationCreatedWireSchema) } },
      },
      '400': 'InvalidId',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '409': {
        description: '`LOT_NOT_AVAILABLE` (one answer for every reason) or `RIGHTS_LIMIT_REACHED`',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
      '502': {
        description:
          '`PAYMENT_PROVIDER_ERROR`: Stripe could not start the payment; the reservation was canceled and the lot is open again',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
      '503': {
        description:
          '`PAYMENTS_NOT_CONFIGURED`: this server has no Stripe keys; nothing was written',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
    },
  },
  {
    method: 'get',
    path: '/reservations/{id}',
    tag: 'Purchases',
    operationId: 'getReservation',
    summary: "The studio's reservation",
    description: lines(
      "Every studio member. Another studio's reservation answers the same `404` as a missing one. While the",
      'reservation is `PENDING` and not over, an owner or operator also gets a `clientSecret` (read from Stripe), so',
      'a reloaded page can pay; a viewer reads the same body without it. `mvpQueued` appears once the reservation is',
      '`SUCCEEDED`. Poll this route after paying: the status changes when the webhook arrives.',
    ),
    parameters: ['ObjectIdPath'],
    responses: {
      '200': {
        description: 'The reservation',
        content: { 'application/json': { schema: wire.envelope(ReservationWireSchema) } },
      },
      '400': 'InvalidId',
      '401': 'Unauthenticated',
      '404': {
        description: "`RESERVATION_NOT_FOUND` (also for another studio's reservation)",
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
      '502': {
        description: '`PAYMENT_PROVIDER_ERROR`: the client secret could not be read from Stripe',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
    },
  },
  {
    method: 'post',
    path: '/reservations/{id}/cancel',
    tag: 'Purchases',
    operationId: 'cancelReservation',
    summary: 'Give a pending reservation up',
    description: lines(
      'Owner and operator. The lot is open again and the PaymentIntent is canceled. A payment that still arrives',
      '(a cancel that failed, or a payment that won the race) is refunded by the webhook with reason `canceled`.',
    ),
    parameters: ['ObjectIdPath'],
    responses: {
      '200': {
        description: 'Canceled',
        content: {
          'application/json': {
            schema: wire.envelope(
              z.object({
                status: z.enum(['CANCELED']),
              }),
            ),
          },
        },
      },
      '400': 'InvalidId',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '404': {
        description: '`RESERVATION_NOT_FOUND`',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
      '409': {
        description: '`RESERVATION_NOT_PENDING`: the reservation already ended or was paid',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
    },
  },
  {
    method: 'post',
    path: '/payments/webhook',
    tag: 'Purchases',
    operationId: 'receiveStripeWebhook',
    summary: "Stripe's event endpoint",
    description: lines(
      '**Public**: Stripe calls it, and the `Stripe-Signature` header is the credential (verified with',
      '`STRIPE_WEBHOOK_SECRET`). The signature covers the exact bytes of the body, so the route reads the body raw;',
      'do not re-serialize it. Subscribe the endpoint to `payment_intent.succeeded`, `payment_intent.payment_failed`,',
      '`payment_intent.canceled`, `refund.updated` and `refund.failed`; other events are acknowledged and ignored.',
      '',
      "`payment_intent.succeeded` moves the reservation to `PAID` and queues a re-check of the business's site",
      "(REV-235); the right is granted after that check (reservation `SUCCEEDED`, lot `SOLD`, the studio's lead, a",
      '`PURCHASE` contact right), or the payment is refunded when the business is invalid. A replayed event changes',
      'nothing. A payment that',
      'cannot be granted (expired or canceled reservation, withdrawn lot, opt-out, a different amount, a refused',
      'right) is refunded; `refund.updated` marks it `REFUNDED` only when Stripe reports success, and',
      '`refund.failed` leaves it `REFUNDING` (no automatic retry of a failed refund yet). When handling fails the route answers `5xx`, and Stripe',
      'retries.',
    ),
    public: true,
    parameters: [
      {
        name: 'Stripe-Signature',
        in: 'header',
        required: true,
        description: "Stripe's signature of the raw body",
        schema: z.string(),
      },
    ],
    body: {
      required: true,
      description: 'A Stripe event, exactly as Stripe sent it',
      schema: wire.anyObject(),
    },
    responses: {
      '200': 'Ok',
      '400': {
        description:
          '`INVALID_WEBHOOK_SIGNATURE`: the signature is missing or does not match the body',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
      '503': {
        description: '`PAYMENTS_NOT_CONFIGURED`: this server has no Stripe keys',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
    },
  },
];
