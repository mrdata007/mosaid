// Drive backup copy (plan 2026-11-18 §3 D-1, Ali's decision 3: a nightly copy at another provider).
// This builds the copy in a local folder only; moving that folder to the backup box (rsync, rclone,
// ...) is the deploy step (A11) and is not done here. Nothing in the folder is readable without the
// master key:
//   <out>/files/<company>/<file>   drive files: the stored ciphertext as is (aesgcm-v1)
//                                  other files (photos, PDFs, stored without app encryption):
//                                  encrypted on the way out with a key derived from the master key
//                                  per company (backup-v1, same chunk format, crypto.ts)
//   <out>/manifest.json            the wrapped company keys and, per file: company, kind, mime, size,
//                                  sha256 of the PLAIN bytes, format. No document name, no plain text.
// The database (document names, folders, rights, log) is backed up by its own dump (deploy notes).
// Incremental: a file is written again unless the copy already holds the bytes the database row names now
// (`copiedSha256` of the previous manifest == the row's sha256; aesgcm-v1 also by size). A file whose bytes
// changed under the same id (silhouette placeholders, 2026-11-28 restore drill) is copied again.
// backup-v1 sources are hashed on the way out: bytes that do not match their row are listed in `mismatch`.
// restoreFile: one file back from the copy with the master key, checked against its sha256 (the
// restore drill of §3 "Tests").
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Db } from '../../../db/src/db.js';
import { diskStore } from './store.js';
import { ensureSilhouette } from './silhouette.js';
import { backupKey, decryptStream, encryptStream, unwrapKey, type MasterKey } from './crypto.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface ManifestFile {
  id: string;
  companyId: string;
  kind: string;
  mime: string;
  bytes: number;
  sha256: string;
  format: 'aesgcm-v1' | 'backup-v1';
  keyId: string | null;
  /** sha256 of the plain bytes when this copy was written (backup-v1: measured; aesgcm-v1: the row's). */
  copiedSha256?: string;
}
export interface Manifest {
  version: 1;
  createdAt: string;
  masterKeyId: string;
  keys: { id: string; companyId: string; wrappedKey: string; retiredAt: string | null }[];
  files: ManifestFile[];
  /** File rows whose bytes were not on the disk (reported, never invented). */
  missing: string[];
  /**
   * File rows of registered TEST companies (app.test_companies) whose bytes were not on the disk:
   * a warning only, they do not fail the backup. Absent in manifests made before this field.
   */
  missingTest?: string[];
  /** Silhouette (face placeholder) rows still without bytes after the ensure step: regenerable, a warning only. */
  missingPlaceholder?: string[];
  /** Real-company rows whose bytes on disk do not match their sha256 (backup-v1 only): the backup must fail. */
  mismatch?: string[];
}
export interface ExportResult {
  files: number;
  written: number;
  unchanged: number;
  /** Missing on disk, real companies: the backup must fail (drive-backup exits 2). */
  missing: number;
  /** Missing on disk, registered test companies: a warning. */
  missingTest: number;
  /** Silhouette rows still missing after the ensure step: a warning. */
  missingPlaceholder: number;
  /** Real-company files whose disk bytes do not match the row: the backup must fail (drive-backup exits 2). */
  mismatch: number;
}

const sizeOf = async (p: string): Promise<number | null> => {
  try {
    return (await stat(p)).size;
  } catch {
    return null;
  }
};

/** The previous manifest's copiedSha256 per file id (empty when there is none or it is unreadable). */
async function previousCopies(out: string): Promise<Map<string, string>> {
  try {
    const prev = JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8')) as Manifest;
    return new Map((prev.files ?? []).filter((f) => typeof f.copiedSha256 === 'string').map((f) => [f.id, f.copiedSha256!]));
  } catch {
    return new Map();
  }
}

/** Pass the bytes through while hashing them. */
async function* hashing(src: AsyncIterable<Uint8Array>, h: ReturnType<typeof createHash>): AsyncIterable<Uint8Array> {
  for await (const c of src) {
    h.update(c);
    yield c;
  }
}

async function writeAtomic(dest: string, chunks: AsyncIterable<Uint8Array>): Promise<void> {
  const tmp = `${dest}.partial`;
  try {
    await pipeline(Readable.from(chunks), createWriteStream(tmp));
    await rename(tmp, dest);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** `db` = the admin login (reads every company's file rows and wrapped keys). */
export async function exportBackup(db: Db, filesDir: string, outDir: string, master: MasterKey): Promise<ExportResult> {
  const src = resolve(filesDir);
  const out = resolve(outDir);
  const keys = await db.query<{ id: string; company_id: string; wrapped_key: string; retired_at: string | null }>(
    'SELECT id::text AS id, company_id::text AS company_id, wrapped_key, retired_at::text AS retired_at FROM public.company_file_keys ORDER BY created_at, id',
  );
  // The silhouette rows are made by the database alone (0198) and their bytes only when first served:
  // write the missing ones now (idempotent, same bytes as ensureSilhouette), then export.
  const placeholders = await db.query<{ company_id: string; file_id: string }>(
    'SELECT company_id::text AS company_id, file_id::text AS file_id FROM public.face_placeholders',
  );
  const placeholderIds = new Set(placeholders.map((p) => p.file_id));
  const store = diskStore(src);
  for (const p of placeholders) {
    if (!UUID.test(p.company_id) || !UUID.test(p.file_id)) throw new Error('bad_file_row');
    try {
      await ensureSilhouette(store, p.company_id, p.file_id);
    } catch {
      // reported below as missingPlaceholder
    }
  }
  const testCompanies = new Set(
    (await db.query<{ company_id: string }>('SELECT company_id::text AS company_id FROM app.test_companies')).map((r) => r.company_id),
  );
  const rows = await db.query<{ id: string; company_id: string; kind: string; mime: string; bytes: number; sha256: string; enc: string; key_id: string | null }>(
    `SELECT id::text AS id, company_id::text AS company_id, kind, mime, bytes, sha256, enc, key_id::text AS key_id
       FROM public.files ORDER BY created_at, id`,
  );
  // Owner-only folder (Sonnet S2; no effect on Windows, where the folder's ACL applies).
  await mkdir(out, { recursive: true, mode: 0o700 });
  await mkdir(join(out, 'files'), { recursive: true, mode: 0o700 });
  const manifest: Manifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    masterKeyId: master.id,
    keys: keys.map((k) => ({ id: k.id, companyId: k.company_id, wrappedKey: k.wrapped_key, retiredAt: k.retired_at })),
    files: [],
    missing: [],
    missingTest: [],
    missingPlaceholder: [],
    mismatch: [],
  };
  const copied = await previousCopies(out);
  let written = 0;
  let unchanged = 0;
  for (const r of rows) {
    if (!UUID.test(r.id) || !UUID.test(r.company_id)) throw new Error('bad_file_row');
    const from = join(src, r.company_id, r.id);
    const size = await sizeOf(from);
    if (size === null) {
      (placeholderIds.has(r.id) ? manifest.missingPlaceholder! : testCompanies.has(r.company_id) ? manifest.missingTest! : manifest.missing).push(r.id);
      continue;
    }
    await mkdir(join(out, 'files', r.company_id), { recursive: true, mode: 0o700 });
    const dest = join(out, 'files', r.company_id, r.id);
    const format = r.enc === 'aesgcm-v1' ? 'aesgcm-v1' : 'backup-v1';
    const have = await sizeOf(dest);
    let copiedSha256 = copied.get(r.id);
    if (format === 'aesgcm-v1') {
      if (have === size && copiedSha256 === r.sha256) unchanged++;
      else {
        await writeAtomic(dest, createReadStream(from));
        copiedSha256 = r.sha256;
        written++;
      }
    } else if (have !== null && copiedSha256 === r.sha256) {
      unchanged++;
    } else {
      const h = createHash('sha256');
      await writeAtomic(dest, encryptStream(hashing(createReadStream(from), h), backupKey(master, r.company_id), r.id));
      copiedSha256 = h.digest('hex');
      written++;
      if (copiedSha256 !== r.sha256 && !testCompanies.has(r.company_id) && !placeholderIds.has(r.id)) manifest.mismatch!.push(r.id);
    }
    manifest.files.push({
      id: r.id,
      companyId: r.company_id,
      kind: r.kind,
      mime: r.mime,
      bytes: Number(r.bytes),
      sha256: r.sha256,
      format,
      keyId: r.key_id,
      copiedSha256,
    });
  }
  await writeFile(join(out, 'manifest.json.partial'), JSON.stringify(manifest, null, 1), { mode: 0o600 });
  await rename(join(out, 'manifest.json.partial'), join(out, 'manifest.json'));
  return { files: manifest.files.length, written, unchanged, missing: manifest.missing.length, missingTest: manifest.missingTest!.length, missingPlaceholder: manifest.missingPlaceholder!.length, mismatch: manifest.mismatch!.length };
}

/** One file's plain bytes from a backup folder; Error('restore_mismatch') when its sha256 differs. */
export async function restoreFile(backupDir: string, fileId: string, master: MasterKey): Promise<Buffer> {
  if (!UUID.test(fileId)) throw new Error('invalid_input');
  const dir = resolve(backupDir);
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as Manifest;
  const f = manifest.files.find((x) => x.id === fileId);
  if (!f || !UUID.test(f.companyId)) throw new Error('not_found');
  let key: Buffer;
  if (f.format === 'aesgcm-v1') {
    const k = manifest.keys.find((x) => x.id === f.keyId && x.companyId === f.companyId);
    if (!k) throw new Error('key_missing');
    key = unwrapKey(master, f.companyId, k.id, k.wrappedKey);
  } else {
    key = backupKey(master, f.companyId);
  }
  const parts: Buffer[] = [];
  for await (const p of decryptStream(createReadStream(join(dir, 'files', f.companyId, f.id)), key, f.id)) parts.push(p);
  const plain = Buffer.concat(parts);
  if (plain.length !== f.bytes || createHash('sha256').update(plain).digest('hex') !== f.sha256) throw new Error('restore_mismatch');
  return plain;
}
