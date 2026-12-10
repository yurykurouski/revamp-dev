import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script without type declarations
import { runSmoke } from '../stack-smoke.mjs';

type Reply = { status?: number; body?: unknown; text?: string; type?: string };

const API = 'http://api:4000/api/v1';
const DASHBOARD = 'http://dashboard:8080/';
const S3 = 'http://minio:9000';
const PAGE = `${S3}/revamp-demos/v/demo-page/index.html`;

/** A fake fetch: `overrides` replace the answer of one URL (by prefix and method); the rest answers like a healthy stack */
function fakeFetch(overrides: Record<string, Reply> = {}, calls: string[] = []) {
  return async (
    url: string,
    init?: { method?: string; headers?: Record<string, string> },
  ): Promise<unknown> => {
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${url}`);
    const key = `${method} ${url}`;
    const override = Object.entries(overrides).find(([prefix]) => key.startsWith(prefix))?.[1];
    let reply: Reply;
    if (override) reply = override;
    else if (url === `${API}/health`) reply = { status: 200, body: { status: 'ok' } };
    else if (url === `${API}/auth/register`)
      reply = { status: 201, body: { success: true, data: { token: 'smoke-token' } } };
    else if (url === `${API}/auth/login`)
      reply = { status: 200, body: { success: true, data: { token: 'owner-token' } } };
    else if (url.startsWith(`${API}/leads`)) {
      const owner = init?.headers?.Authorization === 'Bearer owner-token';
      reply = owner
        ? { status: 200, body: { success: true, data: [{}], pagination: { total: 12 } } }
        : { status: 200, body: { success: true, data: [], pagination: { total: 0 } } };
    } else if (url === PAGE)
      reply = { status: 200, type: 'text/html; charset=utf-8', text: '<html></html>' };
    else if (url === DASHBOARD)
      reply = { status: 200, type: 'text/html', text: '<body><div id="root"></div></body>' };
    else reply = { status: 404 };
    return {
      status: reply.status ?? 200,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === 'content-type' ? (reply.type ?? 'application/json') : null,
      },
      json: async () => reply.body ?? {},
      text: async () => reply.text ?? '',
    };
  };
}

const seedOk = async () => ({
  inserted: 12,
  leadCount: 12,
  pageSlug: 'demo-page',
  ownerEmail: 'owner@demo.test',
  ownerPassword: 'pw',
});

const run = (options: { fetch?: unknown; seed?: () => Promise<unknown>; log?: string[] } = {}) => {
  const lines: string[] = options.log ?? [];
  return runSmoke({
    fetch: options.fetch ?? fakeFetch(),
    seed: options.seed ?? seedOk,
    log: (line: string) => lines.push(line),
    apiUrl: API,
    dashboardUrl: DASHBOARD,
    s3PublicUrl: S3,
    email: 'smoke-1@example.test',
    password: 'a-long-random-password',
  });
};

describe('runSmoke (REV-268)', () => {
  it('walks the eight steps in order when the stack is healthy', async () => {
    const log: string[] = [];
    await run({ log });
    expect(log.map((line) => line.replace('[smoke] ok ', ''))).toEqual([
      'health',
      'register',
      'isolation',
      'seed',
      'isolation',
      'login',
      'demo-page',
      'dashboard',
    ]);
  });

  it('signs the smoke studio up with the given address and password, and adds no lead', async () => {
    const calls: string[] = [];
    await run({ fetch: fakeFetch({}, calls) });
    expect(calls).toContain(`POST ${API}/auth/register`);
    expect(calls.filter((call) => call.startsWith('POST'))).toEqual([
      `POST ${API}/auth/register`,
      `POST ${API}/auth/login`,
    ]);
    expect(calls.some((call) => call.includes('/leads') && call.startsWith('POST'))).toBe(false);
  });

  it('names the health step when the API answers 503', async () => {
    await expect(
      run({ fetch: fakeFetch({ [`GET ${API}/health`]: { status: 503 } }) }),
    ).rejects.toThrow(/^health: /);
  });

  it('names the register step when sign-up is refused', async () => {
    await expect(
      run({ fetch: fakeFetch({ [`POST ${API}/auth/register`]: { status: 403 } }) }),
    ).rejects.toThrow(/^register: expected HTTP 201, got 403/);
  });

  it("fails the isolation step when a new studio sees another studio's lead", async () => {
    const fetch = fakeFetch({ [`GET ${API}/leads`]: { status: 200, body: { data: [{}] } } });
    await expect(run({ fetch })).rejects.toThrow(/^isolation: /);
  });

  it('fails the isolation step when the leak appears only after the seed', async () => {
    let seeded = false;
    const base = fakeFetch();
    const fetch = async (url: string, init?: { headers?: Record<string, string> }) =>
      url.startsWith(`${API}/leads`) &&
      seeded &&
      init?.headers?.Authorization === 'Bearer smoke-token'
        ? {
            status: 200,
            headers: { get: () => null },
            json: async () => ({ data: [{}] }),
            text: async () => '',
          }
        : base(url, init as never);
    await expect(
      run({
        fetch,
        seed: async () => {
          seeded = true;
          return seedOk();
        },
      }),
    ).rejects.toThrow(/^isolation: .*after the seed/);
  });

  it('fails the seed step when no lead was inserted', async () => {
    await expect(run({ seed: async () => ({ ...(await seedOk()), inserted: 0 }) })).rejects.toThrow(
      /^seed: /,
    );
  });

  it('names the seed step when the seed itself throws', async () => {
    await expect(
      run({
        seed: async () => {
          throw new Error('Could not upload the demo pages');
        },
      }),
    ).rejects.toThrow(/^seed: Could not upload/);
  });

  it('fails the login step when the demo studio sees a different number of leads', async () => {
    const fetch = fakeFetch({
      [`GET ${API}/leads?limit=100`]: { status: 200, body: { data: [], pagination: { total: 0 } } },
    });
    // the override answers every list with 0, so isolation passes and the owner's count (12 expected) does not
    await expect(run({ fetch })).rejects.toThrow(
      /^login: the demo studio sees 0 lead\(s\), expected 12/,
    );
  });

  it('fails the demo-page step on a page that is not HTML', async () => {
    const fetch = fakeFetch({ [`GET ${PAGE}`]: { status: 200, type: 'application/octet-stream' } });
    await expect(run({ fetch })).rejects.toThrow(/^demo-page: content type/);
  });

  it('fails the demo-page step when the bucket is closed', async () => {
    await expect(run({ fetch: fakeFetch({ [`GET ${PAGE}`]: { status: 403 } }) })).rejects.toThrow(
      /^demo-page: expected HTTP 200, got 403/,
    );
  });

  it('fails the dashboard step when the page has no root element', async () => {
    const fetch = fakeFetch({
      [`GET ${DASHBOARD}`]: { status: 200, text: '<html>nginx welcome</html>' },
    });
    await expect(run({ fetch })).rejects.toThrow(/^dashboard: /);
  });

  it('turns a network error into the failure of its step', async () => {
    const fetch = async () => {
      throw new TypeError('fetch failed');
    };
    await expect(run({ fetch })).rejects.toThrow(/^health: fetch failed/);
  });

  it('stops at the first failing step', async () => {
    const log: string[] = [];
    await expect(
      run({ fetch: fakeFetch({ [`GET ${API}/health`]: { status: 500 } }), log }),
    ).rejects.toThrow();
    expect(log).toEqual([]);
  });
});
