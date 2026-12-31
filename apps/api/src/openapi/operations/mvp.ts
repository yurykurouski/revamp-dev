import { z } from 'zod';
import {
  EditMvpSchema,
  ErrorResponseWireSchema,
  GenerateMvpSchema,
  LlmProvidersResponseWireSchema,
  MvpProjectWireSchema,
  ObjectIdWireSchema,
  UpdateMvpTokensSchema,
  wire,
} from '@revamp/validation';
import { lines } from '../define.js';
import type { OperationDef } from '../types.js';

export const mvpOperations: OperationDef[] = [
  {
    method: 'get',
    path: '/mvp/providers',
    tag: 'MVP',
    operationId: 'listLlmProviders',
    summary: 'LLM providers and models the generation can use',
    description:
      'Availability comes from the last capability report of the AI worker in Redis; with no recent report every option is unavailable (`workers_offline`).',
    responses: {
      '200': {
        description: 'Providers with their models and availability',
        content: { 'application/json': { schema: wire.envelope(LlmProvidersResponseWireSchema) } },
      },
      '401': 'Unauthenticated',
    },
  },
  {
    method: 'post',
    path: '/mvp/generate',
    tag: 'MVP',
    operationId: 'generateMvp',
    summary: "Generate or regenerate the lead's prototype page",
    description: lines(
      '`auditId` is an audit id or, when the client has none, the lead id. The given audit is used if it is',
      '`COMPLETED`, otherwise the newest completed audit of the lead; a failed audit is never used.',
      '',
      'Generates once from `AUDITED`; a lead that already has an MVP needs `forceRegenerate: true`. Generation is',
      'refused while one runs and once outreach is scheduled or sent. The lead moves to `GENERATING` only if it is still',
      'in the status that was checked, so two requests cannot both start. When the generation cannot be queued',
      '(`503`), the lead goes back to its earlier status.',
      '',
      'A lead whose audit classed the site `COMPLEX` gets the code-built SEO and web-standards offer instead of a page',
      "(REV-124); `forceRedesign: true` (with `forceRegenerate`) asks for the model's redesign anyway.",
    ),
    body: {
      required: true,
      schema: GenerateMvpSchema,
      example: {
        auditId: '6740a1f09d4e5a0012ab35aa',
        forceRegenerate: false,
        provider: 'anthropic',
        operatorLocale: 'en',
      },
    },
    responses: {
      '202': {
        description:
          'Generation queued; poll `GET /leads/{id}` until the lead reaches `NEEDS_APPROVAL`',
        content: {
          'application/json': {
            schema: wire.envelope(
              z.object({
                leadId: ObjectIdWireSchema,
                auditId: ObjectIdWireSchema,
                jobId: z.string().optional(),
                status: z.enum(['GENERATING']),
              }),
              { message: true },
            ),
            example: {
              success: true,
              message: 'MVP generation enqueued successfully',
              data: {
                leadId: '6740a1f09d4e5a0012ab35aa',
                auditId: '6740a1f09d4e5a0012ab35ab',
                jobId: '17',
                status: 'GENERATING',
              },
            },
          },
        },
      },
      '400': {
        description:
          '`VALIDATION_ERROR` (unknown provider, or a model of another provider) or `LLM_PROVIDER_NOT_ALLOWED` (a dev-only provider in production)',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '404': {
        description:
          "`NO_COMPLETED_AUDIT`: the lead has no completed audit (or is not the studio's)",
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
      '409': {
        description: lines(
          '`MVP_ALREADY_GENERATED` (an MVP exists and `forceRegenerate` is not set) or `MVP_GENERATION_NOT_ALLOWED`',
          '(generation running, outreach scheduled or sent, or the lead changed meanwhile); `details.status`.',
        ),
        content: {
          'application/json': {
            schema: ErrorResponseWireSchema,
            example: {
              success: false,
              error: {
                code: 'MVP_ALREADY_GENERATED',
                message: 'This lead already has an MVP. Set forceRegenerate to replace it.',
                details: { status: 'NEEDS_APPROVAL' },
              },
            },
          },
        },
      },
      '503': 'QueueUnavailable',
    },
  },
  {
    method: 'get',
    path: '/mvp/{id}',
    tag: 'MVP',
    operationId: 'getMvp',
    summary: "The MVP project by its id, its lead's id or its preview slug",
    parameters: [
      {
        name: 'id',
        in: 'path',
        required: true,
        description: 'MVP id or lead id (ObjectId), or the preview slug',
        schema: z.string(),
      },
    ],
    responses: {
      '200': {
        description: 'The MVP project with its completeness report and versions',
        content: { 'application/json': { schema: wire.envelope(MvpProjectWireSchema) } },
      },
      '401': 'Unauthenticated',
      '404': 'MvpNotFound',
    },
  },
  {
    method: 'get',
    path: '/mvp/preview/{slug}',
    tag: 'MVP',
    operationId: 'openMvpPreview',
    summary: 'Redirect to the published prototype page',
    description:
      'Public, because an iframe cannot send a header; the slug is the secret. Sets `Content-Security-Policy` and `X-Frame-Options: SAMEORIGIN`.',
    public: true,
    parameters: [{ name: 'slug', in: 'path', required: true, schema: z.string() }],
    responses: {
      '302': {
        description: 'Redirect to `fullPreviewUrl` in the demos bucket',
        headers: { Location: { description: 'undefined', schema: wire.uri() } },
      },
      '404': {
        description: '`PREVIEW_NOT_FOUND`',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
    },
  },
  {
    method: 'post',
    path: '/mvp/{id}/edit',
    tag: 'MVP',
    operationId: 'editMvp',
    summary: "Change the page in the operator's own words",
    description: lines(
      'Synchronous: the API waits up to **420 s** for the `mvp-page-queue` worker. The page model gets the current page',
      'and the instruction and returns the whole page; it is checked like a generation (one retry) and published as a',
      "new version `change`. The lead's status does not change.",
    ),
    parameters: ['MvpIdPath'],
    body: {
      required: true,
      schema: EditMvpSchema,
      example: {
        instruction: 'Move the booking button above the services list',
        operatorLocale: 'en',
      },
    },
    responses: {
      '200': 'MvpPageResult',
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '404': 'MvpOrLeadNotFound',
      '409': 'MvpNotChangeable',
      '502': 'MvpEditFailed',
      '503': 'QueueUnavailable',
      '504': 'MvpEditTimeout',
    },
  },
  {
    method: 'patch',
    path: '/mvp/{id}/tokens',
    tag: 'MVP',
    operationId: 'updateMvpTokens',
    summary: "Set the operator's colors and fonts over the page theme",
    description: lines(
      'Waits up to **120 s**. The stored page is re-finished and re-published with the controls, with no model call',
      'and no new version. Text on `bg` and `surface` must have a contrast of at least 4.5:1; fonts must be one of the',
      'fixed pairings (`MVP_FONT_CHOICES`); `null` removes a group.',
    ),
    parameters: ['MvpIdPath'],
    body: {
      required: true,
      schema: UpdateMvpTokensSchema,
      example: {
        colors: {
          primary: '#0f4c81',
          accent: '#f2a541',
          bg: '#ffffff',
          surface: '#f4f6f8',
          text: '#1b1f24',
        },
        fonts: { heading: 'Poppins', body: 'Inter' },
      },
    },
    responses: {
      '200': 'MvpPageResult',
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '404': 'MvpOrLeadNotFound',
      '409': 'MvpNotChangeable',
      '502': 'MvpEditFailed',
      '503': 'QueueUnavailable',
      '504': 'MvpEditTimeout',
    },
  },
  {
    method: 'post',
    path: '/mvp/{id}/versions/{n}/restore',
    tag: 'MVP',
    operationId: 'restoreMvpVersion',
    summary: 'Re-publish a stored version of the page',
    description: lines(
      'Waits up to **120 s**. Reads `v/<slug>/versions/<n>.html`, checks it against the current audit and publishes it,',
      'with the current colors and fonts, as a new version `restore` (`from: n`). `applied: false, reason: unchanged`',
      'when it is the page already published.',
    ),
    parameters: [
      'MvpIdPath',
      {
        name: 'n',
        in: 'path',
        required: true,
        description: 'Version number (from 1)',
        schema: wire.integer().min(1),
      },
    ],
    responses: {
      '200': 'MvpPageResult',
      '400': 'ValidationError',
      '401': 'Unauthenticated',
      '403': 'Forbidden',
      '404': {
        description: '`MVP_NOT_FOUND`, `LEAD_NOT_FOUND` or `MVP_VERSION_NOT_FOUND`',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
      '409': {
        description:
          '`MVP_PREVIOUS_GENERATOR`, `MVP_EDIT_NOT_ALLOWED`, or `MVP_VERSION_UNUSABLE` (the version no longer fits the audit; `details.problems`)',
        content: { 'application/json': { schema: ErrorResponseWireSchema } },
      },
      '502': 'MvpEditFailed',
      '503': 'QueueUnavailable',
      '504': 'MvpEditTimeout',
    },
  },
];
