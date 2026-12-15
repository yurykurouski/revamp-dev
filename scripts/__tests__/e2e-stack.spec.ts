import { spawn } from 'node:child_process';
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildApiEnv,
  FORBIDDEN_E2E_PORTS,
  findFreePorts,
  makeJwtSecret,
  redisAnswers,
  stopChild,
  waitUntil,
} from '../lib/e2e-stack';

// REV-213: the helpers of the throw-away environment `npm run test:e2e` builds (scripts/e2e.ts)
const baseSettings = {
  apiPort: 4321,
  previewOrigin: 'http://127.0.0.1:4322',
  mongoUri: 'mongodb://127.0.0.1:27999/revamp-e2e?replicaSet=testset',
  redisHost: '127.0.0.1',
  redisPort: 6379,
  jwtSecret: 'x'.repeat(48),
};

describe('buildApiEnv', () => {
  it('points the API at the throw-away database, its own port and the preview origin', () => {
    const env = buildApiEnv(baseSettings, {});
    expect(env.PORT).toBe('4321');
    expect(env.MONGODB_URI).toBe(baseSettings.mongoUri);
    expect(env.CORS_ORIGIN).toBe('http://127.0.0.1:4322');
    expect(env.PUBLIC_API_URL).toBe('http://127.0.0.1:4321/api/v1');
    expect(env.PUBLIC_APP_URL).toBe('http://127.0.0.1:4322');
    expect(env.JWT_SECRET).toBe('x'.repeat(48));
    expect(env.NODE_ENV).toBe('development');
    expect(env.REDIS_HOST).toBe('127.0.0.1');
    expect(env.REDIS_PORT).toBe('6379');
  });

  it('raises the rate limits so repeated sign-ins never trip them, within what the API accepts', () => {
    const env = buildApiEnv(baseSettings, {});
    expect(Number(env.AUTH_LOGIN_RATE_LIMIT)).toBeGreaterThanOrEqual(500);
    expect(Number(env.AUTH_LOGIN_RATE_LIMIT)).toBeLessThanOrEqual(1000);
    expect(Number(env.API_RATE_LIMIT)).toBeGreaterThanOrEqual(10000);
    expect(Number(env.API_RATE_LIMIT)).toBeLessThanOrEqual(100000);
  });

  it('gives dummy storage settings and never any payment, captcha, admin or model setting', () => {
    const env = buildApiEnv(baseSettings, {});
    expect(env.S3_ENDPOINT).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    for (const key of [
      'STRIPE_SECRET_KEY',
      'STRIPE_PUBLISHABLE_KEY',
      'STRIPE_WEBHOOK_SECRET',
      'TURNSTILE_SECRET_KEY',
      'PLATFORM_ADMIN_EMAILS',
      'MONGODB_URI_FILE',
      'JWT_SECRET_FILE',
    ]) {
      expect(env[key], key).toBeUndefined();
    }
  });

  it('passes through only PATH, TMPDIR and HOME of the parent environment, never a secret', () => {
    const env = buildApiEnv(baseSettings, {
      PATH: '/usr/bin',
      TMPDIR: '/tmp/x',
      HOME: '/home/a',
      STRIPE_SECRET_KEY: 'sk_test_leak',
      MONGODB_URI: 'mongodb://prod/leak',
      JWT_SECRET: 'leak',
      REDIS_PASSWORD: 'leak',
      ANTHROPIC_API_KEY: 'leak',
    });
    expect(env.PATH).toBe('/usr/bin');
    expect(env.TMPDIR).toBe('/tmp/x');
    expect(env.HOME).toBe('/home/a');
    expect(env.STRIPE_SECRET_KEY).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.REDIS_PASSWORD).toBeUndefined();
    expect(env.MONGODB_URI).toBe(baseSettings.mongoUri);
    expect(env.JWT_SECRET).toBe('x'.repeat(48));
  });

  it('refuses a JWT secret shorter than the API accepts', () => {
    expect(() => buildApiEnv({ ...baseSettings, jwtSecret: 'short' }, {})).toThrow(/JWT secret/);
  });

  it('refuses a forbidden API port', () => {
    for (const port of FORBIDDEN_E2E_PORTS) {
      expect(() => buildApiEnv({ ...baseSettings, apiPort: port }, {})).toThrow(/port/);
    }
  });
});

describe('makeJwtSecret', () => {
  it('is 48 characters and different every time', () => {
    const a = makeJwtSecret();
    expect(a).toHaveLength(48);
    expect(makeJwtSecret()).not.toBe(a);
  });
});

describe('findFreePorts', () => {
  it('returns distinct ports that are not forbidden and can be bound', async () => {
    const ports = await findFreePorts(3);
    expect(new Set(ports).size).toBe(3);
    for (const port of ports) {
      expect(FORBIDDEN_E2E_PORTS).not.toContain(port);
      await new Promise<void>((resolve, reject) => {
        const server = net.createServer();
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => server.close(() => resolve()));
      });
    }
  });

  it('skips a forbidden port a candidate lands on', async () => {
    const candidates = [4000, 5173, 4100, 5174, 45001, 45002];
    const queue = [...candidates];
    const ports = await findFreePorts(2, async () => queue.shift() ?? 0);
    expect(ports).toEqual([45001, 45002]);
  });
});

describe('waitUntil', () => {
  it('resolves as soon as the check passes', async () => {
    let calls = 0;
    await waitUntil(async () => ++calls >= 3, { timeoutMs: 2000, intervalMs: 5, label: 'thing' });
    expect(calls).toBe(3);
  });

  it('treats a throwing check as not ready yet', async () => {
    let calls = 0;
    await waitUntil(
      async () => {
        if (++calls < 2) throw new Error('refused');
        return true;
      },
      { timeoutMs: 2000, intervalMs: 5, label: 'thing' },
    );
    expect(calls).toBe(2);
  });

  it('fails with the label when the deadline passes', async () => {
    await expect(
      waitUntil(async () => false, { timeoutMs: 60, intervalMs: 10, label: 'the API' }),
    ).rejects.toThrow(/the API.*not ready after 60 ms/);
  });

  it('stops early when the abort check reports a failure', async () => {
    await expect(
      waitUntil(async () => false, {
        timeoutMs: 5000,
        intervalMs: 5,
        label: 'the API',
        abort: () => 'the API process exited with code 1',
      }),
    ).rejects.toThrow(/exited with code 1/);
  });
});

describe('redisAnswers', () => {
  const servers: net.Server[] = [];
  const sockets: net.Socket[] = [];
  afterEach(async () => {
    sockets.splice(0).forEach((s) => s.destroy());
    await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
  });
  const listen = (onData: (socket: net.Socket) => void): Promise<number> =>
    new Promise((resolve) => {
      const server = net.createServer((socket) => {
        sockets.push(socket);
        onData(socket);
      });
      servers.push(server);
      server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port));
    });

  it('is true when the server answers PING with +PONG', async () => {
    const port = await listen((socket) => socket.on('data', () => socket.write('+PONG\r\n')));
    expect(await redisAnswers('127.0.0.1', port, 1000)).toBe(true);
  });

  it('is false for a server that answers something else (a password is needed)', async () => {
    const port = await listen((socket) =>
      socket.on('data', () => socket.write('-NOAUTH Authentication required.\r\n')),
    );
    expect(await redisAnswers('127.0.0.1', port, 1000)).toBe(false);
  });

  it('is false when nothing listens', async () => {
    const [port] = await findFreePorts(1);
    expect(await redisAnswers('127.0.0.1', port!, 300)).toBe(false);
  });

  it('is false when the server never answers', async () => {
    const port = await listen(() => undefined);
    expect(await redisAnswers('127.0.0.1', port, 150)).toBe(false);
  });
});

describe('stopChild', () => {
  it('stops a process that obeys SIGTERM and reports it exited', async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
    });
    await new Promise((r) => child.once('spawn', r));
    await stopChild(child, 2000);
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
    expect(() => process.kill(child.pid!, 0)).toThrow();
  });

  it('kills with SIGKILL a process that ignores SIGTERM after the grace period', async () => {
    const child = spawn(
      process.execPath,
      ['-e', "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000)"],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
    await new Promise((r) => child.stdout!.once('data', r));
    await stopChild(child, 150);
    expect(child.signalCode).toBe('SIGKILL');
  });

  it('does nothing for a process that already exited', async () => {
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    await new Promise((r) => child.once('exit', r));
    await expect(stopChild(child, 100)).resolves.toBeUndefined();
  });
});
