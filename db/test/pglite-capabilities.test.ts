// Go / no-go for PGlite: these tests check PGlite itself, not our code.
// If any of them fails, the harness must move to Docker postgres:16 (see README).
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let pg: PGlite;

async function count(sql: string): Promise<number> {
  const res = await pg.query<{ n: number }>(sql);
  return Number(res.rows[0]?.n);
}

beforeAll(async () => {
  pg = await PGlite.create();
  await pg.exec(`
    CREATE ROLE t_user NOLOGIN;
    CREATE TABLE t (id int, tenant text);
    INSERT INTO t VALUES (1, 'a'), (2, 'b');
    ALTER TABLE t ENABLE ROW LEVEL SECURITY;
    CREATE POLICY t_tenant ON t TO t_user USING (tenant = current_setting('app.tenant', true));
    GRANT SELECT ON t TO t_user;
  `);
});

afterAll(async () => {
  await pg.close();
});

describe('PGlite capabilities', () => {
  it('reports a server_version', async () => {
    const res = await pg.query<{ server_version: string }>('SHOW server_version');
    const version = res.rows[0]?.server_version;
    console.log(`PGlite server_version = ${version}`);
    expect(version).toMatch(/^\d+/);
  });

  it('SET LOCAL ROLE + set_config(..., true) applies RLS inside the transaction and does not leak', async () => {
    const inside = await pg.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE t_user');
      await tx.query(`SELECT set_config('app.tenant', 'a', true)`);
      const res = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM t');
      return Number(res.rows[0]?.n);
    });
    expect(inside).toBe(1);
    expect(await count('SELECT count(*)::int AS n FROM t')).toBe(2);
    const who = await pg.query<{ u: string }>('SELECT current_user AS u');
    expect(who.rows[0]?.u).not.toBe('t_user');
    const setting = await pg.query<{ s: string | null }>(`SELECT current_setting('app.tenant', true) AS s`);
    expect(setting.rows[0]?.s ?? '').toBe('');
  });

  it('same role with no setting sees 0 rows', async () => {
    const inside = await pg.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE t_user');
      const res = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM t');
      return Number(res.rows[0]?.n);
    });
    expect(inside).toBe(0);
  });

  it('plpgsql raise exception rejects with the message', async () => {
    await pg.exec(`
      CREATE FUNCTION t_boom() RETURNS void LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'boom';
      END $$;
    `);
    await expect(pg.query('SELECT t_boom()')).rejects.toThrow(/boom/);
  });

  it('SECURITY DEFINER function called as t_user sees all rows', async () => {
    await pg.exec(`
      CREATE FUNCTION t_count_all() RETURNS int LANGUAGE sql SECURITY DEFINER
        SET search_path = public, pg_temp
        AS $$ SELECT count(*)::int FROM t $$;
      GRANT EXECUTE ON FUNCTION t_count_all() TO t_user;
    `);
    const n = await pg.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE t_user');
      const res = await tx.query<{ n: number }>('SELECT t_count_all() AS n');
      return Number(res.rows[0]?.n);
    });
    expect(n).toBe(2);
  });

  it('gen_random_uuid() returns a uuid', async () => {
    const res = await pg.query<{ u: string }>('SELECT gen_random_uuid()::text AS u');
    expect(res.rows[0]?.u).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('percentile_cont(0.5) over 1,2,4 = 2', async () => {
    const res = await pg.query<{ m: number }>(
      'SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY x) AS m FROM (VALUES (1), (2), (4)) v(x)',
    );
    expect(Number(res.rows[0]?.m)).toBe(2);
  });

  it('UNIQUE NULLS NOT DISTINCT rejects a second (1, NULL)', async () => {
    await pg.exec('CREATE TABLE t_nnd (a int, b int, UNIQUE NULLS NOT DISTINCT (a, b))');
    await pg.query('INSERT INTO t_nnd VALUES (1, NULL)');
    await expect(pg.query('INSERT INTO t_nnd VALUES (1, NULL)')).rejects.toThrow(/duplicate key|unique/i);
  });
});
