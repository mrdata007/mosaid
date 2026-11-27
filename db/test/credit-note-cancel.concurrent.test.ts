// 0677 (PR #63 review S3), PG 16 ONLY: a credit-note draft is cancelled while another credit note is being made on
// the same invoice line. 2 bottles at 81,00 TTC, 10 % (line 147,27 / 14,73 / 162,00); draft A = 1 bottle.
// Connection 1 cancels A (not committed yet); connection 2 makes C (1 bottle). C must wait for the cancel and be
// priced without A: 73,64 / 7,36 (the invoice rule), not the line's remainder 73,63 / 7,37 next to a dead draft.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('cancel a credit-note draft vs create another (real Postgres)', () => {
  let t: TestDb;
  let c: InvoicingCo;
  const conns: Db[] = [];

  beforeAll(async () => {
    t = await createTestDb();
    c = await seedInvoicing(t, 'Epicerie concurrente');
    await t.asAdmin((q) => q(`INSERT INTO vat_rates (company_id, rate_bp, label) VALUES ($1, 1000, '10 %') ON CONFLICT (company_id, rate_bp) DO NOTHING`, [c.co.companyId]));
    for (let i = 0; i < 2; i++) conns.push(await openPg(t.url as string));
  });
  afterAll(async () => {
    await Promise.all(conns.map((x) => x.close()));
    await t?.db.close();
  });

  it('the new credit note waits for the cancel and is priced without the cancelled draft', async () => {
    const inv = await createInvoice(t, c.as('office'), c.p.customer, [{ description: "Huile d'Olive 1L", qty: 2, unit_price_centimes: 8100, vat_rate_bp: 1000 }]);
    await approveInvoiceText(t, c, inv);
    await postInvoice(t, c.as('office'), inv);
    const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv])))[0]!.id;
    const lines = JSON.stringify([{ invoice_line_id: line, qty: 1 }]);
    const a = (await t.asUser(c.as('office'), (q) => q<{ v: string }>('SELECT app.create_credit_note($1, $2::jsonb)::text AS v', [inv, lines])))[0]!.v;
    for (const x of conns) {
      await x.exec('BEGIN');
      await x.exec('SET LOCAL ROLE app_user');
      await x.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [c.co.userIds.office, c.co.companyId]);
    }
    await conns[0]!.query('SELECT app.cancel_draft_invoice($1)', [a]);
    const made = conns[1]!.query<{ v: string }>('SELECT app.create_credit_note($1, $2::jsonb)::text AS v', [inv, lines]);
    await new Promise((r) => setTimeout(r, 300));
    await conns[0]!.exec('COMMIT');
    const cn = (await made)[0]!.v;
    await conns[1]!.exec('COMMIT');
    const got = await t.asAdmin((q) => q<{ ht: string; vat: string; ttc: string }>(
      'SELECT ht_centimes::text AS ht, vat_centimes::text AS vat, ttc_centimes::text AS ttc FROM invoices WHERE id = $1', [cn]));
    expect(got[0]).toEqual({ ht: '7364', vat: '736', ttc: '8100' });
  });
});
