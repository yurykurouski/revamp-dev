import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { MetricsRegistry, createLogger } from '@revamp/db';
import { createObservability, metricsHandler, routeLabel } from '../observability.js';

type Entry = Record<string, unknown>;

/** The log line of the request to `path`: waits for it, because the middleware writes it on the response's `finish`, which can run after supertest has resolved (REV-250) */
const entryFor = (lines: Entry[], path: string): Promise<Entry> =>
  vi.waitFor(() => {
    const entry = lines.find((line) => line.path === path);
    expect(entry).toBeDefined();
    return entry!;
  });

/** `holdFirstWrite` keeps the first log line back until the second one is written, which is what a late `finish` does */
const setup = ({ holdFirstWrite = false }: { holdFirstWrite?: boolean } = {}) => {
  const lines: Entry[] = [];
  /** Every entry in the order the logger wrote it, before any hold */
  const written: Entry[] = [];
  let held: Entry | undefined;
  let writes = 0;
  const logger = createLogger({
    service: 'api',
    format: 'json',
    write: (_level, line) => {
      const entry = JSON.parse(line) as Entry;
      written.push(entry);
      if (writes++ === 0 && holdFirstWrite) {
        held = entry;
        return;
      }
      lines.push(entry);
      if (held) {
        lines.push(held);
        held = undefined;
      }
    },
  });
  const registry = new MetricsRegistry();
  const { requestLogger } = createObservability({ logger, registry });
  const app = express();
  app.use(requestLogger);
  app.get('/metrics', metricsHandler(registry));
  const api = express.Router();
  api.get('/leads/:id', (req, res) => {
    res.json({ id: req.params.id, requestId: res.locals.requestId });
  });
  api.get('/public/checks/:viewToken', (_req, res) => {
    res.json({ ok: true });
  });
  api.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  api.get('/broken', (_req, res) => {
    res.status(500).json({ success: false });
  });
  app.use('/api/v1', api);
  return { app, lines, written, registry };
};

describe('request logging (REV-220)', () => {
  it('never logs a 43-character token segment of a public path (REV-259)', async () => {
    const { app, lines } = setup();
    const token = 'Ab1_-'.repeat(8) + 'xyz';
    expect(token).toHaveLength(43);
    await request(app).get(`/api/v1/public/checks/${token}`);
    const entry = await entryFor(lines, '/api/v1/public/checks/:token');
    expect(lines.filter((l) => l.path === entry.path)).toHaveLength(1);
    expect(entry).toMatchObject({
      path: '/api/v1/public/checks/:token',
      route: '/api/v1/public/checks/:viewToken',
    });
    expect(JSON.stringify(lines)).not.toContain(token);
  });

  it('writes one JSON line per request with the request id, route, status and duration', async () => {
    const { app, lines } = setup();
    const res = await request(app)
      .get('/api/v1/leads/abc123?secret=1')
      .set('X-Request-Id', 'trace-42');
    expect(res.status).toBe(200);
    expect(res.headers['x-request-id']).toBe('trace-42');
    expect(res.body.requestId).toBe('trace-42');
    const entry = await entryFor(lines, '/api/v1/leads/abc123');
    expect(lines.filter((l) => l.path === entry.path)).toHaveLength(1);
    expect(entry).toMatchObject({
      level: 'info',
      service: 'api',
      msg: 'request',
      requestId: 'trace-42',
      method: 'GET',
      path: '/api/v1/leads/abc123',
      route: '/api/v1/leads/:id',
      status: 200,
    });
    expect(typeof entry.durationMs).toBe('number');
    // The query string can carry tokens: it is never logged
    expect(JSON.stringify(lines)).not.toContain('secret');
  });

  it('generates an id when the caller sends none or an unsafe one', async () => {
    const { app } = setup();
    const none = await request(app).get('/api/v1/leads/1');
    expect(none.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    const unsafe = await request(app)
      .get('/api/v1/leads/1')
      .set('X-Request-Id', 'bad id with spaces');
    expect(unsafe.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('logs a 5xx as error and an unmatched path as warn with a bounded route label', async () => {
    const { app, lines } = setup();
    await request(app).get('/api/v1/broken');
    await request(app).get('/nope/with/ids/123');
    expect(await entryFor(lines, '/api/v1/broken')).toMatchObject({
      level: 'error',
      status: 500,
      route: '/api/v1/broken',
    });
    expect(await entryFor(lines, '/nope/with/ids/123')).toMatchObject({
      level: 'warn',
      status: 404,
      route: 'unmatched',
    });
  });

  it('matches each line to its request when the first one is written late (REV-250)', async () => {
    const { app, lines, written } = setup({ holdFirstWrite: true });
    await request(app).get('/api/v1/broken');
    await request(app).get('/nope/with/ids/123');
    expect(await entryFor(lines, '/api/v1/broken')).toMatchObject({
      level: 'error',
      status: 500,
      route: '/api/v1/broken',
    });
    expect(await entryFor(lines, '/nope/with/ids/123')).toMatchObject({
      level: 'warn',
      status: 404,
      route: 'unmatched',
    });
    await vi.waitFor(() => expect(lines).toHaveLength(2));
    // The hold really reordered the lines, so this test cannot pass by accident; compared with the write
    // order, not a fixed path, because under load the 404's `finish` itself may run first
    expect(lines).toEqual([written[1], written[0]]);
  });

  it('does not log the health probe or the metrics scrape line by line', async () => {
    const { app, lines, registry } = setup();
    await request(app).get('/api/v1/health');
    await request(app).get('/metrics');
    // Counting and logging happen in the same `finish` callback: wait until both were counted
    await vi.waitFor(async () => {
      const text = await registry.render();
      expect(text).toContain('route="/api/v1/health",status="200"} 1');
      expect(text).toContain('route="/metrics",status="200"} 1');
    });
    expect(lines).toEqual([]);
  });

  it('labels a request with its route pattern, or unmatched', () => {
    expect(routeLabel({ baseUrl: '/api/v1', route: { path: '/leads/:id' } } as never)).toBe(
      '/api/v1/leads/:id',
    );
    expect(routeLabel({ baseUrl: '', route: undefined } as never)).toBe('unmatched');
  });
});

describe('GET /metrics (REV-220)', () => {
  it('serves the Prometheus text format with HTTP and process metrics', async () => {
    const { app, lines } = setup();
    await request(app).get('/api/v1/leads/1');
    await request(app).get('/api/v1/broken');
    // A logged line means that request's counter has been incremented
    await entryFor(lines, '/api/v1/leads/1');
    await entryFor(lines, '/api/v1/broken');
    const res = await request(app).get('/metrics');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain; version=0.0.4');
    expect(res.text).toContain('# TYPE revamp_http_requests_total counter');
    expect(res.text).toContain(
      'revamp_http_requests_total{method="GET",route="/api/v1/leads/:id",status="200"} 1',
    );
    expect(res.text).toContain(
      'revamp_http_requests_total{method="GET",route="/api/v1/broken",status="500"} 1',
    );
    expect(res.text).toContain(
      'revamp_http_request_duration_seconds_count{method="GET",route="/api/v1/leads/:id"} 1',
    );
    expect(res.text).toContain('revamp_process_resident_memory_bytes{service="api"}');
  });

  it('is not part of the guarded API routes: the real app serves it outside the API prefix', async () => {
    const { createApp } = await import('../../app.js');
    const res = await request(createApp()).get('/metrics');
    expect(res.status).toBe(200);
    expect(res.text).toContain('revamp_http_requests_total');
    const underPrefix = await request(createApp()).get('/api/v1/metrics');
    expect(underPrefix.status).toBe(404);
  });
});
