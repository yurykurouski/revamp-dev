import mongoose, { Schema, Model } from 'mongoose';

/**
 * REV-276: the record of a registry migration that ran (`migrations.ts`). The id of the migration is the document id, so
 * a second insert of the same id fails with a duplicate key: that is how two concurrent runs agree on who ran it.
 */
export interface ISchemaMigrationDocument {
  _id: string;
  appliedAt: Date;
  release: string;
}

const SchemaMigrationSchema = new Schema<ISchemaMigrationDocument>(
  {
    _id: { type: String, required: true },
    appliedAt: { type: Date, required: true },
    release: { type: String, required: true, maxlength: 100 },
  },
  { versionKey: false, timestamps: false },
);

export const SchemaMigration: Model<ISchemaMigrationDocument> =
  mongoose.models['SchemaMigration'] ||
  mongoose.model<ISchemaMigrationDocument>('SchemaMigration', SchemaMigrationSchema);
