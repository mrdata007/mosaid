// `npm run drive-backup -- export --out <dir>`
//     Writes the encrypted copy of every stored file + manifest.json into <dir> (api/src/files/backup.ts).
//     Needs DATABASE_ADMIN_URL (the migration login: every company), FILES_DIR, FILES_MASTER_KEY
//     (+ FILES_MASTER_KEY_ID). Can run from cron; moving <dir> to the backup box is the deploy's job.
// `npm run drive-backup -- restore --from <dir> --file <file id> --to <path>`
//     The restore drill: one file's plain bytes back from a copy, checked against its sha256. Needs
//     FILES_MASTER_KEY only (no database).
// Prints counts and ids only, never a key or file content.
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { exportBackup, restoreFile } from '../files/backup.js';
import { parseMasterKey } from '../files/crypto.js';
import { openAdminDb, requireEnv } from './pg-db.js';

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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cmd = process.argv[2];
  if (cmd === 'export' && arg('--out')) {
    const master = masterFromEnv();
    const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
    try {
      const r = await exportBackup(db, process.env.FILES_DIR ?? './data/files', arg('--out')!, master);
      console.log(`drive backup: ${r.files} files (${r.written} written, ${r.unchanged} unchanged), ${r.missing} missing on disk`);
      if (r.missingTest > 0) console.log(`WARNING: ${r.missingTest} file row(s) of test companies have no blob on disk (listed as missingTest in the manifest); not a failure`);
      if (r.missingPlaceholder > 0) console.log(`WARNING: ${r.missingPlaceholder} silhouette file(s) could not be written to disk (regenerable); not a failure`);
      if (r.mismatch > 0) console.log(`ERROR: ${r.mismatch} file(s) on disk do not match their recorded sha256 (listed as mismatch in the manifest)`);
      if (r.missing > 0 || r.mismatch > 0) process.exitCode = 2;
    } finally {
      await db.close();
    }
  } else if (cmd === 'restore' && arg('--from') && arg('--file') && arg('--to')) {
    const master = masterFromEnv();
    const plain = await restoreFile(arg('--from')!, arg('--file')!, master);
    await writeFile(arg('--to')!, plain, { flag: 'wx' });
    console.log(`restored ${arg('--file')} (${plain.length} bytes, sha256 checked)`);
  } else {
    console.error('usage: drive-backup export --out <dir> | restore --from <dir> --file <id> --to <path>');
    process.exit(1);
  }
}
