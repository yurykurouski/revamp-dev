import mongoose, { Schema, Document, Model, Types } from 'mongoose';
import { PRIVACY_REQUEST_TTL_SECONDS } from '../retention-periods.js';
import {
  PRIVACY_COLLECTIONS,
  PRIVACY_REQUEST_KINDS,
  PRIVACY_RETAINED_COLLECTIONS,
  PRIVACY_SUBJECT_KINDS,
  type PrivacyCollection,
  type PrivacyRequestKind,
  type PrivacyRetainedCollection,
  type PrivacySubjectKind,
} from '@revamp/shared-types';

/** REV-295: what one request found or changed in one collection */
export interface IPrivacyRequestCount {
  collectionName: PrivacyCollection | PrivacyRetainedCollection;
  matched: number;
  deleted: number;
  anonymised: number;
  retained: number;
}

/** The ids an erasure removed or anonymised in one collection; the restore re-apply (REV-299) deletes them again */
export interface IPrivacyRequestErasedIds {
  collectionName: PrivacyCollection | PrivacyRetainedCollection;
  mode: 'deleted' | 'anonymised';
  ids: Types.ObjectId[];
}

export interface IPrivacyRequestStorageTarget {
  bucket: 'assets' | 'demos';
  key?: string;
  prefix?: string;
}

/**
 * REV-295: the audit trail of the data-subject tool. One record per lookup, export or erase. `subjectHash` is an HMAC
 * (a key derived from `JWT_SECRET`) of the normalised email or domain, never the value itself, so the record holds no
 * personal data; the ids and counts say what was touched.
 */
export interface IPrivacyRequestDocument extends Document {
  kind: PrivacyRequestKind;
  subjectKind: PrivacySubjectKind;
  /** HMAC-SHA-256 hex (64) of `<subjectKind>:<normalised value>` */
  subjectHash: string;
  actorUserId: Types.ObjectId;
  counts: IPrivacyRequestCount[];
  /** Only an erasure: what it deleted or anonymised, by collection */
  erasedIds: IPrivacyRequestErasedIds[];
  /** Only an erasure: objects the storage delete did not remove; a later erase of the subject retries them */
  storageFailed: IPrivacyRequestStorageTarget[];
  completedAt?: Date;
  error?: string;
  createdAt: Date;
  updatedAt: Date;
}

const COLLECTIONS = [...PRIVACY_COLLECTIONS, ...PRIVACY_RETAINED_COLLECTIONS];

const CountSchema = new Schema<IPrivacyRequestCount>(
  {
    collectionName: { type: String, enum: COLLECTIONS, required: true },
    matched: { type: Number, required: true, min: 0 },
    deleted: { type: Number, required: true, min: 0 },
    anonymised: { type: Number, required: true, min: 0 },
    retained: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const ErasedIdsSchema = new Schema<IPrivacyRequestErasedIds>(
  {
    collectionName: { type: String, enum: COLLECTIONS, required: true },
    mode: { type: String, enum: ['deleted', 'anonymised'], required: true },
    ids: { type: [Schema.Types.ObjectId], default: [] },
  },
  { _id: false },
);

const StorageTargetSchema = new Schema<IPrivacyRequestStorageTarget>(
  {
    bucket: { type: String, enum: ['assets', 'demos'], required: true },
    key: { type: String, maxlength: 1024 },
    prefix: { type: String, maxlength: 1024 },
  },
  { _id: false },
);

const PrivacyRequestSchema = new Schema<IPrivacyRequestDocument>(
  {
    kind: { type: String, enum: [...PRIVACY_REQUEST_KINDS], required: true },
    subjectKind: { type: String, enum: [...PRIVACY_SUBJECT_KINDS], required: true },
    subjectHash: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
    actorUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    counts: { type: [CountSchema], default: [] },
    erasedIds: { type: [ErasedIdsSchema], default: [] },
    storageFailed: { type: [StorageTargetSchema], default: [] },
    completedAt: { type: Date },
    error: { type: String, maxlength: 500 },
  },
  { timestamps: true },
);

// REV-294: a record is deleted 3 years after it was written (Privacy Notice section 5)
PrivacyRequestSchema.index({ createdAt: 1 }, { expireAfterSeconds: PRIVACY_REQUEST_TTL_SECONDS });

export const PrivacyRequest: Model<IPrivacyRequestDocument> =
  (mongoose.models.PrivacyRequest as Model<IPrivacyRequestDocument>) ||
  mongoose.model<IPrivacyRequestDocument>('PrivacyRequest', PrivacyRequestSchema);
