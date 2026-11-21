// 0224: app.produced_item_ids() — the items that EVER had a production run (a production_output movement)
// plus the items products point at now; the caller's company only; app_user may run it (definer).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, type SeededCatalog, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let cat: SeededCatalog;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  cat = await seedCatalog(t, A.companyId);
});
afterAll(async () => {
  await t.db.close();
});

const ids = (c: SeededCompany) =>
  t.asUser({ userId: c.userIds.owner, companyId: c.companyId, deviceId: c.deviceId }, (q) => q<{ id: string }>(`SELECT x::text AS id FROM app.produced_item_ids() x`)).then((r) => r.map((x) => x.id).sort());

describe('app.produced_item_ids', () => {
  it('a product link counts; a production_output counts even after the link moves; other companies see nothing; grants', async () => {
    expect(await ids(A)).toEqual([]);
    const product = (
      await t.asAdmin((q) => q<{ id: string }>(`INSERT INTO products (company_id, name, photo_path, stock_item_id) VALUES ($1, 'Table', 'p/t.jpg', $2) RETURNING id::text AS id`, [A.companyId, cat.screw]))
    )[0]!.id;
    expect(await ids(A)).toEqual([cat.screw]);
    // A run once put WOOD into stock (as the run close does), then the product moved to SCREW only.
    await t.asAdmin(async (q) => {
      await q(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)`, [A.companyId, A.userIds.owner]);
      await q(`SELECT app._post_stock_movement($1, $2, NULL, 'production_output', 1, 5000, 'production_run', $3)`, [cat.wood, cat.warehouse, randomUUID()]);
    });
    expect(await ids(A)).toEqual([cat.screw, cat.wood].sort());
    await t.asAdmin((q) => q(`UPDATE products SET stock_item_id = NULL WHERE id = $1`, [product]));
    expect(await ids(A)).toEqual([cat.wood]);
    expect(await ids(B)).toEqual([]);
    const g = await t.asAdmin((q) =>
      q<{ app_user: boolean; definer: boolean; owner: string; pub: boolean }>(
        `SELECT has_function_privilege('app_user', 'app.produced_item_ids()', 'EXECUTE') AS app_user,
                has_function_privilege('public', 'app.produced_item_ids()', 'EXECUTE') AS pub,
                p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS owner
           FROM pg_proc p WHERE p.oid = 'app.produced_item_ids()'::regprocedure`,
      ),
    );
    expect(g).toEqual([{ app_user: true, pub: false, definer: true, owner: 'app_owner' }]);
  });
});
