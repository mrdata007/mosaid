// Cash limits under two connections (PR 9 review R3-3). PGlite has one connection, so this runs
// only against a real Postgres (TEST_DATABASE_URL).
//
// MAD 45,000 of supplier cash is counted in October. A MAD 5,000 cash payment on Oct 15 is then
// fully recoverable; a MAD 5,000 advance dated Oct 10 would make it zero. Whatever the timing of
// the two transactions, the result must be the chronological one:
//   - the advance commits first  -> Oct 15 is assessed with it (nothing recoverable);
//   - Oct 15 commits first        -> the advance is refused (backdated_settlement), even when its
//                                    transaction began before Oct 15 was written.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { createTestDb, ledgerOn, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('cash limits on two connections (real Postgres)', () => {
  let t: TestDb;
  let one: Db;
  let two: Db;

  beforeAll(async () => {
    t = await createTestDb();
    one = await openPg(t.url as string);
    two = await openPg(t.url as string);
  });
  afterAll(async () => {
    await one?.close();
    await two?.close();
    await t?.db.close();
  });

  async function setup() {
    const c: InvoicingCo = await seedInvoicing(t, randomUUID());
    const owner = <T extends object>(sql: string, args: unknown[] = []) => t.asUser(c.as('owner'), (q) => q<T>(sql, args));
    await t.asAdmin((q) => q('UPDATE companies SET prices_include_vat=false WHERE id=$1', [c.co.companyId]));
    await owner("SELECT app.set_company_cost_basis('ht')");
    await t.asAdmin((q) => q("UPDATE suppliers SET tax_id='12233' WHERE id=$1", [c.p.supplier]));
    await ledgerOn(t, c.co.companyId, '2026-09-01');
    const [box] = await owner<{ id: string }>("SELECT app.create_cash_register('Caisse') AS id");
    await owner("SELECT app.post_cash_movement($1,'opening',10000000,'2026-09-01')", [box!.id]);
    for (let day = 1; day <= 9; day++) {
      await owner("SELECT app.record_supplier_payment_once($1,$2,'cash',500000,$3::date,'{}',$4,'[]')",
        [randomUUID(), c.p.supplier, `2026-10-0${day}`, box!.id]);
    }
    const header = { supplier_id: c.p.supplier, supplier_ref: randomUUID(), invoice_date: '2026-10-01', total_centimes: 500000, vat_centimes: 83333 };
    const lines = [{ description: 'Pose', line_total_centimes: 500000, vat_centimes: 83333, vat_rate_bp: 2000 }];
    const [doc] = await owner<{ id: string }>("SELECT app.propose_supplier_invoice($1,'scan/f.jpg',NULL,$2::jsonb,$3::jsonb,'invoice') AS id",
      [randomUUID(), JSON.stringify(header), JSON.stringify(lines)]);
    await owner('SELECT app.confirm_supplier_invoice($1)', [doc!.id]);
    return { c, box: box!.id, doc: doc!.id };
  }
  async function begin(db: Db, c: InvoicingCo) {
    await db.exec('BEGIN');
    await db.exec('SET LOCAL ROLE app_user');
    await db.query("SELECT set_config('app.user_id',$1,true)", [c.co.userIds.owner]);
    await db.query("SELECT set_config('app.company_id',$1,true)", [c.co.companyId]);
    await db.query("SELECT set_config('app.device_id','',true)");
  }
  const advance = (db: Db, c: InvoicingCo, box: string) =>
    db.query("SELECT app.record_supplier_payment_once($1,$2,'cash',500000,DATE '2026-10-10','{}',$3,'[]')", [randomUUID(), c.p.supplier, box]);
  const oct15 = (db: Db, c: InvoicingCo, box: string, doc: string) =>
    db.query<{ id: string }>("SELECT app.record_supplier_payment_once($1,$2,'cash',500000,DATE '2026-10-15','{}',$3,$4::jsonb)::text AS id",
      [randomUUID(), c.p.supplier, box, JSON.stringify([{ document_id: doc, amount_centimes: 500000, fiscal: {} }])]);
  const evidence = (payment: string) =>
    t.asAdmin((q) => q<{ eligible: number; lost: number }>(
      "SELECT (fiscal_evidence->>'eligible')::int AS eligible,(fiscal_evidence->>'lost')::int AS lost FROM payment_allocations WHERE payment_id=$1",
      [payment]));

  it('a transaction that began earlier cannot add a backdated advance after Oct 15 committed', async () => {
    const { c, box, doc } = await setup();
    await begin(one, c);
    await one.query('SELECT 1'); // its snapshot and start time are older than Oct 15
    await begin(two, c);
    const [paid] = await oct15(two, c, box, doc);
    await two.exec('COMMIT');
    await expect(advance(one, c, box)).rejects.toThrow('backdated_settlement');
    await one.exec('ROLLBACK');
    expect(await evidence(paid!.id)).toEqual([{ eligible: 500000, lost: 0 }]);
  });

  it('an advance written first makes Oct 15 wait for it and then count it', async () => {
    const { c, box, doc } = await setup();
    await begin(one, c);
    await advance(one, c, box);
    await begin(two, c);
    const waiting = oct15(two, c, box, doc);
    await new Promise((r) => setTimeout(r, 300));
    await one.exec('COMMIT');
    const [paid] = await waiting;
    await two.exec('COMMIT');
    expect(await evidence(paid!.id)).toEqual([{ eligible: 0, lost: 83333 }]);
  });
});
