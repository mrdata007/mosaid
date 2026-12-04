// `tsx src/cli/drive-restore.ts --from <backup dir> --files-dir <FILES_DIR>` (run from api/)
//     Full Drive restore (deploy A11, Verdict D1 point 6): every file of a backup copy made by
//     `drive-backup export` goes back into an EMPTY or partial FILES_DIR, in the form the server
//     stores it:
//       aesgcm-v1 (Drive files)        the ciphertext copied as is (the server decrypts on read)
//       backup-v1 (photos, PDFs)       decrypted to the plain bytes (stored without app encryption)
//     Each file is first decrypted and checked against the sha256 of the manifest (restoreFile), so
//     a wrong master key or a damaged copy stops the restore with a non-zero exit code.
//     An existing file is counted as present only if it matches the selected backup.
//     Needs FILES_MASTER_KEY (+ FILES_MASTER_KEY_ID) only, no database.
// Prints counts and ids only, never a key or file content.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readVerifiedBackupFile, type Manifest } from '../files/backup.js';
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

async function restoreManifest(
  backupDir: string, manifestPath: string, master: MasterKey, filesDir?: string,
): Promise<RestoreAllResult> {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Manifest;
  if (manifest.version !== 1 || !Array.isArray(manifest.files)) throw new Error('bad_manifest');
  const staged: { temporary: string; destination: string }[] = [];
  const seen = new Set<string>();
  let present = 0;
  try {
    for (const file of manifest.files) {
      if (!UUID.test(file.id) || !UUID.test(file.companyId) || seen.has(file.id)
        || (file.format !== 'aesgcm-v1' && file.format !== 'backup-v1')) throw new Error('bad_manifest');
      seen.add(file.id);
      const { plain, ciphertext } = await readVerifiedBackupFile(backupDir, manifest, file, master);
      if (!filesDir) continue;
      const data = file.format === 'aesgcm-v1' ? ciphertext : plain;
      const company = join(filesDir, file.companyId);
      const destination = join(company, file.id);
      const current = await readFile(destination).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      });
      if (current?.equals(data)) {
        present++;
        continue;
      }
      await mkdir(company, { recursive: true, mode: 0o700 });
      const temporary = join(company, `.${file.id}.restore-${randomUUID()}`);
      staged.push({ temporary, destination });
      await writeFile(temporary, data, { flag: 'wx', mode: 0o600 });
    }
    for (const { temporary, destination } of staged) await rename(temporary, destination);
  } finally {
    for (const { temporary } of staged) await rm(temporary, { force: true });
  }
  const lines = [...manifest.files].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((f) => `${f.id} ${f.sha256}\n`);
  const checksum = createHash('sha256').update(lines.join('')).digest('hex');
  return { files: manifest.files.length, restored: staged.length, present, missingAtBackup: manifest.missing?.length ?? 0, checksum };
}

export function restoreAll(
  backupDir: string, filesDir: string, master: MasterKey, manifestPath = join(backupDir, 'manifest.json'),
): Promise<RestoreAllResult> {
  return restoreManifest(resolve(backupDir), manifestPath, master, resolve(filesDir));
}

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fromDir = arg('--from');
  const filesDir = arg('--files-dir') ?? process.env.FILES_DIR;
  const verifyOnly = process.argv.includes('--verify-only');
  if (!fromDir || (!filesDir && !verifyOnly)) {
    console.error('usage: drive-restore --from <backup dir> (--files-dir <FILES_DIR> | --verify-only)');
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
    const r = verifyOnly
      ? await restoreManifest(resolve(fromDir), join(fromDir, 'manifest.json'), master)
      : await restoreAll(fromDir, filesDir!, master);
    console.log(
      `drive restore: ${r.files} files (${r.restored} restored, ${r.present} already present), ${r.missingAtBackup} missing at backup time, checksum ${r.checksum}`,
    );
  } catch (e) {
    console.error(`drive restore failed: ${(e as Error).message}`);
    process.exit(1);
  }
}
