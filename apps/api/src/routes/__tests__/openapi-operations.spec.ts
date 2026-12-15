import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  apiOperation,
  compareOperations,
  documentedOperation,
  specOperations,
} from './openapi-operations.js';

const SPEC = `
paths:
  /health:
    get: {}
  /leads/{id}:
    parameters: []
    summary: ignored
    get: {}
    delete: {}
  /track/open/{token}.gif:
    get: {}
`;

describe('route-vs-spec comparison (REV-263, REV-178)', () => {
  it('names the one operation of the two track-open paths', () => {
    expect(documentedOperation('GET /track/open/{token}')).toBe('GET /track/open/{token}.gif');
    expect(documentedOperation('GET /leads')).toBe('GET /leads');
  });

  it('lists the operations of a parsed document and ignores non-method keys', () => {
    expect(specOperations(parse(SPEC))).toEqual([
      'DELETE /leads/{id}',
      'GET /health',
      'GET /leads/{id}',
      'GET /track/open/{token}.gif',
    ]);
    expect(specOperations(null)).toEqual([]);
    expect(specOperations({})).toEqual([]);
  });

  it('writes an Express route in the spec form', () => {
    expect(apiOperation('GET /public/checks/:viewToken/consent')).toBe(
      'GET /public/checks/{viewToken}/consent',
    );
  });

  it('matches routes and spec when parameter names differ', () => {
    expect(compareOperations(['GET /leads/:leadId'], ['GET /leads/{id}'])).toEqual({
      missing: [],
      extra: [],
    });
  });

  it('counts the two track-open paths as one operation', () => {
    const routes = ['GET /track/open/:token.gif', 'GET /track/open/:token'];
    expect(compareOperations(routes, ['GET /track/open/{token}.gif'])).toEqual({
      missing: [],
      extra: [],
    });
  });

  it('reports a route the spec lacks and an operation no route serves, sorted', () => {
    const result = compareOperations(
      ['POST /z', 'GET /a', 'GET /health'],
      ['GET /health', 'GET /old', 'DELETE /gone'],
    );
    expect(result).toEqual({ missing: ['GET /a', 'POST /z'], extra: ['DELETE /gone', 'GET /old'] });
  });

  it('tells methods apart', () => {
    expect(compareOperations(['POST /leads'], ['GET /leads'])).toEqual({
      missing: ['POST /leads'],
      extra: ['GET /leads'],
    });
  });
});
