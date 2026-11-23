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

  it('requires the Phase 1 UBL reader before applying the ledger sales override', async () => {
    writeFileSync(join(dir, '0324_sales_vat_exemptions.sql'), 'CREATE TABLE sales_override (id int);');
    writeFileSync(join(dir, '0543_sales_invoice_vat_evidence.sql'), 'CREATE TABLE issued_evidence (id int);');
    await expect(migrate(db, dir)).rejects.toThrow('0324 requires 0542_invoice_ubl_source');
    expect(await db.query('SELECT version FROM schema_migrations')).toEqual([]);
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
                  'a600102e6d0125c2f50c00866e8d0b9bf80e7133171daf8a15f454612ddd1235',
                  '16f81d287e0c9ae21aa28992da92f3ce363008c5c2ec8343d98d508acc58517d',
                  '81435d0890a0e5f911bba20a67ee68e6b4d36b8aea1e14b7aae7fc256178e78d']],
        ['0325', ['064d1ce8655e3d72c9b6688a93688e739b8bb6905ace22089e2018481bb91266',
                  'eeb5449acba0ad9624c97aee7091bdb1bbbdc7c1c06afa3bcd48753edb3de280']],
        ['0326', ['20377ff810419ab7b5ea9b9c2bb90139c23708b84810de118c7fc42d43959a61',
                  '4a08362f20abb4759546369669982403269cc47262252a483914a9966a400db0']],
        // 0327-0329: the first previews, then each former head of PR 9 (1d63d256, 862c0a66, 9bc84e07,
        // 794ccdad and 27548d92 share some files).
        ['0327', ['aaf25821c8ff9d11f8161764604c43fcf5e38136ab1d012add212c12cd5eebd5',
                  'a1c69036e1ff2aca1a1047cd4c2e7209c92da43732edd6e6917f29551221ff2e',
                  '79c4a6bb477408f7998621a98b31ecf5946b18354bbf1d91bdfde68069e2d8e9']],
        ['0328', ['39bd817d200cbbf267f6d7228213ac09c136753e92015c6a2ed0affd86380d9f',
                  '5b474e9cfd278b78342cfefed05b06ea664b8774b2feeffdf1bf87388dc4b931',
                  '509f766d7fe3a9e534b2a478251fea94389ea332220080d29bb909cbe2a0ab96',
                  '3bc481722d978a54618ed1404100c15c5156ebf425b94000afee61fd7dd5a6b1']],
        ['0329', ['b15bc95bd2c9fba619c1cafaeeb6442dac701606934037947505988e0c58a2e8',
                  '91c9442e24ec12f32775cc069d4c5c1dab6881cf25584fa9347256aa137d14a3',
                  '637b0f8117a1272f83431e7df044d79c780e6c42193ba6c5fd78a6e003ebb410',
                  'f6f14122ea4ec5ec0ebfcb7af3a2dd82b5cb8ee7fd23091eb1699a9a74ee6b7d',
                  'b3f378ffaa68844adc6b2c672b641e867d3ea1189b408517cbfb03a471997989']],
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
