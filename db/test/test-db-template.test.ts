// The migrated-once test database (test-db-template.ts): the cache key follows the migrations, the
// saved PGlite copy holds the migrated data, a lock left by a dead builder does not block, and each
// createTestDb() is its own independent, fully migrated copy. Invented tables only.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openPglite } from '../src/db.js';
import { migrationsKey, pgliteCachePath, pgliteTemplate } from '../src/test-db-template.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb } from '../src/testing.js';

const temps: string[] = [];
function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temps.push(d);
  return d;
}
function migrations(files: Record<string, string>): string {
  const d = tempDir('tpl-mig-');
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(d, name), sql);
  return d;
}
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

describe('cache key', () => {
  it('changes with a file name or content, and is stable otherwise', async () => {
    const a = migrations({ '0001_x.sql': 'CREATE TABLE x (id int);' });
    const same = migrations({ '0001_x.sql': 'CREATE TABLE x (id int);' });
    const content = migrations({ '0001_x.sql': 'CREATE TABLE x (id bigint);' });
    const renamed = migrations({ '0001_y.sql': 'CREATE TABLE x (id int);' });
    const added = migrations({ '0001_x.sql': 'CREATE TABLE x (id int);', '0002_z.sql': 'SELECT 1;' });
    expect(await migrationsKey(same)).toBe(await migrationsKey(a));
    for (const other of [content, renamed, added]) expect(await migrationsKey(other)).not.toBe(await migrationsKey(a));
  });
});

describe('PGlite saved data directory', () => {
  let before: string | undefined;
  let cache: string;
  beforeEach(() => {
    before = process.env.TEST_DB_CACHE_DIR;
    cache = tempDir('tpl-cache-');
    process.env.TEST_DB_CACHE_DIR = cache;
  });
  afterEach(() => {
    if (before === undefined) delete process.env.TEST_DB_CACHE_DIR;
    else process.env.TEST_DB_CACHE_DIR = before;
  });

  it('is migrated once, saved to the cache folder, and opens as a migrated database', async () => {
    const dir = migrations({ '0001_widgets.sql': 'CREATE TABLE widgets (id int PRIMARY KEY); INSERT INTO widgets VALUES (7);' });
    const blob = await pgliteTemplate(dir);
    expect(readdirSync(cache)).toEqual([basename(await pgliteCachePath(dir))]);

    const db = await openPglite({ loadDataDir: blob });
    try {
      expect(await db.query('SELECT id FROM widgets')).toEqual([{ id: 7 }]);
      expect(await db.query('SELECT version FROM public.schema_migrations')).toEqual([{ version: '0001' }]);
    } finally {
      await db.close();
    }
  });

  it('a lock left by a builder that is gone is cleared, then the copy is built', async () => {
    const dir = migrations({ '0001_bolts.sql': 'CREATE TABLE bolts (id int); INSERT INTO bolts VALUES (1), (2);' });
    const lock = `${await pgliteCachePath(dir)}.lock`;
    mkdirSync(lock);
    writeFileSync(join(lock, 'pid'), '2147483646'); // no such process
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);

    const db = await openPglite({ loadDataDir: await pgliteTemplate(dir) });
    try {
      expect(await db.query('SELECT count(*)::int AS n FROM bolts')).toEqual([{ n: 2 }]);
    } finally {
      await db.close();
    }
    expect(existsSync(lock)).toBe(false);
    expect(existsSync(await pgliteCachePath(dir))).toBe(true);
  });
});

describe('createTestDb copies', () => {
  let one: TestDb | undefined;
  let two: TestDb | undefined;
  beforeAll(async () => {
    one = await createTestDb();
    two = await createTestDb();
  });
  afterAll(async () => {
    await one?.db.close();
    await two?.db.close();
  });

  it('are fully migrated and independent of each other', async () => {
    if (!one || !two) throw new Error('setup failed');
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => /^\d{4}_[A-Za-z0-9_-]+\.sql$/.test(f)).length;
    for (const t of [one, two]) {
      const [row] = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM public.schema_migrations'));
      expect(row!.n).toBe(files);
    }
    await one.asAdmin((q) => q('CREATE TABLE public.only_in_one (id int)'));
    const [seen] = await two.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM pg_class WHERE relname = 'only_in_one'`));
    expect(seen!.n).toBe(0);
  });

  // PGlite has no JIT compiler; a real server has it on by default.
  it.skipIf(!process.env.TEST_DATABASE_URL)('run with JIT off, as in production (deploy/docker-compose.prod.yml)', async () => {
    const [row] = await two!.asAdmin((q) => q<{ jit: string }>('SHOW jit'));
    expect(row!.jit).toBe('off');
  });
});
