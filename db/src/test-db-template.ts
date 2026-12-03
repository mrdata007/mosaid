// Test speed-up: the migrated database is built ONCE and copied for each test database, instead of
// replaying every migration in every test file.
// - Real Postgres (TEST_DATABASE_URL): a template database erp_tpl_<hash>, built under an advisory
//   lock so parallel workers build it once; each test database is CREATE DATABASE ... TEMPLATE it.
// - PGlite: one migrated PGlite saved with dumpDataDir() to a file in the OS temp folder (lock file
//   so parallel workers build it once); each test PGlite starts from it with loadDataDir.
// The hash covers every file of the migrations folder (names + contents), the migrator's source and
// this file, so any change to them builds a new copy. Only the default migrations folder is cached;
// TEST_DB_CACHE=off turns all of this off (each test database is migrated from empty, as before).
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPg, openPglite } from './db.js';
import { unmockedMigrate } from './migrate.js';

export function templateCacheOff(): boolean {
  return process.env.TEST_DB_CACHE === 'off';
}

async function readOrEmpty(path: string): Promise<Buffer> {
  try {
    return await readFile(path);
  } catch {
    return Buffer.alloc(0);
  }
}

const keyMemo = new Map<string, Promise<string>>();

/** sha256 (hex) of the migrations folder (sorted names + contents) plus the migrator and this file. */
export function migrationsKey(dir: string): Promise<string> {
  let p = keyMemo.get(dir);
  if (!p) {
    p = (async () => {
      const h = createHash('sha256');
      for (const name of (await readdir(dir)).sort()) {
        h.update(`${name}\0`);
        h.update(await readFile(join(dir, name)));
        h.update('\0');
      }
      for (const own of ['./migrate.ts', './test-db-template.ts']) {
        h.update(own);
        h.update(await readOrEmpty(fileURLToPath(new URL(own, import.meta.url))));
      }
      return h.digest('hex');
    })();
    keyMemo.set(dir, p);
    p.catch(() => keyMemo.delete(dir));
  }
  return p;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------------------------
// Real Postgres: template database
// ---------------------------------------------------------------------------------------------

const pgMemo = new Map<string, Promise<string>>();

/** Name of the migrated template database on the server behind `adminUrl` (built when missing). */
export function pgTemplate(adminUrl: string, dir: string): Promise<string> {
  const memoKey = `${adminUrl}\0${dir}`;
  let p = pgMemo.get(memoKey);
  if (!p) {
    p = buildPgTemplate(adminUrl, dir);
    pgMemo.set(memoKey, p);
    p.catch(() => pgMemo.delete(memoKey));
  }
  return p;
}

/** Forget the template name (it was dropped under us, e.g. by a run with other migrations). */
export function forgetPgTemplate(adminUrl: string, dir: string): void {
  pgMemo.delete(`${adminUrl}\0${dir}`);
}

async function buildPgTemplate(adminUrl: string, dir: string): Promise<string> {
  const name = `erp_tpl_${(await migrationsKey(dir)).slice(0, 12)}`;
  const admin = await openPg(adminUrl);
  try {
    await admin.query('SELECT pg_advisory_lock(hashtext($1))', ['erp_test_template']);
    try {
      const [row] = await admin.query<{ datistemplate: boolean }>('SELECT datistemplate FROM pg_database WHERE datname = $1', [name]);
      if (row?.datistemplate) return name;
      // Left half-built by a crashed run (only finished templates are marked): build it again.
      if (row) await admin.exec(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.exec(`CREATE DATABASE ${name}`);
      const u = new URL(adminUrl);
      u.pathname = `/${name}`;
      try {
        const db = await openPg(u.toString());
        try {
          await unmockedMigrate(db, dir);
        } finally {
          await db.close();
        }
        // No session may stay on a template (CREATE DATABASE ... TEMPLATE refuses then): refuse new
        // connections, then end any that is left.
        await admin.exec(`ALTER DATABASE ${name} WITH ALLOW_CONNECTIONS false IS_TEMPLATE true`);
        await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [name]);
      } catch (err) {
        await admin.exec(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
        throw err;
      }
      // Older templates (other migrations) are no longer needed here. Only erp_tpl_* names.
      const old = await admin.query<{ datname: string }>(
        `SELECT datname FROM pg_database WHERE datname LIKE 'erp\\_tpl\\_%' AND datname ~ '^erp_tpl_[0-9a-f]{12}$' AND datname <> $1`,
        [name],
      );
      for (const { datname } of old) {
        try {
          await admin.exec(`ALTER DATABASE ${datname} IS_TEMPLATE false`);
          await admin.exec(`DROP DATABASE IF EXISTS ${datname} WITH (FORCE)`);
        } catch {
          // Another run may still be copying it; leave it.
        }
      }
      return name;
    } finally {
      await admin.query('SELECT pg_advisory_unlock(hashtext($1))', ['erp_test_template']);
    }
  } finally {
    await admin.close();
  }
}

// ---------------------------------------------------------------------------------------------
// PGlite: saved data directory
// ---------------------------------------------------------------------------------------------

function cacheDir(): string {
  return process.env.TEST_DB_CACHE_DIR || join(tmpdir(), 'moussaid-test-db');
}

async function pgliteVersion(): Promise<string> {
  const pkg = await readOrEmpty(fileURLToPath(new URL('../node_modules/@electric-sql/pglite/package.json', import.meta.url)));
  try {
    return String((JSON.parse(pkg.toString('utf8')) as { version?: unknown }).version ?? 'unknown');
  } catch {
    return 'unknown';
  }
}

async function readIfExists(path: string): Promise<Buffer | undefined> {
  try {
    return await readFile(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** A lock left by a builder that died (process gone, or older than 30 minutes) is removed. */
async function clearStaleLock(lock: string): Promise<void> {
  try {
    const info = await stat(lock);
    const pid = Number((await readOrEmpty(join(lock, 'pid'))).toString('utf8'));
    const ageMs = Date.now() - info.mtimeMs;
    const dead = Number.isInteger(pid) && pid > 0 ? !alive(pid) && ageMs > 2_000 : ageMs > 60_000;
    if (dead || ageMs > 30 * 60_000) await rm(lock, { recursive: true, force: true });
  } catch {
    // gone already
  }
}

async function tryLock(lock: string): Promise<boolean> {
  try {
    await mkdir(lock);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  }
  await writeFile(join(lock, 'pid'), String(process.pid));
  return true;
}

let pgliteMemo: { key: string; blob: Promise<Blob> } | undefined;

async function pgliteKey(dir: string): Promise<string> {
  return createHash('sha256').update(`${await migrationsKey(dir)}\0pglite ${await pgliteVersion()}`).digest('hex').slice(0, 16);
}

/** Where the saved PGlite data directory for this migrations folder lives (its lock: `<path>.lock`). */
export async function pgliteCachePath(dir: string): Promise<string> {
  return join(cacheDir(), `pglite-${await pgliteKey(dir)}.tar`);
}

/** The migrated PGlite data directory (uncompressed tar) to start each test PGlite from. */
export async function pgliteTemplate(dir: string): Promise<Blob> {
  const key = await pgliteKey(dir);
  if (pgliteMemo?.key !== key) {
    const blob = loadOrBuildPglite(dir, key);
    pgliteMemo = { key, blob };
    blob.catch(() => {
      if (pgliteMemo?.blob === blob) pgliteMemo = undefined;
    });
  }
  return pgliteMemo.blob;
}

async function loadOrBuildPglite(dir: string, key: string): Promise<Blob> {
  const folder = cacheDir();
  await mkdir(folder, { recursive: true });
  const file = join(folder, `pglite-${key}.tar`);
  const lock = `${file}.lock`;
  for (;;) {
    const hit = await readIfExists(file);
    if (hit) {
      const now = new Date();
      await utimes(file, now, now).catch(() => undefined); // last use, for the cleanup below
      return new Blob([new Uint8Array(hit)]);
    }
    if (await tryLock(lock)) {
      try {
        const again = await readIfExists(file);
        if (again) return new Blob([new Uint8Array(again)]);
        const db = await openPglite();
        let bytes: Uint8Array<ArrayBuffer>;
        try {
          await unmockedMigrate(db, dir);
          bytes = new Uint8Array(await (await db.dumpDataDir!()).arrayBuffer());
        } finally {
          await db.close();
        }
        const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
        await writeFile(tmp, bytes);
        await rename(tmp, file);
        // Copies for other migrations (other branches on this computer) unused for 2 days are
        // removed, and leftovers of crashed writes. Only our own pglite-* names.
        for (const name of await readdir(folder)) {
          const old = /^pglite-[0-9a-f]{16}\.tar$/.test(name) && name !== `pglite-${key}.tar` ? 2 * 24 * 3_600_000
            : /^pglite-[0-9a-f]{16}\.tar\.\d+\.[0-9a-f]{8}\.tmp$/.test(name) ? 3_600_000 : undefined;
          if (/^pglite-[0-9a-f]{16}\.tar\.lock$/.test(name) && name !== `pglite-${key}.tar.lock`) await clearStaleLock(join(folder, name));
          if (old === undefined) continue;
          const path = join(folder, name);
          const info = await stat(path).catch(() => undefined);
          if (info && Date.now() - info.mtimeMs > old) await rm(path, { force: true }).catch(() => undefined);
        }
        return new Blob([bytes]);
      } finally {
        await rm(lock, { recursive: true, force: true });
      }
    }
    await clearStaleLock(lock);
    await sleep(250);
  }
}
