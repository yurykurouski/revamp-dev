import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ownerWithdrawalApi } from '../owner.js';
import { useAuthStore } from '../../store/useAuthStore.js';

const TOKEN = 'A'.repeat(43);
const jsonRes = (body: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

describe('ownerWithdrawalApi (REV-258)', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
    useAuthStore.setState({ session: { token: 'studio-token', user: { id: 'u', email: 'a@b.test' }, organization: { id: 'o', name: 'O' }, role: 'owner' } });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('lookup and withdraw POST the token in the body to /public/withdrawals/lookup and /public/withdrawals, with no auth header', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonRes({ success: true, data: { state: 'CONSENTED', domain: 'x.test', consentedAt: '2026-12-05T10:00:00.000Z' } }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await ownerWithdrawalApi.lookup(TOKEN)).toMatchObject({ state: 'CONSENTED', domain: 'x.test' });
    expect(await ownerWithdrawalApi.withdraw(TOKEN)).toMatchObject({ state: 'CONSENTED' });
    const [lookupUrl, lookupInit] = fetchMock.mock.calls[0]!;
    const [withdrawUrl, withdrawInit] = fetchMock.mock.calls[1]!;
    expect(String(lookupUrl)).toMatch(/\/public\/withdrawals\/lookup$/);
    expect(String(withdrawUrl)).toMatch(/\/public\/withdrawals$/);
    for (const init of [lookupInit, withdrawInit]) {
      expect(init.method).toBe('POST');
      expect(JSON.parse(init.body)).toEqual({ token: TOKEN });
      expect(JSON.stringify(init.headers)).not.toMatch(/authorization/i);
    }
  });

  it('turns an error answer into an ApiError with its code', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonRes({ success: false, error: { code: 'OWNER_WITHDRAWAL_INVALID', message: 'nope' } }, 400)));
    await expect(ownerWithdrawalApi.lookup(TOKEN)).rejects.toMatchObject({ status: 400, code: 'OWNER_WITHDRAWAL_INVALID' });
  });
});
