import type { Schema } from 'mongoose';
import { AnalyticsEvent } from './models/AnalyticsEvent.model.js';
import { Audit } from './models/Audit.model.js';
import { EmailCampaign } from './models/EmailCampaign.model.js';
import { Business } from './models/Business.model.js';
import { ContactRight } from './models/ContactRight.model.js';
import { SuppressedAddress } from './models/SuppressedAddress.model.js';
import { Invitation } from './models/Invitation.model.js';
import { Lead } from './models/Lead.model.js';
import { Lot } from './models/Lot.model.js';
import { Interest } from './models/Interest.model.js';
import { PlatformScan } from './models/PlatformScan.model.js';
import { LotReservation } from './models/LotReservation.model.js';
import { LedgerEntry } from './models/LedgerEntry.model.js';
import { OwnerRequest } from './models/OwnerRequest.model.js';
import { RightRefund } from './models/RightRefund.model.js';
import { PlatformEmail } from './models/PlatformEmail.model.js';
import { PrivacyRequest } from './models/PrivacyRequest.model.js';
import { MvpProject } from './models/MvpProject.model.js';
import { Membership } from './models/Membership.model.js';
import { Organization } from './models/Organization.model.js';
import { User } from './models/User.model.js';
import { SchemaMigration } from './models/schema-migration.js';

// REV-200: keeps the data dictionary (revamp-docs `database-expertise.md`) in step with the models. Dev tooling for
// `npm run docs:check-dictionary`; not exported from the package, so no app loads it.

const SKIPPED = new Set(['_id', '__v', 'createdAt', 'updatedAt']);

function schemaPaths(schema: Schema, prefix = ''): string[] {
  const paths: string[] = [];
  schema.eachPath((path, type) => {
    if (SKIPPED.has(path)) return;
    const full = `${prefix}${path}`;
    paths.push(full);
    // A single nested schema or an array of subdocuments: its fields are fields of the collection too
    const sub = (type as unknown as { schema?: Schema }).schema;
    if (sub) paths.push(...schemaPaths(sub, `${full}.`));
  });
  return paths;
}

/** Every model of the package; the checks below walk this one list, so a new model is checked once it is added here */
export const MODELS = [
  Lead,
  Audit,
  MvpProject,
  EmailCampaign,
  AnalyticsEvent,
  Organization,
  User,
  Membership,
  Invitation,
  Business,
  ContactRight,
  SuppressedAddress,
  Lot,
  Interest,
  PlatformScan,
  LotReservation,
  LedgerEntry,
  OwnerRequest,
  PlatformEmail,
  PrivacyRequest,
  RightRefund,
  SchemaMigration,
];

/** Every field path of the models, per MongoDB collection, without ids, the version key and timestamps */
export function modelFieldPaths(): Record<string, string[]> {
  return Object.fromEntries(
    MODELS.map((model) => [model.collection.collectionName, schemaPaths(model.schema)]),
  );
}

export interface ModelIndex {
  key: Record<string, 1 | -1>;
  options: object;
}

/** The indexes the schemas declare (`schema.indexes()`), per MongoDB collection */
export function modelIndexes(): Record<string, ModelIndex[]> {
  return Object.fromEntries(
    MODELS.map((model) => [
      model.collection.collectionName,
      model.schema.indexes().map(([key, options]) => ({
        key: key as Record<string, 1 | -1>,
        options: options as object,
      })),
    ]),
  );
}

/** `{ tenantId: 1, status: 1 }` as `{tenantId:1,status:1}`: no spaces and no quotes, key order kept */
export function indexKeyText(key: Record<string, number> | string): string {
  const text =
    typeof key === 'string'
      ? key
      : `{${Object.entries(key)
          .map(([field, direction]) => `${field}:${direction}`)
          .join(',')}}`;
  return text.replace(/[\s'"]/g, '');
}

/** The lines of the section that starts at the heading matching `heading`, up to the next `## ` heading */
function sectionLines(markdown: string, heading: RegExp): string[] {
  const lines = markdown.split('\n');
  const start = lines.findIndex((line) => heading.test(line));
  if (start < 0) return [];
  const end = lines.findIndex((line, i) => i > start && /^## /.test(line));
  return lines.slice(start + 1, end < 0 ? undefined : end);
}

/**
 * `collection { key }` of every index the models declare that section 6 of the document does not list. A table row
 * names its collection in backticks in its first cell and its indexes as backtick spans like `{ a: 1, b: -1 }`;
 * spaces and quotes do not matter, key order does
 */
export function undocumentedIndexes(
  markdown: string,
  indexes: Record<string, ModelIndex[]> = modelIndexes(),
): string[] {
  const documented = new Map<string, Set<string>>();
  for (const line of sectionLines(markdown, /^## 6\./)) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').map((cell) => cell.trim());
    const collection = /^`([^`]+)`$/.exec(cells[1] ?? '')?.[1];
    if (!collection) continue;
    const keys = documented.get(collection) ?? new Set<string>();
    for (const span of line.matchAll(/`([^`]+)`/g)) {
      const text = span[1] ?? '';
      if (/^\{.*\}$/.test(text.trim())) keys.add(indexKeyText(text));
    }
    documented.set(collection, keys);
  }
  const missing: string[] = [];
  for (const [collection, list] of Object.entries(indexes)) {
    for (const index of list) {
      if (!documented.get(collection)?.has(indexKeyText(index.key))) {
        missing.push(`${collection} ${indexKeyText(index.key)}`);
      }
    }
  }
  return missing;
}

interface SchemaRef {
  path: string;
  ref: string;
}

function schemaRefs(schema: Schema, prefix = ''): SchemaRef[] {
  const refs: SchemaRef[] = [];
  schema.eachPath((path, type) => {
    if (SKIPPED.has(path)) return;
    const full = `${prefix}${path}`;
    const options = (type as unknown as { options?: { ref?: unknown } }).options;
    const caster = (type as unknown as { caster?: { options?: { ref?: unknown } } }).caster;
    const ref = options?.ref ?? caster?.options?.ref;
    if (typeof ref === 'string') refs.push({ path: full, ref });
    const sub = (type as unknown as { schema?: Schema }).schema;
    if (sub) refs.push(...schemaRefs(sub, `${full}.`));
  });
  return refs;
}

/** `Model.path -> Ref` of every reference field the models declare, walking nested schemas */
export function modelReferences(models: typeof MODELS = MODELS): string[] {
  return models.flatMap((model) =>
    schemaRefs(model.schema).map(({ path, ref }) => `${model.modelName}.${path} -> ${ref}`),
  );
}

/**
 * What the Mermaid `erDiagram` under the heading `## 5.` leaves out: `Model` for a model that is no entity, and
 * `Model.path -> Ref` for a reference field with no relationship line between the two entities (either order) whose
 * quoted label names the path or its last segment. A self reference needs a line of the entity to itself
 */
export function undiagrammedReferences(markdown: string, models: typeof MODELS = MODELS): string[] {
  const lines = sectionLines(markdown, /^## 5\./);
  const open = lines.findIndex((line) => /^```mermaid/.test(line.trim()));
  const close = lines.findIndex((line, i) => i > open && /^```/.test(line.trim()));
  const diagram = open < 0 ? [] : lines.slice(open + 1, close < 0 ? undefined : close);
  const entities = new Set<string>();
  const edges: { a: string; b: string; label: string }[] = [];
  for (const raw of diagram) {
    const line = raw.trim();
    const edge = /^(\w+)\s+[|}o][|o]--[|o][|o{]\s+(\w+)\s*:\s*"([^"]*)"/.exec(line);
    if (edge) {
      entities.add(edge[1] ?? '');
      entities.add(edge[2] ?? '');
      edges.push({ a: edge[1] ?? '', b: edge[2] ?? '', label: edge[3] ?? '' });
      continue;
    }
    const block = /^(\w+)\s*\{/.exec(line);
    if (block) entities.add(block[1] ?? '');
  }
  const missing: string[] = [];
  for (const model of models) {
    const name = model.modelName;
    if (!entities.has(name)) missing.push(name);
    for (const { path, ref } of schemaRefs(model.schema)) {
      const last = path.split('.').pop() ?? path;
      const named = edges.some(
        (edge) =>
          ((edge.a === name && edge.b === ref) || (edge.a === ref && edge.b === name)) &&
          (edge.label.includes(path) || edge.label.includes(last)),
      );
      if (!named) missing.push(`${name}.${path} -> ${ref}`);
    }
  }
  return missing;
}

/** The Markdown under the heading that names `collection` in backticks, up to the next heading of the same or a higher level */
function sectionOf(markdown: string, collection: string): string | undefined {
  const lines = markdown.split('\n');
  const start = lines.findIndex(
    (line) => /^#{1,6}\s/.test(line) && line.includes(`\`${collection}\``),
  );
  if (start < 0) return undefined;
  const level = /^(#+)/.exec(lines[start] ?? '')?.[1]?.length ?? 6;
  const end = lines.findIndex(
    (line, i) =>
      i > start && /^(#+)\s/.test(line) && (/^(#+)/.exec(line)?.[1]?.length ?? 7) <= level,
  );
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n');
}

/**
 * The `collection.path` of every model field the dictionary does not name in backticks in its collection's section. A
 * top-level field counts when its name is there; a nested one when its full path is, or its last name and its parent's
 * name are on one line (`| \`scores\` | … \`total\` |`), so a value elsewhere in the section that happens to share the
 * last name (`design` in an enum list) does not count
 */
export function undocumentedFields(
  markdown: string,
  paths: Record<string, string[]> = modelFieldPaths(),
): string[] {
  const missing: string[] = [];
  for (const [collection, fields] of Object.entries(paths)) {
    const section = sectionOf(markdown, collection);
    const namesOf = (text: string) =>
      new Set(Array.from(text.matchAll(/`([^`]+)`/g), (m) => (m[1] ?? '').trim()));
    const named = namesOf(section ?? '');
    const lines = (section ?? '').split('\n').map(namesOf);
    for (const field of fields) {
      const parts = field.split('.');
      const last = parts[parts.length - 1] ?? field;
      const parent = parts[parts.length - 2];
      const documented =
        named.has(field) ||
        (parent === undefined
          ? named.has(last)
          : lines.some((line) => line.has(parent) && line.has(last)));
      if (!documented) missing.push(`${collection}.${field}`);
    }
  }
  return missing;
}
