import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Db } from '../../db/src/db.js';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { restoreAll } from '../src/cli/drive-restore.js';
import { exportBackupPair, type DumpSnapshot } from '../src/cli/drive-backup.js';
import { openAdminDb } from '../src/cli/pg-db.js';
import { backupBlobPath, restoreFile, type Manifest } from '../src/files/backup.js';
import { encryptStream, newDataKey, parseMasterKey, wrapKey } from '../src/files/crypto.js';

let t: TestDb;
let company: SeededCompany;
let root: string;
const master = parseMasterKey(randomBytes(32).toString('base64'), 'snapshot-test')!;
const sha = (body: Buffer) => createHash('sha256').update(body).digest('hex');
const firstDump = 'mosaid-20261203T010101Z.dump.age';
const secondDump = 'mosaid-20261203T010102Z.dump.age';
const expectedSnapshot = '00000003-0000001B-1';

beforeAll(async () => {
  t = await createTestDb();
  company = await seedCompany(t, 'Backup snapshot synthetic');
  root = await mkdtemp(join(tmpdir(), 'erp-backup-snapshot-'));
});
afterAll(async () => {
  await t?.db.close();
  if (root) await rm(root, { recursive: true, force: true });
});

async function setup() {
  const dir = await mkdtemp(join(root, 'case-'));
  const filesDir = join(dir, 'files');
  const driveDir = join(dir, 'drive');
  const dbDir = join(dir, 'db');
  await mkdir(join(filesDir, company.companyId), { recursive: true });
  const path = (id: string) => join(filesDir, company.companyId, id);
  const insert = async (db: Db, content: string) => {
    const id = randomUUID();
    const body = Buffer.from(content);
    await writeFile(path(id), body);
    await db.query(`INSERT INTO public.files (id, company_id, kind, mime, bytes, sha256, created_by)
      VALUES ($1,$2,'document','application/pdf',$3,$4,$5)`, [id, company.companyId, body.length, sha(body), company.userIds.owner]);
    return id;
  };
  return { filesDir, driveDir, dbDir, path, insert };
}

const stubDump: DumpSnapshot = async (snapshot, out) => {
  expect(snapshot).toBe(expectedSnapshot);
  await writeFile(out, 'simulated encrypted dump', { flag: 'wx' });
};

function mockSnapshot(db: Db, events: string[]): Db {
  return {
    ...db,
    exec(sql) {
      events.push(sql);
      return db.exec(sql);
    },
    async query<T>(sql: string, params?: unknown[]): Promise<T[]> {
      if (sql.includes('pg_export_snapshot()')) {
        events.push('SNAPSHOT');
        return [{ snapshot: expectedSnapshot }] as T[];
      }
      if (sql.includes('public.files')) events.push('DRIVE FILES');
      return db.query<T>(sql, params);
    },
  };
}

it('reads Drive metadata within the dump snapshot and starts the file walk after commit', async () => {
  const f = await setup();
  const content = 'fixture before snapshot';
  const id = await f.insert(t.db, content);
  await rm(f.path(id));
  const events: string[] = [];
  const db = mockSnapshot(t.db, events);
  const commitMakesBlobAvailable: Db = { ...db, async exec(sql) {
    await db.exec(sql);
    if (sql === 'COMMIT') await writeFile(f.path(id), content, { flag: 'wx' });
  } };
  try {
    const result = await exportBackupPair(commitMakesBlobAvailable, f.filesDir, f.driveDir, join(f.dbDir, firstDump), master,
      async (snapshot, path) => {
        events.push('DUMP');
        await stubDump(snapshot, path);
      });
    expect(events).toEqual(['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', 'SNAPSHOT', 'DUMP', 'DRIVE FILES', 'COMMIT']);
    expect(result).toMatchObject({ missing: 0, mismatch: 0, files: 1 });
    const manifest = JSON.parse(await readFile(join(f.driveDir, 'manifest.json'), 'utf8')) as Manifest;
    expect(manifest).toMatchObject({ databaseDump: firstDump, files: [{ id }] });
    expect(await readFile(join(f.dbDir, firstDump), 'utf8')).toBe('simulated encrypted dump');
    expect(await readFile(join(f.dbDir, firstDump + '.sha256'), 'utf8'))
      .toBe(`${sha(Buffer.from('simulated encrypted dump'))}  ${firstDump}\n`);
  } finally {
    await t.db.query('DELETE FROM public.files WHERE id = $1', [id]);
  }
});

it('keeps the previous pair recoverable after a partial dump or failed Drive validation', async () => {
  const f = await setup();
  const id = await f.insert(t.db, 'old fixture content');
  try {
    const db = mockSnapshot(t.db, []);
    await exportBackupPair(db, f.filesDir, f.driveDir, join(f.dbDir, firstDump), master, stubDump);
    const manifestPath = join(f.driveDir, 'manifest.json');
    const lastManifest = await readFile(manifestPath, 'utf8');
    const failedDump: DumpSnapshot = async (_snapshot, path) => {
      await writeFile(path, 'partial encrypted bytes', { flag: 'wx' });
      throw new Error('dump_failed');
    };
    await expect(exportBackupPair(db, f.filesDir, f.driveDir, join(f.dbDir, secondDump), master, failedDump)).rejects.toThrow('dump_failed');

    expect(await readdir(f.dbDir)).toEqual([firstDump, firstDump + '.manifest.json', firstDump + '.report.json', firstDump + '.sha256']);

    // The file at this ID now has neither the snapshot's new expected bytes nor its old bytes.
    const changed = Buffer.from('corrupt live content');
    await writeFile(f.path(id), changed);
    await t.db.query('UPDATE public.files SET bytes = $2, sha256 = $3 WHERE id = $1',
      [id, changed.length, sha(Buffer.from('expected next contents'))]);
    const mismatch = await exportBackupPair(db, f.filesDir, f.driveDir, join(f.dbDir, secondDump), master, stubDump);
    expect(mismatch).toMatchObject({ mismatch: 1 });
    expect(await readFile(manifestPath, 'utf8')).toBe(lastManifest);
    expect(await readdir(f.dbDir)).toEqual([
      firstDump, firstDump + '.manifest.json', firstDump + '.report.json', firstDump + '.sha256',
      secondDump, secondDump + '.report.json', secondDump + '.sha256',
    ]);
    expect(JSON.parse(await readFile(join(f.dbDir, secondDump + '.report.json'), 'utf8'))).toMatchObject({ mismatch: [id] });
    expect((await restoreFile(f.driveDir, id, master)).toString()).toBe('old fixture content');
  } finally {
    await t.db.query('DELETE FROM public.files WHERE id = $1', [id]);
  }
});

it('retains a new database dump and reports a missing Drive file without advancing the manifest', async () => {
  const f = await setup();
  const id = await f.insert(t.db, 'original file');
  try {
    const db = mockSnapshot(t.db, []);
    await exportBackupPair(db, f.filesDir, f.driveDir, join(f.dbDir, firstDump), master, stubDump);
    const manifest = join(f.driveDir, 'manifest.json');
    const previous = await readFile(manifest);
    const target = join(f.dbDir, secondDump);
    // Represent a new snapshot with new bytes that have never been archived.
    await t.db.query('UPDATE public.files SET sha256 = $2 WHERE id = $1', [id, sha(Buffer.from('updated file'))]);
    await rm(f.path(id));
    expect(await exportBackupPair(db, f.filesDir, f.driveDir, target, master, stubDump)).toMatchObject({ missing: 1 });
    expect(await readFile(target, 'utf8')).toBe('simulated encrypted dump');
    expect(await readFile(target + '.sha256', 'utf8')).toBe(`${sha(Buffer.from('simulated encrypted dump'))}  ${secondDump}\n`);
    expect(JSON.parse(await readFile(target + '.report.json', 'utf8'))).toMatchObject({ missing: [id] });
    expect(await readFile(manifest)).toEqual(previous);
  } finally {
    await t.db.query('DELETE FROM public.files WHERE id = $1', [id]);
  }
});

it('reuses a verified encrypted Drive blob after live bytes change and restores the original ciphertext', async () => {
  const f = await setup();
  const id = randomUUID();
  const keyId = randomUUID();
  const dataKey = newDataKey();
  const plain = Buffer.from('invented Drive file');
  const parts: Buffer[] = [];
  async function* fixture() { yield plain; }
  for await (const chunk of encryptStream(fixture(), dataKey, id)) parts.push(chunk);
  const ciphertext = Buffer.concat(parts);
  // An older encrypted file can reference a retired key. Leave the immutable fixture key for TestDb to discard.
  await t.db.query('INSERT INTO public.company_file_keys (id, company_id, wrapped_key, retired_at) VALUES ($1, $2, $3, now())',
    [keyId, company.companyId, wrapKey(master, company.companyId, keyId, dataKey)]);
  await t.db.query(`INSERT INTO public.files (id, company_id, kind, mime, bytes, sha256, created_by, enc, key_id)
    VALUES ($1,$2,'drive','application/pdf',$3,$4,$5,'aesgcm-v1',$6)`, [id, company.companyId, plain.length, sha(plain), company.userIds.owner, keyId]);
  await writeFile(f.path(id), ciphertext);
  try {
    const db = mockSnapshot(t.db, []);
    expect(await exportBackupPair(db, f.filesDir, f.driveDir, join(f.dbDir, firstDump), master, stubDump))
      .toMatchObject({ files: 1, written: 1, mismatch: 0 });
    await writeFile(f.path(id), Buffer.alloc(ciphertext.length, 0));
    expect(await exportBackupPair(db, f.filesDir, f.driveDir, join(f.dbDir, secondDump), master, stubDump))
      .toMatchObject({ files: 1, unchanged: 1, mismatch: 0 });
    const manifest = JSON.parse(await readFile(join(f.driveDir, 'manifest.json'), 'utf8')) as Manifest;
    expect(manifest.files[0]).toMatchObject({ id, blobVersion: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(await readFile(backupBlobPath(f.driveDir, manifest.files[0]!))).toEqual(ciphertext);
    const destination = join(f.dbDir, 'restored');
    expect(await restoreAll(f.driveDir, destination, master)).toMatchObject({ restored: 1 });
    expect(await readFile(join(destination, company.companyId, id))).toEqual(ciphertext);
    expect(await restoreFile(f.driveDir, id, master)).toEqual(plain);
  } finally {
    await t.db.query('DELETE FROM public.files WHERE id = $1', [id]);
  }
});

it('retains a new database dump and records an unusable per-file key as a mismatch', async () => {
  const f = await setup();
  const id = await f.insert(t.db, 'synthetic file');
  const db = mockSnapshot(t.db, []);
  const unreadableKey: Db = { ...db, async query<T>(sql: string, params?: unknown[]) {
    const rows = await db.query<T>(sql, params);
    if (sql.includes('FROM public.files')) {
      return rows.map((row) => ({ ...row, enc: 'aesgcm-v1', key_id: randomUUID() }));
    }
    return rows;
  } };
  try {
    await exportBackupPair(db, f.filesDir, f.driveDir, join(f.dbDir, firstDump), master, stubDump);
    const manifest = join(f.driveDir, 'manifest.json');
    const previous = await readFile(manifest);
    const target = join(f.dbDir, secondDump);
    expect(await exportBackupPair(unreadableKey, f.filesDir, f.driveDir, target, master, stubDump))
      .toMatchObject({ mismatch: 1 });
    expect(await readFile(target, 'utf8')).toBe('simulated encrypted dump');
    expect(JSON.parse(await readFile(target + '.report.json', 'utf8'))).toMatchObject({ mismatch: [id], keyErrors: [id] });
    expect(await readFile(manifest)).toEqual(previous);
  } finally {
    await t.db.query('DELETE FROM public.files WHERE id = $1', [id]);
  }
});

it('retains the database dump and reports a sanitized per-file copy error', async () => {
  const f = await setup();
  const id = await f.insert(t.db, 'fixture file');
  const filePath = f.path(id);
  await rm(filePath);
  await mkdir(filePath);
  const target = join(f.dbDir, firstDump);
  try {
    const result = await exportBackupPair(mockSnapshot(t.db, []), f.filesDir, f.driveDir, target, master, stubDump);
    expect(result).toMatchObject({ mismatch: 1, copyErrorCodes: ['EISDIR'] });
    expect(await readFile(target, 'utf8')).toBe('simulated encrypted dump');
    const report = await readFile(target + '.report.json', 'utf8');
    expect(JSON.parse(report)).toMatchObject({ mismatch: [id], copyErrors: [{ id, code: 'EISDIR' }] });
    expect(report).not.toContain(filePath);
  } finally {
    await t.db.query('DELETE FROM public.files WHERE id = $1', [id]);
  }
});

it('retains database backups when Drive configuration or its catalogue fails', async () => {
  const f = await setup();
  const db = mockSnapshot(t.db, []);
  const unreadableCatalog: Db = { ...db, async query<T>(sql: string, params?: unknown[]) {
    if (sql.includes('public.company_file_keys')) {
      throw Object.assign(new Error('sensitive internal diagnostic'), { code: '42501' });
    }
    return db.query<T>(sql, params);
  } };
  for (const [reader, config, name, code] of [
    [db, null, firstDump, 'DRIVE_KEY_CONFIG'],
    [unreadableCatalog, master, secondDump, '42501'],
  ] as const) {
    const target = join(f.dbDir, name);
    await expect(exportBackupPair(reader, f.filesDir, f.driveDir, target, config, stubDump)).rejects.toMatchObject({ code });
    expect(await readFile(target, 'utf8')).toBe('simulated encrypted dump');
    expect(JSON.parse(await readFile(target + '.report.json', 'utf8'))).toMatchObject({ code, databaseDump: name });
  }
});

it('restores two dated pairs with changed, removed, and added files', async () => {
  const f = await setup();
  const first = Buffer.from('first night bytes');
  const second = Buffer.from('second night bytes');
  const changed = await f.insert(t.db, first.toString());
  const removed = await f.insert(t.db, 'removed on second night');
  let added: string | undefined;
  try {
    const db = mockSnapshot(t.db, []);
    const select = async (name: string) => {
      const manifestPath = join(f.dbDir, name + '.manifest.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Manifest;
      expect(manifest.databaseDump).toBe(name);
      return { manifestPath, manifest };
    };
    await exportBackupPair(db, f.filesDir, f.driveDir, join(f.dbDir, firstDump), master, stubDump);
    // Simulate the latest paired backup produced before dated manifests were introduced.
    await rm(join(f.dbDir, firstDump + '.manifest.json'), { force: true });
    await writeFile(f.path(changed), second);
    await t.db.query('UPDATE public.files SET bytes = $2, sha256 = $3 WHERE id = $1', [changed, second.length, sha(second)]);
    await t.db.query('DELETE FROM public.files WHERE id = $1', [removed]);
    await rm(f.path(removed));
    added = await f.insert(t.db, 'added on second night');
    await exportBackupPair(db, f.filesDir, f.driveDir, join(f.dbDir, secondDump), master, stubDump);

    expect(await readFile(join(f.dbDir, secondDump + '.manifest.json'))).toEqual(await readFile(join(f.driveDir, 'manifest.json')));
    const dst = join(f.dbDir, 'restored');
    for (const [name, body, otherId] of [[secondDump, second, added], [firstDump, first, removed]] as const) {
      const { manifestPath, manifest } = await select(name);
      expect(manifest.files.map((file) => file.id).sort()).toEqual([changed, otherId].sort());
      expect(await restoreAll(f.driveDir, dst, master, manifestPath)).toMatchObject({ files: 2, restored: 2, present: 0 });
      expect(await readFile(join(dst, company.companyId, changed))).toEqual(body);
    }
    expect(await readFile(join(dst, company.companyId, added), 'utf8')).toBe('added on second night');
  } finally {
    await t.db.query('DELETE FROM public.files WHERE id = $1 OR id = $2 OR id = $3', [changed, removed, added ?? removed]);
  }
});


it('rolls back an invalid exported snapshot before running the dump or reading Drive', async () => {
  const f = await setup();
  const events: string[] = [];
  const db = mockSnapshot(t.db, events);
  const invalidSnapshot: Db = { ...db, async query<T>(): Promise<T[]> {
    return [{ snapshot: 'invalid' }] as T[];
  } };
  const dump: DumpSnapshot = async () => { throw new Error('unexpected dump'); };
  await expect(exportBackupPair(invalidSnapshot, f.filesDir, f.driveDir, join(f.dbDir, firstDump), master, dump))
    .rejects.toThrow('backup_snapshot_failed');
  expect(events).toEqual(['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', 'ROLLBACK']);
  expect(await readdir(f.dbDir)).toEqual([]);
  expect(await readdir(f.driveDir)).toEqual([]);
});

it.skipIf(!process.env.TEST_DATABASE_URL)('keeps dump and Drive metadata on the same PG16 snapshot across committed inserts and deletes', async () => {
  const f = await setup();
  const before = await f.insert(t.db, 'before the snapshot');
  const observer = await openAdminDb(t.url!);
  let after: string | null = null;
  try {
    await exportBackupPair(t.db, f.filesDir, f.driveDir, join(f.dbDir, firstDump), master, async (snapshot, out) => {
      // A concurrent writer commits before the dump reader imports the token.
      await observer.query('DELETE FROM public.files WHERE id = $1', [before]);
      after = await f.insert(observer, 'after the snapshot');
      expect(snapshot).toMatch(/^[0-9A-F]+-[0-9A-F]+-[0-9]+$/i);
      await observer.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      try {
        await observer.exec(`SET TRANSACTION SNAPSHOT '${snapshot}'`);
        const rows = await observer.query<{ id: string }>('SELECT id FROM public.files ORDER BY id');
        expect(rows).toEqual([{ id: before }]);
      } finally {
        await observer.exec('ROLLBACK');
      }
      await writeFile(out, 'simulated encrypted bytes for the imported snapshot', { flag: 'wx' });
    });
    const manifest = JSON.parse(await readFile(join(f.driveDir, 'manifest.json'), 'utf8')) as Manifest;
    expect(manifest.files.map((entry) => entry.id)).toEqual([before]);
    expect(await t.db.query('SELECT id FROM public.files ORDER BY id')).toEqual([{ id: after }]);
  } finally {
    await observer.close();
    if (after) await t.db.query('DELETE FROM public.files WHERE id = $1', [after]);
  }
});
