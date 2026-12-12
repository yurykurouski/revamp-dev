import { afterEach, describe, expect, it, vi } from 'vitest';

// Loading the app imports the queues; none of them may connect to Redis or Mongo here
vi.mock('../queues/audit.queue.js');
vi.mock('../queues/ai.queue.js', () => ({ addAiGenerationJob: vi.fn(), aiGenerationQueue: {} }));
vi.mock('../queues/deploy.queue.js', () => ({ deployQueue: {} }));
vi.mock('../queues/email.queue.js', () => ({
  addEmailDispatchJob: vi.fn(),
  calculateDispatchDelay: vi.fn(),
  emailQueue: {},
}));
vi.mock('../queues/email-test.queue.js', () => ({ sendTestEmailJob: vi.fn() }));
vi.mock('../queues/mvp-page.queue.js', () => ({
  runMvpPageJob: vi.fn(),
  MVP_PAGE_CHANGE_WAIT_MS: 420_000,
  MVP_PAGE_PUBLISH_WAIT_MS: 120_000,
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const appWith = async (hops?: string) => {
  vi.resetModules();
  if (hops === undefined) vi.stubEnv('TRUST_PROXY_HOPS', '');
  else vi.stubEnv('TRUST_PROXY_HOPS', hops);
  return (await import('../app.js')).createApp();
};

describe('TRUST_PROXY_HOPS (REV-254)', () => {
  it('trusts that many proxies, so req.ip is the client behind nginx', async () => {
    expect((await appWith('1')).get('trust proxy')).toBe(1);
  });

  it('trusts none by default', async () => {
    expect((await appWith('0')).get('trust proxy')).toBe(false);
  });
});
