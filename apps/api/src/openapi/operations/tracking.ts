import { z } from 'zod';
import { MvpTrackEventSchema, wire } from '@revamp/validation';
import { lines } from '../define.js';
import type { OperationDef } from '../types.js';

export const trackingOperations: OperationDef[] = [
  {
    method: 'get',
    path: '/track/open/{token}.gif',
    tag: 'Tracking',
    operationId: 'trackEmailOpen',
    summary: 'Email open pixel (lead → OPENED)',
    description:
      'Public. Always answers the 1×1 transparent GIF with no-cache headers; an unknown token moves no lead. Also served at `/track/open/{token}`.',
    public: true,
    parameters: ['TrackingToken'],
    responses: {
      '200': {
        description: '43-byte transparent GIF',
        content: { 'image/gif': { schema: wire.formatted('binary') } },
      },
      '429': 'TrackRateLimited',
    },
  },
  {
    method: 'get',
    path: '/track/click/{token}',
    tag: 'Tracking',
    operationId: 'trackEmailClick',
    summary: 'Link in the email (lead → CLICKED), redirects to the prototype',
    public: true,
    parameters: ['TrackingToken'],
    responses: {
      '302': {
        description: 'Redirect to the published prototype',
        headers: { Location: { description: 'undefined', schema: wire.uri() } },
      },
      '429': 'TrackRateLimited',
    },
  },
  {
    method: 'post',
    path: '/track/mvp-event',
    tag: 'Tracking',
    operationId: 'trackMvpEvent',
    summary: 'Beacon from the published prototype page',
    description: lines(
      'Public; sent with `navigator.sendBeacon` by `revamp-tracker.js`. The lead moves to `ENGAGED` on a dwell time of',
      'at least 30 s or on a CTA or booking interaction. Allowed origins: the dashboard, the demos storage and `https://{PREVIEW_DOMAIN}`.',
    ),
    public: true,
    body: {
      required: true,
      schema: MvpTrackEventSchema,
      example: {
        trackingToken: '3f9c1e0a7b2d4c58a61e0f4b9d2c7a11',
        eventType: 'dwell_time',
        dwellTimeSeconds: 42,
      },
    },
    responses: {
      '200': {
        description: 'Recorded',
        content: {
          'application/json': {
            schema: z.object({
              success: z.literal(true),
              engaged: z.boolean().describe('Whether this event moved the lead to ENGAGED'),
            }),
          },
        },
      },
      '400': 'ValidationError',
      '429': 'TrackRateLimited',
    },
  },
  {
    method: 'get',
    path: '/track/unsubscribe/{token}',
    tag: 'Tracking',
    operationId: 'showUnsubscribePage',
    summary: 'Unsubscribe confirmation page (changes nothing)',
    description:
      'Mail scanners open every link in an email, so a GET never unsubscribes (RFC 8058); the page posts back to the same URL.',
    public: true,
    parameters: ['TrackingToken'],
    responses: {
      '200': {
        description: 'HTML confirmation page (or "You are unsubscribed" when already done)',
        content: { 'text/html': { schema: z.string() } },
      },
      '404': {
        description: 'HTML page "Link not recognised"',
        content: { 'text/html': { schema: z.string() } },
      },
      '429': 'TrackRateLimited',
    },
  },
  {
    method: 'post',
    path: '/track/unsubscribe/{token}',
    tag: 'Tracking',
    operationId: 'unsubscribe',
    summary: 'One-click unsubscribe (RFC 8058)',
    description: lines(
      'Lead and campaign → `UNSUBSCRIBED`. The opt-out then applies to every studio (REV-227): the business is opted',
      "out, a SHA-256 hash of the recipient address is stored (never the address), the business's contact right ends,",
      "every studio's lead for the business moves to `UNSUBSCRIBED` and their unsent campaigns are closed. The answer is",
      'the same as before and reveals no other studio. Idempotent: a repeat completes an interrupted opt-out and',
      'changes nothing else; an unknown token changes nothing.',
    ),
    public: true,
    parameters: ['TrackingToken'],
    body: {
      contentType: 'application/x-www-form-urlencoded',
      schema: z.object({
        'List-Unsubscribe': z.enum(['One-Click']).optional(),
      }),
    },
    responses: {
      '200': {
        description: 'HTML page "You are unsubscribed"',
        content: { 'text/html': { schema: z.string() } },
      },
      '404': {
        description: 'HTML page "Link not recognised"',
        content: { 'text/html': { schema: z.string() } },
      },
      '429': 'TrackRateLimited',
    },
  },
  {
    method: 'get',
    path: '/track/revamp-tracker.js',
    tag: 'Tracking',
    operationId: 'getTrackerScript',
    summary: 'Tracking script loaded by the prototype pages',
    description:
      '`Cross-Origin-Resource-Policy: cross-origin` so a page served from the storage host can load it; cached for 1 hour.',
    public: true,
    responses: {
      '200': {
        description: 'JavaScript',
        content: { 'application/javascript': { schema: z.string() } },
      },
    },
  },
];
