import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import { chromium } from 'playwright';
import type { AddressInfo } from 'node:net';
import { isBlockedAddress } from '@revamp/validation';
import type { EgressGuard } from '../egress-guard.js';

// REV-260: real Chromium behind the egress guard. Test names stand in for hosts:
//   site.test     -> 127.0.0.1 (allowed)
//   internal.test -> '127.1' (the same loopback, spelled so the test's isBlocked can tell it apart; blocked)
// The "internal" server counts every hit it gets. A control run with the guard let through shows the setup would
// reach it, so "0 hits" means the guard stopped the request.

const mode = vi.hoisted(() => ({ names: true, blockInternal: true, guards: [] as unknown[] }));

vi.mock('../egress-guard.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../egress-guard.js')>();
  return {
    ...actual,
    startEgressGuard: async (options: Parameters<typeof actual.startEgressGuard>[0]) => {
      const guard = await actual.startEgressGuard(
        mode.names
          ? {
              ...options,
              lookup: async (host) => {
                if (host === 'site.test') return [{ address: '127.0.0.1', family: 4 }];
                if (host === 'internal.test') return [{ address: '127.1', family: 4 }];
                return [];
              },
              isBlocked: (address) =>
                address === '127.1'
                  ? mode.blockInternal
                  : address === '127.0.0.1'
                    ? false
                    : isBlockedAddress(address),
            }
          : options,
      );
      mode.guards.push(guard);
      return guard;
    },
  };
});

const { BrowserService, BlockedAddressError } = await import('../browser.service.js');

function listen(handler: http.RequestListener) {
  const server = http.createServer(handler);
  return new Promise<{ server: http.Server; port: number }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, port: (server.address() as AddressInfo).port }),
    ),
  );
}

describe('audit browser egress guard (REV-260)', () => {
  const service = new BrowserService(20);
  let site: http.Server;
  let internal: http.Server;
  let sitePort = 0;
  let internalPort = 0;
  let internalHits: string[] = [];

  beforeAll(async () => {
    // The guard is exercised through the real Chromium (`npx playwright install chromium`)
    expect(chromium.executablePath()).toBeTruthy();
    const internalListener = await listen((req, res) => {
      internalHits.push(req.url ?? '');
      res.writeHead(200, { 'content-type': 'text/html', 'access-control-allow-origin': '*' });
      res.end('<!doctype html><title>secret</title><p>internal</p>');
    });
    internal = internalListener.server;
    internalPort = internalListener.port;

    const siteListener = await listen((req, res) => {
      const url = req.url ?? '/';
      if (url === '/a') {
        res.writeHead(302, { location: `http://site.test:${sitePort}/b` }).end();
      } else if (url === '/b') {
        res.writeHead(302, { location: `http://internal.test:${internalPort}/secret` }).end();
      } else if (url === '/sub') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(
          `<!doctype html><title>sub</title><p>hello</p><img src="http://internal.test:${internalPort}/x">` +
            `<script>fetch('http://internal.test:${internalPort}/y').catch(function(){})</script>`,
        );
      } else if (url === '/meta') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(
          `<!doctype html><title>meta</title><meta http-equiv="refresh" content="0;url=http://internal.test:${internalPort}/z"><p>moving</p>`,
        );
      } else {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<!doctype html><title>ok</title><p>ok</p>');
      }
    });
    site = siteListener.server;
    sitePort = siteListener.port;
  });

  afterEach(() => {
    internalHits = [];
    mode.names = true;
    mode.blockInternal = true;
    mode.guards.length = 0;
  });

  afterAll(async () => {
    await service.close();
    for (const s of [site, internal]) {
      s.closeAllConnections();
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
  });

  const blockedHosts = () =>
    (mode.guards as EgressGuard[]).flatMap((g) => g.blocked().map((b) => `${b.host}:${b.reason}`));

  it('control: with the guard letting the internal name through, the redirect chain reaches the internal server', async () => {
    mode.blockInternal = false;
    await service.captureFullAudit(`http://site.test:${sitePort}/a`);
    expect(internalHits.length).toBeGreaterThan(0);
  });

  it('fails the audit on a redirect chain that ends at an internal address, with 0 internal hits', async () => {
    await expect(service.captureFullAudit(`http://site.test:${sitePort}/a`)).rejects.toBeInstanceOf(
      BlockedAddressError,
    );
    expect(internalHits).toEqual([]);
    expect(blockedHosts()).toContain('internal.test:blocked_address');
  });

  it('aborts a refused subresource and carries on with the audit', async () => {
    const result = await service.captureFullAudit(`http://site.test:${sitePort}/sub`);
    expect(result.desktopBuffer.length).toBeGreaterThan(0);
    expect(internalHits).toEqual([]);
    expect(blockedHosts()).toContain('internal.test:blocked_address');
  });

  it('fails the audit on a client-side redirect to an internal address', async () => {
    await expect(
      service.captureFullAudit(`http://site.test:${sitePort}/meta`),
    ).rejects.toBeInstanceOf(BlockedAddressError);
    expect(internalHits).toEqual([]);
  });

  it('refuses a literal loopback URL (the <-loopback> proxy rule makes Chromium use the guard for it)', async () => {
    mode.names = false;
    await expect(
      service.captureFullAudit(`http://127.0.0.1:${internalPort}/`),
    ).rejects.toBeInstanceOf(BlockedAddressError);
    expect(internalHits).toEqual([]);
  });

  it('refuses localhost too', async () => {
    mode.names = false;
    await expect(
      service.captureFullAudit(`http://localhost:${internalPort}/`),
    ).rejects.toBeInstanceOf(BlockedAddressError);
    expect(internalHits).toEqual([]);
  });
});
