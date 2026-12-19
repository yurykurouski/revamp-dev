import mongoose from 'mongoose';
import { SchemaMigration } from './models/schema-migration.js';
import { AnalyticsEvent } from './models/AnalyticsEvent.model.js';
import { PlatformEmail } from './models/PlatformEmail.model.js';
import { PrivacyRequest } from './models/PrivacyRequest.model.js';
import { declaredIndexNames, readIndexDrift } from './index-drift.js';

/**
 * REV-276: ordered, recorded schema migrations that CD runs before it switches to a new release
 * (`apps/api/src/scripts/migrate.ts`, called by `deploy/deploy.sh`).
 *
 * Rules for an entry (also in packages/db/AGENTS.md): expand-only (add fields, indexes or collections; never remove or
 * rename what the running release reads, because it runs while the old release still serves and a rollback returns the
 * old code to the migrated data), idempotent, and never one that needs judgment (that stays a hand-run script).
 */
export interface Migration {
  id: string;
  description: string;
  /** Does the work and returns a short note for the log */
  up: () => Promise<string>;
}

export interface MigrationRunResult {
  /** Ids that were not recorded when the run started, in order */
  pending: string[];
  applied: { id: string; note: string }[];
}

/**
 * REV-285: indexes no query reads (the release before stopped declaring them), by collection. Only a registry
 * migration drops them, never a model change: Mongoose's autoIndex never drops, and the old release still serves
 * while the new one migrates. `analyticsevents.timestamp_1` is not listed any more: REV-294 declares it again as the TTL
 * index of the 365-day retention, and a registry migration (`2026-12-19-retention-ttl-indexes`) rebuilds a plain one.
 */
export const UNREAD_INDEXES: Record<string, string[]> = {
  analyticsevents: [
    'leadId_1',
    'campaignId_1',
    'mvpProjectId_1',
    'trackingToken_1',
    'eventType_1',
    'trackingToken_1_eventType_1',
    'leadId_1_timestamp_-1',
  ],
  leads: ['niche_1', 'contactEmail_1', 'onePageBrochure_-1_createdAt_-1'],
  audits: ['status_1'],
  mvpprojects: ['auditId_1'],
  emailcampaigns: ['status_1', 'recipientEmail_1'],
  contactrights: ['businessId_1_expiresAt_-1'],
  lots: ['auditId_1'],
  ledgerentries: ['tenantId_1_createdAt_-1'],
  rightrefunds: ['tenantId_1_createdAt_-1'],
  platformemails: ['createdAt_-1'],
};

const NOTE_LIMIT = 1500;
const errorCode = (error: unknown): unknown =>
  typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;

/** Joins names for the one-line note, cutting the list with "+k more" so the whole note stays under `max` */
function listNames(names: string[], max: number): string {
  let out = '';
  for (let i = 0; i < names.length; i++) {
    const next = out ? `${out}, ${names[i]}` : names[i]!;
    const rest = names.length - i - 1;
    if (next.length > max && i > 0) return `${out}, +${names.length - i} more`;
    out = next;
    if (rest === 0) return out;
  }
  return out;
}

/**
 * Drops the listed indexes by name and returns the one-line note. Refuses, before dropping anything, a name that a
 * registered model still declares (never drop a declared index). A missing index or collection counts as done.
 */
export async function dropUnreadIndexes(
  list: Record<string, string[]> = UNREAD_INDEXES,
): Promise<string> {
  const declared = declaredIndexNames();
  const stillDeclared = Object.entries(list).flatMap(([collection, names]) =>
    names
      .filter((name) => declared.get(collection)?.has(name))
      .map((name) => `${collection}.${name}`),
  );
  if (stillDeclared.length > 0) {
    throw new Error(`Refusing to drop declared indexes: ${stillDeclared.join(', ')}`);
  }

  const dropped: string[] = [];
  let absent = 0;
  for (const [collection, names] of Object.entries(list)) {
    for (const name of names) {
      try {
        await mongoose.connection.collection(collection).dropIndex(name);
        dropped.push(`${collection}.${name}`);
      } catch (error) {
        // 27 IndexNotFound, 26 NamespaceNotFound: nothing to drop
        if (errorCode(error) !== 27 && errorCode(error) !== 26) throw error;
        absent++;
      }
    }
  }

  const drift = (await readIndexDrift()).filter((d) => d.extra.length > 0 || d.missing.length > 0);
  const flat = (pick: 'extra' | 'missing') =>
    drift.flatMap((d) => d[pick].map((name) => `${d.collection}.${name}`));
  const extra = flat('extra');
  const missing = flat('missing');
  const head = `dropped ${dropped.length}${dropped.length ? ` (${listNames(dropped, 600)})` : ''}; already absent ${absent}`;
  if (drift.length === 0) return `${head}; indexes match the models`;
  const parts = [
    extra.length ? `extra: ${listNames(extra, 300)}` : '',
    missing.length ? `missing: ${listNames(missing, 300)}` : '',
  ].filter(Boolean);
  const note = `${head}; ${parts.join('; ')}`;
  return note.length > NOTE_LIMIT ? `${note.slice(0, NOTE_LIMIT - 3)}...` : note;
}

export const MIGRATIONS: Migration[] = [
  {
    id: '2026-12-13-create-indexes',
    description:
      'Build every missing index of every registered model before the new release starts',
    up: async () => {
      const names = mongoose.modelNames();
      for (const name of names) await mongoose.model(name).createIndexes();
      return `indexes checked for ${names.length} models`;
    },
  },
  {
    id: '2026-12-14-platform-email-outbox-index',
    description:
      'Build the outbox sort index { createdAt: -1, _id: -1 } before the release that lists on it (REV-285)',
    up: async () => {
      await PlatformEmail.createIndexes();
      return 'platformemails index createdAt_-1__id_-1 checked';
    },
  },
  {
    id: '2026-12-15-drop-unread-indexes',
    description:
      'Drop the 19 indexes no query reads, which the previous release stopped declaring, and report drift from the models (REV-285)',
    up: () => dropUnreadIndexes(),
  },
  {
    id: '2026-12-19-retention-ttl-indexes',
    description:
      'Build the TTL indexes of the Privacy Notice periods: analytics events 365 days, platform emails 90 days, privacy requests 3 years (REV-294)',
    up: () => buildRetentionTtlIndexes(),
  },
];

/**
 * REV-294: builds the three TTL indexes. The first deletes, within about a minute, every event and email already past its
 * period. An old `timestamp_1` that is not a TTL index (the plain index of earlier releases, when a database still has
 * it) is dropped first: the same key with other options is an IndexOptionsConflict. Idempotent.
 */
async function buildRetentionTtlIndexes(): Promise<string> {
  const notes: string[] = [];
  try {
    const plain = (await AnalyticsEvent.collection.indexes()).find(
      (index) => index.name === 'timestamp_1' && index.expireAfterSeconds === undefined,
    );
    if (plain) {
      await AnalyticsEvent.collection.dropIndex('timestamp_1');
      notes.push('dropped the plain analyticsevents.timestamp_1');
    }
  } catch (error) {
    // 26 NamespaceNotFound: no collection yet, createIndexes below makes it
    if (errorCode(error) !== 26) throw error;
  }
  for (const model of [AnalyticsEvent, PlatformEmail, PrivacyRequest]) await model.createIndexes();
  notes.push('TTL indexes checked for analyticsevents, platformemails, privacyrequests');
  return notes.join('; ');
}

const isDuplicateKey = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 11000;

export async function runMigrations(options: {
  apply: boolean;
  release: string;
  migrations?: Migration[];
}): Promise<MigrationRunResult> {
  const migrations = options.migrations ?? MIGRATIONS;
  const recorded = new Set(
    (
      await SchemaMigration.find({ _id: { $in: migrations.map((m) => m.id) } }, { _id: 1 }).lean()
    ).map((r) => r._id),
  );
  const todo = migrations.filter((m) => !recorded.has(m.id));
  const result: MigrationRunResult = { pending: todo.map((m) => m.id), applied: [] };
  if (!options.apply) return result;

  for (const migration of todo) {
    const note = await migration.up();
    try {
      await SchemaMigration.create({
        _id: migration.id,
        appliedAt: new Date(),
        release: options.release,
      });
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
    }
    result.applied.push({ id: migration.id, note });
  }
  return result;
}
