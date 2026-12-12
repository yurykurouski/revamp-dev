/**
 * Load-performance measurement of the built dashboard (REV-248).
 *
 *   npm run build --workspace=@revamp/dashboard
 *   npx vite preview --port 4173 --strictPort        (in apps/dashboard)
 *   npm run measure:load --workspace=@revamp/dashboard [origin] [runs]
 *
 * Chromium with Lighthouse's mobile throttling (150 ms RTT, 1.6 Mbit/s down, 4x CPU), cache off, the API routed with
 * fixed demo data. For sign-in, the queue and All leads it prints the median FCP, LCP, TBT (long tasks over 50 ms),
 * CLS, JS bytes on the wire and the number of JS files; for the navigation queue -> All leads it prints the median
 * time until the All leads page is on screen and the JS it fetched on the way, without and with a 300 ms hover
 * on the rail item before the click.
 */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// The dashboard has no Playwright dependency; the workers have
const require = createRequire(
  fileURLToPath(new URL('../../workers/package.json', import.meta.url)),
);
const { chromium } = require('playwright');

const ORIGIN = process.argv[2] ?? 'http://localhost:4173';
const RUNS = Number(process.argv[3] ?? 5);

const session = {
  token: 't',
  user: { id: 'u1', email: 'e2e@example.test', name: 'E2E' },
  organization: { id: 'o1', name: 'E2E Studio' },
  role: 'owner',
};
const leads = ['NEEDS_APPROVAL', 'NEEDS_APPROVAL', 'AUDIT_FAILED', 'SENT', 'QUEUED'].map(
  (status, i) => ({
    _id: `lead-${i}`,
    businessName: `Business ${i}`,
    domain: `b${i}.example`,
    originalUrl: `https://b${i}.example`,
    niche: 'bakery',
    city: 'Vilnius',
    status,
    auditId: `audit-${i}`,
    tenantId: 'o1',
    totalScore: 30 + i * 9,
    previewUrl: 'about:blank#p',
    createdAt: '2026-11-10T10:00:00.000Z',
    updatedAt: '2026-11-20T10:00:00.000Z',
  }),
);
const audit = {
  _id: 'audit-0',
  webVitals: { lcp: 3200, cls: 0.1 },
  scores: { accessibility: 72 },
  a11ySummary: { violationsCount: 4 },
  designCritique: {
    visualHierarchyRating: 4,
    mobileFriendlinessRating: 5,
    criticalFlaws: [],
    quickWins: [],
  },
  measurementErrors: [],
};

const scenarios = [
  ['sign-in', '/login', false],
  ['queue', '/', true],
  ['all-leads', '/leads', true],
];

const routeApi = async (ctx) => {
  await ctx.route('**/api/v1/**', async (route) => {
    const p = new URL(route.request().url()).pathname.replace('/api/v1', '');
    const json = (status, body) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (p === '/leads')
      return json(200, {
        success: true,
        data: leads,
        pagination: { total: leads.length, totalPages: 1 },
      });
    if (p.startsWith('/audits/')) return json(200, { success: true, data: audit });
    if (p === '/auth/me') return json(200, { success: true, data: session });
    if (p === '/outreach/sender')
      return json(200, {
        success: true,
        data: { configured: true, name: 'S', email: 's@example.test' },
      });
    return json(404, { success: false, error: { code: 'NOT_FOUND', message: 'x' } });
  });
};

const newPage = async (browser, auth) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(
    ([s, signedIn]) => {
      if (signedIn) localStorage.setItem('revamp_auth_session', JSON.stringify(s));
      localStorage.setItem('revamp_language', 'en');
      window.__v = { lcp: 0, cls: 0, tbt: 0, fcp: 0 };
      const watch = (type, fn) =>
        new PerformanceObserver((l) => l.getEntries().forEach(fn)).observe({
          type,
          buffered: true,
        });
      watch('largest-contentful-paint', (e) => (window.__v.lcp = e.startTime));
      watch('layout-shift', (e) => {
        if (!e.hadRecentInput) window.__v.cls += e.value;
      });
      watch('longtask', (e) => (window.__v.tbt += Math.max(0, e.duration - 50)));
      watch('paint', (e) => {
        if (e.name === 'first-contentful-paint') window.__v.fcp = e.startTime;
      });
    },
    [session, auth],
  );
  await routeApi(ctx);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 150,
    downloadThroughput: (1.6 * 1024 * 1024) / 8,
    uploadThroughput: (750 * 1024) / 8,
  });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const net = { bytes: 0, files: [] };
  const scripts = new Map();
  cdp.on('Network.responseReceived', (e) => {
    if (e.type === 'Script') scripts.set(e.requestId, e.response.url.split('/').pop());
  });
  cdp.on('Network.loadingFinished', (e) => {
    const name = scripts.get(e.requestId);
    if (name) {
      net.bytes += e.encodedDataLength;
      net.files.push(name);
    }
  });
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource'))
      errors.push(m.text().slice(0, 120));
  });
  return { ctx, page, net, errors };
};

const median = (runs, key, digits = 0) => {
  const a = runs.map((x) => x[key]).sort((x, y) => x - y);
  return Number(a[Math.floor(a.length / 2)].toFixed(digits));
};

const browser = await chromium.launch();
const out = {};

for (const [name, path, auth] of scenarios) {
  const runs = [];
  for (let r = 0; r < RUNS; r++) {
    const { ctx, page, net, errors } = await newPage(browser, auth);
    const t0 = Date.now();
    await page.goto(ORIGIN + path, { waitUntil: 'load' });
    const loadMs = Date.now() - t0;
    await page.waitForTimeout(4000);
    await page.keyboard.press('Tab'); // finalizes LCP
    const v = await page.evaluate(() => window.__v);
    runs.push({
      ...v,
      loadMs,
      jsKB: Math.round(net.bytes / 1024),
      jsFiles: net.files.length,
      errs: errors.length,
    });
    await ctx.close();
  }
  out[name] = {};
  for (const k of ['fcp', 'lcp', 'tbt', 'cls', 'loadMs', 'jsKB', 'jsFiles', 'errs'])
    out[name][k] = median(runs, k, k === 'cls' ? 3 : 0);
}

// Navigation from the queue to All leads: what the page's chunk costs, without and with a hover before the click
// (the rail preloads a page on hover; 300 ms is a realistic hover-to-click gap)
const navigate = async (hover) => {
  const navRuns = [];
  for (let r = 0; r < RUNS; r++) {
    const { ctx, page, net, errors } = await newPage(browser, true);
    await page.goto(ORIGIN + '/', { waitUntil: 'load' });
    await page.getByText('Business 0').first().waitFor();
    await page.waitForTimeout(2000);
    const beforeKB = net.bytes;
    const beforeFiles = net.files.length;
    const item = page.locator('[data-rail="leads"]');
    if (hover) {
      await item.hover();
      await page.waitForTimeout(300);
    }
    const t0 = Date.now();
    await item.click();
    await page.getByText('Every lead in every status').waitFor();
    const navMs = Date.now() - t0;
    navRuns.push({
      navMs,
      navKB: Math.round((net.bytes - beforeKB) / 1024),
      navFiles: net.files.length - beforeFiles,
      errs: errors.length,
    });
    await ctx.close();
  }
  const result = {};
  for (const k of ['navMs', 'navKB', 'navFiles', 'errs']) result[k] = median(navRuns, k);
  return result;
};
out['queue-to-all-leads'] = await navigate(false);
out['queue-to-all-leads-hover'] = await navigate(true);

console.log(JSON.stringify(out, null, 1));
await browser.close();
