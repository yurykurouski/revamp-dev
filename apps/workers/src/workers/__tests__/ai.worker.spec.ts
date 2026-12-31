import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createAiWorker } from '../ai.worker.js';
import { findGenerationAudit } from '@revamp/db';
import { Lead } from '../../models/Lead.model.js';
import { MvpPageGenerator, defaultPageGenerator } from '../../services/mvp-page-generator.js';
import { addDeployJob } from '../../queues/deploy.queue.js';
import { env } from '../../config/env.js';

const TENANT = '5eed00000000000000000009';

vi.mock('@revamp/db', async (orig) => ({
  ...(await orig<typeof import('@revamp/db')>()),
  findGenerationAudit: vi.fn(),
}));
vi.mock('../../models/Lead.model.js');
vi.mock('../../services/mvp-page-generator.js', () => ({
  MvpPageGenerator: vi.fn(),
  defaultPageGenerator: vi.fn(),
}));
vi.mock('../../queues/deploy.queue.js', () => ({
  addDeployJob: vi.fn().mockResolvedValue({ id: 'mock-deploy-job' }),
}));
vi.mock('../../queues/connection.js', () => ({
  redisConnection: {} as any,
}));

let capturedProcessor: ((job: any) => Promise<any>) | null = null;
const mockWorkerInstance = { on: vi.fn(), close: vi.fn().mockResolvedValue(undefined) };

vi.mock('bullmq', () => {
  class UnrecoverableError extends Error {
    constructor(message?: string) {
      super(message);
      // As bullmq does: a subclass is named after itself
      this.name = this.constructor.name;
    }
  }
  return {
    UnrecoverableError,
    Worker: vi.fn().mockImplementation(function (queueName: string, processor: any, opts: any) {
      capturedProcessor = processor;
      return { ...mockWorkerInstance, queueName, opts };
    }),
  };
});

const PHONE = '+48 22 542 18 04';
const EMAIL = 'info@smile.pl';
const THEME = {
  primary: '#0a5c8a',
  accent: '#f2a900',
  bg: '#ffffff',
  surface: '#f5f7fa',
  text: '#111111',
  fontHeading: 'serif',
  fontBody: 'sans-serif',
};
const PAGE = '<!DOCTYPE html><html lang="pl"></html>';

const lead = {
  _id: 'lead-123',
  tenantId: TENANT,
  businessName: 'Smile Dental',
  niche: 'dental',
  city: 'Warszawa',
  originalUrl: 'https://smile.pl',
  contactEmail: EMAIL,
  status: 'GENERATING',
};
const audit = {
  _id: 'audit-456',
  leadId: 'lead-123',
  extractedServices: ['Implanty'],
  extractedContacts: { phone: PHONE, address: 'ul. Topiel 11, Warszawa', socialLinks: [] },
  extractedBrandTokens: {
    primaryColor: '#0a5c8a',
    secondaryColor: '#ffffff',
    accentColor: '#f2a900',
    fontFamilies: [],
  },
  extractedContent: {
    language: 'pl',
    h1: 'Gabinet',
    headings: [],
    paragraphs: ['Leczymy z troską.'],
    serviceItems: [],
    navItems: [],
    testimonials: [],
    images: [],
  },
  screenshotUrls: {
    desktopOriginal: 'http://s3/desktop.webp',
    mobileOriginal: 'http://s3/mobile.webp',
    desktopFull: 'http://s3/desktop-full.webp',
  },
};

const okResult = {
  ok: true,
  page: PAGE,
  theme: THEME,
  grounding: [{ kind: 'number', text: '15', context: '15 lat' }],
  attempts: 1,
  answers: [PAGE],
  modelUsed: 'claude-cli:sonnet',
  provider: 'claude-cli',
};

const generate = vi.fn();
const job = (data: Record<string, unknown> = {}) => ({
  id: 'job-1',
  data: { leadId: 'lead-123', tenantId: TENANT, auditId: 'audit-456', ...data },
});

describe('AiWorker on the model-designed page (REV-138)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    capturedProcessor = null;
    createAiWorker();
    vi.mocked(Lead.findById).mockReturnValue({ exec: vi.fn().mockResolvedValue(lead) } as any);
    vi.mocked(Lead.findOneAndUpdate).mockReturnValue({
      exec: vi.fn().mockResolvedValue(lead),
    } as any);
    vi.mocked(findGenerationAudit).mockResolvedValue(audit as any);
    generate.mockResolvedValue(okResult);
    vi.mocked(defaultPageGenerator).mockReturnValue({ generate } as any);
    vi.mocked(MvpPageGenerator).mockImplementation(function () {
      return { generate } as any;
    } as any);
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue({ ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('registers the worker and a failed handler', () => {
    expect(capturedProcessor).toBeTypeOf('function');
    expect(mockWorkerInstance.on).toHaveBeenCalledWith('failed', expect.any(Function));
  });

  it('asks the model for the page with the brief and the full desktop capture, then dispatches the deploy job with it', async () => {
    const result = await capturedProcessor!(
      job({ forceRegenerate: true, previousStatus: 'NEEDS_APPROVAL' }),
    );

    expect(fetch).toHaveBeenCalledWith('http://s3/desktop-full.webp', {
      signal: expect.any(AbortSignal),
    });
    const input = generate.mock.calls[0]![0];
    expect(input.screenshot).toEqual(Buffer.from([1, 2, 3]));
    expect(input.brief.business).toMatchObject({
      name: 'Smile Dental',
      niche: 'dental',
      city: 'Warszawa',
    });
    expect(input.brief.placeholders).toEqual(['phone', 'email', 'address', 'booking']);
    const prompt = JSON.stringify(input.brief);
    for (const contact of [PHONE, EMAIL, 'ul. Topiel 11']) expect(prompt).not.toContain(contact);

    expect(addDeployJob).toHaveBeenCalledWith({
      leadId: 'lead-123',
      tenantId: TENANT,
      auditId: 'audit-456',
      forceRegenerate: true,
      previousStatus: 'NEEDS_APPROVAL',
      offer: { kind: 'redesign', reasons: [], decidedAt: expect.any(Date) },
      page: {
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        html: PAGE,
        theme: THEME,
        grounding: okResult.grounding,
        kind: 'generate',
      },
      generationSource: { provider: 'claude-cli', modelUsed: 'claude-cli:sonnet' },
    });
    expect(result).toMatchObject({ success: true, attempts: 1 });
  });

  it('moves the lead to GENERATING through the state machine', async () => {
    await capturedProcessor!(job());
    expect(vi.mocked(Lead.findOneAndUpdate).mock.calls[0]![0]).toMatchObject({
      _id: 'lead-123',
      status: { $in: expect.arrayContaining(['AUDITED']) },
    });
  });

  it('claims only a GENERATING lead for a request of the API, and skips an undone one (REV-317)', async () => {
    vi.mocked(Lead.findById).mockReturnValue({
      exec: vi.fn().mockResolvedValue({ ...lead, status: 'AUDITED' }),
    } as any);
    vi.mocked(Lead.findOneAndUpdate).mockReturnValue({
      exec: vi.fn().mockResolvedValue(null),
    } as any);

    const result = await capturedProcessor!(job({ previousStatus: 'AUDITED' }));

    expect(vi.mocked(Lead.findOneAndUpdate).mock.calls[0]![0]).toMatchObject({
      _id: 'lead-123',
      status: 'GENERATING',
    });
    expect(result).toMatchObject({ success: false, skipped: true });
    expect(generate).not.toHaveBeenCalled();
    expect(addDeployJob).not.toHaveBeenCalled();
  });

  it('still claims an AUDITED lead for an automatic job (REV-317)', async () => {
    vi.mocked(Lead.findById).mockReturnValue({
      exec: vi.fn().mockResolvedValue({ ...lead, status: 'AUDITED' }),
    } as any);

    await capturedProcessor!(job());

    expect(vi.mocked(Lead.findOneAndUpdate).mock.calls[0]![0]).toMatchObject({
      status: { $in: expect.arrayContaining(['AUDITED']) },
    });
    expect(generate).toHaveBeenCalled();
  });

  it('generates text-only when the capture cannot be loaded', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNREFUSED')));
    await capturedProcessor!(job());
    expect(generate.mock.calls[0]![0].screenshot).toBeUndefined();
    expect(addDeployJob).toHaveBeenCalled();
  });

  it("builds a generator for the operator's provider and model and records both", async () => {
    await capturedProcessor!(job({ provider: 'anthropic', model: 'claude-opus-5-5' }));
    expect(MvpPageGenerator).toHaveBeenCalledWith({
      provider: 'anthropic',
      model: 'claude-opus-5-5',
    });
    expect(defaultPageGenerator).not.toHaveBeenCalled();
    expect(vi.mocked(addDeployJob).mock.calls[0]![0].generationSource).toEqual({
      provider: 'claude-cli',
      modelUsed: 'claude-cli:sonnet',
      requestedProvider: 'anthropic',
      requestedModel: 'claude-opus-5-5',
    });
  });

  it.each(['invalid_page', 'not_configured'] as const)(
    'fails for good with MVP_PAGE_UNAVAILABLE on %s',
    async (reason) => {
      generate.mockResolvedValue({
        ok: false,
        reason,
        message: `the model said no (${reason})`,
        answers: [],
        modelUsed: 'm',
      });
      const error = await capturedProcessor!(job()).catch((e: unknown) => e);
      expect(error).toMatchObject({
        name: 'MvpPageUnavailableError',
        failure: { code: 'MVP_PAGE_UNAVAILABLE', reason, message: `the model said no (${reason})` },
      });
      expect((error as { failure: { at: unknown } }).failure.at).toBeInstanceOf(Date);
      expect(addDeployJob).not.toHaveBeenCalled();
    },
  );

  it('throws a plain error on call_failed, so BullMQ tries the job again', async () => {
    generate.mockResolvedValue({
      ok: false,
      reason: 'call_failed',
      message: 'timed out',
      answers: [],
      modelUsed: 'm',
    });
    const error = await capturedProcessor!(job()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).name).not.toBe('UnrecoverableError');
    expect((error as Error).message).toContain('timed out');
  });

  it('skips a lead that was rejected or moved on, without calling the model (REV-62)', async () => {
    vi.mocked(Lead.findOneAndUpdate).mockReturnValue({
      exec: vi.fn().mockResolvedValue(null),
    } as any);
    const result = await capturedProcessor!(job());
    expect(result).toMatchObject({ success: false, skipped: true });
    expect(generate).not.toHaveBeenCalled();
  });

  it('fails when the lead is missing or has no completed audit (REV-55)', async () => {
    vi.mocked(findGenerationAudit).mockResolvedValue(null as any);
    await expect(capturedProcessor!(job())).rejects.toThrow(
      'No completed audit found for lead lead-123',
    );
    vi.mocked(Lead.findById).mockReturnValue({ exec: vi.fn().mockResolvedValue(null) } as any);
    await expect(capturedProcessor!(job())).rejects.toThrow('Lead lead-123 not found');
  });

  it('fails the job when the deploy job cannot be dispatched, so BullMQ retries it', async () => {
    vi.mocked(addDeployJob).mockRejectedValueOnce(new Error('Redis down'));
    await expect(capturedProcessor!(job())).rejects.toThrow('Redis down');
  });

  describe('visual self-review (REV-143)', () => {
    afterEach(() => {
      env.MVP_PAGE_SELF_REVIEW = false;
    });

    it('passes a review renderer only when MVP_PAGE_SELF_REVIEW is on (REV-143)', async () => {
      env.MVP_PAGE_SELF_REVIEW = false;
      await capturedProcessor!(job());
      expect(generate.mock.calls[0]![0]).not.toHaveProperty('review');

      env.MVP_PAGE_SELF_REVIEW = true;
      await capturedProcessor!(job());
      expect(typeof generate.mock.calls[1]![0].review).toBe('function');
    });

    it('returns the review outcome and deploys the page the generator kept', async () => {
      env.MVP_PAGE_SELF_REVIEW = true;
      generate.mockResolvedValue({ ...okResult, review: { outcome: 'rejected', problems: [] } });
      const result = await capturedProcessor!(job());
      expect(result).toMatchObject({ success: true, review: 'rejected' });
      expect(vi.mocked(addDeployJob).mock.calls[0]![0].page).toMatchObject({
        html: PAGE,
        theme: THEME,
      });
    });
  });

  describe('design changes (REV-162)', () => {
    const changes = [{ change: 'Moved the services up', reason: 'Visitors see the offer first.' }];
    const withLead = (extra: Record<string, unknown>) =>
      vi
        .mocked(Lead.findById)
        .mockReturnValue({ exec: vi.fn().mockResolvedValue({ ...lead, ...extra }) } as any);

    it("uses the job's locale over the lead's", async () => {
      withLead({ operatorLocale: 'pl' });
      await capturedProcessor!(job({ operatorLocale: 'ru' }));
      expect(generate.mock.calls[0]![0].operatorLocale).toBe('ru');
    });

    it("falls back to the lead's locale", async () => {
      withLead({ operatorLocale: 'pl' });
      await capturedProcessor!(job());
      expect(generate.mock.calls[0]![0].operatorLocale).toBe('pl');
    });

    it('asks for no changes without a locale', async () => {
      await capturedProcessor!(job());
      expect(generate.mock.calls[0]![0]).not.toHaveProperty('operatorLocale');
    });

    it('carries the changes to the deploy job, and none when the model gave none', async () => {
      generate.mockResolvedValueOnce({ ...okResult, changes });
      await capturedProcessor!(job());
      expect(vi.mocked(addDeployJob).mock.calls[0]![0].page.changes).toEqual(changes);
      await capturedProcessor!(job());
      expect(vi.mocked(addDeployJob).mock.calls[1]![0].page).not.toHaveProperty('changes');
    });
  });

  describe('complex sites get the standards offer (REV-124)', () => {
    const FAILING = {
      https: true,
      viewport: false,
      title: true,
      metaDescription: false,
      singleH1: true,
      favicon: true,
      structuredData: false,
      openGraph: false,
    };
    const complexAudit = {
      ...audit,
      standardsChecks: FAILING,
      siteComplexity: { class: 'COMPLEX', reasons: ['internal_pages:32'] },
    };
    const withAudit = (over: Record<string, unknown>) =>
      vi.mocked(findGenerationAudit).mockResolvedValue({ ...audit, ...over } as any);
    const withLead = (extra: Record<string, unknown>) =>
      vi
        .mocked(Lead.findById)
        .mockReturnValue({ exec: vi.fn().mockResolvedValue({ ...lead, ...extra }) } as any);

    it('gives a COMPLEX lead a standards offer and no MVP', async () => {
      withAudit(complexAudit);
      const result = await capturedProcessor!(job());

      expect(generate).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      expect(addDeployJob).not.toHaveBeenCalled();
      expect(result).toMatchObject({ success: true, offer: 'standards' });
      const [filter, update] = vi.mocked(Lead.findOneAndUpdate).mock.calls[1]! as [any, any];
      expect(filter).toMatchObject({ _id: 'lead-123', status: 'GENERATING' });
      expect(filter.tenantId).toBeDefined();
      expect(update.$set.status).toBe('NEEDS_APPROVAL');
      expect(update.$set.offer).toMatchObject({
        kind: 'standards',
        reasons: ['complexity:internal_pages:32'],
        standards: {
          failed: ['viewport', 'metaDescription', 'structuredData', 'openGraph'],
          scoreBefore: 50,
        },
      });
      expect(update.$unset).toEqual({ generationError: '', generationFailure: '' });
    });

    it.each(['ONE_PAGE_BROCHURE', 'UNKNOWN'] as const)(
      'still sends %s to the generator, with a redesign offer on the deploy job',
      async (cls) => {
        withAudit({ siteComplexity: { class: cls, reasons: [] } });
        await capturedProcessor!(job());
        expect(generate).toHaveBeenCalled();
        expect(vi.mocked(addDeployJob).mock.calls[0]![0].offer).toMatchObject({
          kind: 'redesign',
          reasons: [],
        });
      },
    );

    it('keeps the redesign for an audit with no complexity', async () => {
      await capturedProcessor!(job());
      expect(generate).toHaveBeenCalled();
      expect(vi.mocked(addDeployJob).mock.calls[0]![0].offer).toMatchObject({ kind: 'redesign' });
    });

    it('generates a redesign of a COMPLEX site when forceRedesign is set', async () => {
      withAudit(complexAudit);
      await capturedProcessor!(job({ forceRegenerate: true, forceRedesign: true }));
      expect(generate).toHaveBeenCalled();
      expect(vi.mocked(addDeployJob).mock.calls[0]![0].offer).toMatchObject({
        kind: 'redesign',
        reasons: ['forced'],
      });
    });

    it('keeps the redesign on a regenerate of a legacy MVP', async () => {
      withAudit(complexAudit);
      await capturedProcessor!(job({ forceRegenerate: true }));
      expect(generate).toHaveBeenCalled();
      expect(vi.mocked(addDeployJob).mock.calls[0]![0].offer).toMatchObject({
        kind: 'redesign',
        reasons: [],
      });
    });

    it('decides a standards lead again from the audit: a plain regenerate stays standards', async () => {
      withAudit(complexAudit);
      withLead({ offer: { kind: 'standards', reasons: [], decidedAt: new Date() } });
      const result = await capturedProcessor!(job({ forceRegenerate: true }));
      expect(result).toMatchObject({ offer: 'standards' });
      expect(generate).not.toHaveBeenCalled();
      expect(addDeployJob).not.toHaveBeenCalled();
    });

    it('keeps the redesign of a lead whose offer is a redesign', async () => {
      withAudit(complexAudit);
      withLead({ offer: { kind: 'redesign', reasons: ['forced'], decidedAt: new Date() } });
      await capturedProcessor!(job());
      expect(generate).toHaveBeenCalled();
    });

    it('does not write a lead that left GENERATING', async () => {
      withAudit(complexAudit);
      vi.mocked(Lead.findOneAndUpdate)
        .mockReturnValueOnce({ exec: vi.fn().mockResolvedValue(lead) } as any)
        .mockReturnValueOnce({ exec: vi.fn().mockResolvedValue(null) } as any);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await expect(capturedProcessor!(job())).resolves.toMatchObject({ success: true });
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    });
  });
});
