import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseMasterKey } from '../files/crypto.js';
import { openAdminDb, requireEnv } from './pg-db.js';
import {
  challenge, MAX_REGISTER_BYTES, newestProgress, progressDir, publishRegister, readProgress,
  readTerminal, register, RegisterError, registerKey, requireTerminal, uuid, verifySealSource, type RegisterStore,
} from './issue-register-transport.js';

// Keep the database, file key and other operations credentials out of rclone's environment.
const rcloneEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  name === 'HOME' || name === 'PATH' || name.startsWith('RCLONE_CONFIG_BOX_'),
));

function rclone(args: string[], allowMissing = false): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    execFile('rclone', [...args, '--retries', '1', '--low-level-retries', '1', '--contimeout', '10s', '--timeout', '20s'], {
      encoding: 'buffer', env: rcloneEnv, maxBuffer: MAX_REGISTER_BYTES, timeout: 40_000,
    }, (error, stdout) => {
      if (!error) resolve(stdout);
      else if (allowMissing && (error.code === 3 || error.code === 4)) resolve(null);
      else reject(new RegisterError('Off-site issued-number register transfer failed.'));
    });
  });
}

function backupBox(remote: string): RegisterStore & {
  pruneProgress(directory: string, verifiedFile: string): Promise<void>;
} {
  // /remote is the isolated fake box mounted only by deploy/test/compose.localtest.yml.
  if (!remote.startsWith('box:') && remote !== '/remote') throw new RegisterError('Set BACKUP_REMOTE to the off-site box.');
  const box = remote.endsWith(':') || remote.endsWith('/') ? remote : remote + '/';
  return {
    async read(path) {
      const object = box + path;
      const stat = await rclone(['lsjson', '--stat', '--files-only', object], true);
      const info = stat ? JSON.parse(stat.toString('utf8')) as { IsDir: boolean; Size: number } | null : null;
      if (info === null) return null;
      if (info.IsDir !== false || !Number.isSafeInteger(info.Size) || info.Size < 0 || info.Size > MAX_REGISTER_BYTES) {
        throw new RegisterError('Invalid off-site issued-number register object.');
      }
      const bytes = await rclone(['cat', object]);
      if (bytes?.length !== info.Size) throw new RegisterError('Incomplete off-site issued-number register object.');
      return bytes;
    },
    async progressFiles(directory) {
      const list = await rclone(['lsf', '--files-only', '--max-depth', '1', box + directory], true);
      return newestProgress(list?.toString('utf8').split(/\r?\n/) ?? []);
    },
    async pruneProgress(directory, verifiedFile) {
      // Keep the just-verified revision and its predecessor. Do not delete after a
      // partial listing or when a newer revision may have been installed elsewhere.
      const files = await this.progressFiles(directory);
      if (files[0] !== verifiedFile) return;
      for (const name of files.slice(2)) await rclone(['deletefile', `${box}${directory}/${name}`], true);
    },
    async publish(path, bytes) {
      const capabilities = await rclone(['backend', 'features', remote]);
      const info = JSON.parse(capabilities?.toString('utf8') ?? '{}') as { Features?: { Move?: boolean; Copy?: boolean } };
      if (info.Features?.Move !== true && info.Features?.Copy !== true) {
        throw new RegisterError('The off-site box needs server-side rename or copy for issued-number registers.');
      }
      const dir = await mkdtemp(join(tmpdir(), 'mosaid-register-'));
      const temp = join(dir, 'register.gcm');
      const stage = `${box}issued-number-register/v1/staging/${randomUUID()}.gcm`;
      try {
        await writeFile(temp, bytes, { mode: 0o600, flag: 'wx' });
        await rclone(['copyto', '--immutable', temp, stage]);
        const staged = await rclone(['cat', stage]);
        if (!staged?.equals(bytes)) throw new RegisterError('Off-site issued-number register staging differs on readback.');
        // The source flock and permanent DB fence serialize publishers. Never authorize a
        // successful claim from rclone alone: publishRegister also reads the final bytes.
        await rclone(['moveto', '--immutable', stage, box + path]);
      } catch (error) {
        await rclone(['deletefile', stage], true).catch(() => undefined);
        throw error;
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}

async function readChallenge() {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const bytes of process.stdin) {
    const chunk = Buffer.from(bytes);
    length += chunk.length;
    if (length > 2048) throw new RegisterError('Invalid restore challenge.');
    chunks.push(chunk);
  }
  try {
    return challenge(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch {
    throw new RegisterError('Supply the target command output as JSON on stdin.');
  }
}

async function dbCall(sql: string, params?: unknown[]): Promise<unknown> {
  try {
    const db = await openAdminDb(requireEnv('DATABASE_ADMIN_URL'));
    try {
      const [row] = await db.query<{ value: unknown }>(sql, params);
      if (!row) throw new Error('missing query result');
      return row.value;
    } finally {
      await db.close();
    }
  } catch (error) {
    // Resume reports the validated disposable clone to its operator. Other details
    // can contain issued series, identifiers or connection data and stay private.
    if (error instanceof Error && error.message === 'numbering_register_delete_retired_test_company'
        && 'detail' in error && uuid(error.detail)) {
      throw new RegisterError(`Database rejected the issued-number register operation (${error.message}). Verified test copy ${error.detail}.`);
    }
    if (error instanceof Error && /^numbering_register_[a-z_]{1,60}$/.test(error.message)) {
      throw new RegisterError(`Database rejected the issued-number register operation (${error.message}).`);
    }
    throw new RegisterError('Database rejected the issued-number register operation or is unavailable.');
  }
}

async function main() {
  const [command, ...extra] = process.argv.slice(2);
  if (extra.length !== 0 || !['target', 'publish', 'progress', 'seal', 'resume'].includes(command ?? '')) {
    throw new RegisterError('Usage: deploy/mosaid.sh issue-register target|publish|progress|seal|resume');
  }
  if (command === 'target') {
    const target = challenge(await dbCall('SELECT app.numbering_register_target() AS value'));
    console.log(JSON.stringify(target));
    return;
  }

  const master = parseMasterKey(requireEnv('FILES_MASTER_KEY'), process.env.FILES_MASTER_KEY_ID);
  if (!master) throw new RegisterError('Configure FILES_MASTER_KEY for issued-number registers.');
  const key = registerKey(master.key);
  if (command === 'publish') {
    const snapshot = await dbCall('SELECT app.numbering_register_snapshot() AS value');
    if (snapshot === null) {
      console.log('Issued-number register publisher paused on a held or retired database.');
      return;
    }
    const record = register(snapshot);
    if (record.terminal) throw new RegisterError('Expected a progress snapshot.');
    const box = backupBox(requireEnv('BACKUP_REMOTE'));
    await publishRegister(box, record, key);
    const status = '/backup/issue-register.last-ok';
    await writeFile(status + '.pending', new Date().toISOString() + '\n', { mode: 0o600 });
    await rename(status + '.pending', status);
    await rm('/backup/issue-register.last-alert', { force: true });
    await box.pruneProgress(progressDir(record), record.revision + '.gcm').catch(() => {
      console.error('Off-site issued-number register progress cleanup failed.');
    });
    console.log('Off-site issued-number register progress verified.');
  } else if (command === 'progress') {
    const box = backupBox(requireEnv('BACKUP_REMOTE'));
    const directory = progressDir(await readChallenge());
    const [file] = await box.progressFiles(directory);
    if (!file) throw new RegisterError('Off-site progress is unavailable.');
    const revision = await readProgress(box, `${directory}/${file}`, key);
    console.log(`Authenticated off-site progress revision ${revision}.`);
  } else if (command === 'seal') {
    const box = backupBox(requireEnv('BACKUP_REMOTE'));
    const target = await readChallenge();
    const snapshot = await dbCall('SELECT app.numbering_register_snapshot() AS value');
    if (snapshot !== null) await verifySealSource(box, snapshot, target, key);
    const terminal = requireTerminal(await dbCall('SELECT app.numbering_register_seal($1::jsonb) AS value', [target]), target);
    // Fence commits before the off-site retirement record and terminal. Re-run with the same challenge after transfer failure.
    await publishRegister(box, terminal, key);
    console.log('Source fenced and matching off-site terminal verified.');
  } else {
    const box = backupBox(requireEnv('BACKUP_REMOTE'));
    const target = challenge(await dbCall('SELECT app.numbering_register_target() AS value'));
    const terminal = await readTerminal(box, target, key);
    await dbCall('SELECT app.numbering_register_apply($1::jsonb) AS value', [terminal]);
    console.log('Matching off-site terminal applied. Numbering is available.');
  }
}

main().catch(error => {
  console.error('Issued-number register: ' + (error instanceof RegisterError ? error.message : 'operation failed.'));
  process.exitCode = 1;
});
