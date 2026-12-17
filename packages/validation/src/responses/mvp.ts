import { z } from 'zod';
import { ObjectIdWireSchema, idAlias, dateTime, uri, integer, anyObject } from './common.js';

export const MvpCompletenessSummaryWireSchema = z.object({
  status: z.enum(['verified', 'unverified']),
  score: z.number().min(0).max(100).optional(),
  hasCriticalIssues: z.boolean(),
  criticalIssues: z.array(z.string()),
});

export const MvpPageVersionWireSchema = z.object({
  n: integer().min(1),
  kind: z.enum(['generate', 'change', 'restore']),
  instruction: z.string().optional(),
  from: integer().optional(),
  jobId: z.string().describe('The page job that published the version').optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  storagePath: z.string().meta({ example: 'v/smile-dental-k3v9/versions/2.html' }),
  changes: z
    .array(
      z.object({
        change: z.string(),
        reason: z.string(),
      }),
    )
    .optional(),
  createdAt: dateTime(),
});

export const MvpProjectWireSchema = z
  .object({
    _id: ObjectIdWireSchema,
    id: idAlias(),
    tenantId: ObjectIdWireSchema.optional(),
    leadId: ObjectIdWireSchema,
    auditId: ObjectIdWireSchema,
    previewSlug: z.string(),
    fullPreviewUrl: uri(),
    storageHtmlPath: z.string(),
    comparisonBannerUrl: uri().optional(),
    isPublished: z.boolean(),
    generatedAt: dateTime().optional(),
    generationCount: integer().optional(),
    provider: z.enum(['anthropic', 'openai', 'gemini', 'claude-cli', 'deterministic']).optional(),
    modelUsed: z.string().optional(),
    requestedProvider: z
      .enum(['anthropic', 'openai', 'gemini', 'claude-cli'])
      .describe('The provider the operator picked for this run, when they picked one')
      .optional(),
    requestedModel: z.string().describe('The model the operator picked for this run').optional(),
    completenessReport: anyObject().optional(),
    standards: anyObject().optional(),
    performance: anyObject().optional(),
    page: z.string().describe("The model's raw page with `{{placeholders}}` unfilled").optional(),
    theme: z.record(z.string(), z.string()).optional(),
    controls: z.record(z.string(), z.string()).optional(),
    grounding: z
      .array(anyObject())
      .describe('Facts on the page the original site does not support, for the operator to check')
      .optional(),
    versions: z.array(MvpPageVersionWireSchema).optional(),
    editedAt: dateTime().optional(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  })
  .describe('`IMvpProject` in `@revamp/shared-types`');

export const LlmProvidersResponseWireSchema = z.object({
  defaultProvider: z.enum(['anthropic', 'openai', 'gemini', 'claude-cli']).optional(),
  defaultModel: z.string().optional(),
  workersOnline: z.boolean(),
  providers: z.array(
    z.object({
      id: z.enum(['anthropic', 'openai', 'gemini', 'claude-cli']),
      label: z.string(),
      local: z.boolean(),
      devOnly: z.boolean(),
      models: z.array(
        z.object({
          id: z.string(),
          label: z.string(),
        }),
      ),
      defaultModel: z.string(),
      available: z.boolean(),
      reason: z
        .enum(['missing_api_key', 'cli_not_found', 'dev_only', 'workers_offline'])
        .optional(),
    }),
  ),
});

export const ApprovalResultWireSchema = z.object({
  campaignId: ObjectIdWireSchema,
  leadId: ObjectIdWireSchema,
  jobId: z.string().optional(),
  status: z.enum(['SCHEDULED']),
  delayMs: integer().describe('Random dispatch delay, 15 000–45 000 ms'),
  approvedBy: z.string().optional(),
  approvedAt: dateTime().optional(),
  subject: z.string().optional(),
  preheader: z.string().optional(),
});
