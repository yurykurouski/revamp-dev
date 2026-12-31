import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DiscoveryService } from '../discovery.service.js';
import { addDiscoveryJob, getDiscoveryJob } from '../../queues/discovery.queue.js';
import { AppError } from '../../middlewares/errorHandler.js';
import { Lead } from '../../models/Lead.model.js';
import { LeadService } from '../lead.service.js';
import { scopeFor } from '../../data/tenant-scope.js';
import { contactAvailabilityByDomain } from '@revamp/db';

vi.mock('../../data/tenant-scope.js', async () =>
  (await import('../../__tests__/scope-passthrough.js')).tenantScopeMock(),
);
const redis = vi.hoisted(() => ({ status: 'ready' }));
vi.mock('../../queues/connection.js', () => ({
  redisConnection: {},
  redisStatus: () => redis.status,
}));
vi.mock('../../queues/discovery.queue.js', () => ({
  addDiscoveryJob: vi.fn(),
  getDiscoveryJob: vi.fn(),
}));
vi.mock('../../models/Lead.model.js');
vi.mock('../lead.service.js');
// REV-225: the contact registry read; real MongoDB tests cover it in @revamp/db
vi.mock('@revamp/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@revamp/db')>()),
  contactAvailabilityByDomain: vi.fn(),
}));

const mockLeadIdentities = (
  leads: Array<{ _id: string; externalId?: string; domain?: string; phoneE164?: string }>,
) => {
  vi.spyOn(Lead, 'find').mockReturnValue({
    lean: () => ({ exec: vi.fn().mockResolvedValue(leads) }),
  } as any);
};

const mockExistingLeads = (domains: string[]) =>
  mockLeadIdentities(domains.map((domain) => ({ _id: `lead-${domain}`, domain })));

const candidate = (id: string, extra: Record<string, unknown> = {}) => ({
  provider: 'osm' as const,
  externalId: `node/${id}`,
  name: `Clinic ${id}`,
  status: 'new' as const,
  website: `https://clinic-${id}.lt/`,
  domain: `clinic-${id}.lt`,
  ...extra,
});

const completedJob = (candidates: unknown[], state = 'completed') => ({
  id: 'disc-9',
  data: {
    provider: 'osm',
    niche: 'dental',
    location: 'Vilnius, Lithuania',
    limit: 10,
    tenantId: TENANT,
  },
  returnvalue: { found: candidates.length, candidates },
  attemptsMade: 1,
  timestamp: Date.UTC(2026, 8, 26),
  finishedOn: Date.UTC(2026, 8, 26),
  getState: vi.fn().mockResolvedValue(state),
});

const params = {
  provider: 'google' as const,
  niche: 'legal' as const,
  location: 'Warsaw',
  keyword: 'notary',
  limit: 15,
};

const TENANT = '5eed00000000000000000001';
const scope = scopeFor(TENANT);

describe('DiscoveryService (API)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    redis.status = 'ready';
    vi.mocked(contactAvailabilityByDomain).mockResolvedValue(new Map());
  });

  describe('while the queue does not answer (REV-317)', () => {
    const never = <T>() => new Promise<T>(() => {});
    const unavailable = (message: string) => ({
      statusCode: 503,
      code: 'QUEUE_UNAVAILABLE',
      message,
    });
    const settle = async (promise: Promise<unknown>) => {
      const assertion = promise.then(
        () => null,
        (e: unknown) => e,
      );
      await vi.advanceTimersByTimeAsync(5000);
      return assertion;
    };

    beforeEach(() => {
      vi.useFakeTimers();
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    const queueMessage = 'The search could not be queued. Try again in a moment.';
    const statusMessage = 'The search status is unavailable right now. Try again in a moment.';
    const resultsMessage = 'The search results are unavailable right now. Try again in a moment.';

    it('startDiscovery answers 503 while Redis is not ready, without adding', async () => {
      redis.status = 'reconnecting';
      expect(await settle(DiscoveryService.startDiscovery(scope, params))).toMatchObject(
        unavailable(queueMessage),
      );
      expect(addDiscoveryJob).not.toHaveBeenCalled();
    });

    it('startDiscovery answers 503 when the add is not answered', async () => {
      vi.mocked(addDiscoveryJob).mockReturnValue(never());
      expect(await settle(DiscoveryService.startDiscovery(scope, params))).toMatchObject(
        unavailable(queueMessage),
      );
    });

    it('getDiscoveryStatus answers 503 when the job or its state is not answered', async () => {
      vi.mocked(getDiscoveryJob).mockReturnValue(never());
      expect(await settle(DiscoveryService.getDiscoveryStatus(scope, 'disc-9'))).toMatchObject(
        unavailable(statusMessage),
      );
      vi.mocked(getDiscoveryJob).mockResolvedValue({
        ...completedJob([]),
        getState: vi.fn(never),
      } as any);
      expect(await settle(DiscoveryService.getDiscoveryStatus(scope, 'disc-9'))).toMatchObject(
        unavailable(statusMessage),
      );
    });

    it('the import answers 503 and creates no lead', async () => {
      const dto = { externalIds: ['node/1'] };
      vi.mocked(getDiscoveryJob).mockReturnValue(never());
      expect(await settle(DiscoveryService.importCandidates(scope, 'disc-9', dto))).toMatchObject(
        unavailable(resultsMessage),
      );
      vi.mocked(getDiscoveryJob).mockResolvedValue({
        ...completedJob([candidate('1')]),
        getState: vi.fn(never),
      } as any);
      expect(await settle(DiscoveryService.importCandidates(scope, 'disc-9', dto))).toMatchObject(
        unavailable(resultsMessage),
      );
      expect(LeadService.createLead).not.toHaveBeenCalled();
    });
  });

  it('startDiscovery should enqueue a job with only the known fields', async () => {
    vi.mocked(addDiscoveryJob).mockResolvedValue({
      id: 'disc-9',
      data: { ...params, tenantId: TENANT },
    } as any);

    const result = await DiscoveryService.startDiscovery(scope, {
      ...params,
      extra: 'ignored',
    } as any);

    expect(addDiscoveryJob).toHaveBeenCalledWith({ ...params, tenantId: TENANT });
    expect(result).toEqual({ jobId: 'disc-9', params });
  });

  it('startDiscovery should pass the domains to skip, and leave out an empty list (REV-107)', async () => {
    vi.mocked(addDiscoveryJob).mockResolvedValue({
      id: 'disc-10',
      data: { ...params, tenantId: TENANT },
    } as any);

    await DiscoveryService.startDiscovery(scope, { ...params, excludeDomains: ['a.lt'] } as any);
    expect(addDiscoveryJob).toHaveBeenLastCalledWith({
      ...params,
      tenantId: TENANT,
      excludeDomains: ['a.lt'],
    });

    await DiscoveryService.startDiscovery(scope, { ...params, excludeDomains: [] } as any);
    expect(addDiscoveryJob).toHaveBeenLastCalledWith({ ...params, tenantId: TENANT });
  });

  it('getDiscoveryStatus should throw 404 when the job does not exist', async () => {
    vi.mocked(getDiscoveryJob).mockResolvedValue(undefined);
    const error = await DiscoveryService.getDiscoveryStatus(scope, 'nope').catch((e) => e);
    expect(error).toBeInstanceOf(AppError);
    expect(error.statusCode).toBe(404);
    expect(error.code).toBe('DISCOVERY_JOB_NOT_FOUND');
  });

  it('getDiscoveryStatus should report a completed job with its result', async () => {
    mockExistingLeads([]);
    const summary = { found: 1, candidates: [candidate('1')] };
    vi.mocked(getDiscoveryJob).mockResolvedValue({
      id: 'disc-9',
      data: { ...params, tenantId: TENANT },
      returnvalue: summary,
      failedReason: undefined,
      attemptsMade: 1,
      timestamp: Date.UTC(2026, 8, 26, 10, 0, 0),
      finishedOn: Date.UTC(2026, 8, 26, 10, 0, 30),
      getState: vi.fn().mockResolvedValue('completed'),
    } as any);

    expect(await DiscoveryService.getDiscoveryStatus(scope, 'disc-9')).toEqual({
      jobId: 'disc-9',
      state: 'completed',
      params,
      result: summary,
      error: null,
      attemptsMade: 1,
      createdAt: '2026-09-26T10:00:00.000Z',
      finishedAt: '2026-09-26T10:00:30.000Z',
    });
  });

  it('getDiscoveryStatus should report pending and failed jobs', async () => {
    const job = {
      id: 'disc-10',
      data: { ...params, tenantId: TENANT },
      returnvalue: null,
      failedReason: 'GOOGLE_PLACES_API_KEY is not configured',
      attemptsMade: 1,
      timestamp: Date.UTC(2026, 8, 26),
      finishedOn: undefined,
      getState: vi.fn().mockResolvedValue('waiting'),
    };
    vi.mocked(getDiscoveryJob).mockResolvedValue(job as any);

    const waiting = await DiscoveryService.getDiscoveryStatus(scope, 'disc-10');
    expect(waiting).toMatchObject({
      state: 'waiting',
      result: null,
      error: null,
      finishedAt: null,
    });

    job.getState.mockResolvedValue('failed');
    const failed = await DiscoveryService.getDiscoveryStatus(scope, 'disc-10');
    expect(failed).toMatchObject({
      state: 'failed',
      error: 'GOOGLE_PLACES_API_KEY is not configured',
    });
  });

  describe('reverseGeocode (REV-28)', () => {
    const jsonResponse = (body: unknown, status = 200) =>
      ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

    it('should query Nominatim at city level with the language and User-Agent', async () => {
      const fetchFn = vi
        .fn()
        .mockResolvedValue(
          jsonResponse({ address: { city: 'Вільня', country: 'Літва', road: 'Gedimino pr.' } }),
        );

      const result = await DiscoveryService.reverseGeocode(
        { lat: 54.6872, lng: 25.2797, lang: 'be' },
        fetchFn,
      );

      expect(result).toEqual({ location: 'Вільня, Літва', city: 'Вільня', country: 'Літва' });
      const [url, init] = fetchFn.mock.calls[0];
      const parsed = new URL(url);
      expect(parsed.searchParams.get('lat')).toBe('54.6872');
      expect(parsed.searchParams.get('lon')).toBe('25.2797');
      expect(parsed.searchParams.get('zoom')).toBe('10');
      expect(parsed.searchParams.get('format')).toBe('jsonv2');
      expect(parsed.searchParams.get('accept-language')).toBe('be');
      expect(init.headers['User-Agent']).toMatch(/RevampBot/);
    });

    it('should omit accept-language when no language is given', async () => {
      const fetchFn = vi
        .fn()
        .mockResolvedValue(jsonResponse({ address: { city: 'Riga', country: 'Latvia' } }));
      await DiscoveryService.reverseGeocode({ lat: 56.9, lng: 24.1 }, fetchFn);
      expect(new URL(fetchFn.mock.calls[0][0]).searchParams.has('accept-language')).toBe(false);
    });

    it('should fall back from city to town, village and larger areas', async () => {
      const fetchFn = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse({ address: { town: 'Trakai', country: 'Lithuania' } }))
        .mockResolvedValueOnce(
          jsonResponse({
            address: { village: 'Rudamina', county: 'Vilnius County', country: 'Lithuania' },
          }),
        )
        .mockResolvedValueOnce(jsonResponse({ address: { state: 'Podlaskie', country: 'Poland' } }))
        .mockResolvedValueOnce(jsonResponse({ address: { country: 'Poland' } }));

      expect((await DiscoveryService.reverseGeocode({ lat: 1, lng: 1 }, fetchFn)).location).toBe(
        'Trakai, Lithuania',
      );
      expect((await DiscoveryService.reverseGeocode({ lat: 1, lng: 1 }, fetchFn)).location).toBe(
        'Rudamina, Lithuania',
      );
      expect((await DiscoveryService.reverseGeocode({ lat: 1, lng: 1 }, fetchFn)).location).toBe(
        'Podlaskie, Poland',
      );
      expect(await DiscoveryService.reverseGeocode({ lat: 1, lng: 1 }, fetchFn)).toEqual({
        location: 'Poland',
        city: undefined,
        country: 'Poland',
      });
    });

    it('should throw 404 when Nominatim finds nothing', async () => {
      const fetchFn = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse({ error: 'Unable to geocode' }))
        .mockResolvedValueOnce(jsonResponse({ address: { road: 'Somewhere' } }));
      for (let i = 0; i < 2; i++) {
        const error = await DiscoveryService.reverseGeocode({ lat: 0, lng: -30 }, fetchFn).catch(
          (e) => e,
        );
        expect(error).toBeInstanceOf(AppError);
        expect(error.statusCode).toBe(404);
        expect(error.code).toBe('PLACE_NOT_FOUND');
      }
    });

    it('should throw 502 on HTTP errors and network failures', async () => {
      const fetchFn = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse({}, 503))
        .mockRejectedValueOnce(new TypeError('fetch failed'));
      for (let i = 0; i < 2; i++) {
        const error = await DiscoveryService.reverseGeocode({ lat: 1, lng: 1 }, fetchFn).catch(
          (e) => e,
        );
        expect(error).toBeInstanceOf(AppError);
        expect(error.statusCode).toBe(502);
        expect(error.code).toBe('GEOCODING_UNAVAILABLE');
      }
    });
  });

  describe('getDiscoveryStatus candidate refresh (REV-29)', () => {
    it('should mark new candidates that have since become leads', async () => {
      mockExistingLeads(['clinic-2.lt']);
      vi.mocked(getDiscoveryJob).mockResolvedValue(
        completedJob([
          candidate('1'),
          candidate('2'),
          candidate('3', { status: 'no_website', website: undefined, domain: undefined }),
        ]) as any,
      );

      const { result } = await DiscoveryService.getDiscoveryStatus(scope, 'disc-9');

      expect(Lead.find).toHaveBeenCalledWith(
        {
          $or: [
            { externalId: { $in: ['osm:node/1', 'osm:node/2'] } },
            { domain: { $in: ['clinic-1.lt', 'clinic-2.lt'] } },
          ],
        },
        { externalId: 1, domain: 1, phoneE164: 1 },
      );
      expect(result?.candidates.map((c) => [c.externalId, c.status, c.leadId])).toEqual([
        ['node/1', 'new', undefined],
        ['node/2', 'existing_lead', 'lead-clinic-2.lt'],
        ['node/3', 'no_website', undefined],
      ]);
    });

    it('should match on provider id and phone, and keep the search-time counts', async () => {
      mockLeadIdentities([
        { _id: 'by-id', externalId: 'osm:node/1' },
        { _id: 'by-phone', phoneE164: '+37060000000' },
      ]);
      const counts = { new: 3, existing_lead: 0, duplicate: 0, no_website: 0, invalid: 0 };
      const job = completedJob([
        candidate('1'),
        candidate('2', { phone: '+370 600 00000' }),
        candidate('3'),
      ]);
      job.returnvalue = { ...job.returnvalue, counts, requests: 1, exhausted: true } as any;
      vi.mocked(getDiscoveryJob).mockResolvedValue(job as any);

      const { result } = await DiscoveryService.getDiscoveryStatus(scope, 'disc-9');

      expect(result?.candidates.map((c) => [c.externalId, c.status, c.leadId])).toEqual([
        ['node/1', 'existing_lead', 'by-id'],
        ['node/2', 'existing_lead', 'by-phone'],
        ['node/3', 'new', undefined],
      ]);
      expect(result).toMatchObject({ counts, requests: 1, exhausted: true });
    });

    it("should return each candidate's site assessment as the worker stored it (REV-98)", async () => {
      mockExistingLeads(['clinic-2.lt']);
      const good = {
        outcome: 'assessed',
        verdict: 'good',
        simple: true,
        badSigns: ['no_viewport'],
        complexitySigns: [],
        internalPages: 1,
        finalUrl: 'https://clinic-1.lt/',
        httpStatus: 200,
        responseMs: 310,
        htmlBytes: 9000,
        assessedAt: '2026-09-28T10:00:00.000Z',
      };
      const failed = {
        outcome: 'failed',
        failure: 'timeout',
        assessedAt: '2026-09-28T10:00:00.000Z',
      };
      vi.mocked(getDiscoveryJob).mockResolvedValue(
        completedJob([
          candidate('1', { assessment: good }),
          candidate('2', { assessment: failed }),
          candidate('3'),
        ]) as any,
      );

      const { result } = await DiscoveryService.getDiscoveryStatus(scope, 'disc-9');

      expect(result?.candidates.map((c) => [c.externalId, c.status, c.assessment])).toEqual([
        ['node/1', 'new', good],
        // Imported since the search: the assessment stays with the row
        ['node/2', 'existing_lead', failed],
        // Found before REV-98: no assessment, never a made-up one
        ['node/3', 'new', undefined],
      ]);
    });

    it('should skip the lead lookup when nothing is new, and pass legacy results through', async () => {
      vi.mocked(getDiscoveryJob).mockResolvedValue(
        completedJob([candidate('1', { status: 'duplicate' })]) as any,
      );
      await DiscoveryService.getDiscoveryStatus(scope, 'disc-9');
      expect(Lead.find).not.toHaveBeenCalled();

      const legacy = { found: 1, created: 1, leadIds: ['x'] };
      expect(await DiscoveryService.withCurrentLeads(scope, legacy as any)).toBe(legacy);
      expect(await DiscoveryService.withCurrentLeads(scope, null)).toBeNull();
    });
  });

  describe('unavailable candidates (REV-225)', () => {
    const held = new Date('2026-12-11T00:00:00.000Z');
    const cooldown = new Date('2027-01-10T00:00:00.000Z');
    const availability = () =>
      new Map([
        ['clinic-2.lt', { reason: 'held' as const, until: held }],
        ['clinic-3.lt', { reason: 'cooldown' as const, until: cooldown }],
        ['clinic-4.lt', { reason: 'opted_out' as const }],
      ]);

    it('marks new candidates the studio cannot claim, and leaves existing leads and other statuses alone', async () => {
      mockExistingLeads(['clinic-5.lt']);
      vi.mocked(contactAvailabilityByDomain).mockResolvedValue(
        new Map([...availability(), ['clinic-5.lt', { reason: 'held' as const, until: held }]]),
      );
      vi.mocked(getDiscoveryJob).mockResolvedValue(
        completedJob([
          candidate('1'),
          candidate('2'),
          candidate('3'),
          candidate('4', { email: 'hi@clinic-4.lt' }),
          candidate('5'),
          candidate('6', { status: 'no_website', website: undefined, domain: undefined }),
        ]) as any,
      );

      const { result } = await DiscoveryService.getDiscoveryStatus(scope, 'disc-9');

      expect(result?.candidates.map((c) => [c.externalId, c.status, c.unavailable])).toEqual([
        ['node/1', 'new', undefined],
        ['node/2', 'new', { reason: 'held', until: held.toISOString() }],
        ['node/3', 'new', { reason: 'cooldown', until: cooldown.toISOString() }],
        ['node/4', 'new', { reason: 'opted_out' }],
        ['node/5', 'existing_lead', undefined],
        ['node/6', 'no_website', undefined],
      ]);
      // The guessed info@ address is checked when the candidate has no email
      const items = vi.mocked(contactAvailabilityByDomain).mock.calls[0]![0];
      expect(items).toContainEqual({ domain: 'clinic-1.lt', email: 'info@clinic-1.lt' });
      expect(items).toContainEqual({ domain: 'clinic-4.lt', email: 'hi@clinic-4.lt' });
    });

    it('imports the first and third, reports the held middle one with its date, and keeps going', async () => {
      mockExistingLeads([]);
      vi.mocked(contactAvailabilityByDomain).mockResolvedValue(
        new Map([['clinic-2.lt', { reason: 'held' as const, until: held }]]),
      );
      vi.mocked(getDiscoveryJob).mockResolvedValue(
        completedJob([candidate('1'), candidate('2'), candidate('3')]) as any,
      );
      let n = 0;
      vi.mocked(LeadService.createLead).mockImplementation(
        async () => ({ lead: { _id: { toString: () => `L${++n}` } }, auditId: 'a' }) as any,
      );

      const result = await DiscoveryService.importCandidates(scope, 'disc-9', {
        externalIds: ['node/1', 'node/2', 'node/3'],
      });

      expect(result.imported).toBe(2);
      expect(result.results).toEqual([
        { externalId: 'node/1', outcome: 'imported', leadId: 'L1' },
        { externalId: 'node/2', outcome: 'right_held', until: held.toISOString() },
        { externalId: 'node/3', outcome: 'imported', leadId: 'L2' },
      ]);
      expect(LeadService.createLead).toHaveBeenCalledTimes(2);
    });

    it('hands the provider country and the listed address to the lead (REV-298)', async () => {
      mockExistingLeads([]);
      vi.mocked(contactAvailabilityByDomain).mockResolvedValue(availability());
      vi.mocked(getDiscoveryJob).mockResolvedValue(
        completedJob([
          candidate('1', { countryCode: 'PL', address: 'Złota 44, 00-120 Warszawa' }),
          candidate('6'),
        ]) as any,
      );
      vi.mocked(LeadService.createLead).mockImplementation(
        async () => ({ lead: { _id: { toString: () => 'L' } }, auditId: 'a' }) as any,
      );
      await DiscoveryService.importCandidates(scope, 'disc-9', {
        externalIds: ['node/1', 'node/6'],
      });
      const [first, second] = vi.mocked(LeadService.createLead).mock.calls.map((c) => c[1]);
      expect(first).toMatchObject({ countryCode: 'PL', address: 'Złota 44, 00-120 Warszawa' });
      expect(second).not.toHaveProperty('countryCode');
      expect(second).not.toHaveProperty('address');
    });

    it('reports cooldown and opted_out candidates without creating them', async () => {
      mockExistingLeads([]);
      vi.mocked(contactAvailabilityByDomain).mockResolvedValue(availability());
      vi.mocked(getDiscoveryJob).mockResolvedValue(
        completedJob([candidate('3'), candidate('4')]) as any,
      );
      const result = await DiscoveryService.importCandidates(scope, 'disc-9', {
        externalIds: ['node/3', 'node/4'],
      });
      expect(result.results).toEqual([
        { externalId: 'node/3', outcome: 'cooldown', until: cooldown.toISOString() },
        { externalId: 'node/4', outcome: 'opted_out' },
      ]);
      expect(LeadService.createLead).not.toHaveBeenCalled();
    });

    it('maps a refusal that happens at the add (a race after the read) to the same outcomes and continues', async () => {
      mockExistingLeads([]);
      vi.mocked(getDiscoveryJob).mockResolvedValue(
        completedJob([candidate('1'), candidate('2'), candidate('3'), candidate('4')]) as any,
      );
      vi.mocked(LeadService.createLead)
        .mockRejectedValueOnce(
          new AppError(409, 'CONTACT_RIGHT_HELD', 'held', { expiresAt: held.toISOString() }),
        )
        .mockRejectedValueOnce(
          new AppError(409, 'BUSINESS_IN_COOLDOWN', 'cooldown', {
            availableAt: cooldown.toISOString(),
          }),
        )
        .mockRejectedValueOnce(new AppError(409, 'BUSINESS_OPTED_OUT', 'out'))
        .mockResolvedValueOnce({ lead: { _id: { toString: () => 'L4' } }, auditId: 'a' } as any);

      const result = await DiscoveryService.importCandidates(scope, 'disc-9', {
        externalIds: ['node/1', 'node/2', 'node/3', 'node/4'],
      });

      expect(result.results).toEqual([
        { externalId: 'node/1', outcome: 'right_held', until: held.toISOString() },
        { externalId: 'node/2', outcome: 'cooldown', until: cooldown.toISOString() },
        { externalId: 'node/3', outcome: 'opted_out' },
        { externalId: 'node/4', outcome: 'imported', leadId: 'L4' },
      ]);
      expect(LeadService.createLead).toHaveBeenCalledTimes(4);
    });
  });

  describe('importCandidates (REV-29)', () => {
    beforeEach(() => {
      mockExistingLeads([]);
      let n = 0;
      vi.mocked(LeadService.createLead).mockImplementation(async () => {
        const id = `new-lead-${++n}`;
        return { lead: { _id: { toString: () => id } }, auditId: 'a', jobId: 'j' } as any;
      });
    });

    it("should give every imported lead the operator's locale (REV-162)", async () => {
      vi.mocked(getDiscoveryJob).mockResolvedValue(
        completedJob([candidate('1'), candidate('2')]) as any,
      );
      await DiscoveryService.importCandidates(scope, 'disc-9', {
        externalIds: ['node/1', 'node/2'],
        operatorLocale: 'ru',
      });
      for (const call of vi.mocked(LeadService.createLead).mock.calls)
        expect(call[0]).toMatchObject({ operatorLocale: 'ru' });
      expect(LeadService.createLead).toHaveBeenCalledTimes(2);
    });

    it("should add the leads to the caller's studio, and report a site the studio already has as existing (REV-208)", async () => {
      vi.mocked(getDiscoveryJob).mockResolvedValue(
        completedJob([candidate('1'), candidate('2')]) as any,
      );
      vi.mocked(LeadService.createLead)
        .mockRejectedValueOnce(
          new AppError(409, 'LEAD_ALREADY_EXISTS', 'exists', { leadId: 'old-lead' }),
        )
        .mockResolvedValueOnce({
          lead: { _id: { toString: () => 'new-lead' } },
          auditId: 'a',
          jobId: 'j',
        } as any);
      const result = await DiscoveryService.importCandidates(scope, 'disc-9', {
        externalIds: ['node/1', 'node/2'],
      });
      for (const call of vi.mocked(LeadService.createLead).mock.calls)
        expect(call[1]).toMatchObject({ tenantId: TENANT });
      expect(result.results).toEqual([
        { externalId: 'node/1', outcome: 'existing_lead', leadId: 'old-lead' },
        { externalId: 'node/2', outcome: 'imported', leadId: 'new-lead' },
      ]);
    });

    it('should create leads from the stored candidates with discovery tags', async () => {
      vi.mocked(getDiscoveryJob).mockResolvedValue(
        completedJob([
          candidate('1', { email: 'hi@clinic-1.lt', phone: '+370 600', city: 'Vilnius' }),
          candidate('2'),
        ]) as any,
      );

      const result = await DiscoveryService.importCandidates(scope, 'disc-9', {
        externalIds: ['node/1', 'node/2'],
      });

      expect(LeadService.createLead).toHaveBeenNthCalledWith(
        1,
        {
          businessName: 'Clinic 1',
          originalUrl: 'https://clinic-1.lt/',
          contactEmail: 'hi@clinic-1.lt',
          niche: 'dental',
          city: 'Vilnius',
          contactPhone: '+370 600',
        },
        {
          tags: ['discovered', 'source:osm'],
          source: 'osm',
          externalId: 'osm:node/1',
          tenantId: TENANT,
        },
      );
      // No listed email: guessed address, tagged for replacement after the audit; job location as city
      expect(LeadService.createLead).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ contactEmail: 'info@clinic-2.lt', city: 'Vilnius, Lithuania' }),
        {
          tags: ['discovered', 'source:osm', 'email-guessed'],
          source: 'osm',
          externalId: 'osm:node/2',
          tenantId: TENANT,
        },
      );
      expect(result).toEqual({
        imported: 2,
        results: [
          { externalId: 'node/1', outcome: 'imported', leadId: 'new-lead-1' },
          { externalId: 'node/2', outcome: 'imported', leadId: 'new-lead-2' },
        ],
      });
    });

    it('should report unknown, non-importable, and already-imported ids without creating leads', async () => {
      mockExistingLeads(['clinic-4.lt']);
      vi.mocked(getDiscoveryJob).mockResolvedValue(
        completedJob([
          candidate('2', { status: 'no_website', website: undefined, domain: undefined }),
          candidate('3', { status: 'existing_lead', leadId: 'old-lead' }),
          candidate('4'),
        ]) as any,
      );

      const result = await DiscoveryService.importCandidates(scope, 'disc-9', {
        externalIds: ['node/404', 'node/2', 'node/3', 'node/4'],
      });

      expect(LeadService.createLead).not.toHaveBeenCalled();
      expect(result).toEqual({
        imported: 0,
        results: [
          { externalId: 'node/404', outcome: 'not_found' },
          { externalId: 'node/2', outcome: 'not_importable' },
          { externalId: 'node/3', outcome: 'existing_lead', leadId: 'old-lead' },
          { externalId: 'node/4', outcome: 'existing_lead', leadId: 'lead-clinic-4.lt' },
        ],
      });
    });

    it('should block an import when the listing became a lead after the search, by id or phone (REV-35)', async () => {
      mockLeadIdentities([
        { _id: 'added-by-id', externalId: 'osm:node/5', domain: 'moved.lt' },
        { _id: 'added-by-phone', phoneE164: '+37060000006' },
      ]);
      vi.mocked(getDiscoveryJob).mockResolvedValue(
        completedJob([
          candidate('5'),
          candidate('6', { phone: '00370 600 00006' }),
          candidate('7'),
        ]) as any,
      );

      const result = await DiscoveryService.importCandidates(scope, 'disc-9', {
        externalIds: ['node/5', 'node/6', 'node/7'],
      });

      expect(LeadService.createLead).toHaveBeenCalledTimes(1);
      expect(result.results).toEqual([
        { externalId: 'node/5', outcome: 'existing_lead', leadId: 'added-by-id' },
        { externalId: 'node/6', outcome: 'existing_lead', leadId: 'added-by-phone' },
        { externalId: 'node/7', outcome: 'imported', leadId: 'new-lead-1' },
      ]);
    });

    it('should record failures and keep importing the rest', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.mocked(getDiscoveryJob).mockResolvedValue(
        completedJob([candidate('1'), candidate('2')]) as any,
      );
      vi.mocked(LeadService.createLead).mockRejectedValueOnce(new Error('validation failed'));

      const result = await DiscoveryService.importCandidates(scope, 'disc-9', {
        externalIds: ['node/1', 'node/2'],
      });

      expect(result.imported).toBe(1);
      expect(result.results.map((r) => r.outcome)).toEqual(['failed', 'imported']);
    });

    it('should stop creating leads once the audit queue is down, and name the lead it failed (REV-202)', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.mocked(getDiscoveryJob).mockResolvedValue(
        completedJob([candidate('1'), candidate('2'), candidate('3')]) as any,
      );
      vi.mocked(LeadService.createLead)
        .mockResolvedValueOnce({
          lead: { _id: { toString: () => 'L1' } },
          auditId: 'a',
          jobId: 'j',
        } as any)
        .mockRejectedValueOnce(
          new AppError(503, 'AUDIT_QUEUE_UNAVAILABLE', 'queue down', { leadId: 'L2' }),
        );

      const result = await DiscoveryService.importCandidates(scope, 'disc-9', {
        externalIds: ['node/1', 'node/2', 'node/3'],
      });

      expect(result.imported).toBe(1);
      expect(result.results).toEqual([
        { externalId: 'node/1', outcome: 'imported', leadId: 'L1' },
        { externalId: 'node/2', outcome: 'failed', leadId: 'L2' },
        { externalId: 'node/3', outcome: 'failed' },
      ]);
      expect(LeadService.createLead).toHaveBeenCalledTimes(2);
    });

    it('should throw 404 for an unknown job and 409 for an unfinished one', async () => {
      vi.mocked(getDiscoveryJob).mockResolvedValue(undefined);
      const missing = await DiscoveryService.importCandidates(scope, 'x', {
        externalIds: ['node/1'],
      }).catch((e) => e);
      expect(missing).toBeInstanceOf(AppError);
      expect(missing.statusCode).toBe(404);
      expect(missing.code).toBe('DISCOVERY_JOB_NOT_FOUND');

      vi.mocked(getDiscoveryJob).mockResolvedValue(completedJob([candidate('1')], 'active') as any);
      const running = await DiscoveryService.importCandidates(scope, 'x', {
        externalIds: ['node/1'],
      }).catch((e) => e);
      expect(running.statusCode).toBe(409);
      expect(running.code).toBe('DISCOVERY_JOB_NOT_COMPLETED');
      expect(LeadService.createLead).not.toHaveBeenCalled();
    });

    it('should treat a legacy job without candidates as having nothing to import', async () => {
      vi.mocked(getDiscoveryJob).mockResolvedValue({
        ...completedJob([]),
        returnvalue: { found: 1, created: 1, leadIds: ['x'] },
      } as any);
      const result = await DiscoveryService.importCandidates(scope, 'disc-9', {
        externalIds: ['node/1'],
      });
      expect(result).toEqual({
        imported: 0,
        results: [{ externalId: 'node/1', outcome: 'not_found' }],
      });
    });
  });
});
