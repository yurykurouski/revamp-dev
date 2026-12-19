import { z } from 'zod';
import { PRIVACY_COLLECTIONS, PRIVACY_RETAINED_COLLECTIONS } from '@revamp/shared-types';
import { ObjectIdWireSchema, dateTime, integer } from './common.js';

const CollectionSchema = z.enum([...PRIVACY_COLLECTIONS, ...PRIVACY_RETAINED_COLLECTIONS]);

export const PrivacySubjectWireSchema = z
  .object({
    kind: z.enum(['email', 'domain']),
    value: z.string().describe('Normalised: an email in lower case, a domain without `www.`'),
  })
  .describe('What the request is about');

export const PrivacyMatchWireSchema = z
  .object({
    collection: CollectionSchema,
    count: integer().min(0),
    ids: z.array(z.string()).max(50).describe('At most 50 ids; empty for `suppressedaddresses`'),
  })
  .describe('The records of one collection that hold the subject');

export const PrivacyLookupWireSchema = z
  .object({
    requestId: ObjectIdWireSchema.describe('The `privacyrequests` record of this lookup'),
    subject: PrivacySubjectWireSchema,
    matches: z.array(PrivacyMatchWireSchema),
    retained: z
      .array(PrivacyMatchWireSchema)
      .describe('Records an erasure keeps: accounting and proof of a right'),
  })
  .describe('`IPrivacyLookup` in `@revamp/shared-types` (REV-295)');

export const PrivacyExportWireSchema = z
  .object({
    requestId: ObjectIdWireSchema,
    subject: PrivacySubjectWireSchema,
    generatedAt: dateTime(),
    collections: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))),
    retained: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))),
    notes: z.array(z.string()),
  })
  .describe(
    '`IPrivacyExport`: the personal fields of every match, without credentials or secrets (REV-295)',
  );

export const PrivacyEraseCountWireSchema = z.object({
  collection: CollectionSchema,
  matched: integer().min(0),
  deleted: integer().min(0),
  anonymised: integer().min(0),
  retained: integer().min(0),
});

export const PrivacyStorageTargetWireSchema = z.object({
  bucket: z.enum(['assets', 'demos']),
  key: z.string().optional(),
  prefix: z.string().optional(),
});

export const PrivacyEraseResultWireSchema = z
  .object({
    requestId: ObjectIdWireSchema,
    subject: PrivacySubjectWireSchema,
    counts: z.array(PrivacyEraseCountWireSchema),
    storageFailed: z
      .array(PrivacyStorageTargetWireSchema)
      .describe(
        'Stored objects that were not deleted; the next erase of the subject tries them again',
      ),
    completedAt: dateTime(),
  })
  .describe('`IPrivacyEraseResult` in `@revamp/shared-types` (REV-295)');
