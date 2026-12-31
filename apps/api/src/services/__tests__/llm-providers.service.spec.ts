import { afterEach, describe, expect, it, vi } from 'vitest';
import { getLlmProviders } from '../llm-providers.service.js';

describe('getLlmProviders while Redis does not answer (REV-317)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('answers with no provider available after 2 s', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const redis = { get: () => new Promise<string | null>(() => {}) };
    let answer: Awaited<ReturnType<typeof getLlmProviders>> | undefined;
    void getLlmProviders(redis, 'test').then((value) => (answer = value));

    await vi.advanceTimersByTimeAsync(1999);
    expect(answer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);

    expect(answer?.workersOnline).toBe(false);
    expect(answer?.providers.length).toBeGreaterThan(0);
    expect(answer?.providers.every((p) => !p.available)).toBe(true);
  });
});
