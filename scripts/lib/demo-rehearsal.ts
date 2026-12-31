/**
 * REV-315: the testable parts of `npm run demo:rehearse` (the `--demo` mode of scripts/e2e.ts): the workers' own
 * environment, a small in-memory object storage, the spare Redis index and the second version of a seeded page.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const NOWHERE = 'http://127.0.0.1:9';
const DEFAULT_REDIS_DB = 15;

/**
 * The whole environment the rehearsal's workers start with: the API's (itself built from scratch) without its port,
 * plus settings that point every outside service nowhere. No model, payment, captcha or map key is ever in it.
 */
export function buildWorkerEnv(apiEnv: Record<string, string>): Record<string, string> {
  const env = { ...apiEnv };
  delete env['PORT'];
  return {
    ...env,
    METRICS_PORT: '0',
    // A stop must end well before the run's teardown would kill the process (the schema's minimum)
    WORKERS_SHUTDOWN_TIMEOUT_MS: '5000',
    // The `claude` program on PATH counts as an available provider (REV-30): this path never exists
    CLAUDE_CLI_PATH: '/nonexistent/claude',
    MVP_COMPLETENESS_LLM: 'false',
    OVERPASS_URL: NOWHERE,
    NOMINATIM_URL: NOWHERE,
  };
}

/** Redis database of a rehearsal: never 0, which the dev stack uses */
export function demoRedisDb(value: string | undefined): number {
  if (value === undefined || value === '') return DEFAULT_REDIS_DB;
  const db = Number(value);
  if (!Number.isInteger(db) || db < 1 || db > DEFAULT_REDIS_DB) {
    throw new Error(`The Redis database of a rehearsal must be 1 to 15, got "${value}".`);
  }
  return db;
}

const SEEDED_SERVICES = 'Consultations, appointments and friendly advice.';

/** The seeded page with its two service words swapped, so there is an earlier version to restore */
export function secondVersionOf(page: string): string {
  if (!page.includes(SEEDED_SERVICES)) {
    throw new Error('The seeded page no longer holds the services text.');
  }
  return page.replace(SEEDED_SERVICES, 'Appointments, consultations and friendly advice.');
}

export interface StoredObject {
  body: Buffer;
  contentType: string;
}

export interface MemoryStorage {
  origin: string;
  put(bucket: string, key: string, body: string | Buffer, contentType: string): void;
  get(bucket: string, key: string): StoredObject | undefined;
  close(): Promise<void>;
}

/**
 * The part of S3 the API and workers use, on path-style addresses: put, get, head and delete an object, and a 200 for a
 * bucket. Request signatures are ignored; it listens on the loopback address only and keeps everything in memory.
 */
export async function startMemoryStorage(port: number): Promise<MemoryStorage> {
  const objects = new Map<string, StoredObject>();
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const { pathname } = new URL(request.url ?? '/', 'http://storage');
      const [bucket = '', ...rest] = pathname.slice(1).split('/').map(decodeURIComponent);
      const key = rest.join('/');
      const name = `${bucket}/${key}`;
      const method = request.method ?? 'GET';

      if (!key) {
        response.writeHead(['GET', 'HEAD', 'PUT'].includes(method) ? 200 : 501).end();
        return;
      }
      if (method === 'PUT') {
        objects.set(name, {
          body: Buffer.concat(chunks),
          contentType: request.headers['content-type'] ?? 'application/octet-stream',
        });
        response.writeHead(200).end();
      } else if (method === 'DELETE') {
        objects.delete(name);
        response.writeHead(204).end();
      } else if (method === 'GET' || method === 'HEAD') {
        const object = objects.get(name);
        if (!object) {
          response.writeHead(404, { 'content-type': 'application/xml' });
          response.end('<Error><Code>NoSuchKey</Code></Error>');
          return;
        }
        response.writeHead(200, {
          'content-type': object.contentType,
          'content-length': object.body.length,
          'cache-control': 'no-cache',
        });
        response.end(method === 'HEAD' ? undefined : object.body);
      } else {
        response.writeHead(501).end();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    origin,
    put: (bucket, key, body, contentType) => {
      objects.set(`${bucket}/${key}`, { body: Buffer.from(body), contentType });
    },
    get: (bucket, key) => objects.get(`${bucket}/${key}`),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
