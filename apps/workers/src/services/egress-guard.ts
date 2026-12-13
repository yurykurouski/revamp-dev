/**
 * Egress guard for the audit browser (REV-260).
 *
 * A small HTTP proxy bound to 127.0.0.1, one per browser context. The context is created with it as its proxy, so every
 * request Chromium makes (navigations, each redirect hop, subresources, workers, WebSockets through CONNECT) passes here.
 * The guard resolves the host itself, refuses it when no address is found or ANY address is blocked (`isBlockedAddress`),
 * and otherwise connects to the address it just checked, never to the name again, so a DNS answer that changes between
 * the check and the connection (rebinding) is never used.
 */
import dns from 'node:dns';
import http from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { isBlockedAddress } from '@revamp/validation';

export type HostLookup = (host: string) => Promise<Array<{ address: string; family: number }>>;

export type EgressBlockReason = 'blocked_address' | 'unresolved';

export interface EgressGuardOptions {
  /** Default: `dns.lookup(host, { all: true })` */
  lookup?: HostLookup;
  /** Default: `isBlockedAddress` */
  isBlocked?: (address: string) => boolean;
  /** Exact http(s) origins let through unchecked (our own storage only; never for a third-party audit) */
  allowOrigins?: string[];
  /** Default 5 s; a lookup that takes longer counts as unresolved */
  lookupTimeoutMs?: number;
}

export interface EgressGuard {
  /** For `BrowserContextOptions.proxy`; `<-loopback>` stops Chromium's implicit loopback bypass */
  proxy: { server: string; bypass: string };
  blocked(): ReadonlyArray<{ host: string; reason: EgressBlockReason }>;
  /** Closes the server and every open socket */
  close(): Promise<void>;
}

/** Header the guard puts on a refusal, so the audit can tell it from a site's own 403 */
export const EGRESS_HEADER = 'x-revamp-egress';
export const LOOKUP_TIMEOUT_MS = 5000;

const HOP_BY_HOP = [
  'connection',
  'keep-alive',
  'proxy-connection',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];

const defaultLookup: HostLookup = (host) => dns.promises.lookup(host, { all: true });

type Verdict = { ok: true; target: string } | { ok: false; reason: EgressBlockReason };

const normalizeHost = (host: string): string =>
  host
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();

const defaultPort = (scheme: string): string => (scheme === 'https:' ? '443' : '80');

function originKey(scheme: string, host: string, port: string): string {
  return `${scheme}//${normalizeHost(host)}:${port || defaultPort(scheme)}`;
}

function parseAllowOrigins(origins: string[]): Set<string> {
  const keys = new Set<string>();
  for (const origin of origins) {
    try {
      const url = new URL(origin);
      if (url.protocol === 'http:' || url.protocol === 'https:')
        keys.add(originKey(url.protocol, url.hostname, url.port));
    } catch {
      // an unusable origin allows nothing
    }
  }
  return keys;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('lookup timed out')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

function refuse(res: http.ServerResponse, status: number, reason: string): void {
  res.writeHead(status, { [EGRESS_HEADER]: reason, 'content-length': '0', connection: 'close' });
  res.end();
}

function refuseSocket(socket: Duplex, status: number, text: string, reason: string): void {
  socket.end(
    `HTTP/1.1 ${status} ${text}\r\n${EGRESS_HEADER}: ${reason}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`,
  );
}

/** `host:port` of a CONNECT target; undefined when it is not one */
function parseConnectTarget(target: string): { host: string; port: number } | undefined {
  const match = /^(?:\[([^\]]+)\]|([^:]+)):(\d{1,5})$/.exec(target);
  if (!match) return undefined;
  const port = Number(match[3]);
  if (port < 1 || port > 65535) return undefined;
  return { host: match[1] ?? match[2]!, port };
}

export async function startEgressGuard(options: EgressGuardOptions = {}): Promise<EgressGuard> {
  const lookup = options.lookup ?? defaultLookup;
  const isBlocked = options.isBlocked ?? isBlockedAddress;
  const allowed = parseAllowOrigins(options.allowOrigins ?? []);
  const refused: Array<{ host: string; reason: EgressBlockReason }> = [];
  const sockets = new Set<net.Socket>();
  let closing = false;

  const record = (host: string, reason: EgressBlockReason): void => {
    if (!refused.some((r) => r.host === host && r.reason === reason))
      refused.push({ host, reason });
  };

  const track = (socket: net.Socket): void => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
  };

  /** Resolves and checks a host once; the address in the verdict is the one to connect to */
  async function check(rawHost: string, scheme: string, port: string): Promise<Verdict> {
    const host = normalizeHost(rawHost);
    if (allowed.has(originKey(scheme, host, port))) return { ok: true, target: rawHost };
    let addresses: Array<{ address: string }>;
    if (net.isIP(host)) {
      addresses = [{ address: host }];
    } else {
      try {
        addresses = await withTimeout(lookup(host), options.lookupTimeoutMs ?? LOOKUP_TIMEOUT_MS);
      } catch {
        addresses = [];
      }
    }
    if (addresses.length === 0) {
      record(host, 'unresolved');
      return { ok: false, reason: 'unresolved' };
    }
    if (addresses.some((a) => isBlocked(a.address))) {
      record(host, 'blocked_address');
      return { ok: false, reason: 'blocked_address' };
    }
    return { ok: true, target: addresses[0]!.address };
  }

  const server = http.createServer((req, res) => {
    let url: URL;
    try {
      url = new URL(req.url ?? '');
    } catch {
      refuse(res, 400, 'bad_request');
      return;
    }
    if (url.protocol !== 'http:') {
      refuse(res, 400, 'bad_request');
      return;
    }
    void (async () => {
      const verdict = await check(url.hostname, 'http:', url.port);
      if (!verdict.ok) {
        refuse(
          res,
          verdict.reason === 'unresolved' ? 502 : 403,
          verdict.reason === 'unresolved' ? 'unresolved' : 'blocked',
        );
        return;
      }
      const headers = { ...req.headers };
      for (const name of HOP_BY_HOP) delete headers[name];
      const upstream = http.request({
        host: verdict.target,
        port: url.port || 80,
        method: req.method,
        path: `${url.pathname}${url.search}`,
        headers,
        agent: false,
      });
      upstream.on('socket', track);
      upstream.on('response', (up) => {
        const out = { ...up.headers };
        for (const name of HOP_BY_HOP) delete out[name];
        res.writeHead(up.statusCode ?? 502, out);
        up.pipe(res);
      });
      upstream.on('error', () => {
        if (!res.headersSent) refuse(res, 502, 'upstream_error');
        else res.destroy();
      });
      res.on('close', () => upstream.destroy());
      req.pipe(upstream);
    })();
  });

  server.on('connect', (req, clientSocket: Duplex, head: Buffer) => {
    track(clientSocket as net.Socket);
    const target = parseConnectTarget(req.url ?? '');
    if (!target) {
      refuseSocket(clientSocket, 400, 'Bad Request', 'bad_request');
      return;
    }
    void (async () => {
      const verdict = await check(target.host, 'https:', String(target.port));
      if (!verdict.ok) {
        refuseSocket(
          clientSocket,
          verdict.reason === 'unresolved' ? 502 : 403,
          verdict.reason === 'unresolved' ? 'Bad Gateway' : 'Forbidden',
          verdict.reason === 'unresolved' ? 'unresolved' : 'blocked',
        );
        return;
      }
      if (closing) {
        clientSocket.destroy();
        return;
      }
      const upstream = net.connect({ host: verdict.target, port: target.port });
      track(upstream);
      upstream.once('connect', () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > 0) upstream.write(head);
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      });
      upstream.once('error', () => {
        if (!clientSocket.destroyed && !clientSocket.writableEnded)
          refuseSocket(clientSocket, 502, 'Bad Gateway', 'upstream_error');
      });
      upstream.once('close', () => clientSocket.destroy());
      clientSocket.once('close', () => upstream.destroy());
    })();
  });

  server.on('clientError', (_err, socket) => socket.destroy());

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const { port } = server.address() as net.AddressInfo;

  return {
    proxy: { server: `http://127.0.0.1:${port}`, bypass: '<-loopback>' },
    blocked: () => refused,
    close: async () => {
      closing = true;
      for (const socket of sockets) socket.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
