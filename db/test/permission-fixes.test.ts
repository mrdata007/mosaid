// Migration 0017: production.confirm requires stock.post (confirming a usage line posts stock),
// and set_company_cost_basis(NULL) raises our own code.
import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPglite } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { PERMISSIONS } from '../src/permissions.js';
import { seedCatalog, seedCompany, seedProduction, type Role, type SeededCatalog, type SeededCompany, type SeededProduction } from '../src/seed.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let cat: SeededCatalog;
let prod: SeededProduction;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  cat = await seedCatalog(t, A.companyId);
  prod = await seedProduction(t, A.companyId);
  await t.asUser(ctx('owner'), (q) =>
    q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10, 120000, 'test', NULL)`, [cat.wood, cat.warehouse]),
  );
});

afterAll(async () => {
  await t.db.close();
});

function ctx(role: Role): UserCtx {
  return { userId: A.userIds[role], companyId: A.companyId };
}

describe('production.confirm requires stock.post', () => {
  it('catalogue (TS and DB) lists stock.post under production.confirm', async () => {
    expect(PERMISSIONS.find((p) => p.code === 'production.confirm')!.requires).toContain('stock.post');
    const rows = await t.asAdmin((q) =>
      q<{ requires: string[] }>(`SELECT requires FROM permissions WHERE code = 'production.confirm'`),
    );
    expect(rows[0]!.requires).toContain('stock.post');
  });

  it('no role in the database holds production.confirm without stock.post', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ n: number }>(
        `SELECT count(*)::int AS n FROM role_permissions rp
          WHERE rp.permission_code = 'production.confirm'
            AND NOT EXISTS (SELECT 1 FROM role_permissions x
                             WHERE x.role_id = rp.role_id AND x.permission_code = 'stock.post')`,
      ),
    );
    expect(rows[0]!.n).toBe(0);
  });

  it('a custom role granted only production.confirm gets stock.post and confirms a usage line end-to-end', async () => {
    const owner = ctx('owner');
    const roleId = (
      await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.create_role('Chef atelier', NULL, false)::text AS id`))
    )[0]!.id;
    const final = (
      await t.asUser(owner, (q) => q<{ p: string[] }>(`SELECT app.set_role_permissions($1, ARRAY['production.confirm']) AS p`, [roleId]))
    )[0]!.p;
    expect(final).toEqual(['production.confirm', 'stock.post', 'stock.view_movements']);

    const chefId = await t.asAdmin(async (q) => {
      const u = await q<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Chef') RETURNING id::text AS id`);
      await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, u[0]!.id, roleId]);
      return u[0]!.id;
    });
    const chef: UserCtx = { userId: chefId, companyId: A.companyId };

    const run = (
      await t.asUser(owner, (q) => q<{ id: string }>('SELECT app.create_production_run($1, 1)::text AS id', [prod.product]))
    )[0]!.id;
    const usage = (
      await t.asUser(ctx('worker'), (q) =>
        q<{ id: string }>(`SELECT app.propose_material_usage($1, $2, $3, $4, 2, 'used', 'tap_count', $5)::text AS id`, [
          crypto.randomUUID(),
          run,
          cat.wood,
          cat.piece,
          prod.e1,
        ]),
      )
    )[0]!.id;

    const status = (
      await t.asUser(chef, (q) => q<{ s: string }>('SELECT app.confirm_material_usage($1, NULL)::text AS s', [usage]))
    )[0]!.s;
    expect(status).toBe('confirmed');

    const moves = await t.asAdmin((q) =>
      q<{ n: number }>(`SELECT count(*)::int AS n FROM stock_movements WHERE source_type = 'material_usage' AND source_id = $1`, [usage]),
    );
    expect(moves[0]!.n).toBe(1);
  });
});

describe('0017 backfill on a database already at 0016', () => {
  it('a role holding production.confirm without stock.post gets stock.post and stock.view_movements; others untouched', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'db-0017-'));
    for (const f of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql') && f < '0017')) {
      copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
    }
    const db = await openPglite();
    try {
      await migrate(db, dir);
      const rows = await db.query<{ c: string; r: string; o: string }>(
        `WITH c AS (INSERT INTO companies (name) VALUES ('Old') RETURNING id),
              r AS (INSERT INTO company_roles (company_id, name) SELECT id, 'Chef' FROM c RETURNING id, company_id),
              o AS (INSERT INTO company_roles (company_id, name) SELECT id, 'Autre' FROM c RETURNING id, company_id),
              p AS (INSERT INTO role_permissions (company_id, role_id, permission_code)
                      SELECT company_id, id, 'production.confirm' FROM r
                      UNION ALL SELECT company_id, id, 'production.draft' FROM o RETURNING 1)
         SELECT (SELECT id::text FROM c) AS c, (SELECT id::text FROM r) AS r, (SELECT id::text FROM o) AS o,
                (SELECT count(*) FROM p) AS n`,
      );
      const { r, o } = rows[0]!;
      for (const f of readdirSync(MIGRATIONS_DIR).filter((f) => f.startsWith('0017'))) {
        copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
      }
      expect(await migrate(db, dir)).toEqual(['0017']);
      const perms = async (id: string): Promise<string[]> =>
        (
          await db.query<{ c: string }>('SELECT permission_code AS c FROM role_permissions WHERE role_id = $1', [id])
        )
          .map((x) => x.c)
          .sort();
      expect(await perms(r)).toEqual(['production.confirm', 'stock.post', 'stock.view_movements']);
      expect(await perms(o)).toEqual(['production.draft']);
    } finally {
      await db.close();
    }
  });
});

describe('set_company_cost_basis(NULL)', () => {
  it('raises invalid_event, not a NOT NULL error', async () => {
    const B = await seedCompany(t, 'Atelier B');
    await expect(
      t.asUser({ userId: B.userIds.owner, companyId: B.companyId }, (q) => q('SELECT app.set_company_cost_basis(NULL)')),
    ).rejects.toThrow('invalid_event');
  });
});
