import { describe, expect, it, vi } from 'vitest';
import { createStorageDeleter, type S3Like } from '../storage.service.js';

// REV-295: the API only deletes stored objects. The client is a fake that records the commands it was sent.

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

describe('createStorageDeleter (REV-295)', () => {
  it('deletes an exact key in the bucket the target names', async () => {
    const { client, sent } = fakeClient();
    const failed = await createStorageDeleter(
      client,
      BUCKETS,
    )([
      { bucket: 'assets', key: 'banners/s.webp' },
      { bucket: 'demos', key: 'owner-previews/a/b/index.html' },
    ]);
    expect(failed).toEqual([]);
    expect(sent).toEqual([
      { name: 'DeleteObjectCommand', input: { Bucket: 'assets-bucket', Key: 'banners/s.webp' } },
      {
        name: 'DeleteObjectCommand',
        input: { Bucket: 'demos-bucket', Key: 'owner-previews/a/b/index.html' },
      },
    ]);
  });

  it('lists a prefix across pages and deletes each page in one batch', async () => {
    const pages = [
      {
        Contents: [{ Key: 'v/s/index.html' }, { Key: 'v/s/versions/1.html' }],
        IsTruncated: true,
        NextContinuationToken: 't2',
      },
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
    expect(sent[0]!.input).toMatchObject({ Bucket: 'demos-bucket', Prefix: 'v/s/' });
    expect(sent[1]!.input['Delete']).toEqual({
      Objects: [{ Key: 'v/s/index.html' }, { Key: 'v/s/versions/1.html' }],
      Quiet: true,
    });
    expect(sent[2]!.input['ContinuationToken']).toBe('t2');
    expect(sent[3]!.input['Delete']).toEqual({
      Objects: [{ Key: 'v/s/versions/2.html' }],
      Quiet: true,
    });
  });

  it('sends no delete for a prefix with nothing under it', async () => {
    const { client, sent } = fakeClient(() => ({ IsTruncated: false }));
    await createStorageDeleter(client, BUCKETS)([{ bucket: 'assets', prefix: 'screenshots/x/' }]);
    expect(sent.map((s) => s.name)).toEqual(['ListObjectsV2Command']);
  });

  it('returns the targets that failed, keeps going, never throws and logs without a secret', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { client } = fakeClient((entry) => {
      if (entry.input['Key'] === 'bad') throw new Error('connection refused');
      return {};
    });
    const failed = await createStorageDeleter(
      client,
      BUCKETS,
    )([
      { bucket: 'assets', key: 'bad' },
      { bucket: 'assets', key: 'good' },
    ]);
    expect(failed).toEqual([{ bucket: 'assets', key: 'bad' }]);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('counts a missing bucket as done', async () => {
    const { client } = fakeClient(() => {
      throw Object.assign(new Error('gone'), { name: 'NoSuchBucket' });
    });
    expect(
      await createStorageDeleter(client, BUCKETS)([{ bucket: 'demos', prefix: 'v/s/' }]),
    ).toEqual([]);
  });

  it('ignores a target with neither key nor prefix', async () => {
    const { client, sent } = fakeClient();
    expect(await createStorageDeleter(client, BUCKETS)([{ bucket: 'demos' }])).toEqual([]);
    expect(sent).toEqual([]);
  });
});
