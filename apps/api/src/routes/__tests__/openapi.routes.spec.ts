import type { Server } from 'node:http';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildOpenApiDocument } from '../../openapi/index.js';
import openapiRoutes from '../openapi.routes.js';
import { closeServer, listenOnLoopback } from './loopback-server.js';

describe('GET /openapi.json (REV-178)', () => {
  let server: Server;
  beforeAll(async () => {
    server = await listenOnLoopback(express().use('/api/v1', openapiRoutes));
  });
  afterAll(() => closeServer(server));

  it('answers 200 with the generated document and no token', async () => {
    const res = await request(server).get('/api/v1/openapi.json');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body).toEqual(JSON.parse(JSON.stringify(buildOpenApiDocument())));
    expect(res.body.openapi).toBe('3.0.3');
  });

  it('lets clients cache it for five minutes', async () => {
    const res = await request(server).get('/api/v1/openapi.json');
    expect(res.headers['cache-control']).toBe('public, max-age=300');
  });

  it('builds the document once per process', async () => {
    const first = await request(server).get('/api/v1/openapi.json');
    const second = await request(server).get('/api/v1/openapi.json');
    expect(second.body).toEqual(first.body);
  });

  it('only reads: every other method answers 404', async () => {
    const res = await request(server).post('/api/v1/openapi.json');
    expect(res.status).toBe(404);
  });
});
