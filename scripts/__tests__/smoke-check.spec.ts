import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs helper without type declarations
import { smokeCheck } from '../lib/smoke-check.mjs';

const script = path.resolve(__dirname, '../smoke-check.mjs');
const servers: http.Server[] = [];

async function serve(
  handler: (n: number) => { status: number; body: unknown },
): Promise<{ url: string; hits: () => number }> {
  let n = 0;
  const server = http.createServer((_req, res) => {
    n += 1;
    const { status, body } = handler(n);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/health`,
    hits: () => n,
  };
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

const run = async (url: string, release: string, retries = 3) => {
  const lines: string[] = [];
  const ok = await smokeCheck({
    url,
    release,
    retries,
    delayMs: 0,
    log: (l: string) => lines.push(l),
  });
  return { ok, lines };
};

describe('smokeCheck (REV-276)', () => {
  it('passes on the first try with the right release', async () => {
    const s = await serve(() => ({ status: 200, body: { status: 'ok', release: 'abc' } }));
    const { ok, lines } = await run(s.url, 'abc');
    expect(ok).toBe(true);
    expect(s.hits()).toBe(1);
    expect(lines[0]).toContain('try 1/3');
  });

  it('retries after two 502s and passes on try 3', async () => {
    const s = await serve((n) =>
      n < 3
        ? { status: 502, body: 'bad gateway' }
        : { status: 200, body: { status: 'ok', release: 'abc' } },
    );
    const { ok, lines } = await run(s.url, 'abc');
    expect(ok).toBe(true);
    expect(lines).toEqual(
      expect.arrayContaining([
        expect.stringContaining('try 1/3: 502'),
        expect.stringContaining('try 2/3: 502'),
      ]),
    );
    expect(s.hits()).toBe(3);
  });

  it('fails after all tries when the release is wrong, naming both releases', async () => {
    const s = await serve(() => ({ status: 200, body: { status: 'ok', release: 'old' } }));
    const { ok, lines } = await run(s.url, 'new');
    expect(ok).toBe(false);
    expect(s.hits()).toBe(3);
    expect(lines.join('\n')).toContain('release old instead of new');
  });

  it('fails on a degraded status or a body that is not JSON', async () => {
    const degraded = await serve(() => ({
      status: 200,
      body: { status: 'degraded', release: 'abc' },
    }));
    expect((await run(degraded.url, 'abc', 2)).ok).toBe(false);
    const text = await serve(() => ({ status: 200, body: 'not json' }));
    expect((await run(text.url, 'abc', 2)).ok).toBe(false);
  });

  it('fails on a refused connection', async () => {
    const s = await serve(() => ({ status: 200, body: {} }));
    const url = s.url;
    await new Promise((r) => servers.pop()!.close(r));
    const { ok, lines } = await run(url, 'abc', 2);
    expect(ok).toBe(false);
    expect(lines).toHaveLength(2);
  });
});

describe('smoke-check.mjs CLI (REV-276)', () => {
  it('exits 2 with a usage line on bad arguments', () => {
    const r = spawnSync('node', [script], { encoding: 'utf8' });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('Usage: node scripts/smoke-check.mjs <url> <expected-release>');
  });

  it('exits 0 on a pass and 1 on a failure', async () => {
    const s = await serve(() => ({ status: 200, body: { status: 'ok', release: 'abc' } }));
    const env = { ...process.env, SMOKE_RETRIES: '2', SMOKE_DELAY_MS: '0' };
    expect((await spawnSyncAsync(['node', script, s.url, 'abc'], env)).code).toBe(0);
    const bad = await spawnSyncAsync(['node', script, s.url, 'zzz'], env);
    expect(bad.code).toBe(1);
  });
});

function spawnSyncAsync(cmd: string[], env: NodeJS.ProcessEnv): Promise<{ code: number | null }> {
  return new Promise((resolve) => {
    const c = spawn(cmd[0]!, cmd.slice(1), { env, stdio: 'ignore' });
    c.on('close', (code) => resolve({ code }));
  });
}
