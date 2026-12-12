import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ApiError, apiClient, authApi, invitationApi } from '../client.js';
import { ownerCheckApi } from '../owner.js';
import { useAuthStore } from '../../store/useAuthStore.js';

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** The `[revamp]` lines only: React and other code may log on their own */
const revampLogs = (spy: ReturnType<typeof vi.spyOn>) =>
  spy.mock.calls.filter((c: unknown[]) => c[0] === '[revamp]');

describe('request logging (REV-212)', () => {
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

  it('logs a 5xx once with method, path (no query), status and code, and the caller still gets its ApiError', async () => {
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
    const [, kind, , ctx] = revampLogs(errorSpy)[0];
    expect(kind).toBe('request');
    expect(ctx).toEqual({
      method: 'GET',
      path: '/api/v1/leads/stats',
      status: 500,
      code: 'INTERNAL_ERROR',
    });
  });

  it('logs a 5xx without a code when the body is not JSON', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>', { status: 502 })));
    await expect(apiClient.getLeadStats()).rejects.toBeInstanceOf(ApiError);
    await vi.waitFor(() => expect(revampLogs(errorSpy)).toHaveLength(1));
    expect(revampLogs(errorSpy)[0][3]).toMatchObject({ status: 502 });
    expect(revampLogs(errorSpy)[0][3].code).toBeUndefined();
  });

  it('replaces a 43-character token segment of the path with :token, so an owner token never reaches a log (REV-259)', async () => {
    const token = 'Ab1_-'.repeat(8) + 'xyz';
    expect(token).toHaveLength(43);
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonRes({ success: false, error: { code: 'INTERNAL_ERROR', message: 'x' } }, 500),
        ),
    );
    await expect(ownerCheckApi.view(token)).rejects.toBeInstanceOf(ApiError);
    await vi.waitFor(() => expect(revampLogs(errorSpy)).toHaveLength(1));
    const ctx = revampLogs(errorSpy)[0][3];
    expect(ctx.path).toBe('/api/v1/public/checks/:token');
    expect(JSON.stringify(revampLogs(errorSpy))).not.toContain(token);
  });

  it('does not log 4xx answers', async () => {
    for (const status of [400, 404, 409]) {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(
            jsonRes({ success: false, error: { code: 'X', message: 'x' } }, status),
          ),
      );
      await expect(apiClient.getLeadStats()).rejects.toBeInstanceOf(ApiError);
    }
    await new Promise((r) => setTimeout(r, 10));
    expect(revampLogs(errorSpy)).toHaveLength(0);
  });

  it('logs a network failure and rethrows the same error', async () => {
    const err = new TypeError('Failed to fetch');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(err));
    await expect(apiClient.getLeadStats()).rejects.toBe(err);
    expect(revampLogs(errorSpy)).toHaveLength(1);
    expect(revampLogs(errorSpy)[0][1]).toBe('network');
    expect(revampLogs(errorSpy)[0][3]).toEqual({ method: 'GET', path: '/api/v1/leads/stats' });
  });

  it('covers the public calls: login logs a 503 and a network error', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(jsonRes({ success: false, error: { code: 'DOWN', message: 'x' } }, 503)),
    );
    await expect(authApi.login({ email: 'a@b.test', password: 'pw' })).rejects.toBeInstanceOf(
      ApiError,
    );
    await vi.waitFor(() => expect(revampLogs(errorSpy)).toHaveLength(1));
    expect(revampLogs(errorSpy)[0][3]).toMatchObject({ method: 'POST', status: 503, code: 'DOWN' });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(authApi.login({ email: 'a@b.test', password: 'pw' })).rejects.toBeInstanceOf(
      TypeError,
    );
    expect(revampLogs(errorSpy)).toHaveLength(2);
    expect(revampLogs(errorSpy)[1][1]).toBe('network');
  });

  it('covers the invitation calls', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(invitationApi.preview('tok')).rejects.toBeInstanceOf(TypeError);
    await expect(invitationApi.join('tok', 'pw')).rejects.toBeInstanceOf(TypeError);
    expect(revampLogs(errorSpy)).toHaveLength(2);
  });

  it('never logs the query string', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(jsonRes({ success: false, error: { code: 'X', message: 'x' } }, 500)),
    );
    await expect(apiClient.getLeads({ search: 'secret' } as never)).rejects.toThrow();
    await vi.waitFor(() => expect(revampLogs(errorSpy)).toHaveLength(1));
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('secret');
    expect(revampLogs(errorSpy)[0][3].path).toBe('/api/v1/leads');
  });

  it('never logs the token or the request body', async () => {
    useAuthStore.setState({
      session: {
        token: 'tok.en.value',
        user: { id: 'u1', email: 'o@s.test' },
        organization: { id: 'o1', name: 'P' },
        role: 'owner',
      },
    });
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(jsonRes({ success: false, error: { code: 'X', message: 'x' } }, 500)),
    );
    await expect(
      authApi.login({ email: 'a@b.test', password: 'hunter2-password' }),
    ).rejects.toBeInstanceOf(ApiError);
    await vi.waitFor(() => expect(revampLogs(errorSpy)).toHaveLength(1));
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(apiClient.getLeadStats()).rejects.toBeInstanceOf(TypeError);
    const logged = JSON.stringify(errorSpy.mock.calls);
    expect(logged).not.toContain('tok.en.value');
    expect(logged).not.toContain('Bearer');
    expect(logged).not.toContain('hunter2-password');
  });
});
