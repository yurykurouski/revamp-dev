// REV-268: the smoke run of the test stack (`npm run stack:test`). It runs as a one-shot container (service `smoke` in
// docker-compose.test.yml, on the workers image, so @revamp/db and the AWS SDK are there) inside the stack's networks and
// walks the whole path a user takes: health, sign-up, demo data, sign-in, a served demo page, the dashboard.
//
// It adds no lead: nothing is audited or generated, so no model is ever called. Each step checks a status code and one
// fact of the body, and the first failure throws `<step>: <reason>`; the main block prints it and exits 1.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Throws the error of a failed step: the step name leads, so the log and the exit say which one broke */
function fail(step, reason) {
  throw new Error(`${step}: ${reason}`);
}

/** Runs one step: a network error counts as the step's failure too */
async function step(name, log, body) {
  try {
    const result = await body();
    log(`[smoke] ok ${name}`);
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(message.startsWith(`${name}: `) ? message : `${name}: ${message}`);
  }
}

/**
 * @param {object} options
 * @param {typeof fetch} options.fetch
 * @param {() => Promise<{ inserted: number, leadCount: number, pageSlug: string, ownerEmail: string, ownerPassword: string }>} options.seed
 *   loads the demo dataset and its pages, and reports what it put in
 * @param {(line: string) => void} options.log
 * @param {string} options.apiUrl  e.g. http://api:4000/api/v1
 * @param {string} options.dashboardUrl
 * @param {string} options.s3PublicUrl  the object store, e.g. http://minio:9000
 * @param {string} options.email  the address the smoke studio signs up with
 * @param {string} options.password
 * @returns {Promise<void>}
 */
export async function runSmoke({
  fetch,
  seed,
  log,
  apiUrl,
  dashboardUrl,
  s3PublicUrl,
  email,
  password,
}) {
  const json = (token, body) => ({
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    headers: {
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  const expectStatus = (response, wanted, what) => {
    if (response.status !== wanted) fail(what, `expected HTTP ${wanted}, got ${response.status}`);
  };

  await step('health', log, async () => {
    const response = await fetch(`${apiUrl}/health`, json());
    expectStatus(response, 200, 'health');
  });

  const token = await step('register', log, async () => {
    const response = await fetch(
      `${apiUrl}/auth/register`,
      json(undefined, { email, password, organizationName: 'Smoke test studio' }),
    );
    expectStatus(response, 201, 'register');
    const body = await response.json();
    if (typeof body?.data?.token !== 'string' || body.data.token.length === 0)
      fail('register', 'no token in the response');
    return body.data.token;
  });

  // A new studio sees none of another studio's leads, before and after the demo studio's data is loaded
  const isolation = (stage) =>
    step('isolation', log, async () => {
      const response = await fetch(`${apiUrl}/leads?limit=100`, json(token));
      expectStatus(response, 200, 'isolation');
      const body = await response.json();
      const count = Array.isArray(body?.data) ? body.data.length : -1;
      if (count !== 0)
        fail('isolation', `the new studio sees ${count} lead(s) ${stage}, expected 0`);
    });
  await isolation('before the seed');

  const seeded = await step('seed', log, async () => {
    const result = await seed();
    if (!(result.inserted > 0)) fail('seed', 'the seed inserted no lead into the fresh database');
    return result;
  });

  await isolation('after the seed');

  await step('login', log, async () => {
    const response = await fetch(
      `${apiUrl}/auth/login`,
      json(undefined, { email: seeded.ownerEmail, password: seeded.ownerPassword }),
    );
    expectStatus(response, 200, 'login');
    const session = await response.json();
    const ownerToken = session?.data?.token;
    if (typeof ownerToken !== 'string' || ownerToken.length === 0)
      fail('login', 'no token in the response');
    const list = await fetch(`${apiUrl}/leads?limit=100`, json(ownerToken));
    expectStatus(list, 200, 'login');
    const body = await list.json();
    const total = body?.pagination?.total;
    if (total !== seeded.leadCount)
      fail('login', `the demo studio sees ${total} lead(s), expected ${seeded.leadCount}`);
  });

  await step('demo-page', log, async () => {
    const response = await fetch(`${s3PublicUrl}/revamp-demos/v/${seeded.pageSlug}/index.html`);
    expectStatus(response, 200, 'demo-page');
    const type = response.headers.get('content-type') ?? '';
    if (!type.includes('text/html'))
      fail('demo-page', `content type is "${type}", expected text/html`);
  });

  await step('dashboard', log, async () => {
    const response = await fetch(dashboardUrl);
    expectStatus(response, 200, 'dashboard');
    const html = await response.text();
    if (!html.includes('id="root"')) fail('dashboard', 'the page has no <div id="root">');
  });
}

/** Reads a Docker secret file named by `<NAME>_FILE`, else the plain variable */
function fromEnv(name) {
  const file = process.env[`${name}_FILE`];
  if (file) return fs.readFileSync(file, 'utf8').trim();
  return process.env[name] ?? '';
}

/** The real seed: the demo pages to MinIO, then the demo documents through @revamp/db (the same calls as scripts/db-seed.ts) */
async function realSeed() {
  const [{ default: mongoose }, db, s3] = await Promise.all([
    import('mongoose'),
    import('@revamp/db'),
    import('@aws-sdk/client-s3'),
  ]);
  const uri = fromEnv('MONGODB_URI');
  db.assertLocalSeedTarget(uri, process.env.NODE_ENV);
  const endpoint = process.env.S3_ENDPOINT ?? 'http://minio:9000';
  const bucket = process.env.S3_BUCKET_DEMOS ?? 'revamp-demos';
  const ds = db.buildDemoDataset(new Date(), { s3Endpoint: endpoint, demosBucket: bucket });

  const client = new s3.S3Client({
    endpoint,
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY ?? '',
      secretAccessKey: fromEnv('S3_SECRET_KEY'),
    },
  });
  try {
    for (const page of ds.pages) {
      for (const [key, html] of [
        [`v/${page.slug}/index.html`, page.indexHtml],
        [`v/${page.slug}/versions/1.html`, page.versionHtml],
      ]) {
        await client.send(
          new s3.PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: html,
            ContentType: 'text/html; charset=utf-8',
            CacheControl: 'no-cache',
          }),
        );
      }
    }
  } finally {
    client.destroy();
  }

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000 });
  try {
    const report = await db.seedDemoDataset(ds, { reset: false });
    const page = ds.pages[0];
    if (!page) throw new Error('the demo dataset has no MVP page');
    return {
      inserted: report.leads.inserted,
      leadCount: ds.leads.length,
      pageSlug: page.slug,
      ownerEmail: db.DEMO_OWNER_EMAIL,
      ownerPassword: db.DEMO_OWNER_PASSWORD,
    };
  } finally {
    await mongoose.disconnect();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const started = Date.now();
  runSmoke({
    fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(30_000) }),
    seed: realSeed,
    log: (line) => console.log(line),
    apiUrl: process.env.SMOKE_API_URL ?? 'http://api:4000/api/v1',
    dashboardUrl: process.env.SMOKE_DASHBOARD_URL ?? 'http://dashboard:8080/',
    s3PublicUrl: process.env.S3_ENDPOINT ?? 'http://minio:9000',
    email: `smoke-${crypto.randomBytes(6).toString('hex')}@example.test`,
    password: crypto.randomBytes(18).toString('base64url'),
  }).then(
    () =>
      console.log(`[smoke] all steps passed in ${((Date.now() - started) / 1000).toFixed(1)} s`),
    (error) => {
      console.error(`[smoke] FAILED ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    },
  );
}
