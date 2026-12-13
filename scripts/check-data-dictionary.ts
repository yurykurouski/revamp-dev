/**
 * REV-200, REV-180: keeps the data dictionary document (`database-expertise.md`) in step with the models. Three checks
 * on one file, each printing its own section:
 *
 *   [Dictionary]  every model field is named in backticks in the section whose heading names its collection
 *   [Indexes]     every index a schema declares is a backtick `{ key }` in a row of its collection in section 6
 *   [ER diagram]  every model is an entity of the Mermaid diagram in section 5, and every reference field (`ref`) has a
 *                 relationship line between its two entities whose label names the field
 *
 *   npm run docs:check-dictionary                       # ../Revamp-docs/database-expertise.md
 *   npm run docs:check-dictionary -- path/to/file.md
 *
 * A field counts as documented when its path, or its last name for a nested field, is in backticks in the section whose
 * heading names its collection (`leads`, `audits`, `mvpprojects`, `emailcampaigns`, `analyticsevents`, `organizations`, `users`, `memberships`, `invitations`, `businesses`). Exits 1 when
 * any check fails. The document lives in the docs repository, so CI does not run this; run it with schema changes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  modelFieldPaths,
  modelIndexes,
  modelReferences,
  undiagrammedReferences,
  undocumentedFields,
  undocumentedIndexes,
} from '../packages/db/src/data-dictionary.js';

const DEFAULT_FILE = '../Revamp-docs/database-expertise.md';

interface Check {
  label: string;
  what: string;
  total: number;
  missing: string[];
}

function main(): void {
  const file = path.resolve(process.argv[2] ?? DEFAULT_FILE);
  if (!fs.existsSync(file))
    throw new Error(`${file} not found (pass the dictionary file as the first argument)`);
  const markdown = fs.readFileSync(file, 'utf8');
  const paths = modelFieldPaths();
  const sum = (lists: Record<string, unknown[]>) =>
    Object.values(lists).reduce((total, list) => total + list.length, 0);
  const checks: Check[] = [
    {
      label: 'Dictionary',
      what: 'model fields',
      total: sum(paths),
      missing: undocumentedFields(markdown, paths),
    },
    {
      label: 'Indexes',
      what: 'model indexes',
      total: sum(modelIndexes()),
      missing: undocumentedIndexes(markdown),
    },
    {
      label: 'ER diagram',
      what: 'models and reference fields',
      total: modelReferences().length + Object.keys(paths).length,
      missing: undiagrammedReferences(markdown),
    },
  ];
  let failed = false;
  for (const { label, what, total, missing } of checks) {
    if (missing.length === 0) {
      console.log(`[${label}] All ${total} ${what} are documented in ${file}`);
      continue;
    }
    failed = true;
    console.error(
      `[${label}] ${missing.length} of ${total} ${what} are not documented in ${file}:`,
    );
    for (const item of missing) console.error(`  - ${item}`);
  }
  if (failed) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`[Dictionary] Failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
