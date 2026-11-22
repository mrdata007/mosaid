import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openPglite, type Db } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { createTestDb, MIGRATIONS_DIR } from '../src/testing.js';

let dir: string;
let db: Db;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'db-migrate-'));
  db = await openPglite();
});

afterEach(async () => {
  await db.close();
});

async function tableExists(name: string): Promise<boolean> {
  const rows = await db.query<{ r: string | null }>('SELECT to_regclass($1)::text AS r', [name]);
  return rows[0]?.r != null;
}

describe('migrate', () => {
  it('applies files in order and returns their versions; second call applies nothing', async () => {
    writeFileSync(join(dir, '0002_b.sql'), 'CREATE TABLE b (id int);\n');
    writeFileSync(join(dir, '0001_a.sql'), 'CREATE TABLE a (id int);\n');

    expect(await migrate(db, dir)).toEqual(['0001', '0002']);
    expect(await migrate(db, dir)).toEqual([]);

    const rows = await db.query<{ version: string; name: string; checksum: string }>(
      'SELECT version, name, checksum FROM schema_migrations ORDER BY version',
    );
    expect(rows.map((r) => [r.version, r.name])).toEqual([
      ['0001', 'a'],
      ['0002', 'b'],
    ]);
    expect(rows[0]?.checksum).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a broken file rejects; earlier files stay applied and nothing from the broken file exists', async () => {
    writeFileSync(join(dir, '0001_a.sql'), 'CREATE TABLE a (id int);\n');
    writeFileSync(join(dir, '0002_b.sql'), 'CREATE TABLE b (id int);\nCREATE TABLE oops (;\n');

    await expect(migrate(db, dir)).rejects.toThrow();

    expect(await tableExists('a')).toBe(true);
    expect(await tableExists('b')).toBe(false);
    const versions = await db.query<{ version: string }>('SELECT version FROM schema_migrations ORDER BY version');
    expect(versions.map((r) => r.version)).toEqual(['0001']);
  });

  it('an applied file edited afterwards rejects with migration_changed', async () => {
    writeFileSync(join(dir, '0001_a.sql'), 'CREATE TABLE a (id int);\n');
    await migrate(db, dir);
    writeFileSync(join(dir, '0001_a.sql'), 'CREATE TABLE a (id int, x int);\n');

    await expect(migrate(db, dir)).rejects.toThrow('migration_changed');
  });

  it('upgrades only known L2 previews, preserving installation dates and the later settlement filer', async () => {
    const t = await createTestDb();
    const installed = (version: string) => t.db.query<{ checksum: string; installed: string }>(
      'SELECT checksum, applied_at::text AS installed FROM schema_migrations WHERE version = $1', [version],
    );
    const filer = () => t.db.query("SELECT pg_get_functiondef('app.declare_vat_return_once(uuid,integer,integer)'::regprocedure) AS definition");
    try {
      const finalFiler = await filer();
      for (const [version, previews] of [
        ['0324', ['52ec02d34533903b2b352ccf9b6487499f128f5d128fca1c9d3d0ccf17c6ac0f',
                  'a600102e6d0125c2f50c00866e8d0b9bf80e7133171daf8a15f454612ddd1235']],
        ['0325', ['064d1ce8655e3d72c9b6688a93688e739b8bb6905ace22089e2018481bb91266']],
      ] as const) {
        const current = await installed(version);
        const setChecksum = (hash: string) => t.db.query('UPDATE schema_migrations SET checksum=$2 WHERE version=$1', [version, hash]);
        for (const preview of previews) {
          await setChecksum(preview);
          expect(await migrate(t.db, MIGRATIONS_DIR)).toEqual([version]);
          expect(await installed(version)).toEqual(current);
          expect(await migrate(t.db, MIGRATIONS_DIR)).toEqual([]);
        }
        await setChecksum('0'.repeat(64));
        await expect(migrate(t.db, MIGRATIONS_DIR)).rejects.toThrow('migration_changed');
        await setChecksum(current[0]!.checksum);
      }
      expect(await filer()).toEqual(finalFiler);
    } finally {
      await t.db.close();
    }
  });

  it('CRLF line endings are not treated as a change', async () => {
    writeFileSync(join(dir, '0001_a.sql'), 'CREATE TABLE a (id int);\nCREATE TABLE c (id int);\n');
    await migrate(db, dir);
    writeFileSync(join(dir, '0001_a.sql'), 'CREATE TABLE a (id int);\r\nCREATE TABLE c (id int);\r\n');

    expect(await migrate(db, dir)).toEqual([]);
  });
});

describe('createTestDb session context', () => {
  it('app.current_user_id() is NULL with no setting and equals the asUser uuid', async () => {
    const t = await createTestDb();
    try {
      const userId = '11111111-1111-4111-8111-111111111111';
      const companyId = '22222222-2222-4222-8222-222222222222';
      const deviceId = '33333333-3333-4333-8333-333333333333';

      const none = await t.asAdmin((q) => q<{ u: string | null }>('SELECT app.current_user_id()::text AS u'));
      expect(none[0]?.u).toBeNull();

      const inside = await t.asUser({ userId, companyId, deviceId }, (q) =>
        q<{ u: string | null; d: string | null; r: string }>(
          'SELECT app.current_user_id()::text AS u, app.current_device_id()::text AS d, current_user AS r',
        ),
      );
      expect(inside[0]).toEqual({ u: userId, d: deviceId, r: 'app_user' });

      const noDevice = await t.asUser({ userId, companyId }, (q) =>
        q<{ d: string | null }>('SELECT app.current_device_id()::text AS d'),
      );
      expect(noDevice[0]?.d).toBeNull();

      // Nothing leaks out of the asUser transaction.
      const after = await t.asAdmin((q) =>
        q<{ u: string | null; r: string }>('SELECT app.current_user_id()::text AS u, current_user AS r'),
      );
      expect(after[0]?.u).toBeNull();
      expect(after[0]?.r).not.toBe('app_user');
    } finally {
      await t.db.close();
    }
  });

  it('asUser rolls back when fn throws', async () => {
    const t = await createTestDb();
    // Unique name, dropped in finally: on a shared TEST_DATABASE_URL nothing is left behind
    // (a leftover table without RLS would also trip rls-meta on the next run).
    const table = `public.tmp_rb_${randomUUID().replace(/-/g, '')}`;
    try {
      await t.asAdmin((q) => q(`CREATE TABLE ${table} (id int)`));
      await t.asAdmin((q) => q(`GRANT INSERT ON ${table} TO app_user`));
      await expect(
        t.asUser({ userId: '11111111-1111-4111-8111-111111111111', companyId: '22222222-2222-4222-8222-222222222222' }, async (q) => {
          await q(`INSERT INTO ${table} VALUES (1)`);
          throw new Error('stop');
        }),
      ).rejects.toThrow('stop');
      const rows = await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`));
      expect(rows[0]?.n).toBe(0);
    } finally {
      await t.asAdmin((q) => q(`DROP TABLE IF EXISTS ${table}`));
      const left = await t.asAdmin((q) =>
        q<{ n: number }>(`SELECT count(*)::int AS n FROM pg_class WHERE relname LIKE 'tmp_rb%' AND relkind = 'r'`),
      );
      await t.db.close();
      expect(left[0]?.n).toBe(0);
    }
  });

  it('roles from 0001: app_user is NOLOGIN NOBYPASSRLS; app_owner exists', async () => {
    const t = await createTestDb();
    try {
      const rows = await t.asAdmin((q) =>
        q<{ rolname: string; rolcanlogin: boolean; rolbypassrls: boolean }>(
          `SELECT rolname, rolcanlogin, rolbypassrls FROM pg_roles WHERE rolname IN ('app_owner','app_user') ORDER BY rolname`,
        ),
      );
      expect(rows).toEqual([
        { rolname: 'app_owner', rolcanlogin: false, rolbypassrls: false },
        { rolname: 'app_user', rolcanlogin: false, rolbypassrls: false },
      ]);
    } finally {
      await t.db.close();
    }
  });
});
