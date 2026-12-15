import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import {
  AdminScansQuerySchema,
  GetLeadsQuerySchema,
  ReverseGeocodeQuerySchema,
} from '@revamp/validation';
import { lines, pathParameter, queryParameters } from '../define.js';

describe('operation helpers (REV-178)', () => {
  it('lines joins prose with newlines and keeps blank lines', () => {
    expect(lines('one', '', 'two')).toBe('one\n\ntwo');
    expect(lines('only')).toBe('only');
  });

  it('queryParameters makes one query parameter per property, with the prose given', () => {
    const parameters = queryParameters(GetLeadsQuerySchema, { status: 'One lead status' });
    expect(parameters.map((p) => p.name)).toEqual([
      'page',
      'limit',
      'status',
      'niche',
      'search',
      'complexity',
    ]);
    expect(parameters.every((p) => p.in === 'query')).toBe(true);
    expect(parameters.find((p) => p.name === 'status')?.description).toBe('One lead status');
    expect(parameters.find((p) => p.name === 'page')?.description).toBeUndefined();
  });

  it('queryParameters takes `required` from the Zod schema, not from a guess', () => {
    const geocode = queryParameters(ReverseGeocodeQuerySchema);
    expect(geocode.find((p) => p.name === 'lat')?.required).toBe(true);
    expect(geocode.find((p) => p.name === 'lng')?.required).toBe(true);
    expect(geocode.find((p) => p.name === 'lang')?.required).toBeUndefined();
    // a defaulted field is optional for the caller
    const scans = queryParameters(AdminScansQuerySchema);
    expect(scans.find((p) => p.name === 'page')?.required).toBeUndefined();
    expect(scans.find((p) => p.name === 'limit')?.required).toBeUndefined();
  });

  it('pathParameter is always required', () => {
    expect(pathParameter('slug', z.string(), 'The preview slug')).toEqual({
      name: 'slug',
      in: 'path',
      required: true,
      description: 'The preview slug',
      schema: expect.anything(),
    });
    expect(pathParameter('n', z.string()).description).toBeUndefined();
  });
});
