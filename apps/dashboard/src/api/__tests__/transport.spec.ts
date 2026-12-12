import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IAuthSession } from '@revamp/shared-types';
import { ApiError, apiClient, organizationApi } from '../client.js';
import { useAuthStore } from '../../store/useAuthStore.js';

const session: IAuthSession = {
  token: 'tok.en.value',
  user: { id: 'u1', email: 'owner@studio.test' },
  organization: { id: 'o1', name: 'Pixel Studio' },
  role: 'owner',
};

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const revampLogs = (spy: ReturnType<typeof vi.spyOn>) =>
  spy.mock.calls.filter((c: unknown[]) => c[0] === '[revamp]');

/** The shared transport and error handling (REV-246), checked through the public requests that use them */
describe('transport (REV-246)', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    useAuthStore.setState({ session: null });
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('returns the data of a 2xx answer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonRes({ success: true, data: { total: 3 } })),
    );
    await expect(apiClient.getLeadStats()).resolves.toEqual({ total: 3 });
  });

  it('turns a 4xx answer into an ApiError with status, code and message, and does not log it', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonRes({ success: false, error: { code: 'NOT_FOUND', message: 'No such lead' } }, 404),
        ),
    );
    await expect(apiClient.getLeadStats()).rejects.toMatchObject({
      name: 'ApiError',
      status: 404,
      code: 'NOT_FOUND',
      message: 'No such lead',
    });
    expect(revampLogs(errorSpy)).toHaveLength(0);
  });

  it('falls back to a status message for a non-JSON error body', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>', { status: 400 })));
    await expect(apiClient.getLeadStats()).rejects.toMatchObject({
      status: 400,
      message: 'Server error (400)',
    });
  });

  it('turns a 2xx answer without data into a malformed-response error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonRes({ success: true })));
    await expect(apiClient.getLeadStats()).rejects.toThrow('Malformed server response');
  });

  it('reads a data-less success answer (readOkOrThrow) and the same ApiError for its failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonRes({ success: true })));
    await expect(organizationApi.removeMember('u2')).resolves.toBeUndefined();
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonRes({ success: false, error: { code: 'FORBIDDEN', message: 'Owners only' } }, 403),
        ),
    );
    await expect(organizationApi.removeMember('u2')).rejects.toBeInstanceOf(ApiError);
  });

  it('logs a 5xx as a request error and still throws the ApiError', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonRes({ success: false, error: { code: 'INTERNAL_ERROR', message: 'x' } }, 500),
        ),
    );
    await expect(apiClient.getLeadStats()).rejects.toBeInstanceOf(ApiError);
    await vi.waitFor(() => expect(revampLogs(errorSpy)).toHaveLength(1));
    expect(revampLogs(errorSpy)[0]![1]).toBe('request');
  });

  it('logs a network error and rethrows the original error', async () => {
    const failure = new TypeError('Failed to fetch');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(failure));
    await expect(apiClient.getLeadStats()).rejects.toBe(failure);
    expect(revampLogs(errorSpy)).toHaveLength(1);
    expect(revampLogs(errorSpy)[0]![1]).toBe('network');
  });

  it('signs out on a 401 to a signed-in request', async () => {
    useAuthStore.setState({ session });
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonRes({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Sign in' } }, 401),
        ),
    );
    await expect(apiClient.getLeadStats()).rejects.toBeInstanceOf(ApiError);
    expect(useAuthStore.getState().session).toBeNull();
  });

  it('on a 403 asks /auth/me once and takes the new role', async () => {
    useAuthStore.setState({ session });
    const context = {
      user: session.user,
      organization: session.organization,
      role: 'viewer' as const,
    };
    const fetchMock = vi
      .fn()
      .mockImplementation(async (url: string) =>
        /\/auth\/me$/.test(url)
          ? jsonRes({ success: true, data: context })
          : jsonRes({ success: false, error: { code: 'FORBIDDEN', message: 'no' } }, 403),
      );
    vi.stubGlobal('fetch', fetchMock);
    await expect(apiClient.getLeadStats()).rejects.toBeInstanceOf(ApiError);
    await vi.waitFor(() => expect(useAuthStore.getState().session?.role).toBe('viewer'));
    expect(fetchMock.mock.calls.filter(([url]) => /\/auth\/me$/.test(url as string))).toHaveLength(
      1,
    );
  });
});
