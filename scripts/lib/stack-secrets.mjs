// REV-304: the secrets of the container stack. The one-shot `secrets-init` service (scripts/stack-secrets-init.mjs) writes
// them into the named volume `stack_secrets`, one directory per consumer, readable only by that consumer's user. Plain
// Node with no dependencies: the script is mounted into the container, and the host scripts import from here too.
import fs from 'node:fs';
import path from 'node:path';
import { randomToken } from './random-token.mjs';

/** The values a seed directory can provide (one file each); a missing or empty one is generated */
export const SEED_NAMES = [
  'jwt_secret',
  'mongo_root_password',
  'mongo_app_password',
  'mongo_read_password',
  'mongo_admin_password',
  's3_access_key',
  's3_secret_key',
  'grafana_admin_password',
];

/** Random bytes of a generated value, by name; every other value takes DEFAULT_BYTES */
export const SECRET_BYTES = { jwt_secret: 48, s3_access_key: 9, grafana_admin_password: 24 };
const DEFAULT_BYTES = 18;

/** The uid (and gid) of the service that reads each directory of the volume */
export const CONSUMERS = { app: 1000, mongo: 0, minio: 65532, grafana: 472 };

/** Written last, so a volume without it is one an interrupted run left behind */
const COMPLETE_MARKER = '.complete';

/** URI of the `revamp_app` user for the apps inside the container stack: the `mongo` container, replica set rs0 */
export function stackMongoUri(appPassword) {
  return `mongodb://revamp_app:${encodeURIComponent(appPassword)}@mongo:27017/revamp?authSource=admin&replicaSet=rs0&directConnection=true`;
}

/**
 * The files of the volume (paths relative to it) from the seed values, generating what the seed does not hold.
 * `generated` names the seed values that were generated.
 */
export function planStackSecrets(seed, random = randomToken) {
  const values = {};
  const generated = [];
  for (const name of SEED_NAMES) {
    if (seed[name]) {
      values[name] = seed[name];
    } else {
      values[name] = random(SECRET_BYTES[name] ?? DEFAULT_BYTES);
      generated.push(name);
    }
  }
  const layout = {
    'app/jwt_secret': values.jwt_secret,
    'app/mongodb_uri': stackMongoUri(values.mongo_app_password),
    'app/s3_access_key': values.s3_access_key,
    'app/s3_secret_key': values.s3_secret_key,
    'mongo/root_password': values.mongo_root_password,
    'mongo/app_password': values.mongo_app_password,
    'mongo/read_password': values.mongo_read_password,
    'mongo/admin_password': values.mongo_admin_password,
    'minio/root_user': values.s3_access_key,
    'minio/root_password': values.s3_secret_key,
    'grafana/admin_password': values.grafana_admin_password,
  };
  const files = Object.entries(layout).map(([file, content]) => ({
    path: file,
    content,
    uid: CONSUMERS[file.split('/')[0]],
  }));
  return { files, generated };
}

/** The values of a seed directory: one trailing newline is stripped, empty files count as missing */
export function readSeed(dir) {
  const seed = {};
  for (const name of SEED_NAMES) {
    let text;
    try {
      text = fs.readFileSync(path.join(dir, name), 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw new Error(`Cannot read the seed file ${name}: ${error.code}`, { cause: error });
    }
    const value = text.replace(/\r?\n$/, '');
    if (value) seed[name] = value;
  }
  return seed;
}

/** Removes a tree whose directories are `0500`: the owner needs the write bit back to delete their entries */
// The chmod of a directory another uid owns is what CAP_FOWNER is for (docker-compose.yml, secrets-init)
function removeTree(target) {
  const stat = fs.lstatSync(target);
  if (stat.isDirectory()) {
    fs.chmodSync(target, 0o700);
    for (const entry of fs.readdirSync(target)) removeTree(path.join(target, entry));
    fs.rmdirSync(target);
  } else {
    fs.unlinkSync(target);
  }
}

/**
 * Writes the secrets into `volume` unless it is already complete. A complete volume is never changed: the data services
 * were set up with its values. Returns `{ status: 'kept' | 'written', generated }`.
 */
export function fillStackSecrets({ volume, seedDir, random = randomToken, chown = fs.chownSync }) {
  // A complete volume is never extended: a new secret name would be missing from it, so adding one needs a
  // fill-missing step here or a documented `docker volume rm revamp-stack_stack_secrets`
  if (fs.existsSync(path.join(volume, COMPLETE_MARKER))) return { status: 'kept', generated: [] };
  for (const entry of fs.readdirSync(volume)) removeTree(path.join(volume, entry));

  const { files, generated } = planStackSecrets(readSeed(seedDir), random);
  // Every consumer must be able to pass the volume root to reach its own directory
  fs.chmodSync(volume, 0o755);
  const directories = new Map();
  for (const file of files) {
    const directory = path.join(volume, path.dirname(file.path));
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    directories.set(directory, file.uid);
    const target = path.join(volume, file.path);
    fs.writeFileSync(target, file.content, { mode: 0o400 });
    fs.chmodSync(target, 0o400);
    chown(target, file.uid, file.uid);
  }
  for (const [directory, uid] of directories) {
    fs.chmodSync(directory, 0o500);
    chown(directory, uid, uid);
  }
  fs.writeFileSync(path.join(volume, COMPLETE_MARKER), '', { mode: 0o400 });
  return { status: 'written', generated };
}
