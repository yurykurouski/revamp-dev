import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MvpService } from '../mvp.service.js';
import { Lead } from '../../models/Lead.model.js';
import { MvpProject } from '../../models/MvpProject.model.js';
import { findGenerationAudit } from '../audit-lookup.js';
import { addAiGenerationJob } from '../../queues/ai.queue.js';
import { runMvpPageJob } from '../../queues/mvp-page.queue.js';
import { scopeFor } from '../../data/tenant-scope.js';
import { env } from '../../config/env.js';
import { findLlmProvider } from '@revamp/shared-types';

vi.mock('../../data/tenant-scope.js', async () =>
  (await import('../../__tests__/scope-passthrough.js')).tenantScopeMock(),
);
vi.mock('@revamp/shared-types', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@revamp/shared-types')>()),
  findLlmProvider: vi.fn(),
}));
vi.mock('../../models/Lead.model.js');
vi.mock('../../models/MvpProject.model.js');
vi.mock('../audit-lookup.js');
vi.mock('../../queues/ai.queue.js', () => ({ addAiGenerationJob: vi.fn(), aiGenerationQueue: {} }));
vi.mock('../../queues/mvp-page.queue.js', () => ({
  MVP_PAGE_CHANGE_WAIT_MS: 420_000,
  MVP_PAGE_PUBLISH_WAIT_MS: 120_000,
  runMvpPageJob: vi.fn(),
}));
vi.mock('../../queues/connection.js', () => ({
  redisConnection: { status: 'ready' },
  redisStatus: () => 'ready',
}));

const TENANT = '5eed00000000000000000001';
const scope = scopeFor(TENANT);
const LEAD_ID = '65a000000000000000000001';
const AUDIT_ID = '65a000000000000000000002';
const MVP_ID = '65a000000000000000000004';

const exec = <T>(value: T) => ({ exec: () => Promise.resolve(value) });
const found = (status: string) => ({
  audit: { _id: { toString: () => AUDIT_ID } },
  lead: { _id: { toString: () => LEAD_ID }, status },
});

describe('MvpService.generate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(Lead.findOneAndUpdate).mockReturnValue(exec({}) as never);
    vi.mocked(addAiGenerationJob).mockResolvedValue({ id: 'job-1' } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('generates from AUDITED with the claim and the job payload', async () => {
    vi.mocked(findGenerationAudit).mockResolvedValue(found('AUDITED') as never);

    const result = await MvpService.generate(scope, { auditId: AUDIT_ID, forceRegenerate: false });

    const [filter, update] = vi.mocked(Lead.findOneAndUpdate).mock.calls[0]!;
    expect(filter).toMatchObject({ status: 'AUDITED' });
    expect(update).toEqual({
      $set: { status: 'GENERATING' },
      $unset: { generationError: '', generationFailure: '' },
    });
    expect(addAiGenerationJob).toHaveBeenCalledWith({
      leadId: LEAD_ID,
      tenantId: TENANT,
      auditId: AUDIT_ID,
      forceRegenerate: false,
      previousStatus: 'AUDITED',
    });
    expect(result).toEqual({
      leadId: LEAD_ID,
      auditId: AUDIT_ID,
      jobId: 'job-1',
      status: 'GENERATING',
    });
  });

  it('answers 503 and returns the lead when the queue is unavailable (REV-317)', async () => {
    vi.mocked(findGenerationAudit).mockResolvedValue(found('AUDITED') as never);
    vi.mocked(addAiGenerationJob).mockRejectedValue(new Error('ECONNREFUSED'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(MvpService.generate(scope, { auditId: AUDIT_ID })).rejects.toMatchObject({
      statusCode: 503,
      code: 'QUEUE_UNAVAILABLE',
      details: { leadId: LEAD_ID },
    });
    expect(vi.mocked(Lead.findOneAndUpdate).mock.calls[1]![1]).toMatchObject({
      $set: { status: 'AUDITED' },
    });
  });

  it('forwards forceRedesign to the job, and omits it when false or absent (REV-124)', async () => {
    vi.mocked(findGenerationAudit).mockResolvedValue(found('NEEDS_APPROVAL') as never);
    await MvpService.generate(scope, {
      auditId: AUDIT_ID,
      forceRegenerate: true,
      forceRedesign: true,
    });
    expect(vi.mocked(addAiGenerationJob).mock.calls[0]![0]).toMatchObject({ forceRedesign: true });

    vi.mocked(findGenerationAudit).mockResolvedValue(found('NEEDS_APPROVAL') as never);
    await MvpService.generate(scope, {
      auditId: AUDIT_ID,
      forceRegenerate: true,
      forceRedesign: false,
    });
    expect(vi.mocked(addAiGenerationJob).mock.calls[1]![0]).not.toHaveProperty('forceRedesign');
    vi.mocked(findGenerationAudit).mockResolvedValue(found('NEEDS_APPROVAL') as never);
    await MvpService.generate(scope, { auditId: AUDIT_ID, forceRegenerate: true });
    expect(vi.mocked(addAiGenerationJob).mock.calls[2]![0]).not.toHaveProperty('forceRedesign');
  });

  it('refuses a regeneration of NEEDS_APPROVAL without forceRegenerate', async () => {
    vi.mocked(findGenerationAudit).mockResolvedValue(found('NEEDS_APPROVAL') as never);

    await expect(MvpService.generate(scope, { auditId: AUDIT_ID })).rejects.toMatchObject({
      statusCode: 409,
      code: 'MVP_ALREADY_GENERATED',
      details: { status: 'NEEDS_APPROVAL' },
    });
    expect(Lead.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('regenerates NEEDS_APPROVAL with forceRegenerate', async () => {
    vi.mocked(findGenerationAudit).mockResolvedValue(found('NEEDS_APPROVAL') as never);

    await MvpService.generate(scope, { auditId: AUDIT_ID, forceRegenerate: true });

    expect(addAiGenerationJob).toHaveBeenCalledWith(
      expect.objectContaining({ forceRegenerate: true, previousStatus: 'NEEDS_APPROVAL' }),
    );
  });

  it('blocks generation once outreach is scheduled', async () => {
    vi.mocked(findGenerationAudit).mockResolvedValue(found('SCHEDULED') as never);

    await expect(
      MvpService.generate(scope, { auditId: AUDIT_ID, forceRegenerate: true }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'MVP_GENERATION_NOT_ALLOWED',
      details: { status: 'SCHEDULED' },
    });
    expect(addAiGenerationJob).not.toHaveBeenCalled();
  });

  it('refuses a dev-only provider in production before any lookup', async () => {
    vi.mocked(findLlmProvider).mockReturnValue({ devOnly: true } as never);
    const previous = env.NODE_ENV;
    (env as { NODE_ENV: string }).NODE_ENV = 'production';
    try {
      await expect(
        MvpService.generate(scope, { auditId: AUDIT_ID, provider: 'claude-cli' }),
      ).rejects.toMatchObject({ statusCode: 400, code: 'LLM_PROVIDER_NOT_ALLOWED' });
    } finally {
      (env as { NODE_ENV: string }).NODE_ENV = previous;
    }
    expect(findGenerationAudit).not.toHaveBeenCalled();
  });

  it('answers 409 when the claim is lost', async () => {
    vi.mocked(findGenerationAudit).mockResolvedValue(found('AUDITED') as never);
    vi.mocked(Lead.findOneAndUpdate).mockReturnValue(exec(null) as never);

    await expect(MvpService.generate(scope, { auditId: AUDIT_ID })).rejects.toMatchObject({
      statusCode: 409,
      code: 'MVP_GENERATION_NOT_ALLOWED',
    });
    expect(addAiGenerationJob).not.toHaveBeenCalled();
  });

  it('answers 404 without a completed audit', async () => {
    vi.mocked(findGenerationAudit).mockResolvedValue(null);

    await expect(MvpService.generate(scope, { auditId: AUDIT_ID })).rejects.toMatchObject({
      statusCode: 404,
      code: 'NO_COMPLETED_AUDIT',
    });
  });

  it('passes provider, model and operatorLocale through', async () => {
    vi.mocked(findGenerationAudit).mockResolvedValue(found('AUDITED') as never);

    await MvpService.generate(scope, {
      auditId: AUDIT_ID,
      leadId: LEAD_ID,
      provider: 'openai',
      model: 'gpt-x',
      operatorLocale: 'de',
    });

    expect(findGenerationAudit).toHaveBeenCalledWith(scope, AUDIT_ID, LEAD_ID);
    expect(addAiGenerationJob).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'openai', model: 'gpt-x', operatorLocale: 'de' }),
    );
  });
});

describe('MvpService.loadChangeableMvp', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('refuses an invalid id', async () => {
    await expect(MvpService.loadChangeableMvp(scope, 'x')).rejects.toMatchObject({
      statusCode: 400,
      code: 'INVALID_ID',
    });
  });

  it('answers 404 for a missing MVP', async () => {
    vi.mocked(MvpProject.findById).mockReturnValue(exec(null) as never);
    await expect(MvpService.loadChangeableMvp(scope, MVP_ID)).rejects.toMatchObject({
      statusCode: 404,
      code: 'MVP_NOT_FOUND',
    });
  });

  it('answers 409 for an MVP of the previous generator', async () => {
    vi.mocked(MvpProject.findById).mockReturnValue(exec({ leadId: LEAD_ID }) as never);
    await expect(MvpService.loadChangeableMvp(scope, MVP_ID)).rejects.toMatchObject({
      statusCode: 409,
      code: 'MVP_PREVIOUS_GENERATOR',
    });
  });

  it('answers 404 when the lead is gone', async () => {
    vi.mocked(MvpProject.findById).mockReturnValue(exec({ leadId: LEAD_ID, page: {} }) as never);
    vi.mocked(Lead.findById).mockReturnValue(exec(null) as never);
    await expect(MvpService.loadChangeableMvp(scope, MVP_ID)).rejects.toMatchObject({
      statusCode: 404,
      code: 'LEAD_NOT_FOUND',
    });
  });

  it('answers 409 once outreach is scheduled', async () => {
    vi.mocked(MvpProject.findById).mockReturnValue(exec({ leadId: LEAD_ID, page: {} }) as never);
    vi.mocked(Lead.findById).mockReturnValue(exec({ status: 'SCHEDULED' }) as never);
    await expect(MvpService.loadChangeableMvp(scope, MVP_ID)).rejects.toMatchObject({
      statusCode: 409,
      code: 'MVP_EDIT_NOT_ALLOWED',
      details: { status: 'SCHEDULED' },
    });
  });

  it('returns the project of a lead still in review', async () => {
    const project = { leadId: LEAD_ID, page: {} };
    vi.mocked(MvpProject.findById).mockReturnValue(exec(project) as never);
    vi.mocked(Lead.findById).mockReturnValue(exec({ status: 'NEEDS_APPROVAL' }) as never);
    await expect(MvpService.loadChangeableMvp(scope, MVP_ID)).resolves.toBe(project);
  });
});

describe('MvpService.runPageChange', () => {
  const job = { action: 'restore', version: 1 } as const;
  const run = () => MvpService.runPageChange(scope, MVP_ID, job, 1000);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(MvpProject.findById).mockReturnValue(exec({ id: 'saved' }) as never);
  });

  it('answers 504 when a running change timed out', async () => {
    vi.mocked(runMvpPageJob).mockResolvedValue({ status: 'timeout', running: true } as never);
    await expect(run()).rejects.toMatchObject({
      statusCode: 504,
      code: 'MVP_EDIT_TIMEOUT',
      message: expect.stringContaining('may still be published'),
    });
  });

  it('answers 504 when the change never started', async () => {
    vi.mocked(runMvpPageJob).mockResolvedValue({ status: 'timeout', running: false } as never);
    await expect(run()).rejects.toMatchObject({
      statusCode: 504,
      code: 'MVP_EDIT_TIMEOUT',
      message: expect.stringContaining('was not applied'),
    });
  });

  it('answers 502 when the job failed', async () => {
    vi.mocked(runMvpPageJob).mockResolvedValue({ status: 'failed', reason: 'boom' } as never);
    await expect(run()).rejects.toMatchObject({
      statusCode: 502,
      code: 'MVP_EDIT_FAILED',
      message: 'The change was not applied: boom',
    });
  });

  it('answers 409 with the problems for an unusable version', async () => {
    vi.mocked(runMvpPageJob).mockResolvedValue({
      status: 'completed',
      result: { applied: false, reason: 'unusable_version', message: 'no', problems: ['p'] },
    } as never);
    await expect(run()).rejects.toMatchObject({
      statusCode: 409,
      code: 'MVP_VERSION_UNUSABLE',
      details: { problems: ['p'] },
    });
  });

  it('answers 502 with the reason for any other refusal', async () => {
    vi.mocked(runMvpPageJob).mockResolvedValue({
      status: 'completed',
      result: { applied: false, reason: 'invalid_page', message: 'bad', problems: ['q'] },
    } as never);
    await expect(run()).rejects.toMatchObject({
      statusCode: 502,
      code: 'MVP_EDIT_FAILED',
      message: 'The change was not applied: bad',
      details: { reason: 'invalid_page', problems: ['q'] },
    });
  });

  it('returns an unchanged result with the saved MVP', async () => {
    const result = { applied: false, reason: 'unchanged', message: 'same' };
    vi.mocked(runMvpPageJob).mockResolvedValue({ status: 'completed', result } as never);
    await expect(run()).resolves.toEqual({ result, mvp: { id: 'saved' } });
  });

  it('returns an applied result with the saved MVP and the job payload', async () => {
    const result = { applied: true };
    vi.mocked(runMvpPageJob).mockResolvedValue({ status: 'completed', result } as never);
    await expect(run()).resolves.toEqual({ result, mvp: { id: 'saved' } });
    expect(runMvpPageJob).toHaveBeenCalledWith(
      { mvpProjectId: MVP_ID, tenantId: TENANT, ...job },
      1000,
    );
  });
});

describe('page changes while the queue is unavailable (REV-317)', () => {
  const notApplied =
    'The queue is unavailable, so the change was not applied. Try again in a moment.';
  const unanswered =
    'The queue did not answer. The change may still be published: reload the MVP before trying again.';

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(MvpProject.findById).mockReturnValue(
      exec({ leadId: LEAD_ID, page: {}, versions: [{ n: 2 }] }) as never,
    );
    vi.mocked(Lead.findById).mockReturnValue(exec({ status: 'NEEDS_APPROVAL' }) as never);
  });

  const changes = {
    updateTokens: () => MvpService.updateTokens(scope, MVP_ID, {} as never),
    restoreVersion: () => MvpService.restoreVersion(scope, MVP_ID, 2),
    changePage: () => MvpService.changePage(scope, MVP_ID, { instruction: 'Shorter' }),
  };

  it.each(Object.entries(changes))('%s answers 503 with what is known', async (_name, change) => {
    for (const [maybeQueued, message] of [
      [false, notApplied],
      [true, unanswered],
    ] as const) {
      vi.mocked(runMvpPageJob).mockResolvedValue({ status: 'unavailable', maybeQueued });
      await expect(change()).rejects.toMatchObject({
        statusCode: 503,
        code: 'QUEUE_UNAVAILABLE',
        message,
      });
    }
  });
});

describe('MvpService.restoreVersion', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(Lead.findById).mockReturnValue(exec({ status: 'NEEDS_APPROVAL' }) as never);
  });

  it('answers 404 for a version that is not stored', async () => {
    vi.mocked(MvpProject.findById).mockReturnValue(
      exec({ leadId: LEAD_ID, page: {}, versions: [{ n: 1 }] }) as never,
    );
    await expect(MvpService.restoreVersion(scope, MVP_ID, 2)).rejects.toMatchObject({
      statusCode: 404,
      code: 'MVP_VERSION_NOT_FOUND',
    });
    expect(runMvpPageJob).not.toHaveBeenCalled();
  });

  it('restores a stored version with the publish wait', async () => {
    vi.mocked(MvpProject.findById).mockReturnValue(
      exec({ leadId: LEAD_ID, page: {}, versions: [{ n: 2 }] }) as never,
    );
    vi.mocked(runMvpPageJob).mockResolvedValue({
      status: 'completed',
      result: { applied: true },
    } as never);
    await MvpService.restoreVersion(scope, MVP_ID, 2);
    expect(runMvpPageJob).toHaveBeenCalledWith(
      { mvpProjectId: MVP_ID, tenantId: TENANT, action: 'restore', version: 2 },
      120_000,
    );
  });
});
