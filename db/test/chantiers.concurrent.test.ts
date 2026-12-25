// 0079, PG 16 ONLY (real parallel transactions; PGlite has one connection):
//   - a company's first chantiers, made by N callers at once: every one succeeds, ONE Drive root
//     'chantiers' and ONE year folder (ON CONFLICT on the folder indexes), N site folders, N stores
//   - N counts of the same site store at once, all "5": the level ends at 5 and exactly ONE
//     adjustment is posted (company share -> item costs -> level locks, then the difference)
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { seedCatalog, seedCompany, type SeededCatalog, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

const url = process.env.TEST_DATABASE_URL;
const CALLERS = 6;

describe.skipIf(!url)('chantiers under parallel callers (real Postgres)', () => {
  let t: TestDb;
  let A: SeededCompany;
  let cat: SeededCatalog;
  const conns: Db[] = [];

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedCompany(t, 'BTP parallèle');
    cat = await seedCatalog(t, A.companyId);
    for (let i = 0; i < CALLERS; i++) conns.push(await openPg(t.url as string));
  });
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
    await t?.db.close();
  });

  async function race(sqls: [string, unknown[]][]): Promise<PromiseSettledResult<string | null>[]> {
    await Promise.all(
      conns.map(async (c) => {
        await c.exec('BEGIN');
        await c.exec('SET LOCAL ROLE app_user');
        await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.owner, A.companyId]);
      }),
    );
    return Promise.allSettled(
      conns.map(async (c, i) => {
        try {
          const v = (await c.query<{ v: string | null }>(sqls[i]![0], sqls[i]![1]))[0]!.v;
          await c.exec('COMMIT');
          return v;
        } catch (e) {
          await c.exec('ROLLBACK');
          throw e;
        }
      }),
    );
  }

  it('first chantiers at once: all succeed, one Drive root, one year folder, one store each', async () => {
    const res = await race(
      conns.map((_, i) => [
        `SELECT app.create_chantier_once($1, NULL, $2, NULL, '{}'::jsonb, 'direct', NULL)::text AS v`,
        [randomUUID(), `Chantier parallèle ${i}`],
      ]),
    );
    expect(res.map((r) => r.status)).toEqual(Array(CALLERS).fill('fulfilled'));
    const n = await t.asAdmin((q) =>
      q<{ roots: number; years: number; sites: number; stores: number }>(
        `SELECT (SELECT count(*)::int FROM drive_folders WHERE company_id = $1 AND system_key = 'chantiers') AS roots,
                (SELECT count(*)::int FROM drive_folders y JOIN drive_folders r ON r.id = y.parent_id
                  WHERE r.company_id = $1 AND r.system_key = 'chantiers') AS years,
                (SELECT count(*)::int FROM chantiers WHERE company_id = $1) AS sites,
                (SELECT count(*)::int FROM locations WHERE company_id = $1 AND kind = 'site') AS stores`,
        [A.companyId],
      ),
    );
    expect(n[0]).toEqual({ roots: 1, years: 1, sites: CALLERS, stores: CALLERS });
  });

  it('N counts of "5" at once on a store holding 7: level 5, one adjustment of -2', async () => {
    const site = (
      await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) =>
        q<{ v: string }>(`SELECT app.create_chantier_once($1, NULL, 'Comptage', NULL, '{}'::jsonb, 'suivi', NULL)::text AS v`, [randomUUID()]),
      )
    )[0]!.v;
    const store = (await t.asAdmin((q) => q<{ id: string }>('SELECT site_location_id::text AS id FROM chantiers WHERE project_id = $1', [site])))[0]!.id;
    await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 7, 7000, 'test', NULL)`, [cat.wood, store]),
    );
    const res = await race(conns.map(() => [`SELECT app.site_stock_count_once($1, $2, $3, NULL, 5)::text AS v`, [randomUUID(), site, cat.wood]]));
    expect(res.map((r) => r.status)).toEqual(Array(CALLERS).fill('fulfilled'));
    const posted = res.map((r) => (r as PromiseFulfilledResult<string | null>).value).filter((v) => v !== null);
    expect(posted.length).toBe(1);
    const lv = await t.asAdmin((q) => q<{ q: string }>('SELECT qty_base::text AS q FROM stock_levels WHERE item_id = $1 AND location_id = $2', [cat.wood, store]));
    expect(lv[0]!.q).toBe('5.000');
    const adj = await t.asAdmin((q) =>
      q<{ q: string }>(`SELECT qty_base::text AS q FROM stock_movements WHERE location_id = $1 AND source_type = 'site_count'`, [store]),
    );
    expect(adj).toEqual([{ q: '-2.000' }]);
  });
});
