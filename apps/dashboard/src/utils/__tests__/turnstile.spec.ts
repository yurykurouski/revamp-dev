/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

type Loader = typeof import('../turnstile.js');

/** A fresh module (an empty cache) with `document.head.appendChild` intercepted: no request to Cloudflare in a test */
async function setup() {
  vi.resetModules();
  const appended: HTMLScriptElement[] = [];
  vi.spyOn(document.head, 'appendChild').mockImplementation(<T extends Node>(node: T): T => {
    appended.push(node as unknown as HTMLScriptElement);
    return node;
  });
  const mod: Loader = await import('../turnstile.js');
  return { mod, appended };
}

describe('loadTurnstile (REV-259)', () => {
  beforeEach(() => {
    delete (window as { turnstile?: unknown }).turnstile;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as { turnstile?: unknown }).turnstile;
  });

  it('adds one script tag with render=explicit, however often it is called', async () => {
    const { mod, appended } = await setup();
    void mod.loadTurnstile();
    void mod.loadTurnstile();
    void mod.loadTurnstile();
    expect(appended).toHaveLength(1);
    expect(appended[0]!.src).toBe(mod.TURNSTILE_SCRIPT_URL);
    expect(mod.TURNSTILE_SCRIPT_URL).toBe(
      'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',
    );
    expect(appended[0]!.async).toBe(true);
    expect(appended[0]!.defer).toBe(true);
  });

  it('resolves with window.turnstile after the script loads', async () => {
    const { mod, appended } = await setup();
    const api = { render: vi.fn(), reset: vi.fn(), remove: vi.fn() };
    const loading = mod.loadTurnstile();
    (window as { turnstile?: unknown }).turnstile = api;
    appended[0]!.dispatchEvent(new Event('load'));
    await expect(loading).resolves.toBe(api);
    await expect(mod.loadTurnstile()).resolves.toBe(api);
    expect(appended).toHaveLength(1);
  });

  it('rejects on a script error and tries again on the next call', async () => {
    const { mod, appended } = await setup();
    const first = mod.loadTurnstile();
    appended[0]!.dispatchEvent(new Event('error'));
    await expect(first).rejects.toThrow();
    const second = mod.loadTurnstile();
    expect(appended).toHaveLength(2);
    const api = { render: vi.fn(), reset: vi.fn(), remove: vi.fn() };
    (window as { turnstile?: unknown }).turnstile = api;
    appended[1]!.dispatchEvent(new Event('load'));
    await expect(second).resolves.toBe(api);
  });

  it('rejects when the script loaded but defined no turnstile', async () => {
    const { mod, appended } = await setup();
    const loading = mod.loadTurnstile();
    appended[0]!.dispatchEvent(new Event('load'));
    await expect(loading).rejects.toThrow();
  });
});
