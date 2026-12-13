import { afterEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { startEgressGuard, type EgressGuard, type HostLookup } from '../egress-guard.js';

// REV-260: Node only, no browser. Every "internal" host is a test name that resolves to 127.0.0.1; `isBlocked` refuses
// the names the test marks as internal, so loopback servers can stand in for both sides.

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});

async function upstreamServer(body: string) {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url ?? '');
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return { port: (server.address() as AddressInfo).port, hits };
}

async function guardWith(
  lookup: HostLookup,
  isBlocked: (address: string) => boolean,
  allowOrigins?: string[],
) {
  const guard = await startEgressGuard({ lookup, isBlocked, allowOrigins });
  closers.push(() => guard.close());
  return guard;
}

/** A plain HTTP request through the proxy, absolute-URI form */
function viaProxy(
  guard: EgressGuard,
  url: string,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  const proxy = new URL(guard.proxy.server);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: proxy.hostname,
        port: Number(proxy.port),
        method: 'GET',
        path: url,
        headers: { host: url.startsWith('/') ? 'x' : new URL(url).host },
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

/** CONNECT through the proxy; resolves with the status line and, when it is 200, the open socket */
function connectVia(
  guard: EgressGuard,
  target: string,
): Promise<{ status: number; headers: string; socket: net.Socket }> {
  const proxy = new URL(guard.proxy.server);
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(proxy.port), proxy.hostname, () => {
      socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
    });
    socket.on('error', reject);
    let buffer = '';
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('latin1');
      const end = buffer.indexOf('\r\n\r\n');
      if (end === -1) return;
      socket.off('data', onData);
      const head = buffer.slice(0, end);
      resolve({ status: Number(/^HTTP\/1\.1 (\d+)/.exec(head)![1]), headers: head, socket });
    };
    socket.on('data', onData);
  });
}

const LOOPBACK = [{ address: '127.0.0.1', family: 4 }];

describe('egress guard (REV-260)', () => {
  it('forwards a plain HTTP request to an allowed host and returns the upstream body', async () => {
    const up = await upstreamServer('hello');
    const guard = await guardWith(
      async () => LOOPBACK,
      () => false,
    );
    const res = await viaProxy(guard, `http://site.test:${up.port}/page?x=1`);
    expect(res.status).toBe(200);
    expect(res.body).toBe('hello');
    expect(up.hits).toEqual(['/page?x=1']);
    expect(guard.blocked()).toEqual([]);
  });

  it('refuses a blocked host with 403 and the egress header, reaches nothing and records it', async () => {
    const up = await upstreamServer('secret');
    const guard = await guardWith(
      async () => LOOPBACK,
      () => true,
    );
    const res = await viaProxy(guard, `http://internal.test:${up.port}/secret`);
    expect(res.status).toBe(403);
    expect(res.headers['x-revamp-egress']).toBe('blocked');
    expect(up.hits).toEqual([]);
    expect(guard.blocked()).toEqual([{ host: 'internal.test', reason: 'blocked_address' }]);
  });

  it('refuses a host that resolves to one public and one private address (rebinding)', async () => {
    const up = await upstreamServer('secret');
    const lookup: HostLookup = async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ];
    const guard = await guardWith(lookup, (address) => address === '127.0.0.1');
    const res = await viaProxy(guard, `http://rebind.test:${up.port}/`);
    expect(res.status).toBe(403);
    expect(up.hits).toEqual([]);
  });

  it('connects to the address it checked and never asks the lookup again (pinning)', async () => {
    const good = await upstreamServer('checked');
    const evil = await upstreamServer('evil');
    void evil;
    const lookup = vi
      .fn<HostLookup>()
      .mockResolvedValueOnce(LOOPBACK)
      .mockResolvedValue([{ address: '10.0.0.1', family: 4 }]);
    const guard = await guardWith(lookup, (address) => address === '10.0.0.1');
    const first = await viaProxy(guard, `http://pin.test:${good.port}/a`);
    expect(first.body).toBe('checked');
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(evil.hits).toEqual([]);
  });

  it('refuses CONNECT to a blocked host with 403', async () => {
    const guard = await guardWith(
      async () => LOOPBACK,
      () => true,
    );
    const res = await connectVia(guard, 'internal.test:443');
    expect(res.status).toBe(403);
    expect(res.headers.toLowerCase()).toContain('x-revamp-egress: blocked');
    expect(guard.blocked()).toEqual([{ host: 'internal.test', reason: 'blocked_address' }]);
    res.socket.destroy();
  });

  it('tunnels bytes both ways through CONNECT to an allowed host', async () => {
    const echo = net.createServer((s) => s.on('data', (d) => s.write(`echo:${d.toString()}`)));
    await new Promise<void>((resolve) => echo.listen(0, '127.0.0.1', resolve));
    closers.push(() => new Promise<void>((resolve) => echo.close(() => resolve())));
    const guard = await guardWith(
      async () => LOOPBACK,
      () => false,
    );
    const res = await connectVia(guard, `site.test:${(echo.address() as AddressInfo).port}`);
    expect(res.status).toBe(200);
    const reply = await new Promise<string>((resolve) => {
      res.socket.once('data', (d) => resolve(d.toString()));
      res.socket.write('ping');
    });
    expect(reply).toBe('echo:ping');
    res.socket.destroy();
  });

  it('counts an unresolvable host and a lookup that fails as unresolved', async () => {
    const guard = await guardWith(
      async () => [],
      () => false,
    );
    const http1 = await viaProxy(guard, 'http://nowhere.test/');
    expect(http1.status).toBe(502);
    expect(http1.headers['x-revamp-egress']).toBe('unresolved');
    const failing = await guardWith(
      async () => {
        throw new Error('ENOTFOUND');
      },
      () => false,
    );
    const conn = await connectVia(failing, 'nowhere.test:443');
    expect(conn.status).toBe(502);
    conn.socket.destroy();
    expect(guard.blocked()).toEqual([{ host: 'nowhere.test', reason: 'unresolved' }]);
    expect(failing.blocked()).toEqual([{ host: 'nowhere.test', reason: 'unresolved' }]);
  });

  it('counts a lookup that times out as unresolved', async () => {
    const guard = await startEgressGuard({
      lookup: () => new Promise(() => {}),
      isBlocked: () => false,
      lookupTimeoutMs: 30,
    });
    closers.push(() => guard.close());
    const res = await viaProxy(guard, 'http://slow.test/');
    expect(res.status).toBe(502);
    expect(guard.blocked()).toEqual([{ host: 'slow.test', reason: 'unresolved' }]);
  });

  it('checks a literal IP host without a lookup', async () => {
    const lookup = vi.fn<HostLookup>(async () => LOOPBACK);
    const guard = await guardWith(lookup, (address) => address === '169.254.169.254');
    const res = await viaProxy(guard, 'http://169.254.169.254/latest/meta-data');
    expect(res.status).toBe(403);
    expect(lookup).not.toHaveBeenCalled();
    expect(guard.blocked()).toEqual([{ host: '169.254.169.254', reason: 'blocked_address' }]);
  });

  it('lets an allowed origin through unchecked (exact scheme, host and port) and checks the same host on another port', async () => {
    const up = await upstreamServer('storage');
    const lookup = vi.fn<HostLookup>(async () => LOOPBACK);
    const guard = await guardWith(lookup, () => true, [`http://localhost:${up.port}`]);
    const ok = await viaProxy(guard, `http://localhost:${up.port}/bucket/key`);
    expect(ok.status).toBe(200);
    expect(ok.body).toBe('storage');
    expect(lookup).not.toHaveBeenCalled();
    const other = await viaProxy(guard, `http://localhost:${up.port + 1}/bucket/key`);
    expect(other.status).toBe(403);
    expect(lookup).toHaveBeenCalledTimes(1);
    // the https scheme of the same host and port is a different origin
    const tls = await connectVia(guard, `localhost:${up.port}`);
    expect(tls.status).toBe(403);
    tls.socket.destroy();
  });

  it('answers 400 to a request that is not an absolute URI', async () => {
    const guard = await guardWith(
      async () => LOOPBACK,
      () => false,
    );
    const res = await viaProxy(guard, '/relative');
    expect(res.status).toBe(400);
  });

  it('close() ends open tunnels', async () => {
    const hold = net.createServer(() => {});
    await new Promise<void>((resolve) => hold.listen(0, '127.0.0.1', resolve));
    closers.push(() => new Promise<void>((resolve) => hold.close(() => resolve())));
    const guard = await guardWith(
      async () => LOOPBACK,
      () => false,
    );
    const res = await connectVia(guard, `site.test:${(hold.address() as AddressInfo).port}`);
    expect(res.status).toBe(200);
    const closed = new Promise<void>((resolve) => res.socket.once('close', () => resolve()));
    await guard.close();
    await closed;
    expect(res.socket.destroyed).toBe(true);
  });
});
