import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { ApiError, adminApi, authApi, marketApi } from '../client.js';

const jsonRes = (body: unknown, status = 200) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

const ID = 'a'.repeat(24);
const lot = {
  id: ID,
  niche: 'dental',
  city: 'Warsaw',
  band: 'A',
  priceCents: 4900,
  currency: 'USD',
  releaseAt: '2026-12-01T09:00:00.000Z',
  signals: [{ signal: 'lcp', level: 'high' }],
};

/** The URL and init of the one call the stub received */
const stub = (body: unknown, status = 200) => {
  const fetchMock = vi.fn().mockResolvedValue(jsonRes(body, status));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};
const call = (fetchMock: ReturnType<typeof vi.fn>) => {
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit | undefined];
  const parsed = new URL(url);
  return {
    path: parsed.pathname,
    query: Object.fromEntries(parsed.searchParams),
    init: init ?? {},
  };
};

describe('marketApi (REV-238)', () => {
  beforeEach(() =>
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    }),
  );
  afterEach(() => vi.unstubAllGlobals());

  it('lists lots with only the filters that are set', async () => {
    const fetchMock = stub({ success: true, data: { items: [lot], total: 1, page: 1, limit: 20 } });
    const page = await marketApi.listLots({
      niche: 'dental',
      city: ' Warsaw ',
      band: 'A',
      page: 2,
      limit: 20,
    });
    const c = call(fetchMock);
    expect(c.path).toMatch(/\/lots$/);
    expect(c.query).toEqual({ niche: 'dental', city: 'Warsaw', band: 'A', page: '2', limit: '20' });
    expect(page.items).toEqual([lot]);
    expect(page.total).toBe(1);
  });

  it('leaves out an empty city and the all-values filters', async () => {
    const fetchMock = stub({ success: true, data: { items: [], total: 0, page: 1, limit: 20 } });
    await marketApi.listLots({ city: '  ', page: 1, limit: 20 });
    expect(call(fetchMock).query).toEqual({ page: '1', limit: '20' });
  });

  it('refuses a listed lot without an id as a malformed response', async () => {
    stub({
      success: true,
      data: { items: [{ ...lot, id: undefined }], total: 1, page: 1, limit: 20 },
    });
    await expect(marketApi.listLots({ page: 1, limit: 20 })).rejects.toThrow(/Malformed/);
  });

  it('turns the rate limit into an ApiError with its code and the seconds', async () => {
    stub(
      {
        success: false,
        error: { code: 'RATE_LIMITED', message: 'Too many', details: { retryAfterSeconds: 12 } },
      },
      429,
    );
    const error = await marketApi.listLots({ page: 1, limit: 20 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('RATE_LIMITED');
    expect((error as ApiError).details).toEqual({ retryAfterSeconds: 12 });
  });

  it('reads the release schedule', async () => {
    const fetchMock = stub({
      success: true,
      data: { hoursUtc: [9, 15], next: ['2026-12-01T09:00:00.000Z'] },
    });
    expect(await marketApi.releases()).toEqual({
      hoursUtc: [9, 15],
      next: ['2026-12-01T09:00:00.000Z'],
    });
    expect(call(fetchMock).path).toMatch(/\/lots\/releases$/);
  });

  it('reserves a lot with a POST and no body', async () => {
    const data = {
      reservationId: 'r1',
      clientSecret: 'pi_secret',
      publishableKey: 'pk_test_x',
      expiresAt: '2026-12-01T09:15:00.000Z',
      amountCents: 4900,
      currency: 'USD',
    };
    const fetchMock = stub({ success: true, data }, 201);
    expect(await marketApi.reserve(ID)).toEqual(data);
    const c = call(fetchMock);
    expect(c.path).toMatch(new RegExp(`/lots/${ID}/reserve$`));
    expect(c.init.method).toBe('POST');
  });

  it('keeps the code of a refused reservation', async () => {
    stub({ success: false, error: { code: 'LOT_NOT_AVAILABLE', message: 'gone' } }, 409);
    await expect(marketApi.reserve(ID)).rejects.toMatchObject({
      code: 'LOT_NOT_AVAILABLE',
      status: 409,
    });
  });

  it('reads and cancels a reservation', async () => {
    const view = {
      id: 'r1',
      lotId: ID,
      status: 'PENDING',
      expiresAt: '2026-12-01T09:15:00.000Z',
      amountCents: 4900,
      currency: 'USD',
    };
    let fetchMock = stub({ success: true, data: view });
    expect(await marketApi.reservation('r1')).toEqual(view);
    expect(call(fetchMock).path).toMatch(/\/reservations\/r1$/);
    // The API answers only the new status
    fetchMock = stub({ success: true, data: { status: 'CANCELED' } });
    expect(await marketApi.cancelReservation('r1')).toEqual({ status: 'CANCELED' });
    const c = call(fetchMock);
    expect(c.path).toMatch(/\/reservations\/r1\/cancel$/);
    expect(c.init.method).toBe('POST');
  });

  it('keeps the client secret only while the reservation is pending', async () => {
    const base = {
      id: 'r1',
      lotId: ID,
      expiresAt: '2026-12-01T09:15:00.000Z',
      amountCents: 4900,
      currency: 'USD',
      clientSecret: 'pi_secret',
    };
    stub({ success: true, data: { ...base, status: 'PENDING' } });
    expect((await marketApi.reservation('r1')).clientSecret).toBe('pi_secret');
    for (const status of ['PAID', 'SUCCEEDED', 'EXPIRED', 'CANCELED', 'REFUNDING', 'REFUNDED']) {
      stub({ success: true, data: { ...base, status } });
      const view = await marketApi.reservation('r1');
      expect(view.status).toBe(status);
      expect(view).not.toHaveProperty('clientSecret');
    }
  });

  it('refuses a reservation answer without an id', async () => {
    stub({ success: true, data: { lotId: ID, status: 'PENDING' } });
    await expect(marketApi.reservation('r1')).rejects.toThrow(/Malformed/);
  });

  it('lists, adds and deletes interests', async () => {
    const interest = {
      id: ID,
      niche: 'dental',
      city: 'Warsaw',
      createdAt: '2026-11-29T10:00:00.000Z',
    };
    let fetchMock = stub({ success: true, data: [interest] });
    expect(await marketApi.interests()).toEqual([interest]);
    expect(call(fetchMock).path).toMatch(/\/interests$/);

    fetchMock = stub({ success: true, data: interest }, 201);
    await marketApi.addInterest({ niche: 'dental', city: 'Warsaw' });
    const add = call(fetchMock);
    expect(add.init.method).toBe('POST');
    expect(JSON.parse(add.init.body as string)).toEqual({ niche: 'dental', city: 'Warsaw' });

    fetchMock = stub({ success: true });
    await marketApi.deleteInterest(ID);
    const del = call(fetchMock);
    expect(del.init.method).toBe('DELETE');
    expect(del.path).toMatch(new RegExp(`/interests/${ID}$`));
  });

  it('refuses an interest without an id and keeps INTEREST_ALREADY_EXISTS', async () => {
    stub({ success: true, data: [{ niche: 'dental', city: 'Warsaw' }] });
    await expect(marketApi.interests()).rejects.toThrow(/Malformed/);
    stub({ success: false, error: { code: 'INTEREST_ALREADY_EXISTS', message: 'dup' } }, 409);
    await expect(marketApi.addInterest({ niche: 'dental', city: 'Warsaw' })).rejects.toMatchObject({
      code: 'INTEREST_ALREADY_EXISTS',
    });
  });
});

describe('adminApi (REV-238)', () => {
  beforeEach(() =>
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    }),
  );
  afterEach(() => vi.unstubAllGlobals());

  it('reads demand with the niche and minimum studios', async () => {
    const fetchMock = stub({
      success: true,
      data: [{ niche: 'dental', city: 'Warsaw', studios: 3 }],
    });
    expect(await adminApi.demand({ niche: 'dental', minStudios: 2 })).toEqual([
      { niche: 'dental', city: 'Warsaw', studios: 3 },
    ]);
    expect(call(fetchMock).path).toMatch(/\/admin\/demand$/);
    expect(call(fetchMock).query).toEqual({ niche: 'dental', minStudios: '2' });
  });

  it('lists scans with their pagination and refuses a scan without an id', async () => {
    const scan = {
      _id: ID,
      niche: 'dental',
      city: 'Warsaw',
      trigger: 'admin',
      status: 'DONE',
      counts: { found: 1, eligible: 1, audited: 1, skipped: 0, lots: 1 },
      createdAt: '2026-11-29T10:00:00.000Z',
      updatedAt: '2026-11-29T10:00:00.000Z',
    };
    const fetchMock = stub({
      success: true,
      data: [scan],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });
    const page = await adminApi.scans({ status: 'DONE', page: 1, limit: 20 });
    expect(page.items).toEqual([scan]);
    expect(page.pagination.total).toBe(1);
    expect(call(fetchMock).query).toEqual({ status: 'DONE', page: '1', limit: '20' });
    stub({
      success: true,
      data: [{ ...scan, _id: undefined }],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });
    await expect(adminApi.scans({ page: 1, limit: 20 })).rejects.toThrow(/Malformed/);
  });

  it('starts a scan and keeps SCAN_ALREADY_ACTIVE', async () => {
    const fetchMock = stub({ success: true, data: { _id: ID } }, 201);
    await adminApi.startScan({ niche: 'dental', city: 'Warsaw' });
    const c = call(fetchMock);
    expect(c.init.method).toBe('POST');
    expect(JSON.parse(c.init.body as string)).toEqual({ niche: 'dental', city: 'Warsaw' });
    stub({ success: false, error: { code: 'SCAN_ALREADY_ACTIVE', message: 'busy' } }, 409);
    await expect(adminApi.startScan({ niche: 'dental', city: 'Warsaw' })).rejects.toMatchObject({
      code: 'SCAN_ALREADY_ACTIVE',
    });
  });

  it('lists lots by status', async () => {
    const fetchMock = stub({
      success: true,
      data: [{ _id: ID, status: 'DRAFT' }],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });
    const page = await adminApi.lots({ status: 'DRAFT', page: 1, limit: 20 });
    expect(page.items).toHaveLength(1);
    expect(call(fetchMock).query).toEqual({ status: 'DRAFT', page: '1', limit: '20' });
  });

  it('lists the platform outbox with page and limit and refuses a message without an id (REV-255)', async () => {
    const mail = {
      id: ID,
      kind: 'OWNER_CONFIRMATION',
      deliveryMode: 'SIMULATED',
      to: 'a@example.com',
      subject: 's',
      text: 't',
      from: 'f',
      createdAt: '2026-11-30T10:00:00.000Z',
    };
    const fetchMock = stub({
      success: true,
      data: [mail],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });
    const result = await adminApi.platformEmails({ page: 1, limit: 20 });
    expect(result.items).toEqual([mail]);
    const c = call(fetchMock);
    expect(c.path).toMatch(/\/admin\/platform-emails$/);
    expect(c.query).toEqual({ page: '1', limit: '20' });
    stub({
      success: true,
      data: [{ ...mail, id: undefined }],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });
    await expect(adminApi.platformEmails({ page: 1, limit: 20 })).rejects.toThrow(/Malformed/);
  });

  it('runs a simulation with a POST of the numbers and keeps a refusal code (REV-239)', async () => {
    const fetchMock = stub({
      success: true,
      data: {
        params: { seed: 7, lots: 60, studios: 4, releases: 5 },
        currency: 'EUR',
        assumptions: [],
        scenarios: [],
        summary: [],
      },
    });
    const report = await adminApi.simulate({ seed: 7, lots: 60, studios: 4, releases: 5 });
    expect(report.params.seed).toBe(7);
    const c = call(fetchMock);
    expect(c.path).toMatch(/\/admin\/simulations$/);
    expect(c.init.method).toBe('POST');
    expect(JSON.parse(c.init.body as string)).toEqual({
      seed: 7,
      lots: 60,
      studios: 4,
      releases: 5,
    });
    stub({ success: false, error: { code: 'FORBIDDEN', message: 'no' } }, 403);
    await expect(
      adminApi.simulate({ seed: 7, lots: 60, studios: 4, releases: 5 }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', status: 403 });
  });

  it('opens a lot with an empty body (the next slot) and withdraws one', async () => {
    let fetchMock = stub({
      success: true,
      data: { _id: ID, status: 'OPEN', releaseAt: '2026-12-01T09:00:00.000Z' },
    });
    const opened = await adminApi.openLot(ID);
    expect(opened.releaseAt).toBe('2026-12-01T09:00:00.000Z');
    let c = call(fetchMock);
    expect(c.path).toMatch(new RegExp(`/admin/lots/${ID}/open$`));
    expect(c.init.method).toBe('POST');
    expect(JSON.parse(c.init.body as string)).toEqual({});

    fetchMock = stub({ success: true, data: { _id: ID, status: 'WITHDRAWN' } });
    await adminApi.withdrawLot(ID);
    c = call(fetchMock);
    expect(c.path).toMatch(new RegExp(`/admin/lots/${ID}/withdraw$`));
    expect(c.init.method).toBe('POST');
  });

  it('keeps the admin code of a refused open', async () => {
    stub({ success: false, error: { code: 'LOT_ALREADY_LIVE', message: 'live' } }, 409);
    await expect(adminApi.openLot(ID)).rejects.toMatchObject({ code: 'LOT_ALREADY_LIVE' });
  });
});

describe('authApi.me (REV-238)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('keeps platformAdmin from the answer', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    const context = {
      user: { id: 'u1', email: 'a@b.test' },
      organization: { id: 'o1', name: 'S' },
      role: 'owner',
      platformAdmin: true,
    };
    stub({ success: true, data: context });
    expect(await authApi.me()).toEqual(context);
  });
});
