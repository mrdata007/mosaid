import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { parseMasterKey } from '../files/crypto.js';
import { openAdminDb, requireEnv } from './pg-db.js';
import {
  challenge, checkedCounters, countersTemplate, MAX_REGISTER_BYTES, newestProgress, progressDir, progressFilename, publishRegister,
  readTerminal, recoveryProgress, register, RegisterError, registerKey, requireTerminal, utcTimestamp, uuid,
  verifySealSource, type RegisterStore,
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
    async generationNames(directory) {
      const list = await rclone(['lsf', '--dirs-only', '--max-depth', '1', box + directory], true);
      return (list?.toString('utf8').split(/\r?\n/) ?? []).map(name => name.replace(/\/$/, '')).filter(uuid);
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

async function readJson(input: AsyncIterable<Buffer | string>, maxBytes: number, badInput: string): Promise<unknown> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const bytes of input) {
    const chunk = Buffer.from(bytes);
    length += chunk.length;
    if (length > maxBytes) throw new RegisterError(badInput);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RegisterError(badInput);
  }
}

const PROJECT = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const USAGE = 'Usage: issue-register target [--for-seal] | publish | progress | counters-template | seal --source-project PROJECT --restored-project PROJECT | resume [--counters-stdin] [--sealed]';

async function restoreContext() {
  const value = await dbCall(`SELECT app.numbering_register_restore_info() || jsonb_build_object(
    'held',to_regnamespace('numbering_recovery_hold') IS NOT NULL,'ancestors',ancestors
  ) AS value FROM numbering_register.writer WHERE singleton`);
  if (!value || typeof value !== 'object' || !('dumpAt' in value) || !utcTimestamp(value.dumpAt)
      || !('project' in value) || typeof value.project !== 'string' || !PROJECT.test(value.project)
      || !('purpose' in value) || (value.purpose !== 'drill' && value.purpose !== 'recovery')
      || !('lineageKnown' in value) || typeof value.lineageKnown !== 'boolean'
      || !('held' in value) || typeof value.held !== 'boolean'
      || !('ancestors' in value) || !Array.isArray(value.ancestors) || !value.ancestors.every(uuid)
      || new Set(value.ancestors).size !== value.ancestors.length) {
    throw new RegisterError('The verified restore metadata is unavailable.');
  }
  if (process.env.MOSAID_OPS_PROJECT !== value.project) throw new RegisterError('This command must run on the recorded restore project.');
  return { dumpAt: value.dumpAt, lineageKnown: value.lineageKnown, held: value.held, ancestors: value.ancestors };
}

function authorizeSeal(proof: unknown, source: string, target: string) {
  if (!PROJECT.test(source) || source !== process.env.MOSAID_OPS_PROJECT || !PROJECT.test(target) || source === target
      || !proof || typeof proof !== 'object' || !('project' in proof) || proof.project !== target
      || !('target' in proof) || !('purpose' in proof) || !('dumpAt' in proof) || !utcTimestamp(proof.dumpAt)
      || !('proof' in proof) || typeof proof.proof !== 'string' || !/^[a-f0-9]{64}$/.test(proof.proof)) {
    throw new RegisterError('Seal requires trusted source and restored project names and the matching target proof.');
  }
  const drill = proof.purpose === 'drill';
  if ((proof.purpose !== 'recovery' && !drill) || (drill && (source === 'mosaid' || process.env.BACKUP_REMOTE !== '/remote'
      || process.env.MOSAID_ALLOW_DRILL_SEAL_SOURCE !== source))) {
    throw new RegisterError('Seal for a drill is confined to an explicitly designated disposable source.');
  }
  return { target: challenge(proof.target), disposableSource: drill ? source : null };
}

async function writerContext() {
  const value = await dbCall(`SELECT jsonb_build_object('purpose',coalesce(restored_context->>'purpose','normal'),
    'project',restored_context->'project') AS value FROM numbering_register.writer WHERE singleton`);
  if (!value || typeof value !== 'object' || !('purpose' in value) || !('project' in value)) {
    throw new RegisterError('Writer project provenance is unavailable.');
  }
  if (value.purpose === 'normal' && value.project === null) return 'normal';
  if ((value.purpose !== 'drill' && value.purpose !== 'recovery') || typeof value.project !== 'string'
      || !PROJECT.test(value.project) || process.env.MOSAID_OPS_PROJECT !== value.project) {
    throw new RegisterError('This command must run on the recorded writer project.');
  }
  return value.purpose;
}

function registerConnection() {
  const master = parseMasterKey(process.env.FILES_MASTER_KEY, process.env.FILES_MASTER_KEY_ID);
  if (!master) throw new RegisterError('Configure FILES_MASTER_KEY for issued-number registers.');
  const remote = process.env.BACKUP_REMOTE;
  if (!remote) throw new RegisterError('Set BACKUP_REMOTE to the off-site box.');
  return { key: registerKey(master.key), box: backupBox(remote) };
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

export async function runIssueRegister(args: string[], input: AsyncIterable<Buffer | string> = process.stdin) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    'for-seal': { type: 'boolean' }, 'counters-stdin': { type: 'boolean' }, sealed: { type: 'boolean' },
    'source-project': { type: 'string' }, 'restored-project': { type: 'string' },
  } });
  const [command, ...extra] = positionals;
  const allowed: Record<string, readonly string[]> = { target: ['for-seal'], publish: [], progress: [], 'counters-template': [],
    seal: ['source-project', 'restored-project'], resume: ['counters-stdin', 'sealed'] };
  const commandFlags = command && Object.hasOwn(allowed, command) ? allowed[command] : undefined;
  if (extra.length !== 0 || !commandFlags || Object.keys(values).some(flag => !commandFlags.includes(flag))) throw new RegisterError(USAGE);
  if (command === 'target') {
    await restoreContext();
    const output = values['for-seal']
      ? await dbCall('SELECT app.numbering_register_seal_target() AS value')
      : challenge(await dbCall('SELECT app.numbering_register_target() AS value'));
    console.log(JSON.stringify(output));
    return;
  }
  if (command === 'counters-template') {
    await restoreContext();
    const series = await dbCall("SELECT CASE WHEN to_regnamespace('numbering_recovery_hold') IS NOT NULL THEN numbering_register.export_series() END AS value");
    if (series === null) throw new RegisterError('A counters template requires a held restore target.');
    const target = challenge(await dbCall('SELECT app.numbering_register_target() AS value'));
    console.log(JSON.stringify(countersTemplate(target, series), null, 2));
    return;
  }

  if (command === 'publish') {
    const snapshot = await dbCall('SELECT app.numbering_register_snapshot() AS value');
    if (snapshot === null) {
      console.log('Issued-number register publisher paused on a held or retired database.');
      return;
    }
    const record = register(snapshot);
    if (record.terminal) throw new RegisterError('Expected a progress snapshot.');
    if (await writerContext() === 'drill' && process.env.BACKUP_REMOTE !== '/remote') {
      console.log('Drill writer keeps the off-site register read-only.');
      return;
    }
    const { box, key } = registerConnection();
    await publishRegister(box, record, key);
    const status = join(process.env.ISSUE_REGISTER_HEALTH_DIR ?? '/data/issue-register-health', 'last-ok');
    await writeFile(status + '.pending', Math.floor(Date.parse(record.observedAt) / 1000) + '\n', { mode: 0o644 });
    await rename(status + '.pending', status);
    await rm('/backup/issue-register.last-alert', { force: true });
    await box.pruneProgress(progressDir(record), progressFilename(record)).catch(() => {
      console.error('Off-site issued-number register progress cleanup failed.');
    });
    console.log('Off-site issued-number register progress verified.');
  } else if (command === 'progress') {
    const { box, key } = registerConnection();
    const target = challenge(await readJson(input, 2048, 'Supply the target command output as JSON on stdin.'));
    const progress = await recoveryProgress(box, target, key, '1970-01-01T00:00:00.000Z');
    if (!progress.lastKnown) throw new RegisterError('Off-site progress is unavailable.');
    console.log(`Authenticated off-site progress revision ${progress.lastKnown.revision}.`);
  } else if (command === 'seal') {
    const source = values['source-project'];
    const restored = values['restored-project'];
    if (!source || !restored) throw new RegisterError(USAGE);
    const proof = await readJson(input, 4096, 'Supply the target --for-seal command output as JSON on stdin.');
    const { target, disposableSource } = authorizeSeal(proof, source, restored);
    if ((await writerContext() === 'drill') !== (disposableSource !== null)) {
      throw new RegisterError('Only an isolated disposable drill writer may seal a drill target.');
    }
    const { box, key } = registerConnection();
    const snapshot = await dbCall('SELECT app.numbering_register_snapshot() AS value');
    if (snapshot !== null) await verifySealSource(box, snapshot, target, key);
    const terminal = requireTerminal(await dbCall('SELECT app.numbering_register_seal($1::jsonb, $2::text, $3::text) AS value', [proof, restored, disposableSource]), target);
    // Fence commits before the off-site retirement record and terminal. Re-run with the same challenge after transfer failure.
    await publishRegister(box, terminal, key);
    console.log('Source fenced and matching off-site terminal verified.');
  } else {
    const info = await restoreContext();
    const target = challenge(await dbCall('SELECT app.numbering_register_target() AS value'));
    if (!info.held) {
      console.log('Checked recovery evidence already applied. Numbering is available.');
      return;
    }
    const file = values['counters-stdin'] ? await readJson(input, MAX_REGISTER_BYTES, 'Supply a checked counters JSON file on stdin.') : null;
    let lastKnown: Awaited<ReturnType<typeof recoveryProgress>>['lastKnown'] | Awaited<ReturnType<typeof readTerminal>> = null;
    let usable = false;
    if (info.lineageKnown) {
      if (values.sealed) {
        const { box, key } = registerConnection();
        lastKnown = await readTerminal(box, target, key);
        usable = lastKnown.observedAt >= info.dumpAt;
      } else {
        let connection: ReturnType<typeof registerConnection> | undefined;
        try {
          connection = registerConnection();
        } catch {
          // An unavailable provider or key is a valid counters-only recovery case.
        }
        if (connection) ({ lastKnown, usable } = await recoveryProgress(connection.box, target, connection.key, info.dumpAt, info.ancestors));
      }
    } else if (values.sealed) throw new RegisterError('An unregistered archive requires checked counters.');
    if (!usable && !values['counters-stdin']) {
      throw new RegisterError('Current verified off-site progress is unavailable for this dump. Supply a checked counters file. Numbering stays held.');
    }
    const counters = values['counters-stdin'] ? checkedCounters(file, target, lastKnown, !usable) : null;
    await dbCall('SELECT app.numbering_register_resume($1::jsonb, $2::jsonb, $3::boolean) AS value', [lastKnown, counters, !usable]);
    console.log('Checked recovery evidence applied. Numbering is available.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runIssueRegister(process.argv.slice(2)).catch(error => {
    console.error('Issued-number register: ' + (error instanceof RegisterError ? error.message : 'operation failed.'));
    process.exitCode = 1;
  });
}
