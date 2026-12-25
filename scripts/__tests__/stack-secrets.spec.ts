import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs helper without type declarations (it runs in a container without npm packages)
import * as secrets from '../lib/stack-secrets.mjs';

const { SEED_NAMES, fillStackSecrets, planStackSecrets, readSeed, stackMongoUri } = secrets;

/** REV-304: secrets-init writes the stack's secrets into a volume, from a seed directory or generated */
const random = (bytes: number): string => 'r'.repeat(bytes);

type Planned = { path: string; content: string; uid: number };
const byPath = (files: Planned[]) => Object.fromEntries(files.map((f) => [f.path, f]));

/** `0500` directories refuse deletion, so give the owner the write bit back before removing a tree */
function removeTree(dir: string): void {
  if (!fs.existsSync(dir)) return;
  fs.chmodSync(dir, 0o700);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) removeTree(path.join(dir, entry.name));
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

let volume: string;
let seedDir: string;
beforeEach(() => {
  volume = fs.mkdtempSync(path.join(os.tmpdir(), 'rev304-volume-'));
  seedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev304-seed-'));
});
afterEach(() => {
  removeTree(volume);
  removeTree(seedDir);
});

const read = (file: string) => fs.readFileSync(path.join(volume, file), 'utf8');

describe('planStackSecrets', () => {
  it('generates every value when the seed is empty', () => {
    const { files, generated } = planStackSecrets({}, random);
    expect(generated).toEqual(SEED_NAMES);
    expect(files).toHaveLength(11);
    const planned = byPath(files);
    expect(planned['app/jwt_secret']?.content).toBe('r'.repeat(48));
    expect(planned['app/s3_access_key']?.content).toBe('r'.repeat(9));
    expect(planned['grafana/admin_password']?.content).toBe('r'.repeat(24));
    expect(planned['app/mongodb_uri']?.content).toBe(stackMongoUri('r'.repeat(18)));
    expect(planned['minio/root_user']?.content).toBe(planned['app/s3_access_key']?.content);
    expect(planned['minio/root_password']?.content).toBe(planned['app/s3_secret_key']?.content);
  });

  it('takes seed values and generates only the missing ones', () => {
    const { files, generated } = planStackSecrets({ mongo_app_password: 'p' }, random);
    const planned = byPath(files);
    expect(planned['mongo/app_password']?.content).toBe('p');
    expect(planned['app/mongodb_uri']?.content).toContain('revamp_app:p@');
    expect(generated).not.toContain('mongo_app_password');
    expect(generated).toHaveLength(SEED_NAMES.length - 1);
  });
});

describe('readSeed', () => {
  it('strips one trailing newline and skips empty files', () => {
    fs.writeFileSync(path.join(seedDir, 'jwt_secret'), 'abc\n');
    fs.writeFileSync(path.join(seedDir, 'mongo_app_password'), 'def\r\n');
    fs.writeFileSync(path.join(seedDir, 'mongo_root_password'), '');
    fs.writeFileSync(path.join(seedDir, 'mongodb_uri'), 'not a seed name');
    expect(readSeed(seedDir)).toEqual({ jwt_secret: 'abc', mongo_app_password: 'def' });
  });

  it('is empty for a missing directory', () => {
    expect(readSeed(path.join(seedDir, 'absent'))).toEqual({});
  });
});

describe('fillStackSecrets', () => {
  const chowned: [string, number, number][] = [];
  const chown = (file: string, uid: number, gid: number) => {
    chowned.push([path.relative(volume, file), uid, gid]);
  };
  beforeEach(() => {
    chowned.length = 0;
  });
  const mode = (file: string) => fs.statSync(path.join(volume, file)).mode & 0o777;

  it('writes 0400 files and 0500 directories owned by each consumer', () => {
    const result = fillStackSecrets({ volume, seedDir, random, chown });
    expect(result.status).toBe('written');
    const owners = { app: 1000, mongo: 0, minio: 65532, grafana: 472 };
    for (const [dir, uid] of Object.entries(owners)) {
      expect(mode(dir), dir).toBe(0o500);
      expect(chowned).toContainEqual([dir, uid, uid]);
      for (const name of fs.readdirSync(path.join(volume, dir))) {
        expect(mode(`${dir}/${name}`), `${dir}/${name}`).toBe(0o400);
        expect(chowned).toContainEqual([`${dir}/${name}`, uid, uid]);
      }
    }
    expect(fs.existsSync(path.join(volume, '.complete'))).toBe(true);
    // The consumers must be able to reach their own directory through the volume root
    expect(mode('.')).toBe(0o755);
  });

  it('keeps a complete volume and ignores the seed', () => {
    fillStackSecrets({ volume, seedDir, random, chown });
    const before = read('app/jwt_secret');
    fs.writeFileSync(path.join(seedDir, 'jwt_secret'), 'another\n');
    expect(fillStackSecrets({ volume, seedDir, random, chown })).toEqual({
      status: 'kept',
      generated: [],
    });
    expect(read('app/jwt_secret')).toBe(before);
  });

  it('rewrites an incomplete volume', () => {
    fs.mkdirSync(path.join(volume, 'app'), { mode: 0o700 });
    fs.writeFileSync(path.join(volume, 'app', 'jwt_secret'), 'stale', { mode: 0o400 });
    fs.chmodSync(path.join(volume, 'app'), 0o500);
    fs.writeFileSync(path.join(volume, 'leftover'), 'x');
    expect(fillStackSecrets({ volume, seedDir, random, chown }).status).toBe('written');
    expect(read('app/jwt_secret')).toBe('r'.repeat(48));
    expect(fs.existsSync(path.join(volume, 'leftover'))).toBe(false);
  });
});

describe('stack-secrets-init.mjs', () => {
  it('never prints a value', () => {
    const seeded = 'seed-value-that-must-not-be-printed';
    for (const name of SEED_NAMES.slice(0, 3))
      fs.writeFileSync(path.join(seedDir, name), `${seeded}-${name}\n`);
    const run = () =>
      spawnSync(process.execPath, [path.resolve(__dirname, '../stack-secrets-init.mjs')], {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH ?? '',
          STACK_SECRETS_VOLUME: volume,
          STACK_SECRETS_SEED_DIR: seedDir,
          STACK_SECRETS_SKIP_CHOWN: '1',
        },
      });
    const first = run();
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain('secrets-init: wrote the stack secrets (generated: ');
    expect(first.stdout).not.toContain(seeded);
    for (const name of fs.readdirSync(path.join(volume, 'app'))) {
      expect(first.stdout).not.toContain(read(`app/${name}`));
    }
    const second = run();
    expect(second.status, second.stderr).toBe(0);
    expect(second.stdout.trim()).toBe('secrets-init: kept the existing secrets');
  }, 30_000);
});
