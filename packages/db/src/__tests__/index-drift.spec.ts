import { describe, expect, it } from 'vitest';
import { compareIndexes, declaredIndexKeys, keyName } from '../index-drift.js';

describe('index drift (REV-285)', () => {
  it('names a key pattern with its directions in order', () => {
    expect(keyName({ tenantId: 1, createdAt: -1 })).toBe('tenantId_1_createdAt_-1');
  });

  it('matches when declared and actual are the same, names ignored', () => {
    const result = compareIndexes(
      'leads',
      [{ a: 1 }, { b: 1, c: -1 }],
      [{ _id: 1 }, { a: 1 }, { b: 1, c: -1 }],
    );
    expect(result).toEqual({ collection: 'leads', extra: [], missing: [] });
  });

  it('lists an actual index nobody declares as extra', () => {
    const result = compareIndexes('leads', [{ a: 1 }], [{ _id: 1 }, { a: 1 }, { niche: 1 }]);
    expect(result.extra).toEqual(['niche_1']);
    expect(result.missing).toEqual([]);
  });

  it('lists a declared index the database lacks as missing', () => {
    const result = compareIndexes('leads', [{ a: 1 }, { b: -1 }], [{ _id: 1 }, { a: 1 }]);
    expect(result.missing).toEqual(['b_-1']);
    expect(result.extra).toEqual([]);
  });

  it('treats direction and key order as part of the pattern', () => {
    const result = compareIndexes('x', [{ a: 1, b: -1 }], [{ _id: 1 }, { a: 1, b: 1 }]);
    expect(result.extra).toEqual(['a_1_b_1']);
    expect(result.missing).toEqual(['a_1_b_-1']);
  });

  it('always expects _id_, so a missing collection is missing it too', () => {
    expect(compareIndexes('x', [{ a: 1 }], []).missing).toEqual(['_id_', 'a_1']);
  });

  it('declaredIndexKeys reads field-level index and unique options and options do not change the key', () => {
    const schema = {
      indexes: () => [
        [{ a: 1 }, { background: true }],
        [
          { b: 1, c: -1 },
          { unique: true, partialFilterExpression: { c: { $type: 'objectId' } } },
        ],
      ],
    };
    expect(declaredIndexKeys(schema)).toEqual([{ a: 1 }, { b: 1, c: -1 }]);
  });
});
