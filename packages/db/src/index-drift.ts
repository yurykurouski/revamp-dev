import mongoose from 'mongoose';

/**
 * REV-285: which indexes a collection has that its model does not declare (`extra`) and which it declares but lacks
 * (`missing`). Compared by key pattern (fields, order and direction); names and options (unique, partial) are
 * informational, because MongoDB names an index from its key unless the schema says otherwise.
 */
export interface IndexDrift {
  collection: string;
  extra: string[];
  missing: string[];
}

type KeyPattern = Record<string, unknown>;

/** `{ tenantId: 1, createdAt: -1 }` -> `tenantId_1_createdAt_-1` */
export const keyName = (key: KeyPattern): string => {
  const name = Object.entries(key)
    .map(([field, direction]) => `${field}_${String(direction)}`)
    .join('_');
  return name === '_id_1' ? '_id_' : name;
};

/** Key patterns a schema declares: `schema.indexes()` holds field-level `index`/`unique` and `schema.index()` alike */
export function declaredIndexKeys(schema: { indexes: () => unknown[] }): KeyPattern[] {
  return schema.indexes().map((entry) => (entry as [KeyPattern, unknown])[0]);
}

export function compareIndexes(
  collection: string,
  declared: KeyPattern[],
  actual: KeyPattern[],
): IndexDrift {
  const want = new Set([keyName({ _id: 1 }), ...declared.map(keyName)]);
  const have = new Set(actual.map(keyName));
  return {
    collection,
    extra: [...have].filter((name) => !want.has(name)),
    missing: [...want].filter((name) => !have.has(name)),
  };
}

const isMissingNamespace = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 26;

/** The declared index key names per collection name, over every registered model */
export function declaredIndexNames(): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  for (const name of mongoose.modelNames()) {
    const model = mongoose.model(name);
    result.set(
      model.collection.collectionName,
      new Set([keyName({ _id: 1 }), ...declaredIndexKeys(model.schema).map(keyName)]),
    );
  }
  return result;
}

/** Drift of every registered model; a collection that does not exist yet misses all its indexes */
export async function readIndexDrift(): Promise<IndexDrift[]> {
  const result: IndexDrift[] = [];
  for (const name of mongoose.modelNames()) {
    const model = mongoose.model(name);
    let actual: KeyPattern[] = [];
    try {
      actual = (await model.collection.indexes()).map((index) => index.key as KeyPattern);
    } catch (error) {
      if (!isMissingNamespace(error)) throw error;
    }
    result.push(
      compareIndexes(model.collection.collectionName, declaredIndexKeys(model.schema), actual),
    );
  }
  return result;
}
