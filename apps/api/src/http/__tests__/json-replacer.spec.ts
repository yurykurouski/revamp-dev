import { describe, expect, it } from 'vitest';
import { createApp } from '../../app.js';
import { omitVersionKey } from '../json-replacer.js';

const dump = (value: unknown) => JSON.stringify(value, omitVersionKey);

describe('omitVersionKey (REV-287)', () => {
  it('drops a top-level __v', () => {
    expect(dump({ a: 1, __v: 0 })).toBe('{"a":1}');
  });

  it('drops a nested __v, in an object and in an array of objects', () => {
    expect(dump({ x: { y: 2, __v: 3 }, list: [{ id: 1, __v: 0 }, { id: 2 }] })).toBe(
      '{"x":{"y":2},"list":[{"id":1},{"id":2}]}',
    );
  });

  it('keeps similar keys', () => {
    expect(dump({ _v: 1, v: 2, __version: 3 })).toBe('{"_v":1,"v":2,"__version":3}');
  });

  it('keeps 0 and null values of other keys', () => {
    expect(dump({ a: 0, b: null, __v: 0 })).toBe('{"a":0,"b":null}');
  });
});

describe('createApp (REV-287)', () => {
  it('sets the replacer Express hands to JSON.stringify', () => {
    expect(createApp().get('json replacer')).toBe(omitVersionKey);
  });
});
