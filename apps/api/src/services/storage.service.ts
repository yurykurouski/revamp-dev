import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import type { StorageDeleter, StorageTarget } from '@revamp/db';
import { env } from '../config/env.js';

// REV-295: the API's one use of object storage: removing what an erased lead, owner request or business left in the
// buckets. The workers write the objects (apps/workers/src/services/storage.service.ts); the API never uploads.

export interface S3Like {
  send(command: unknown): Promise<unknown>;
}

let defaultClient: S3Client | undefined;
const s3 = (): S3Client =>
  (defaultClient ??= new S3Client({
    endpoint: env.S3_ENDPOINT,
    region: 'us-east-1',
    credentials: { accessKeyId: env.S3_ACCESS_KEY, secretAccessKey: env.S3_SECRET_KEY },
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
  }));

const MAX_BATCH = 1000;
const isMissingBucket = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  ['NoSuchBucket', 'NotFound'].includes((error as { name?: string }).name ?? '');

/**
 * A `StorageDeleter` for the assets and demos buckets. A key is deleted by name (deleting a missing key succeeds), a
 * prefix by listing it and deleting its objects in batches. A missing bucket counts as done; any other failure is
 * returned in the result so the caller can keep it and retry. Never throws.
 */
export function createStorageDeleter(
  client: S3Like = s3(),
  buckets: { assets: string; demos: string } = {
    assets: env.S3_BUCKET_ASSETS,
    demos: env.S3_BUCKET_DEMOS,
  },
): StorageDeleter {
  const deleteTarget = async (target: StorageTarget): Promise<void> => {
    const bucket = buckets[target.bucket];
    if (target.key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: target.key }));
      return;
    }
    if (!target.prefix) return;
    let token: string | undefined;
    do {
      const page = (await client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: target.prefix,
          ContinuationToken: token,
          MaxKeys: MAX_BATCH,
        }),
      )) as {
        Contents?: { Key?: string }[];
        IsTruncated?: boolean;
        NextContinuationToken?: string;
      };
      const keys = (page.Contents ?? []).flatMap((object) =>
        object.Key ? [{ Key: object.Key }] : [],
      );
      if (keys.length > 0)
        await client.send(
          new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys, Quiet: true } }),
        );
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  };

  return async (targets) => {
    const failed: StorageTarget[] = [];
    for (const target of targets) {
      try {
        await deleteTarget(target);
      } catch (error) {
        if (isMissingBucket(error)) continue;
        failed.push(target);
        console.warn(
          `[Privacy] Stored objects ${target.key ?? target.prefix ?? ''} were not deleted; the next erase of the subject tries again:`,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    return failed;
  };
}
