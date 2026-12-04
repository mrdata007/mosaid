import assert from 'node:assert/strict';
import { execFile as execFileCallback } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

// Mounted at /srv/api/dated-restore.test.mjs in the release ops image.
// All database connections use a Unix socket in this disposable test directory.
import { createCompany } from './src/cli/create-company.ts';
import { restoreAll } from './src/cli/drive-restore.ts';
import { openAdminDb } from './src/cli/pg-db.ts';
import { backupBlobPath } from './src/files/backup.ts';
import { encryptStream, newDataKey, parseMasterKey, wrapKey } from './src/files/crypto.ts';

const exec = promisify(execFileCallback);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

test('restores the matching PostgreSQL database and encrypted Drive bytes from either dated pair', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dated-restore-'));
  const bin = (await exec('pg_config', ['--bindir'])).stdout.trim();
  const cluster = join(root, 'pg');
  await exec(join(bin, 'initdb'), ['-A', 'trust', '-U', 'release_operator', '-D', cluster]);
  await exec(join(bin, 'pg_ctl'), ['-D', cluster, '-l', join(root, 'pg.log'), '-o', `-k ${root} -h ''`, '-w', 'start']);
  t.after(async () => {
    await exec(join(bin, 'pg_ctl'), ['-D', cluster, '-m', 'fast', '-w', 'stop']);
    await rm(root, { recursive: true, force: true });
  });
  const url = name => 'postgresql://release_operator@localhost/' + name + '?host=' + encodeURIComponent(root);
  const source = await openAdminDb(url('postgres'));
  try {
    const keys = join(root, 'age.key');
    await exec('age-keygen', ['-o', keys]);
    const recipient = (await exec('age-keygen', ['-y', keys])).stdout.trim();
    const masterSecret = randomBytes(32).toString('base64');
    const master = parseMasterKey(masterSecret, 'r2');
    const files = join(root, 'files'), drive = join(root, 'drive'), dumps = join(root, 'db');
    const env = { ...process.env, DATABASE_ADMIN_URL: url('postgres'), FILES_DIR: files,
      FILES_MASTER_KEY: masterSecret, FILES_MASTER_KEY_ID: master.id, AGE_RECIPIENT: recipient };
    const cli = (path, args = [], overrides = {}) => exec(process.execPath,
      ['--import', 'tsx', path, ...args], { env: { ...env, ...overrides } });
    await cli('src/cli/migrate.ts');
    const co = await createCompany(source, { name: 'R2 Sauvegarde', ownerName: 'Nadia Test', ownerPhone: '+212600044123' });
    const dir = join(files, co.companyId);
    await mkdir(dir, { recursive: true });
    await mkdir(dumps);
    const dataKey = newDataKey(), keyId = randomUUID();
    await source.query('INSERT INTO company_file_keys (id,company_id,wrapped_key) VALUES ($1,$2,$3)',
      [keyId, co.companyId, wrapKey(master, co.companyId, keyId, dataKey)]);
    async function put(id, text) {
      const plain = Buffer.from(text), chunks = [];
      for await (const chunk of encryptStream((async function* () { yield plain; })(), dataKey, id)) chunks.push(chunk);
      const ciphertext = Buffer.concat(chunks);
      await writeFile(join(dir, id), ciphertext);
      await source.query(`INSERT INTO files (id,company_id,kind,mime,bytes,sha256,created_by,enc,key_id)
        VALUES ($1,$2,'drive','text/plain',$3,$4,$5,'aesgcm-v1',$6)
        ON CONFLICT (id) DO UPDATE SET bytes=excluded.bytes, sha256=excluded.sha256`,
        [id, co.companyId, plain.length, sha(plain), co.ownerId, keyId]);
      return { id, hash: sha(plain), ciphertext };
    }
    const archive = stamp => join(dumps, 'mosaid-2026120' + stamp + 'T010000Z.dump.age');
    const backup = (name, overrides) => cli('src/cli/drive-backup.ts', ['export-pair', '--out', drive, '--dump', name], overrides);
    const a = await put(randomUUID(), 'original revision'), removed = await put(randomUUID(), 'removed after night one');
    await backup(archive(1));
    await source.query('DELETE FROM files WHERE id=$1', [removed.id]);
    await rm(join(dir, removed.id));
    const b = await put(a.id, 'updated revision'), added = await put(randomUUID(), 'created on night two');
    await backup(archive(2));
    const latest = join(drive, 'manifest.json');
    const good = await readFile(latest);
    await assert.rejects(backup(archive(3), { AGE_RECIPIENT: 'unusable-test-recipient' }));
    assert.deepEqual(await readFile(latest), good);
    const missing = await put(randomUUID(), 'new blob missing before the third backup');
    await rm(join(dir, missing.id));
    await assert.rejects(backup(archive(4)));
    assert.deepEqual(await readFile(latest), good);

    for (const [night, expected] of [[2, [b, added]], [1, [a, removed]]]) {
      const dump = archive(night), manifestPath = dump + '.manifest.json';
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      assert.equal(manifest.databaseDump, dump.split('/').pop());
      assert.equal((await readFile(dump + '.sha256', 'utf8')).split(' ')[0], sha(await readFile(dump)));
      const target = 'restored_' + night;
      await source.exec('CREATE DATABASE ' + target + ' TEMPLATE template0');
      // Authenticate the encrypted dump and restore the complete SQL archive to an empty database.
      await exec('bash', ['-euo', 'pipefail', '-c',
        'age --decrypt -i "$1" "$2" | pg_restore --exit-on-error --dbname="$3"', '_', keys, dump, url(target)]);
      const restored = await openAdminDb(url(target));
      try {
        assert.deepEqual(await restored.query('SELECT name FROM companies WHERE id=$1', [co.companyId]), [{ name: 'R2 Sauvegarde' }]);
        const rows = await restored.query('SELECT id,sha256 AS hash FROM files WHERE company_id=$1 AND kind=$2 ORDER BY id', [co.companyId, 'drive']);
        assert.deepEqual(rows, expected.map(({ id, hash }) => ({ id, hash })).sort((x, y) => x.id.localeCompare(y.id)));
      } finally { await restored.close(); }
      const dest = join(root, target);
      const first = await restoreAll(drive, dest, master, manifestPath);
      assert.equal(first.restored, expected.length);
      for (const file of expected) assert.deepEqual(await readFile(join(dest, co.companyId, file.id)), file.ciphertext);
      assert.deepEqual((await readdir(join(dest, co.companyId))).sort(), expected.map(f => f.id).sort());
      const again = await restoreAll(drive, dest, master, manifestPath);
      assert.deepEqual([again.restored, again.present, again.checksum], [0, expected.length, first.checksum]);
      const wrong = parseMasterKey(randomBytes(32).toString('base64'), master.id);
      await assert.rejects(restoreAll(drive, dest, wrong, manifestPath));
      if (night === 1) {
        const entry = manifest.files.find(f => f.id === removed.id);
        await writeFile(backupBlobPath(drive, entry), 'damaged backup');
        await assert.rejects(restoreAll(drive, dest, master, manifestPath));
        assert.deepEqual(await readFile(join(dest, co.companyId, removed.id)), removed.ciphertext);
      }
    }
  } finally { await source.close(); }
});
