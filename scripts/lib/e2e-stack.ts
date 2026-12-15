/**
 * REV-213: the testable parts of the throw-away environment `npm run test:e2e` builds (scripts/e2e.ts): the API's own
 * environment, free ports, a readiness wait with a deadline, a Redis check and a stop that touches only a child this
 * script started.
 */
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import net from 'node:net';

/** Ports the e2e run never uses: the dev API and dashboard, and the ports other sessions use for their own checks */
export const FORBIDDEN_E2E_PORTS: readonly number[] = [4000, 5173, 4100, 5174];

/** The API's `JWT_SECRET` must be at least this long (apps/api/src/config/env.ts) */
const MIN_JWT_SECRET_LENGTH = 32;

export interface ApiEnvSettings {
  apiPort: number;
  /** The origin the dashboard is served from; the API allows it through CORS */
  previewOrigin: string;
  mongoUri: string;
  redisHost: string;
  redisPort: number;
  jwtSecret: string;
}

/** A random secret for one run's sign-in tokens */
export function makeJwtSecret(): string {
  return randomBytes(36).toString('base64url').slice(0, 48);
}

/**
 * The whole environment the e2e API starts with. It is built from scratch, never from the parent's: only the variables
 * a process needs to run at all (PATH, TMPDIR, HOME) are copied, so no key, URI or password of the developer's shell or
 * `.env` reaches it. Nothing here names a payment, captcha, admin or model setting, so those features answer as
 * "not configured" and the specs can never spend or send anything.
 */
export function buildApiEnv(
  settings: ApiEnvSettings,
  parent: Record<string, string | undefined>,
): Record<string, string> {
  if (FORBIDDEN_E2E_PORTS.includes(settings.apiPort)) {
    throw new Error(`Refusing API port ${settings.apiPort}: it belongs to the dev stack.`);
  }
  if (settings.jwtSecret.length < MIN_JWT_SECRET_LENGTH) {
    throw new Error(`The JWT secret must be at least ${MIN_JWT_SECRET_LENGTH} characters.`);
  }
  const env: Record<string, string> = {};
  for (const key of ['PATH', 'TMPDIR', 'HOME']) {
    const value = parent[key];
    if (value !== undefined) env[key] = value;
  }
  return {
    ...env,
    NODE_ENV: 'development',
    PORT: String(settings.apiPort),
    JWT_SECRET: settings.jwtSecret,
    MONGODB_URI: settings.mongoUri,
    REDIS_HOST: settings.redisHost,
    REDIS_PORT: String(settings.redisPort),
    CORS_ORIGIN: settings.previewOrigin,
    PUBLIC_APP_URL: settings.previewOrigin,
    PUBLIC_API_URL: `http://127.0.0.1:${settings.apiPort}/api/v1`,
    // Specs sign in over and over from one address; the limits stay on, only high (their schema maximums are 1000 and 100000)
    AUTH_LOGIN_RATE_LIMIT: '1000',
    API_RATE_LIMIT: '100000',
    // Dummy storage: no MinIO runs, and no spec calls a route that reads or writes a bucket
    S3_ENDPOINT: 'http://127.0.0.1:9',
    S3_ACCESS_KEY: 'e2e-not-used',
    S3_SECRET_KEY: 'e2e-not-used',
    LOG_FORMAT: 'text',
  };
}

/** Binds to port 0 and returns the port the system chose; the socket is closed again */
export function systemFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** `count` distinct free ports, none of them in `FORBIDDEN_E2E_PORTS` */
export async function findFreePorts(
  count: number,
  pick: () => Promise<number> = systemFreePort,
): Promise<number[]> {
  const ports: number[] = [];
  for (let attempts = 0; ports.length < count; attempts += 1) {
    if (attempts > count * 20) throw new Error('Could not find free ports.');
    const port = await pick();
    if (FORBIDDEN_E2E_PORTS.includes(port) || ports.includes(port)) continue;
    ports.push(port);
  }
  return ports;
}

export interface WaitOptions {
  timeoutMs: number;
  intervalMs: number;
  label: string;
  /** Returns a reason to stop waiting at once (for example, the process being waited for has exited) */
  abort?: () => string | undefined;
}

/** Polls `check` until it returns true; a throw counts as "not yet". Fails at the deadline or when `abort` gives a reason */
export async function waitUntil(
  check: () => Promise<boolean>,
  { timeoutMs, intervalMs, label, abort }: WaitOptions,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const reason = abort?.();
    if (reason) throw new Error(`${label}: ${reason}`);
    try {
      if (await check()) return;
    } catch {
      // not ready yet
    }
    if (Date.now() >= deadline) throw new Error(`${label} not ready after ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/** True when a Redis server on this address answers PING with PONG within the timeout (no password is sent) */
export function redisAnswers(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let done = false;
    const finish = (answer: boolean) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once('error', () => finish(false));
    socket.once('connect', () => socket.write('PING\r\n'));
    socket.once('data', (data) => finish(data.toString().startsWith('+PONG')));
  });
}

/**
 * Stops a child this script started: SIGTERM, then SIGKILL after `graceMs`. It addresses the child's own PID only
 * and resolves once the process has exited; a child that already exited is left alone.
 */
export function stopChild(child: ChildProcess, graceMs: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => child.kill('SIGKILL'), graceMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });
}
