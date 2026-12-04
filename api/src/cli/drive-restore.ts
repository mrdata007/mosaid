// `tsx src/cli/drive-restore.ts --from <backup dir> --files-dir <FILES_DIR>` (run from api/)
//     Full Drive restore (deploy A11, Verdict D1 point 6): every file of a backup copy made by
//     `drive-backup export` goes back into an EMPTY or partial FILES_DIR, in the form the server
//     stores it:
//       aesgcm-v1 (Drive files)        the ciphertext copied as is (the server decrypts on read)
//       backup-v1 (photos, PDFs)       decrypted to the plain bytes (stored without app encryption)
//     Each file is first decrypted and checked against the sha256 of the manifest (restoreFile), so
//     a wrong master key or a damaged copy stops the restore with a non-zero exit code.
//     A file already present in FILES_DIR is never overwritten (counted as "present").
//     Needs FILES_MASTER_KEY (+ FILES_MASTER_KEY_ID) only, no database.
// Prints counts and ids only, never a key or file content.
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { backupBlobPath, restoreFile, type Manifest } from '../files/backup.js';
import { parseMasterKey, type MasterKey } from '../files/crypto.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface RestoreAllResult {
  /** Files in the manifest. */
  files: number;
  /** Written into FILES_DIR now. */
  restored: number;
  /** Already in FILES_DIR (left untouched). */
  present: number;
  /** Rows the backup itself reported missing on the source disk (manifest.missing). */
  missingAtBackup: number;
  /** sha256 over "<id> <sha256>\n" of every manifest file, sorted by id: one line to compare. */
  checksum: string;
}

const exists = async (p: string): Promise<boolean> => {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
};

export async function restoreAll(backupDir: string, filesDir: string, master: MasterKey): Promise<RestoreAllResult> {
  const from = resolve(backupDir);
  const to = resolve(filesDir);
  const manifest = JSON.parse(await readFile(join(from, 'manifest.json'), 'utf8')) as Manifest;
  if (manifest.version !== 1 || !Array.isArray(manifest.files)) throw new Error('bad_manifest');
  let restored = 0;
  let present = 0;
  for (const f of manifest.files) {
    if (!UUID.test(f.id) || !UUID.test(f.companyId)) throw new Error('bad_manifest');
    const blob = backupBlobPath(from, f);
    const dest = join(to, f.companyId, f.id);
    if (await exists(dest)) {
      present++;
      continue;
    }
    // Decrypt + sha256 check first (throws key_unwrap_failed / decrypt_failed / restore_mismatch).
    const plain = await restoreFile(from, f.id, master);
    await mkdir(join(to, f.companyId), { recursive: true, mode: 0o700 });
    if (f.format === 'aesgcm-v1') await copyFile(blob, dest);
    else await writeFile(dest, plain, { flag: 'wx', mode: 0o600 });
    restored++;
  }
  const lines = [...manifest.files].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((f) => `${f.id} ${f.sha256}\n`);
  const checksum = createHash('sha256').update(lines.join('')).digest('hex');
  return { files: manifest.files.length, restored, present, missingAtBackup: manifest.missing?.length ?? 0, checksum };
}

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fromDir = arg('--from');
  const filesDir = arg('--files-dir') ?? process.env.FILES_DIR;
  if (!fromDir || !filesDir) {
    console.error('usage: drive-restore --from <backup dir> --files-dir <FILES_DIR>');
    process.exit(1);
  }
  let master: MasterKey | null = null;
  try {
    master = parseMasterKey(process.env.FILES_MASTER_KEY, process.env.FILES_MASTER_KEY_ID);
  } catch {
    master = null;
  }
  if (!master) {
    console.error('config_invalid: FILES_MASTER_KEY');
    process.exit(1);
  }
  try {
    const r = await restoreAll(fromDir, filesDir, master);
    console.log(
      `drive restore: ${r.files} files (${r.restored} restored, ${r.present} already present), ${r.missingAtBackup} missing at backup time, checksum ${r.checksum}`,
    );
  } catch (e) {
    console.error(`drive restore failed: ${(e as Error).message}`);
    process.exit(1);
  }
}
