// `npm run drive-backup -- export --out <dir>`
//     Writes the encrypted copy of every stored file + manifest.json into <dir> (api/src/files/backup.ts).
//     Needs DATABASE_ADMIN_URL (the migration login: every company), FILES_DIR, FILES_MASTER_KEY
//     (+ FILES_MASTER_KEY_ID). Can run from cron; moving <dir> to the backup box is the deploy's job.
// `drive-backup export-pair --out <dir> --dump <encrypted dump path>` is the nightly ops entry.
//     Exports the encrypted dump and Drive manifest from one PostgreSQL snapshot.
// `npm run drive-backup -- restore --from <dir> --file <file id> --to <path>`
//     The restore drill: one file's plain bytes back from a copy, checked against its sha256. Needs
//     FILES_MASTER_KEY only (no database).
// Prints counts and ids only, never a key or file content.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, link, mkdir, mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Db } from '../../../db/src/db.js';
import { backupErrorCode, exportBackup, readBackupMetadata, restoreFile, writeBackupFiles, type BackupIssues, type ExportResult, type Manifest } from '../files/backup.js';
import { parseMasterKey, type MasterKey } from '../files/crypto.js';
import { openAdminDb, requireEnv } from './pg-db.js';

export type DumpSnapshot = (snapshot: string, out: string) => Promise<void>;
type NightlyReport = ExportResult & { copyErrorCodes?: string[] };
const DUMP_NAME = /^mosaid-[0-9]{8}T[0-9]{6}Z\.dump\.age$/;

const dumpNightlySnapshot: DumpSnapshot = (snapshot, out) => new Promise<void>((resolveDump, reject) => {
  const child = spawn('bash', ['/srv/deploy/dump-snapshot.sh', snapshot, out], { stdio: 'ignore' });
  child.once('error', reject);
  child.once('close', (code, signal) => {
    if (code === 0) resolveDump();
    else reject(Object.assign(new Error('pg_dump or age'), { code: signal ?? ('DUMP_EXIT_' + code) }));
  });
});

async function preservePreviousManifest(drive: string, dbDir: string, stage: string): Promise<void> {
  const prior = await readFile(join(drive, 'manifest.json')).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (!prior) return;
  const manifest = JSON.parse(prior.toString('utf8')) as Manifest;
  const name = manifest.databaseDump;
  if (name === undefined) return;
  if (manifest.version !== 1 || typeof name !== 'string' || !DUMP_NAME.test(name) || !Array.isArray(manifest.files)) {
    throw new Error('invalid_previous_manifest');
  }
  const dump = join(dbDir, name);
  const dated = dump + '.manifest.json';
  try {
    const existing = await readFile(dated);
    if (!existing.equals(prior)) throw new Error('previous_dated_manifest_conflict');
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const available = await stat(dump).then(async (info) => {
    const checksum = await stat(dump + '.sha256');
    return info.isFile() && checksum.isFile() ? info : undefined;
  }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (!available) return;
  const previous = join(stage, 'prior.manifest.json');
  await writeFile(previous, prior, { flag: 'wx', mode: 0o600 });
  await utimes(previous, available.atime, available.mtime);
  await link(previous, dated);
}

/** Retain a complete database dump even when the Drive portion cannot be published. */
export async function exportBackupPair(
  db: Db, filesDir: string, driveDir: string, dumpPath: string, master: MasterKey | null, dump: DumpSnapshot,
  deferManifest = false,
): Promise<NightlyReport> {
  const target = resolve(dumpPath);
  const drive = resolve(driveDir);
  const name = basename(target);
  if (!DUMP_NAME.test(name)) throw new Error('invalid_dump_name');
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const dbStage = await mkdtemp(join(dirname(target), '.snapshot-'));
  let driveStage: string | undefined;
  let driveError: string | undefined;
  try {
    try {
      await mkdir(drive, { recursive: true, mode: 0o700 });
    } catch (error) {
      driveError = backupErrorCode(error, 'DRIVE_DIRECTORY_FAILED');
    }
    const stagedDump = join(dbStage, name);
    await db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    let metadata: Awaited<ReturnType<typeof readBackupMetadata>> | undefined;
    try {
      const [row] = await db.query<{ snapshot: string }>('SELECT pg_export_snapshot() AS snapshot');
      if (!row || !/^[0-9A-F]+-[0-9A-F]+-[0-9]+$/i.test(row.snapshot)) throw new Error('backup_snapshot_failed');
      await dump(row.snapshot, stagedDump);
      if ((await stat(stagedDump)).size === 0) throw new Error('backup_dump_empty');
    } catch (error) {
      await db.exec('ROLLBACK').catch(() => undefined);
      throw error;
    }
    try {
      metadata = await readBackupMetadata(db);
      await db.exec('COMMIT');
    } catch (error) {
      driveError ??= backupErrorCode(error, 'DRIVE_CATALOG_FAILED');
      await db.exec('ROLLBACK').catch(() => undefined);
    }

    const hash = createHash('sha256');
    for await (const chunk of createReadStream(stagedDump)) hash.update(chunk);
    const stagedChecksum = join(dbStage, name + '.sha256');
    await writeFile(stagedChecksum, `${hash.digest('hex')}  ${name}\n`, { flag: 'wx', mode: 0o600 });
    const time = new Date();
    await Promise.all([stagedDump, stagedChecksum].map((path) => utimes(path, time, time)));
    const installed: string[] = [];
    try {
      // Hard links publish complete files without replacing another run's dump or checksum.
      await link(stagedDump, target);
      installed.push(target);
      await link(stagedChecksum, target + '.sha256');
      installed.push(target + '.sha256');
    } catch (error) {
      for (const path of installed) await rm(path, { force: true });
      throw error;
    }
    const issues: BackupIssues = {
      missing: [], mismatch: [], missingTest: [], missingPlaceholder: [], keyErrors: [], copyErrors: [],
    };
    if (!master) driveError ??= 'DRIVE_KEY_CONFIG';
    let result: ExportResult | undefined;
    let stagedManifest: string | undefined;
    if (master && metadata && !driveError) {
      try {
        driveStage = await mkdtemp(join(drive, '.snapshot-'));
        stagedManifest = join(driveStage, 'manifest.json');
        result = await writeBackupFiles(metadata, filesDir, drive, master, { databaseDump: name, manifestPath: stagedManifest, issues });
      } catch (error) {
        driveError = backupErrorCode(error, 'DRIVE_COPY_FAILED');
      }
    }
    try {
      if (!driveError && result && stagedManifest && !result.missing && !result.mismatch) {
        await preservePreviousManifest(drive, dirname(target), dbStage);
        const stagedDated = join(dbStage, 'dated.manifest.json');
        await copyFile(stagedManifest, stagedDated);
        await utimes(stagedDated, time, time);
        await link(stagedDated, target + '.manifest.json');
        await rename(stagedManifest, deferManifest ? join(drive, name + '.manifest.pending') : join(drive, 'manifest.json'));
      }
    } catch (error) {
      driveError = backupErrorCode(error, 'DRIVE_MANIFEST_FAILED');
    } finally {
      const report = { databaseDump: name, ...issues, ...(driveError ? { code: driveError } : {}) };
      const stagedReport = join(dbStage, 'report.json');
      await writeFile(stagedReport, JSON.stringify(report) + '\n', { flag: 'wx', mode: 0o600 });
      await rename(stagedReport, target + '.report.json');
    }
    if (driveError) throw Object.assign(new Error('backup_drive_failed'), { code: driveError });
    if (!result) throw new Error('backup_drive_failed');
    const copyErrorCodes = [...new Set(issues.copyErrors.map((issue) => issue.code))];
    return copyErrorCodes.length ? { ...result, copyErrorCodes } : result;
  } finally {
    await rm(dbStage, { recursive: true, force: true });
    if (driveStage) await rm(driveStage, { recursive: true, force: true });
  }
}

function report(result: NightlyReport, paired: boolean) {
  if (result.copyErrorCodes?.length) console.error(`ERROR: Drive file copy: ${result.copyErrorCodes.join(', ')}`);
  console.log(`drive backup: ${result.files} files (${result.written} written, ${result.unchanged} unchanged), ${result.missing} missing on disk`);
  if (result.missingTest > 0) console.log(`WARNING: ${result.missingTest} file row(s) of test companies have no usable blob (listed as missingTest in the manifest); not a failure`);
  if (result.missingPlaceholder > 0) console.log(`WARNING: ${result.missingPlaceholder} silhouette file(s) could not be copied (regenerable); not a failure`);
  if (result.mismatch > 0) console.log(`ERROR: ${result.mismatch} file(s) on disk do not match their recorded sha256 (${paired ? 'pair not published' : 'listed as mismatch in the manifest'})`);
  if (result.missing > 0 || result.mismatch > 0) process.exitCode = 2;
}

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

function masterFromEnv() {
  try {
    const m = parseMasterKey(process.env.FILES_MASTER_KEY, process.env.FILES_MASTER_KEY_ID);
    if (!m) throw new Error('config_invalid: FILES_MASTER_KEY');
    return m;
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}

function parsePairedMaster(): MasterKey | null {
  try {
    return parseMasterKey(process.env.FILES_MASTER_KEY, process.env.FILES_MASTER_KEY_ID);
  } catch {
    return null;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cmd = process.argv[2];
  const out = arg('--out');
  const dumpPath = arg('--dump');
  if (out && (cmd === 'export' || (cmd === 'export-pair' && dumpPath))) {
    const paired = cmd === 'export-pair';
    const master = paired ? parsePairedMaster() : masterFromEnv();
    const filesDir = process.env.FILES_DIR ?? './data/files';
    try {
      const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
      try {
        const result = paired
          ? await exportBackupPair(db, filesDir, out, dumpPath!, master, dumpNightlySnapshot, process.argv.includes('--defer-manifest'))
          : await exportBackup(db, filesDir, out, master!);
        report(result, paired);
      } finally {
        await db.close();
      }
    } catch (error) {
      if (!paired) throw error;
      // System error messages can contain connection and path details.
      const fallback = error instanceof Error && ['backup_snapshot_failed', 'backup_dump_empty'].includes(error.message)
        ? error.message.toUpperCase() : 'BACKUP_FAILED';
      console.error(`ERROR: ${backupErrorCode(error, fallback)}`);
      process.exitCode = 1;
    }
  } else if (cmd === 'restore' && arg('--from') && arg('--file') && arg('--to')) {
    const master = masterFromEnv();
    const plain = await restoreFile(arg('--from')!, arg('--file')!, master);
    await writeFile(arg('--to')!, plain, { flag: 'wx' });
    console.log(`restored ${arg('--file')} (${plain.length} bytes, sha256 checked)`);
  } else {
    console.error('usage: drive-backup export --out <dir> | export-pair --out <dir> --dump <path> | restore --from <dir> --file <id> --to <path>');
    process.exit(1);
  }
}
