import { describe, expect, it } from 'vitest';
import { createStorageDeleter, type S3Like } from '../privacy-storage.js';

// REV-294: the workers' copy of the API's deleter (REV-295); the client is a fake that records the commands it was sent
const BUCKETS = { assets: 'assets-bucket', demos: 'demos-bucket' };
type Sent = { name: string; input: Record<string, unknown> };

function fakeClient(handler: (sent: Sent) => unknown = () => ({})): {
  client: S3Like;
  sent: Sent[];
} {
  const sent: Sent[] = [];
  return {
    sent,
    client: {
      send: async (command: unknown) => {
        const c = command as { constructor: { name: string }; input: Record<string, unknown> };
        const entry = { name: c.constructor.name, input: c.input };
        sent.push(entry);
        return handler(entry);
      },
    },
  };
}

describe('createStorageDeleter (workers, REV-294)', () => {
  it('deletes an exact key in the bucket the target names', async () => {
    const { client, sent } = fakeClient();
    const failed = await createStorageDeleter(
      client,
      BUCKETS,
    )([{ bucket: 'demos', key: 'owner-previews/a/b/index.html' }]);
    expect(failed).toEqual([]);
    expect(sent).toEqual([
      {
        name: 'DeleteObjectCommand',
        input: { Bucket: 'demos-bucket', Key: 'owner-previews/a/b/index.html' },
      },
    ]);
  });

  it('lists a prefix across pages and deletes each page in one batch', async () => {
    const pages = [
      { Contents: [{ Key: 'v/s/index.html' }], IsTruncated: true, NextContinuationToken: 't2' },
      { Contents: [{ Key: 'v/s/versions/2.html' }], IsTruncated: false },
    ];
    const { client, sent } = fakeClient((entry) =>
      entry.name === 'ListObjectsV2Command' ? pages[entry.input['ContinuationToken'] ? 1 : 0] : {},
    );
    const failed = await createStorageDeleter(
      client,
      BUCKETS,
    )([{ bucket: 'demos', prefix: 'v/s/' }]);
    expect(failed).toEqual([]);
    expect(sent.map((s) => s.name)).toEqual([
      'ListObjectsV2Command',
      'DeleteObjectsCommand',
      'ListObjectsV2Command',
      'DeleteObjectsCommand',
    ]);
  });

  it('returns a failed target instead of throwing and treats a missing bucket as done', async () => {
    const { client } = fakeClient((entry) => {
      if (entry.input['Key'] === 'bad') throw new Error('denied');
      if (entry.input['Key'] === 'gone')
        throw Object.assign(new Error('x'), { name: 'NoSuchBucket' });
      return {};
    });
    const bad = { bucket: 'assets', key: 'bad' } as const;
    const failed = await createStorageDeleter(
      client,
      BUCKETS,
    )([bad, { bucket: 'assets', key: 'gone' }, { bucket: 'assets', key: 'fine' }]);
    expect(failed).toEqual([bad]);
  });
});
