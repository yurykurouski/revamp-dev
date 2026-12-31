import { randomUUID } from 'node:crypto';
import { UnrecoverableError, Worker, Job } from 'bullmq';
import { IAiGenerationJobData, IAudit, ILead, IMvpRenderFailure } from '@revamp/shared-types';
import { LeadOfferSchema, decideOffer, leadStatusesInto } from '@revamp/validation';
import { redisConnection } from '../queues/connection.js';
import { QUEUE_NAMES } from '../queues/queue.constants.js';
import { Lead } from '../models/Lead.model.js';
import { findGenerationAudit } from '@revamp/db';
import { pageContext } from '../services/mvp-page-publish.js';
import { pageReviewRenderer } from '../services/mvp-page-review.js';
import { env } from '../config/env.js';
import { MvpPageGenerator, defaultPageGenerator } from '../services/mvp-page-generator.js';
import { addDeployJob } from '../queues/deploy.queue.js';
import { desktopCapture } from '../services/desktop-capture.js';
import { handleGenerationFailure } from './generation-failure.js';
import { assertJobTenant, withTenant } from '../tenant.js';
import { buildStandardsOffer } from '../services/standards-offer.js';

/** A page the model could not make (REV-138): final, so BullMQ does not retry; the code and reason go on the lead */
export class MvpPageUnavailableError extends UnrecoverableError {
  constructor(readonly failure: IMvpRenderFailure) {
    super(failure.message ?? `The model gave no page (${failure.reason})`);
  }
}

export const createAiWorker = (): Worker => {
  const worker = new Worker<IAiGenerationJobData>(
    QUEUE_NAMES.AI_GENERATION,
    async (job: Job<IAiGenerationJobData>) => {
      const {
        leadId,
        auditId,
        forceRegenerate = false,
        forceRedesign = false,
        previousStatus,
        provider,
        model,
        operatorLocale,
      } = job.data;
      console.log(
        `[AiWorker] Designing the MVP page for leadId: ${leadId}, auditId: ${auditId}` +
          (forceRegenerate ? ' (regenerating)' : '') +
          (provider ? ` with ${provider}${model ? `/${model}` : ''}` : ''),
      );

      const lead = await Lead.findById(leadId).exec();
      if (!lead) {
        throw new Error(`Lead ${leadId} not found`);
      }
      // The job's studio must be the lead's, before anything is written (REV-210)
      const tenant = assertJobTenant(job.data.tenantId, lead);

      // The job's audit, else the lead's newest completed one; never a failed or stale audit (REV-55)
      const audit = await findGenerationAudit(leadId, auditId);
      if (!audit) {
        throw new Error(`No completed audit found for lead ${leadId}`);
      }

      // 1. Transition Lead status to GENERATING. A lead that was rejected or moved on since the job was queued is not
      // generated for (REV-62). A job with `previousStatus` comes from the API, which had already moved the lead: any
      // other status means that request was undone, so no model is called for it (REV-317)
      const generating = await Lead.findOneAndUpdate(
        withTenant(tenant, {
          _id: leadId,
          status: previousStatus
            ? ('GENERATING' as const)
            : { $in: leadStatusesInto('GENERATING', { includeSelf: true }) },
        }),
        { $set: { status: 'GENERATING' } },
      ).exec();
      if (!generating) {
        const reason = `Lead ${leadId} is ${lead.status}, which cannot move to GENERATING; skipping generation.`;
        console.warn(`[AiWorker] ${reason}`);
        return { success: false, skipped: true, leadId, reason };
      }

      // 2a. A complex site gets the code-built SEO and web-standards offer instead of a redesign (REV-124). The one
      // place this is decided: every automatic trigger (audit chain, purchase, Add lead, recovery) reaches this worker.
      // A lead that already has an offer keeps its kind, and a regenerate of an MVP made before REV-124 stays a redesign
      const auditData = (audit.toObject ? audit.toObject() : audit) as unknown as IAudit;
      const leadData = (lead.toObject ? lead.toObject() : lead) as unknown as ILead;
      const decision = decideOffer({
        complexity: auditData.siteComplexity,
        forceRedesign,
        currentKind: leadData.offer?.kind ?? (forceRegenerate ? 'redesign' : undefined),
      });
      if (decision.kind === 'standards') {
        const offer = LeadOfferSchema.parse({
          kind: decision.kind,
          reasons: decision.reasons,
          decidedAt: new Date(),
          standards: buildStandardsOffer(leadData, auditData),
        });
        const reviewed = await Lead.findOneAndUpdate(
          withTenant(tenant, { _id: leadId, status: 'GENERATING' as const }),
          {
            $set: { status: 'NEEDS_APPROVAL', offer },
            $unset: { generationError: '', generationFailure: '' },
          },
        ).exec();
        if (!reviewed) {
          console.warn(
            `[AiWorker] Lead ${leadId} left GENERATING while its standards offer was built; its status is unchanged.`,
          );
        }
        console.log(
          `[AiWorker] ${lead.businessName}: standards offer, no redesign (${decision.reasons.join(', ')}); ${offer.standards?.failed.length ?? 0} failed check(s).`,
        );
        return { success: true, leadId, auditId: String(audit._id), offer: 'standards' as const };
      }

      // 2. The model designs the page from the brief code built (no contact values) and the current site's look.
      // The operator's provider/model applies to this job only (REV-32). With MVP_PAGE_SELF_REVIEW the accepted page is
      // rendered, finished, and the model may revise it once (REV-143)
      const { brief, finish } = pageContext(leadData, auditData);
      const screenshot = await desktopCapture(auditData.screenshotUrls?.desktopFull);
      const generator = provider
        ? new MvpPageGenerator({ provider, model })
        : defaultPageGenerator();
      // A Regenerate sends the operator's language; the automatic first generation uses the one the lead was added in (REV-162)
      const locale = operatorLocale ?? leadData.operatorLocale;
      const result = await generator.generate({
        brief,
        ...(screenshot ? { screenshot } : {}),
        ...(locale ? { operatorLocale: locale } : {}),
        ...(env.MVP_PAGE_SELF_REVIEW ? { review: pageReviewRenderer(finish) } : {}),
      });

      if (!result.ok) {
        console.warn(`[AiWorker] No page for lead ${leadId}: ${result.reason}: ${result.message}`);
        // An unreachable model may answer on the job's next attempt; a missing model or a rejected page will not
        if (result.reason === 'call_failed') throw new Error(result.message);
        throw new MvpPageUnavailableError({
          code: 'MVP_PAGE_UNAVAILABLE',
          reason: result.reason,
          message: result.message.slice(0, 300),
          at: new Date(),
        });
      }

      // 3. The deploy job finishes, publishes and measures the page and moves the lead to NEEDS_APPROVAL
      // (Human-In-The-Loop gate). A failed dispatch fails the job, so BullMQ retries it instead of leaving the lead stuck.
      await addDeployJob({
        leadId,
        tenantId: job.data.tenantId,
        auditId: String(audit._id),
        forceRegenerate,
        previousStatus,
        offer: { kind: decision.kind, reasons: decision.reasons, decidedAt: new Date() },
        page: {
          id: randomUUID(),
          html: result.page,
          theme: result.theme,
          grounding: result.grounding,
          kind: 'generate',
          ...(result.changes ? { changes: result.changes } : {}),
        },
        generationSource: {
          // A page always comes from a configured provider: without one the generator answers not_configured
          provider: result.provider!,
          modelUsed: result.modelUsed,
          ...(provider ? { requestedProvider: provider, requestedModel: model } : {}),
        },
      });
      const reviewed = result.review ? `, self-review ${result.review.outcome}` : '';
      console.log(
        `[AiWorker] Page designed for ${lead.businessName} in ${result.attempts} attempt(s)${reviewed}; deploy job dispatched.`,
      );

      return {
        success: true,
        leadId,
        auditId: String(audit._id),
        attempts: result.attempts,
        modelUsed: result.modelUsed,
        grounding: result.grounding.length,
        ...(result.review ? { review: result.review.outcome } : {}),
      };
    },
    {
      connection: redisConnection,
      concurrency: env.AI_CONCURRENCY,
    },
  );

  worker.on('completed', (job) => {
    console.log(`[AiWorker] Job ${job.id} completed.`);
  });

  worker.on('failed', (job, err) => {
    console.error(`[AiWorker] Job ${job?.id} failed:`, err);
    void handleGenerationFailure(job, err, 'content');
  });

  return worker;
};
