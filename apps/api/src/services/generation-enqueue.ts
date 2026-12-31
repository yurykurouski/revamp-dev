import type { IAiGenerationJobData, LeadStatus } from '@revamp/shared-types';
import { addAiGenerationJob } from '../queues/ai.queue.js';
import { enqueueWithin } from '../queues/bounded-job.js';
import type { TenantScope } from '../data/tenant-scope.js';
import { queueUnavailable } from './queue-unavailable.js';

/** Shown on the lead (`generationError`) after a generation that could not be queued */
export const GENERATION_QUEUE_ERROR =
  'The generation queue was unavailable, so no prototype was generated. Try again in a moment.';

/**
 * Queues a generation whose lead was just moved to GENERATING, or returns the lead to `previousStatus` and throws a
 * 503 AppError (REV-317). The undo only moves a lead still in GENERATING; a job that lands after it is removed, and the
 * AI worker refuses it anyway, so no model is called for an undone request.
 */
export async function enqueueGenerationOrRevert(
  scope: TenantScope,
  data: IAiGenerationJobData & { previousStatus: LeadStatus },
  timeoutMs?: number,
): Promise<{ jobId?: string }> {
  try {
    const job = await enqueueWithin(() => addAiGenerationJob(data), 'Generation queue', timeoutMs);
    return { jobId: job.id };
  } catch (queueError) {
    console.error(`[AiQueue] Could not queue the generation of lead ${data.leadId}:`, queueError);
    try {
      await scope.leads
        .findOneAndUpdate(
          { _id: data.leadId, status: 'GENERATING' },
          { $set: { status: data.previousStatus, generationError: GENERATION_QUEUE_ERROR } },
        )
        .exec();
    } catch (revertError) {
      console.error(`[AiQueue] Could not return lead ${data.leadId}:`, revertError);
    }
    throw queueUnavailable(GENERATION_QUEUE_ERROR, { leadId: data.leadId });
  }
}
