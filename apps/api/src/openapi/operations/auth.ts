import {
  AuthContextWireSchema,
  AuthSessionEnvelopeWireSchema,
  ErrorResponseWireSchema,
  LoginSchema,
  RegisterSchema,
  wire,
} from '@revamp/validation';
import { lines } from '../define.js';
import type { OperationDef } from '../types.js';

export const authOperations: OperationDef[] = [
  {
    method: 'post',
    path: '/auth/register',
    tag: 'Auth',
    operationId: 'register',
    summary: 'Create a studio and its owner, or join by invitation',
    description: lines(
      'Without `invitationToken`, creates the studio (`organizationName` is then required) and its owner in one',
      'transaction and signs in. With `invitationToken`, creates the user and a membership with the invited role; the',
      'email must match the invitation and `organizationName` is ignored.',
    ),
    public: true,
    body: {
      required: true,
      schema: RegisterSchema,
      examples: {
        newStudio: {
          summary: 'A new studio',
          value: {
            email: 'owner@studio.example',
            password: 'correct-horse-9',
            organizationName: 'Pixel Studio',
            name: 'Anna',
          },
        },
        invited: {
          summary: 'Joining by invitation',
          value: {
            email: 'operator@studio.example',
            password: 'correct-horse-9',
            invitationToken: 'Zr3x0J9qkM2vT1aYc8LpWq',
          },
        },
      },
    },
    responses: {
      '201': {
        description: 'Account created and signed in',
        content: {
          'application/json': {
            schema: AuthSessionEnvelopeWireSchema,
            example: {
              success: true,
              data: {
                token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiI2NzNm…',
                user: {
                  id: '673f1b2c9d4e5a0012ab34cd',
                  email: 'owner@studio.example',
                  name: 'Anna',
                },
                organization: { id: '673f1b2c9d4e5a0012ab34ce', name: 'Pixel Studio' },
                role: 'owner',
              },
            },
          },
        },
      },
      '400': 'ValidationError',
      '403': {
        description: lines(
          '`INVITATION_EMAIL_MISMATCH` (the invitation is for another address), or `REGISTRATION_CLOSED` (REV-211): the',
          'server runs with `REGISTRATION_MODE=invite` and the body has no `invitationToken`. The closed check runs after',
          'body validation and before the limiter, so a closed attempt uses no budget.',
        ),
        content: {
          'application/json': {
            schema: ErrorResponseWireSchema,
            examples: {
              mismatch: {
                summary: 'The invitation is for another address',
                value: {
                  success: false,
                  error: {
                    code: 'INVITATION_EMAIL_MISMATCH',
                    message: 'This invitation is for another email address',
                  },
                },
              },
              closed: {
                summary: 'Sign-up is closed',
                value: {
                  success: false,
                  error: { code: 'REGISTRATION_CLOSED', message: 'Sign-up is by invitation only' },
                },
              },
            },
          },
        },
      },
      '404': 'InvitationNotFound',
      '409': {
        description: '`EMAIL_TAKEN`: an account with this email exists (any letter case)',
        content: {
          'application/json': {
            schema: ErrorResponseWireSchema,
            example: {
              success: false,
              error: { code: 'EMAIL_TAKEN', message: 'An account with this email already exists' },
            },
          },
        },
      },
      '410': 'InvitationExpired',
      '429': {
        description: lines(
          '`RATE_LIMITED` (REV-211): more than `AUTH_REGISTER_RATE_LIMIT` (5) sign-ups from this address in',
          '`AUTH_REGISTER_RATE_WINDOW_SECONDS` (3600 s); `details.retryAfterSeconds`',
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
                details: { retryAfterSeconds: 2400 },
              },
            },
          },
        },
      },
      '503': {
        description:
          '`AUTH_UNAVAILABLE` (REV-211): the limit store (Redis) is not ready or did not answer in 500 ms; sign-up fails closed',
        content: {
          'application/json': {
            schema: ErrorResponseWireSchema,
            example: {
              success: false,
              error: { code: 'AUTH_UNAVAILABLE', message: 'Sign-up is temporarily unavailable' },
            },
          },
        },
      },
    },
  },
  {
    method: 'post',
    path: '/auth/login',
    tag: 'Auth',
    operationId: 'login',
    summary: 'Sign in with email and password',
    public: true,
    body: {
      required: true,
      schema: LoginSchema,
      example: { email: 'owner@studio.example', password: 'correct-horse-9' },
    },
    responses: {
      '200': {
        description: 'Signed in; the same shape as registration',
        content: { 'application/json': { schema: AuthSessionEnvelopeWireSchema } },
      },
      '400': 'ValidationError',
      '401': {
        description: lines(
          '`INVALID_CREDENTIALS` for a wrong password or an unknown email (the two are not told apart), or',
          '`UNAUTHENTICATED` when the password is right but the user has no studio any more.',
        ),
        content: {
          'application/json': {
            schema: ErrorResponseWireSchema,
            example: {
              success: false,
              error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect' },
            },
          },
        },
      },
      '429': {
        description: lines(
          '`RATE_LIMITED` (REV-211): more than `AUTH_LOGIN_RATE_LIMIT` (20) sign-in attempts from this address in',
          '`AUTH_LOGIN_RATE_WINDOW_SECONDS` (300 s); `details.retryAfterSeconds`. Unlike sign-up, this limiter fails',
          'open: a limit store failure is logged and the request goes on.',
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
                details: { retryAfterSeconds: 120 },
              },
            },
          },
        },
      },
    },
  },
  {
    method: 'get',
    path: '/auth/me',
    tag: 'Auth',
    operationId: 'getCurrentSession',
    summary: 'The signed-in user, studio and role',
    description:
      'The role is read from the membership in the database, not from the token, so a changed role shows at once.',
    responses: {
      '200': {
        description: 'The current session without the token',
        content: { 'application/json': { schema: wire.envelope(AuthContextWireSchema) } },
      },
      '401': 'Unauthenticated',
    },
  },
];
