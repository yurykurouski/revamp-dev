import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  buildWorkerEnv,
  demoRedisDb,
  secondVersionOf,
  startMemoryStorage,
  type MemoryStorage,
} from '../lib/demo-rehearsal';
import { buildApiEnv } from '../lib/e2e-stack';

// REV-315: the helpers of `npm run demo:rehearse` (scripts/e2e.ts --demo)
const apiEnv = () => ({
  ...buildApiEnv(
    {
      apiPort: 4321,
      previewOrigin: 'http://127.0.0.1:4322',
      mongoUri: 'mongodb://127.0.0.1:27999/revamp-e2e?replicaSet=testset',
      redisHost: '127.0.0.1',
      redisPort: 6379,
      jwtSecret: 'x'.repeat(48),
    },
    process.env,
  ),
  REDIS_URL: 'redis://127.0.0.1:6379/15',
  S3_ENDPOINT: 'http://127.0.0.1:4323',
});

const PROVIDER_KEYS = [
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'MVP_LLM_PROVIDER',
  'VISION_LLM_PROVIDER',
  'GOOGLE_PLACES_API_KEY',
  'STRIPE_SECRET_KEY',
];

describe('buildWorkerEnv', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('gives the workers no provider', () => {
    const env = buildWorkerEnv(apiEnv());
    for (const key of PROVIDER_KEYS) expect(env[key], key).toBeUndefined();
    expect(env.CLAUDE_CLI_PATH).toBe('/nonexistent/claude');
    expect(env.MVP_COMPLETENESS_LLM).toBe('false');
  });

  it("takes nothing from the developer's shell", () => {
    const before = buildWorkerEnv(apiEnv());
    for (const key of PROVIDER_KEYS) vi.stubEnv(key, 'from-the-shell');
    expect(buildWorkerEnv(apiEnv())).toEqual(before);
  });

  it('points outside services nowhere', () => {
    const api = apiEnv();
    const env = buildWorkerEnv(api);
    expect(env.OVERPASS_URL).toBe('http://127.0.0.1:9');
    expect(env.NOMINATIM_URL).toBe('http://127.0.0.1:9');
    expect(env.METRICS_PORT).toBe('0');
    expect(env.PORT).toBeUndefined();
    expect(env.MONGODB_URI).toBe(api.MONGODB_URI);
    expect(env.REDIS_URL).toBe(api.REDIS_URL);
    expect(env.S3_ENDPOINT).toBe(api.S3_ENDPOINT);
  });
});

describe('startMemoryStorage', () => {
  let storage: MemoryStorage;
  let client: S3Client;

  beforeAll(async () => {
    storage = await startMemoryStorage(0);
    client = new S3Client({
      endpoint: storage.origin,
      region: 'us-east-1',
      credentials: { accessKeyId: 'e2e-not-used', secretAccessKey: 'e2e-not-used' },
      forcePathStyle: true,
    });
  });
  afterAll(async () => {
    client.destroy();
    await storage.close();
  });

  it('stores and serves an object', async () => {
    const at = { Bucket: 'revamp-demos', Key: 'v/a slug/index.html' };
    await client.send(
      new PutObjectCommand({ ...at, Body: '<h1>hi</h1>', ContentType: 'text/html' }),
    );
    const got = await client.send(new GetObjectCommand(at));
    expect(await got.Body?.transformToString()).toBe('<h1>hi</h1>');
    expect(storage.get(at.Bucket, at.Key)?.body.toString()).toBe('<h1>hi</h1>');

    const url = `${storage.origin}/revamp-demos/v/a%20slug/index.html?token=x`;
    const served = await fetch(url);
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toBe('text/html');
    expect(await served.text()).toBe('<h1>hi</h1>');

    await client.send(new DeleteObjectCommand(at));
    await expect(client.send(new GetObjectCommand(at))).rejects.toMatchObject({
      name: 'NoSuchKey',
    });
    expect((await fetch(url)).status).toBe(404);
  });

  it('answers for a bucket', async () => {
    await expect(client.send(new HeadBucketCommand({ Bucket: 'revamp-demos' }))).resolves.toEqual(
      expect.anything(),
    );
  });
});

describe('demoRedisDb', () => {
  it('defaults to 15 and accepts 1 to 15 only', () => {
    expect(demoRedisDb(undefined)).toBe(15);
    expect(demoRedisDb('7')).toBe(7);
    for (const bad of ['0', 'x', '16', '1.5', '-1']) expect(() => demoRedisDb(bad), bad).toThrow();
  });
});

describe('secondVersionOf', () => {
  it('swaps the two services of the seeded page', () => {
    expect(secondVersionOf('<p>Consultations, appointments and friendly advice.</p>')).toBe(
      '<p>Appointments, consultations and friendly advice.</p>',
    );
  });

  it('throws for a page without the text', () => {
    expect(() => secondVersionOf('<p>Other</p>')).toThrow();
  });
});

describe('demo-mx.mjs', () => {
  const hook = pathToFileURL(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'demo-mx.mjs'),
  ).href;
  const lookUp = async (domain: string) => {
    const script = `import dns from 'node:dns';
      dns.promises.resolveMx(${JSON.stringify(domain)}).then(
        (records) => console.log(JSON.stringify(records)),
        () => console.log('rejected'),
      );`;
    const { stdout } = await promisify(execFile)(process.execPath, [
      '--import',
      hook,
      '--input-type=module',
      '-e',
      script,
    ]);
    return stdout.trim();
  };

  it('supplies a mail server only for .test', async () => {
    expect(JSON.parse(await lookUp('fitness-club.test'))).toEqual([
      { exchange: 'mx.fitness-club.test', priority: 10 },
    ]);
    expect(await lookUp('example.invalid')).toBe('rejected');
  });
});
