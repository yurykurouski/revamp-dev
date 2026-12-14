import mongoose from 'mongoose';
import { SchemaMigration } from './models/schema-migration.js';
import { PlatformEmail } from './models/PlatformEmail.model.js';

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
];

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
