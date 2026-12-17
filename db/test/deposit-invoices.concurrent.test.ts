// 1568 (REVIEW STOP: money), PG 16 ONLY: deposits under parallel callers. The order row lock
// (app._lock_deposit_orders / app._create_deposit_invoice) serialises them:
//   - two stale final drafts refreshed at once cannot both take one deposit (the second sees the first's draft);
//   - two deposits created at once cannot together reach the order total (one gets deposit_over_order).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { createTestDb, ledgerOn, type TestDb } from '../src/testing.js';
import { addZeroRateEvidence, approveInvoiceText, postInvoice, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('deposit invoices under parallel callers (real Postgres)', () => {
  let t: TestDb;
  let C: InvoicingCo;
  const conns: Db[] = [];

  async function val<T>(sql: string, params: unknown[]): Promise<T> {
    return (await t.asUser(C.as('office'), (q) => q<{ v: T }>(sql, params)))[0]!.v;
  }
  async function order(customer: string, qty: number, price: number): Promise<{ id: string; line: string }> {
    const id = (
      await t.asUser(C.as('owner'), (q) =>
        q<{ v: string }>('SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
          customer,
          JSON.stringify([{ description: 'Prestation', qty, unit_price_centimes: price, vat_rate_bp: 2000 }]),
        ]),
      )
    )[0]!.v;
    const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1', [id])))[0]!.id;
    return { id, line };
  }
  async function deducted(dep: string, statuses: string[]): Promise<number> {
    const r = await t.asAdmin((q) =>
      q<{ n: string }>(
        `SELECT coalesce(sum(l.ttc_centimes), 0)::text AS n FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id
          WHERE i.status::text = ANY ($2::text[]) AND l.deducts_invoice_id = $1`,
        [dep, statuses],
      ),
    );
    return Number(r[0]!.n);
  }
  let iceSeq = 900;
  async function newCustomer(name: string): Promise<string> {
    const ice = String(++iceSeq).padStart(15, '0');
    return t.asAdmin(async (q) => {
      const id = (
        await q<{ id: string }>(
          `INSERT INTO customers (company_id, name, photo_path, legal_name, ice, city, address, payment_terms_days, legal_rev, created_by)
           VALUES ($1, $2, 'test/partner.jpg', $3, $4, 'Casablanca', '3 rue Test', 30, 1, $5) RETURNING id::text AS id`,
          [C.co.companyId, name, `${name} SARL`, ice, C.co.userIds.owner],
        )
      )[0]!.id;
      await q(
        `INSERT INTO text_checks (company_id, subject_type, subject_id, subject_rev, snapshot, status, requested_by, decided_by, decided_at)
         VALUES ($1, 'customer', $2, 1, '{}'::jsonb, 'approved', $3, $4, now())`,
        [C.co.companyId, id, C.co.userIds.owner, C.co.userIds.checker],
      );
      return id;
    });
  }
  async function inTx<T>(c: Db, fn: () => Promise<T>): Promise<{ ok: T } | { err: string }> {
    await c.exec('BEGIN');
    await c.exec('SET LOCAL ROLE app_user');
    await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [C.co.userIds.office, C.co.companyId]);
    try {
      const ok = await fn();
      await c.exec('COMMIT');
      return { ok };
    } catch (e) {
      await c.exec('ROLLBACK');
      return { err: (e as Error).message };
    }
  }

  beforeAll(async () => {
    t = await createTestDb();
    C = await seedInvoicing(t, 'Atelier Acompte Parallele');
    await ledgerOn(t, C.co.companyId);
    for (let i = 0; i < 2; i++) conns.push(await openPg(t.url as string));
  });
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
    await t?.db.close();
  });

  it('two stale finals refreshed and posted at once: the deposit is deducted once in all', async () => {
    const cu = await newCustomer('Client Parallele Final');
    const o = await order(cu, 2, 500_000); // 1 000 000
    const dep = await val<string>('SELECT app.create_deposit_invoice_once($1, $2, $3, NULL, $4, NULL)::text AS v', [randomUUID(), o.id, 'amount', 400_000]);
    // Both finals are drafted while the deposit is still a draft: no deduction on either.
    const mk = (): Promise<string> =>
      val<string>('SELECT app.create_invoice($1, $2::jsonb, NULL, NULL, $3)::text AS v', [
        cu,
        JSON.stringify([{ description: 'Prestation', qty: 1, unit_price_centimes: 500_000, vat_rate_bp: 2000, sales_order_line_id: o.line }]),
        o.id,
      ]);
    const a = await mk();
    const b = await mk();
    await addZeroRateEvidence(t, C.as('office'), dep);
    await approveInvoiceText(t, C, dep);
    await postInvoice(t, C.as('office'), dep);
    // Both refreshed at once: the order lock serialises them, the second sees the first's draft holding the deposit.
    await Promise.all(
      [a, b].map((inv, i) => inTx(conns[i]!, () => conns[i]!.query("SELECT app.update_invoice_draft($1, '{}', NULL, NULL)", [inv]))),
    );
    const held = await deducted(dep, ['draft']);
    expect(held).toBe(-400_000);
    for (const inv of [a, b]) await approveInvoiceText(t, C, inv);
    const res = await Promise.all([a, b].map((inv, i) => inTx(conns[i]!, () => conns[i]!.query('SELECT app.post_invoice($1)', [inv]))));
    expect(res.filter((r) => 'err' in r)).toEqual([]);
    expect(await deducted(dep, ['posted'])).toBe(-400_000);
  });

  it('two deposits at once whose sum reaches the order: one is refused (deposit_over_order)', async () => {
    const o = await order(await newCustomer('Client Parallele Acompte'), 1, 1_000_000);
    const res = await Promise.all(
      conns.map((c) =>
        inTx(c, () =>
          c.query<{ v: string }>('SELECT app.create_deposit_invoice_once($1, $2, $3, NULL, $4, NULL)::text AS v', [randomUUID(), o.id, 'amount', 600_000]),
        ),
      ),
    );
    expect(res.filter((r) => 'ok' in r)).toHaveLength(1);
    expect(res.filter((r) => 'err' in r && r.err.includes('deposit_over_order'))).toHaveLength(1);
    const n = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM invoices WHERE sales_order_id = $1 AND is_deposit', [o.id]));
    expect(n[0]!.n).toBe(1);
  });
});
