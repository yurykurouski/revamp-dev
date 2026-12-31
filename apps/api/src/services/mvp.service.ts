import mongoose from 'mongoose';
import { canChangeMvpLayout, mvpGenerationMode } from '@revamp/validation';
import type { z } from 'zod';
import type { EditMvpSchema, GenerateMvpSchema, UpdateMvpTokensSchema } from '@revamp/validation';
import { bySecret, tenantIdOf, type TenantScope } from '../data/tenant-scope.js';
import { findGenerationAudit } from './audit-lookup.js';
import { queueUnavailable } from './queue-unavailable.js';
import { enqueueGenerationOrRevert } from './generation-enqueue.js';
import {
  MVP_PAGE_CHANGE_WAIT_MS,
  MVP_PAGE_PUBLISH_WAIT_MS,
  runMvpPageJob,
} from '../queues/mvp-page.queue.js';
import { AppError } from '../middlewares/errorHandler.js';
import { redisConnection } from '../queues/connection.js';
import { getLlmProviders } from './llm-providers.service.js';
import { env } from '../config/env.js';
import { IMvpPageJobData, IMvpPageVersion, findLlmProvider } from '@revamp/shared-types';

export type GenerateMvpInput = z.input<typeof GenerateMvpSchema>;
export type EditMvpInput = z.infer<typeof EditMvpSchema>;
export type UpdateMvpTokensInput = z.infer<typeof UpdateMvpTokensSchema>;

type PageChangeJob = Omit<IMvpPageJobData, 'deadline' | 'mvpProjectId' | 'tenantId'>;

export class MvpService {
  /** LLM providers/models for MVP generation and whether each can run (REV-32) */
  static async listProviders() {
    return getLlmProviders(redisConnection, env.NODE_ENV);
  }

  /**
   * Claims the lead for generation and enqueues the job (REV-31, REV-55, REV-62); a job that cannot be queued returns the
   * lead (REV-317).
   */
  static async generate(
    scope: TenantScope,
    input: GenerateMvpInput,
  ): Promise<{ leadId: string; auditId: string; jobId: string | undefined; status: 'GENERATING' }> {
    const { auditId, leadId, forceRegenerate, forceRedesign, provider, model, operatorLocale } =
      input;

    if (provider && findLlmProvider(provider)?.devOnly && env.NODE_ENV === 'production') {
      throw new AppError(
        400,
        'LLM_PROVIDER_NOT_ALLOWED',
        `Provider "${provider}" is not available in production`,
      );
    }

    // A lead can have several audits (one per retry); never build from a failed or stale one (REV-55)
    // The lead comes with the audit (REV-208): a lead that took another studio's audit is not the audit's lead
    const found = await findGenerationAudit(scope, auditId, leadId);

    if (!found) {
      throw new AppError(404, 'NO_COMPLETED_AUDIT', 'No completed audit found for this lead');
    }
    const { audit, lead } = found;

    // REV-31: generate once from AUDITED; regenerating needs forceRegenerate and is never
    // allowed once outreach is scheduled or dispatched (Human-In-The-Loop)
    const mode = mvpGenerationMode(lead.status);
    if (mode === 'blocked') {
      throw new AppError(
        409,
        'MVP_GENERATION_NOT_ALLOWED',
        `MVP generation is not allowed while the lead is ${lead.status}`,
        {
          status: lead.status,
        },
      );
    }
    if (mode === 'regenerate' && !forceRegenerate) {
      throw new AppError(
        409,
        'MVP_ALREADY_GENERATED',
        'This lead already has an MVP. Set forceRegenerate to replace it.',
        {
          status: lead.status,
        },
      );
    }

    // Only if the lead is still in the status checked above, so two requests can't both start (REV-62)
    const previousStatus = lead.status;
    const claimed = await scope.leads
      .findOneAndUpdate(
        { _id: lead._id, status: previousStatus },
        {
          $set: { status: 'GENERATING' },
          $unset: { generationError: '', generationFailure: '' },
        },
      )
      .exec();
    if (!claimed) {
      throw new AppError(
        409,
        'MVP_GENERATION_NOT_ALLOWED',
        'The lead changed while generation was being queued; try again',
      );
    }

    const { jobId } = await enqueueGenerationOrRevert(scope, {
      leadId: lead._id.toString(),
      tenantId: tenantIdOf(scope),
      auditId: audit._id.toString(),
      forceRegenerate: mode === 'regenerate',
      previousStatus,
      ...(forceRedesign ? { forceRedesign: true } : {}),
      ...(provider ? { provider, ...(model ? { model } : {}) } : {}),
      ...(operatorLocale ? { operatorLocale } : {}),
    });

    return {
      leadId: lead._id.toString(),
      auditId: audit._id.toString(),
      jobId,
      status: 'GENERATING',
    };
  }

  /**
   * Lookup by ID, leadId, or slug. Never by audit id: several studios' MVPs can be built from one shared audit
   * (REV-208)
   */
  static async findMvp(scope: TenantScope, id: string) {
    let project = null;

    if (id && mongoose.Types.ObjectId.isValid(id)) {
      project = await scope.mvps.findOne({ $or: [{ _id: id }, { leadId: id }] }).exec();
    } else if (id) {
      project = await scope.mvps.findOne({ previewSlug: id }).exec();
    }

    if (!project) {
      throw new AppError(404, 'MVP_NOT_FOUND', 'MVP not found');
    }
    return project;
  }

  /** The full preview URL of an MVP by its secret slug */
  static async previewUrl(slug: string): Promise<string> {
    const project = await bySecret.mvpBySlug(slug).exec();
    if (project) {
      return project.fullPreviewUrl;
    }
    throw new AppError(404, 'PREVIEW_NOT_FOUND', 'Preview not found');
  }

  /**
   * The MVP a change applies to (REV-139): a page the model designed, whose lead is still in review. A change
   * re-publishes the page, so the rule of a regeneration applies: never while one runs, nor once outreach is scheduled
   * or sent (HITL).
   */
  static async loadChangeableMvp(scope: TenantScope, id: string) {
    if (!mongoose.Types.ObjectId.isValid(id)) {
      throw new AppError(
        400,
        'INVALID_ID',
        'A valid 24-character hexadecimal ObjectId is required',
      );
    }
    const project = await scope.mvps.findById(id).exec();
    if (!project) {
      throw new AppError(404, 'MVP_NOT_FOUND', 'MVP not found');
    }
    if (!project.page) {
      throw new AppError(
        409,
        'MVP_PREVIOUS_GENERATOR',
        'This MVP was made by the previous generator: only a regeneration applies to it',
      );
    }
    const lead = await scope.leads.findById(project.leadId).exec();
    if (!lead) {
      throw new AppError(404, 'LEAD_NOT_FOUND', 'Associated lead not found');
    }
    if (!canChangeMvpLayout(lead.status)) {
      throw new AppError(
        409,
        'MVP_EDIT_NOT_ALLOWED',
        `The MVP cannot be changed while the lead is ${lead.status}`,
        { status: lead.status },
      );
    }
    return project;
  }

  /**
   * Runs a change on the workers and returns its result and the MVP as saved after it (REV-85, REV-139). Nothing is
   * published when the model gave no page or a version no longer fits the audit; the reason is thrown.
   */
  static async runPageChange(scope: TenantScope, id: string, job: PageChangeJob, waitMs: number) {
    const outcome = await runMvpPageJob(
      { mvpProjectId: id, tenantId: tenantIdOf(scope), ...job },
      waitMs,
    );
    if (outcome.status === 'unavailable') {
      throw queueUnavailable(
        outcome.maybeQueued
          ? 'The queue did not answer. The change may still be published: reload the MVP before trying again.'
          : 'The queue is unavailable, so the change was not applied. Try again in a moment.',
      );
    }
    if (outcome.status === 'timeout') {
      if (outcome.running) {
        throw new AppError(
          504,
          'MVP_EDIT_TIMEOUT',
          'The change is taking longer than expected and may still be published. Reload the MVP in a minute before trying again.',
        );
      }
      throw new AppError(
        504,
        'MVP_EDIT_TIMEOUT',
        'The change took too long and was not applied. Check that the workers are running, then try again.',
      );
    }
    if (outcome.status === 'failed') {
      throw new AppError(502, 'MVP_EDIT_FAILED', `The change was not applied: ${outcome.reason}`);
    }
    const result = outcome.result;
    if (!result.applied && result.reason === 'unusable_version') {
      throw new AppError(409, 'MVP_VERSION_UNUSABLE', result.message, {
        problems: result.problems ?? [],
      });
    }
    if (!result.applied && result.reason !== 'unchanged') {
      throw new AppError(502, 'MVP_EDIT_FAILED', `The change was not applied: ${result.message}`, {
        reason: result.reason,
        ...(result.problems ? { problems: result.problems } : {}),
      });
    }
    const mvp = await scope.mvps.findById(id).exec();
    return { result, mvp };
  }

  /** The operator describes a change in their own words; the model returns the whole page with it (REV-139) */
  static async changePage(scope: TenantScope, id: string, input: EditMvpInput) {
    await MvpService.loadChangeableMvp(scope, id);
    const { instruction, operatorLocale } = input;
    return MvpService.runPageChange(
      scope,
      id,
      { action: 'change', instruction, ...(operatorLocale ? { operatorLocale } : {}) },
      MVP_PAGE_CHANGE_WAIT_MS,
    );
  }

  /** The operator's palette and fonts over the model's theme (REV-139); no model call, no version */
  static async updateTokens(scope: TenantScope, id: string, controls: UpdateMvpTokensInput) {
    await MvpService.loadChangeableMvp(scope, id);
    return MvpService.runPageChange(
      scope,
      id,
      { action: 'controls', controls },
      MVP_PAGE_PUBLISH_WAIT_MS,
    );
  }

  /** Re-publishes a stored version of the page as a new version (REV-139) */
  static async restoreVersion(scope: TenantScope, id: string, n: number) {
    const project = await MvpService.loadChangeableMvp(scope, id);
    if (!((project.versions ?? []) as IMvpPageVersion[]).some((v) => v.n === n)) {
      throw new AppError(404, 'MVP_VERSION_NOT_FOUND', `Version ${n} of this MVP is not stored`);
    }
    return MvpService.runPageChange(
      scope,
      id,
      { action: 'restore', version: n },
      MVP_PAGE_PUBLISH_WAIT_MS,
    );
  }
}
