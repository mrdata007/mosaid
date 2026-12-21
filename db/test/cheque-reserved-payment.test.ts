import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openPg } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { instrumentAccount, instrumentBill } from './fixtures/issued-instruments.js';

let db: TestDb, company: InvoicingCo, bank: string;
beforeAll(async () => {
  db = await createTestDb();
  company = await seedInvoicing(db, 'Réservations essai');
  bank = await instrumentAccount(db, company);
});
afterAll(async () => { await db?.db.close(); });

async function book(kind: 'cheque' | 'lcn') {
  const [row] = await db.asUser(company.as('achats'), q => q<{ id: string }>(
    'SELECT app.instrument_book_create($1::jsonb) AS id', [{ client_event_id: randomUUID(), kind,
      bank_account_id: bank, series: randomUUID(), first_number: '0000400', last_number: '0000405' }]));
  return row!.id;
}

function draft(bookId: string, bill: string, amount: number, kind: 'cheque' | 'lcn' = 'cheque') {
  return { client_event_id: randomUUID(), book_id: bookId, supplier_id: company.p.supplier,
    payee_name: 'Fournisseur essai', place: 'Rabat', issue_date: '2026-01-15', words_lang: 'fr',
    ...(kind === 'lcn' && { due_date: '2099-02-01' }), amount_centimes: amount,
    allocations: [{ document_id: bill, amount_centimes: amount }] };
}

const save = 'SELECT app.issued_save($1::jsonb) AS id';
const record = "SELECT app.record_supplier_payment_once($1,$2,'transfer',$3,app.today(),'{}',NULL,$4::jsonb) AS id";
const later = "SELECT app.allocate_payment_once($1,'out',$2,$3,$4) AS id";

async function runId(sql: string, args: unknown[]) {
  const [row] = await db.asUser(company.as('finance'), q => q<{ id: string }>(sql,args));
  return row!.id;
}

async function balance(bill: string) {
  const [row] = await db.asAdmin(async q => {
    await q("SELECT set_config('app.company_id',$1,true),set_config('app.user_id',$2,true)", [company.co.companyId,company.co.userIds.finance]);
    return q<{ open: number; held: number }>("SELECT app._document_open('out',$1)::int AS open, coalesce(sum(gross_centimes),0)::int AS held FROM app._instrument_reservations($1)", [bill]);
  });
  return row;
}

it.each(['cheque','lcn'] as const)('refuses an ordinary payment on a partly reserved %s bill and rolls back the whole event', async kind => {
  const bill = await instrumentBill(db, company, 100000, 0);
  const free = await instrumentBill(db, company, 40000, 0);
  const paper = await runId(save, [draft(await book(kind), bill, 25000, kind)]);
  const args = [randomUUID(), company.p.supplier, 40001, JSON.stringify([
    { document_id: free, amount_centimes: 40000 }, { document_id: bill, amount_centimes: 1 }
  ])];
  const payments = () => db.asAdmin(q => q('SELECT id FROM payments WHERE company_id=$1 ORDER BY id', [company.co.companyId]));
  const before = await payments();
  await expect(runId(record, args)).rejects.toThrow('over_allocated');
  expect(await payments()).toEqual(before);
  expect(await balance(free)).toEqual({ open: 40000, held: 0 });
  expect(await balance(bill)).toEqual({ open: 100000, held: 25000 });
  await db.asUser(company.as('achats'), q => q("SELECT app.issued_cancel($1,'Commande annulée')", [paper]));
  const payment = await runId(record, args);
  expect(await runId(record, args)).toBe(payment);
  expect(await balance(free)).toEqual({ open: 0, held: 0 });
  expect(await balance(bill)).toEqual({ open: 99999, held: 0 });
});

it('guards later allocations, including a cheque with the same physical number as the reservation', async () => {
  const bill = await instrumentBill(db, company, 120000, 20000, 'EQUIPMENT_WORKS');
  const input = draft(await book('cheque'), bill, 100000);
  const allocation = { document_id: bill, amount_centimes: 100000, fiscal: { gross_centimes: 120000, certificate_ref: 'Essai RAS' } };
  const paper = await runId(save, [{ ...input, allocations: [allocation] }]);
  const payment = await runId("SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, 'cheque', 100000, app.today(), $2, NULL, '[]'::jsonb) AS id",
    [company.p.supplier, { number: '0000400' }]);
  const event = randomUUID();
  const fiscal = "SELECT app.allocate_payment_once($1,'out',$2,$3,100000,$4::jsonb) AS id";
  await expect(runId(later, [randomUUID(), payment, bill, 1])).rejects.toThrow('over_allocated');
  await expect(runId(fiscal, [event, payment, bill, allocation.fiscal])).rejects.toThrow('over_allocated');
  expect(await balance(bill)).toEqual({ open: 120000, held: 120000 });
  await db.asUser(company.as('achats'), q => q("SELECT app.issued_cancel($1,'Commande annulée')", [paper]));
  const id = await runId(fiscal, [event, payment, bill, allocation.fiscal]);
  expect(await db.asAdmin(q => q(`SELECT amount_centimes::int AS net,(fiscal_evidence->>'gross')::int AS gross,
    (fiscal_evidence->>'ras')::int AS ras FROM payment_allocations WHERE id=$1`, [id])))
    .toEqual([{ net: 100000, gross: 120000, ras: 20000 }]);
  expect(await balance(bill)).toEqual({ open: 0, held: 0 });
});

it('lets the linked handover settle its own line while another paper still holds the bill', async () => {
  const bill = await instrumentBill(db, company, 50000, 0);
  const cheque = await book('cheque');
  const paper = await runId(save, [draft(cheque, bill, 30000)]);
  await runId(save, [draft(cheque, bill, 20000)]);
  const payment = await runId("SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, 'cheque', 30000, app.today(), $2, NULL, '[]'::jsonb) AS id",
    [company.p.supplier, { number: '0000400' }]);
  // This FK is set by the issuer inside the handover transaction. Company users cannot write it.
  await expect(db.asUser(company.as('finance'), q => q('UPDATE issued_instruments SET payment_id=$1 WHERE id=$2', [payment,paper])))
    .rejects.toThrow(/permission denied/);
  await db.asAdmin(q => q('UPDATE issued_instruments SET payment_id=$1 WHERE id=$2', [payment,paper]));
  await expect(runId(later, [randomUUID(), payment, bill, 1])).rejects.toThrow('over_allocated');
  await runId(later, [randomUUID(), payment, bill, 30000]);
  expect((await balance(bill))?.open).toBe(20000);
});

it.skipIf(!process.env.TEST_DATABASE_URL).each(['reservation', 'payment'] as const)(
  'serializes a bill reservation against an ordinary full payment when the %s locks first', async winner => {
  const bill = await instrumentBill(db, company, 65000, 0);
  const claim = { sql: save, args: [draft(await book('cheque'), bill, 65000)] };
  const pay = { sql: record, args: [randomUUID(), company.p.supplier, 65000, JSON.stringify([{ document_id: bill, amount_centimes: 65000 }])] };
  const [firstOp, secondOp] = winner === 'reservation' ? [claim,pay] : [pay,claim];
  const first = await openPg(db.url!);
  const second = await openPg(db.url!);
  let blocked: Promise<string> | undefined;
  try {
    for (const conn of [first, second]) {
      await conn.exec("BEGIN; SET LOCAL ROLE app_user; SET LOCAL lock_timeout='20s'");
      await conn.query("SELECT set_config('app.company_id',$1,true),set_config('app.user_id',$2,true)",
        [company.co.companyId, company.as('finance').userId]);
    }
    const [a] = await first.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    const [b] = await second.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    await first.query(firstOp.sql, firstOp.args);
    blocked = second.query(secondOp.sql, secondOp.args).then(() => 'committed', (error: Error) => error.message);
    await expect.poll(async () => (await db.db.query<{ waiting: boolean }>(
      'SELECT $1::int=ANY(pg_blocking_pids($2)) AS waiting', [a!.pid,b!.pid]))[0]?.waiting, { timeout: 10000 }).toBe(true);
    await first.exec('COMMIT');
    expect(await blocked).toBe('over_allocated');
    expect(await balance(bill)).toEqual(winner === 'reservation' ? { open: 65000, held: 65000 } : { open: 0, held: 0 });
  } finally {
    await first.exec('ROLLBACK');
    await blocked;
    await second.exec('ROLLBACK');
    await Promise.all([first.close(),second.close()]);
  }
});
