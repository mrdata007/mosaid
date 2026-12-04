// An explicit database-only restore may reuse exact files and export earlier versions for recovery.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readVerifiedBackupFile, type Manifest } from '../files/backup.js';
import { parseMasterKey, type MasterKey } from '../files/crypto.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DUMP = /^mosaid-\d{8}T\d{6}Z\.dump\.age$/;

interface CatalogFile {
  id: string;
  companyId: string;
  kind: string;
  mime: string;
  bytes: number;
  sha256: string;
  enc: string;
  keyId: string | null;
}

interface Catalog {
  files: CatalogFile[];
  keys: { id: string; companyId: string; wrappedKey: string }[];
}

interface Warning {
  id: string;
  reason: 'no_earlier_backup' | 'missing_from_earlier_backup' | 'earlier_file_missing'
    | 'earlier_file_invalid' | 'earlier_key_unavailable' | 'company_changed' | 'target_file_changed' | 'earlier_file_only';
  recoveryCopy: boolean;
}

async function writeFileAtomic(root: string, companyId: string, id: string, data: Buffer): Promise<void> {
  const directory = join(root, companyId);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, '.' + randomUUID() + '.partial');
  try {
    await writeFile(temporary, data, { flag: 'wx', mode: 0o600 });
    await rename(temporary, join(directory, id));
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function restoreDbOnlyDrive(
  target: Catalog,
  selection: { targetDump: string; sourceDump: string | null },
  sourceDir: string,
  filesDir: string,
  recoveryDir: string,
  master: MasterKey | null,
) {
  const { targetDump, sourceDump } = selection;
  if (!DUMP.test(targetDump) || (sourceDump !== null && (!DUMP.test(sourceDump) || sourceDump >= targetDump))) {
    throw new Error('invalid_recovery_selection');
  }
  const earlier = sourceDump ? JSON.parse(await readFile(join(sourceDir, 'manifest.json'), 'utf8')) as Manifest : null;
  const targetFiles = new Map(target.files.map((file) => [file.id, file]));
  const sourceFiles = earlier?.files ?? [];
  const sourceIds = new Set(sourceFiles.map((file) => file.id));
  if (targetFiles.size !== target.files.length || sourceIds.size !== sourceFiles.length
    || [...target.files, ...sourceFiles].some((file) => !UUID.test(file.id) || !UUID.test(file.companyId))) {
    throw new Error('invalid_recovery_catalog');
  }
  const warning = (id: string, reason: Warning['reason'], recoveryCopy = false): Warning => ({ id, reason, recoveryCopy });
  const warnings = target.files.filter((file) => !sourceIds.has(file.id))
    .map((file) => warning(file.id, sourceDump ? 'missing_from_earlier_backup' : 'no_earlier_backup'));
  const restored: CatalogFile[] = [];

  if (earlier && sourceDump) {
    const sourceKeys = new Map(earlier.keys.map((key) => [key.id, key]));
    const targetKeys = new Map(target.keys.map((key) => [key.id, key]));
    const earlierCopies = join(recoveryDir, sourceDump);
    const copies: Manifest['files'] = [];
    for (const file of sourceFiles) {
      const current = targetFiles.get(file.id);
      if (current && current.companyId !== file.companyId) {
        warnings.push(warning(file.id, 'company_changed'));
        continue;
      }
      if (!master) {
        warnings.push(warning(file.id, 'earlier_key_unavailable'));
        continue;
      }
      let verified: Awaited<ReturnType<typeof readVerifiedBackupFile>>;
      try {
        verified = await readVerifiedBackupFile(sourceDir, earlier, file, master);
      } catch (error) {
        warnings.push(warning(file.id, (error as NodeJS.ErrnoException)?.code === 'ENOENT'
          ? 'earlier_file_missing' : 'earlier_file_invalid'));
        continue;
      }
      const sourceKey = file.keyId ? sourceKeys.get(file.keyId) : undefined;
      const targetKey = file.keyId ? targetKeys.get(file.keyId) : undefined;
      const sameEncryption = file.format === 'backup-v1'
        ? current?.enc === 'none' && current.keyId === null
        : current?.enc === 'aesgcm-v1' && current.keyId === file.keyId
          && sourceKey?.companyId === file.companyId && targetKey?.companyId === file.companyId
          && sourceKey.wrappedKey === targetKey.wrappedKey;
      if (current && sameEncryption && current.kind === file.kind && current.mime === file.mime
        && current.bytes === file.bytes && current.sha256 === file.sha256) {
        await writeFileAtomic(filesDir, file.companyId, file.id, file.format === 'aesgcm-v1' ? verified.ciphertext : verified.plain);
        restored.push(current);
      } else {
        const name = file.blobVersion === undefined ? file.id : file.id + '.' + file.blobVersion;
        await writeFileAtomic(join(earlierCopies, 'files'), file.companyId, name, verified.ciphertext);
        copies.push(file);
        warnings.push(warning(file.id, current ? 'target_file_changed' : 'earlier_file_only', true));
      }
    }
    if (copies.length) {
      const usedKeys = new Set(copies.filter((file) => file.format === 'aesgcm-v1').map((file) => file.keyId));
      const archive: Manifest = {
        version: 1, createdAt: earlier.createdAt, masterKeyId: earlier.masterKeyId, databaseDump: sourceDump,
        keys: earlier.keys.filter((key) => usedKeys.has(key.id)), files: copies, missing: [],
      };
      await writeFile(join(earlierCopies, 'manifest.json'), JSON.stringify(archive) + '\n', { flag: 'wx', mode: 0o600 });
    }
  }

  restored.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const checksum = createHash('sha256').update(restored.map((file) => file.id + ' ' + file.sha256 + '\n').join('')).digest('hex');
  warnings.sort((a, b) => a.id.localeCompare(b.id, 'en'));
  const report = { targetDump, sourceDump, restored: restored.length, warnings };
  await writeFile(join(recoveryDir, 'report.pending.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return { report, ids: restored.map((file) => file.id), checksum };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [targetDump, source, catalogPath, from, files, recovery, idsPath] = process.argv.slice(2);
  try {
    const sourceDump = source === 'none' ? null : source;
    if (!targetDump || sourceDump === undefined || !catalogPath || !from || !files || !recovery || !idsPath) {
      throw new Error('invalid_recovery_selection');
    }
    let master: MasterKey | null;
    try {
      master = parseMasterKey(process.env.FILES_MASTER_KEY, process.env.FILES_MASTER_KEY_ID);
    } catch {
      master = null;
    }
    const target = JSON.parse(await readFile(catalogPath, 'utf8')) as Catalog;
    const { report, ids, checksum } = await restoreDbOnlyDrive(
      target, { targetDump, sourceDump }, from, files, resolve(recovery), master,
    );
    await writeFile(idsPath, ids.map((id) => id + '\n').join(''), { flag: 'wx', mode: 0o600 });
    for (const entry of report.warnings) {
      console.log('WARNING Drive file ' + entry.id + ': ' + entry.reason + (entry.recoveryCopy ? ' (earlier recovery copy)' : ''));
    }
    console.log('DB-only Drive: ' + report.restored + ' verified files; ' + report.warnings.length + ' warnings; checksum ' + checksum);
  } catch {
    console.error('Could not complete DB-only Drive recovery.');
    process.exitCode = 1;
  }
}
