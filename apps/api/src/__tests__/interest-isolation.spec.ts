import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findInterestUses } from './interest-isolation.js';

// REV-236: an interest changes nothing in listings, reservations or purchases. The Interest model is imported only by
// the files that own it; lot, lead, outreach and worker code never read it.
const REPO = resolve(__dirname, '../../../..');
const ROOTS = ['apps/api/src', 'apps/workers/src', 'packages/db/src'];
const ALLOWED = new Set([
  'packages/db/src/models/Interest.model.ts',
  'packages/db/src/index.ts',
  'packages/db/src/data-dictionary.ts',
  'apps/api/src/models/Interest.model.ts',
  'apps/api/src/models/index.ts',
  'apps/api/src/data/tenant-scope.ts',
  'apps/api/src/data/interest-demand.ts',
  'apps/api/src/services/interest.service.ts',
  'apps/api/src/routes/interest.routes.ts',
]);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== 'node_modules' && name !== 'dist') walk(path, out);
    } else if (/\.ts$/.test(name)) out.push(path);
  }
  return out;
}

describe('findInterestUses', () => {
  const planted: Array<[string, string]> = [
    ['a single-line import', "import { Interest } from '@revamp/db';"],
    ['a multi-line import', "import {\n  Lead,\n  Interest,\n} from '@revamp/db';"],
    ['a barrel import', "import { Interest } from '../models/index.js';"],
    ['a type import of the model', "import type { Interest } from '../models/index.js';"],
    ['a re-export', "export { Interest } from '@revamp/db';"],
    ['an aliased import', "import { Interest as I } from '@revamp/db';"],
    [
      'a namespace import',
      "import * as db from '@revamp/db';\nconst n = await db.Interest.find({});",
    ],
    ['a default import', "import db from '../db.js';\ndb.Interest.find();"],
    ['require destructuring', "const { Lead, Interest } = require('@revamp/db');"],
    ['the model file by path', "import * as m from '../models/Interest.model.js';"],
  ];
  it.each(planted)('flags %s', (_name, source) => {
    expect(findInterestUses(source.replace(/\\n/g, '\n')).length).toBeGreaterThan(0);
  });

  const clean: Array<[string, string]> = [
    ['the API view type', "import type { IInterest } from '@revamp/shared-types';"],
    ['the demand schema', "import { InterestDemandQuerySchema } from '@revamp/validation';"],
    ['the document type', "import type { IInterestDocument } from '../models/index.js';"],
    ['a namespace import without the model', "import * as db from '@revamp/db';\ndb.Lead.find();"],
    ['a comment', "// import { Interest } from '@revamp/db';\n/* db.Interest */"],
  ];
  it.each(clean)('does not flag %s', (_name, source) => {
    expect(findInterestUses(source.replace(/\\n/g, '\n'))).toEqual([]);
  });
});

describe('interests influence nothing else (REV-236)', () => {
  const files = ROOTS.flatMap((root) => walk(join(REPO, root))).map((path) =>
    relative(REPO, path).split('\\').join('/'),
  );

  it('finds the files it is meant to scan', () => {
    expect(files.length).toBeGreaterThan(100);
    expect(files).toContain('apps/api/src/services/lot.service.ts');
  });

  it('imports the Interest model only in the files that own it (tests aside)', () => {
    const offenders = files
      .filter(
        (file) =>
          !ALLOWED.has(file) && !/(^|\/)__tests__\//.test(file) && !/\.spec\.ts$/.test(file),
      )
      .filter((file) => findInterestUses(readFileSync(join(REPO, file), 'utf8')).length > 0);
    expect(offenders).toEqual([]);
  });

  it('the lot, listing, lead and outreach code never mention interests', () => {
    const watched = files.filter(
      (file) =>
        /(lot|lead|outreach|listing|reserv|purchase)/i.test(file) &&
        !/(^|\/)__tests__\//.test(file) &&
        !/\.spec\.ts$/.test(file),
    );
    expect(watched.length).toBeGreaterThan(5);
    const offenders = watched.filter(
      (file) =>
        /\binterest(s)?\b/i.test(readFileSync(join(REPO, file), 'utf8')) && !ALLOWED.has(file),
    );
    expect(offenders).toEqual([]);
  });
});
