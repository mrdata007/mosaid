// A private staging directory and an atomic rename publish complete bytes before the DB commit.
// The local manifest contains only an operation and a fresh company UUID. The next operator command
// reconciles interrupted work against the committed DB under the same session advisory lock.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Db } from '../../../db/src/db.js';
import { decryptStream, encryptStream, newDataKey, unwrapKey, wrapKey, type MasterKey } from '../files/crypto.js';
import { SILHOUETTE_PNG } from '../files/silhouette.js';

export const uuidPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const journalName = '.test-company-operations';
const ownerMark = '.mosaid-test-copy';

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

async function syncDirectory(path: string) {
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } catch (err) {
    // Windows NTFS FlushFileBuffers returns EPERM on read-only directory handles; keep strict fsync on POSIX.
    const code = (err as NodeJS.ErrnoException).code;
    if (process.platform === 'win32' && (code === 'EPERM' || code === 'EINVAL' || code === 'EBADF')) return;
    throw err;
  } finally {
    await handle.close();
  }
}

export async function beginFiles(root: string, id: string, action: 'clone' | 'delete'): Promise<string> {
  if (!uuidPattern.test(id)) throw new Error('Invalid target company ID');
  if (action === 'clone' && (await exists(join(root, id)))) throw new Error('Target file directory already exists');
  const journals = join(root, journalName);
  await mkdir(journals, { recursive: true, mode: 0o700 });
  await syncDirectory(root);
  const dir = join(journals, action + '-' + id);
  await mkdir(dir, { mode: 0o700 });
  if (action === 'clone') {
    await mkdir(join(dir, 'files'), { mode: 0o700 });
    await writeFile(join(dir, 'files', ownerMark), id, { flag: 'wx', mode: 0o600, flush: true });
  }
  await syncDirectory(dir);
  await syncDirectory(journals);
  return dir;
}

export async function reconcileFiles(db: Db, root: string): Promise<void> {
  const journals = join(root, journalName);
  if (!(await exists(journals))) return;
  for (const name of await readdir(journals)) {
    const action = name.split('-', 1)[0];
    const id = name.slice(action!.length + 1);
    if ((action !== 'clone' && action !== 'delete') || !uuidPattern.test(id))
      throw new Error('Unrecognised test-company file journal');
    const [row] = await db.query<{ present: boolean }>('SELECT EXISTS (SELECT FROM public.companies WHERE id=$1) AS present', [
      id,
    ]);
    const dest = join(root, id);
    // A clone may only remove a directory it published itself. DELETE journals were made after
    // locking the row and verifying both the suffix and the durable test-company registration.
    if (!row!.present && (await exists(dest))) {
      if (
        action === 'delete' ||
        ((await exists(join(dest, ownerMark))) && (await readFile(join(dest, ownerMark), 'utf8')) === id)
      ) {
        await rm(dest, { recursive: true });
      }
    }
    await syncDirectory(root);
    await rm(join(journals, name), { recursive: true });
    await syncDirectory(journals);
  }
}

interface FileRow {
  id: string;
  new_id: string;
  bytes: number;
  sha256: string;
  enc: string;
  key_id: string | null;
}
export async function stageCompanyFiles(
  db: Db,
  root: string,
  dir: string,
  source: string,
  target: string,
  master: MasterKey | null,
) {
  const keys = new Map<string, Buffer>();
  const destKey = newDataKey();
  try {
    const wrapped = await db.query<{ id: string; wrapped_key: string }>(
      'SELECT id, wrapped_key FROM public.company_file_keys WHERE company_id=$1',
      [source],
    );
    const sourceKey = (id: string | null): Buffer => {
      if (!master || !id) throw new Error('Source file encryption key unavailable');
      let key = keys.get(id);
      if (!key) {
        const sourceRow = wrapped.find((k) => k.id === id);
        if (!sourceRow) throw new Error('Source file encryption key missing');
        key = unwrapKey(master, source, id, sourceRow.wrapped_key);
        keys.set(id, key);
      }
      return key;
    };
    const files = await db.query<FileRow>(
      `SELECT id, pg_temp.copy_id(id) AS new_id, bytes, sha256, enc, key_id
      FROM public.files f WHERE company_id=$1 AND NOT EXISTS (SELECT FROM copy_faces WHERE id=f.id) ORDER BY id`,
      [source],
    );
    const accounts = await db.query<{ id: string; new_id: string; rib_key_id: string; sealed: string }>(
      `
      SELECT id, pg_temp.copy_id(id) AS new_id, rib_key_id, encode(rib_enc, 'hex') AS sealed
      FROM public.bank_accounts WHERE company_id=$1`,
      [source],
    );
    const encrypted = files.some((f) => f.enc !== 'none') || accounts.length > 0;
    if (encrypted && !master) throw new Error('FILES_MASTER_KEY is required for encrypted files or bank accounts');
    if (files.length && !(await lstat(join(root, source))).isDirectory()) throw new Error('Invalid source file directory');
    if (encrypted) {
      const id = randomUUID();
      await db.query('INSERT INTO copy_key VALUES ($1,$2)', [id, wrapKey(master!, target, id, destKey)]);
    }
    for (const file of files) {
      const path = join(root, source, file.id);
      const st = await lstat(path);
      if (!st.isFile()) throw new Error('Source file is not a regular file: ' + file.id);
      const raw = createReadStream(path);
      const plain: AsyncIterable<Buffer> = file.enc === 'aesgcm-v1' ? decryptStream(raw, sourceKey(file.key_id), file.id) : raw;
      const hash = createHash('sha256');
      let bytes = 0;
      async function* checked() {
        for await (const chunk of plain) {
          bytes += chunk.length;
          hash.update(chunk);
          yield chunk;
        }
        if (bytes !== Number(file.bytes) || hash.digest('hex') !== file.sha256)
          throw new Error('Source file checksum mismatch: ' + file.id);
      }
      const output = file.enc === 'aesgcm-v1' ? encryptStream(checked(), destKey, file.new_id) : checked();
      await pipeline(
        Readable.from(output),
        createWriteStream(join(dir, 'files', file.new_id), { flags: 'wx', mode: 0o600, flush: true }),
      );
    }
    for (const account of accounts) {
      const raw = [Buffer.from(account.sealed, 'hex')];
      const plain = decryptStream(
        Readable.from(raw),
        sourceKey(account.rib_key_id),
        'mosaid-bank-rib-v1:' + source + ':' + account.id,
      );
      const sealed: Buffer[] = [];
      for await (const chunk of encryptStream(plain, destKey, 'mosaid-bank-rib-v1:' + target + ':' + account.new_id))
        sealed.push(chunk);
      await db.query("INSERT INTO copy_ribs VALUES ($1,decode($2,'hex'))", [account.id, Buffer.concat(sealed).toString('hex')]);
    }
    const face = (await db.query<{ id: string }>('SELECT id FROM copy_silhouette'))[0];
    if (face) await writeFile(join(dir, 'files', face.id), SILHOUETTE_PNG, { flag: 'wx', mode: 0o600, flush: true });
    return files.length;
  } finally {
    destKey.fill(0);
    for (const key of keys.values()) key.fill(0);
  }
}

export async function publishFiles(root: string, dir: string, id: string) {
  if (await exists(join(root, id))) throw new Error('Target file directory already exists');
  await syncDirectory(join(dir, 'files'));
  await rename(join(dir, 'files'), join(root, id));
  await syncDirectory(root);
  await syncDirectory(dir);
}
