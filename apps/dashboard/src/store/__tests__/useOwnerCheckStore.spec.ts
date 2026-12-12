import { describe, it, expect, afterEach, vi } from 'vitest';
import { OWNER_CHECK_KEEP_DAYS } from '../../utils/ownerCheck.js';

const TOKEN = 'a'.repeat(43);
const OTHER = 'b'.repeat(43);
const DAY = 24 * 60 * 60 * 1000;

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

/** A fresh store module, as after a page load, over the given storage */
async function loadStore(storage: Partial<Storage> | ReturnType<typeof memoryStorage>) {
  vi.resetModules();
  vi.stubGlobal('localStorage', storage);
  return import('../useOwnerCheckStore.js');
}

describe('useOwnerCheckStore (REV-259)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('starts empty when storage is empty', async () => {
    const { useOwnerCheckStore } = await loadStore(memoryStorage());
    expect(useOwnerCheckStore.getState().lastCheck).toBeNull();
  });

  it('remember stores { viewToken, domain, savedAt } and persists it under revamp_owner_check', async () => {
    const storage = memoryStorage();
    const { useOwnerCheckStore, OWNER_CHECK_STORAGE_KEY } = await loadStore(storage);
    expect(OWNER_CHECK_STORAGE_KEY).toBe('revamp_owner_check');
    useOwnerCheckStore.getState().remember(TOKEN, 'example.test');
    const state = useOwnerCheckStore.getState().lastCheck!;
    expect(state).toMatchObject({ viewToken: TOKEN, domain: 'example.test' });
    expect(Number.isNaN(Date.parse(state.savedAt))).toBe(false);
    expect(JSON.parse(storage.map.get('revamp_owner_check')!)).toEqual(state);
  });

  it('reads the remembered check back after a reload', async () => {
    const storage = memoryStorage();
    const first = await loadStore(storage);
    first.useOwnerCheckStore.getState().remember(TOKEN, 'example.test');
    const second = await loadStore(storage);
    expect(second.useOwnerCheckStore.getState().lastCheck).toMatchObject({
      viewToken: TOKEN,
      domain: 'example.test',
    });
  });

  it('forget clears state and storage', async () => {
    const storage = memoryStorage();
    const { useOwnerCheckStore } = await loadStore(storage);
    useOwnerCheckStore.getState().remember(TOKEN, 'example.test');
    useOwnerCheckStore.getState().forget();
    expect(useOwnerCheckStore.getState().lastCheck).toBeNull();
    expect(storage.map.has('revamp_owner_check')).toBe(false);
  });

  it('forgetToken(token) clears only when it is the remembered token', async () => {
    const { useOwnerCheckStore } = await loadStore(memoryStorage());
    useOwnerCheckStore.getState().remember(TOKEN, 'example.test');
    useOwnerCheckStore.getState().forgetToken(OTHER);
    expect(useOwnerCheckStore.getState().lastCheck).not.toBeNull();
    useOwnerCheckStore.getState().forgetToken(TOKEN);
    expect(useOwnerCheckStore.getState().lastCheck).toBeNull();
  });

  it('freshCheck(now) is null after OWNER_CHECK_KEEP_DAYS', async () => {
    const { freshCheck } = await loadStore(memoryStorage());
    const saved = Date.parse('2026-12-01T00:00:00Z');
    const check = {
      viewToken: TOKEN,
      domain: 'example.test',
      savedAt: new Date(saved).toISOString(),
    };
    expect(freshCheck(check, saved + (OWNER_CHECK_KEEP_DAYS - 1) * DAY)).toEqual(check);
    expect(freshCheck(check, saved + OWNER_CHECK_KEEP_DAYS * DAY + 1)).toBeNull();
    expect(freshCheck(null, saved)).toBeNull();
  });

  it.each([
    ['not json', '{oops'],
    [
      'a short token',
      JSON.stringify({ viewToken: 'short', domain: 'x.test', savedAt: '2026-12-01T00:00:00Z' }),
    ],
    ['no domain', JSON.stringify({ viewToken: TOKEN, savedAt: '2026-12-01T00:00:00Z' })],
    ['a bad date', JSON.stringify({ viewToken: TOKEN, domain: 'x.test', savedAt: 'yesterday' })],
    ['an array', '[]'],
  ])('a corrupt or wrong-shaped stored value reads as empty (%s)', async (_name, raw) => {
    const { useOwnerCheckStore } = await loadStore(memoryStorage({ revamp_owner_check: raw }));
    expect(useOwnerCheckStore.getState().lastCheck).toBeNull();
  });

  it('storage that throws is ignored', async () => {
    const throwing = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    const { useOwnerCheckStore } = await loadStore(throwing);
    expect(useOwnerCheckStore.getState().lastCheck).toBeNull();
    useOwnerCheckStore.getState().remember(TOKEN, 'example.test');
    expect(useOwnerCheckStore.getState().lastCheck).toMatchObject({ viewToken: TOKEN });
    expect(() => useOwnerCheckStore.getState().forget()).not.toThrow();
  });
});
