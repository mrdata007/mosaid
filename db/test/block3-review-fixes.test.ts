// 0031: review fixes for Plan 3 Block 3 (sales documents, invoices) [lead decisions 2026-11-17].
//   1. update_invoice: a changed payment_terms_text (part of the approved snapshot) bumps text_rev,
//      so the first invoice of a customer needs a new approval.
//   2. partial credit notes: each credit line = amounts of (already credited qty + this qty) minus
//      what is already credited, so the pieces never add up to more than the line.
//   3. quote_margin: the REAL margin of the quote, from its rounded HT, not the margin asked.
//   4. (kept as is) credit notes are blocked while company / customer legal details wait for the
//      Checker: post_credit_note -> check_required.
//
// Hand-computed numbers (prices with VAT inside, test rate 2000 bp):
//   line 0.004 at 500 -> ttc round(2) = 2, vat round(2 x 2000 / 12000) = round(0.33) = 0, ht 2.
//   credit 0.001 four times, cumulative ttc round(0.5) = 1, round(1) = 1, round(1.5) = 2, then the rest:
//     1 - 0 = 1, 1 - 1 = 0, 2 - 1 = 1, 2 - 2 = 0 -> total 2 (vat 0, ht = ttc). A 5th -> over_credit.
//     (Before 0031 each piece was round(0.5) = 1 on its own: 1 + 1 + 1 = 3 > 2 -> a false over_credit.)
//   estimate(P, 0.001) = 38 (380000 for 10, test/fixtures/estimate.ts); margin asked 2000 ->
//     HT round(38 x 10000 / 8000) = round(47.5) = 48; unit price round(48 x 12000 / 10000 / 0.001) = 57600;
//     line ttc round(0.001 x 57600) = round(57.6) = 58, vat round(58 x 2000 / 12000) = round(9.67) = 10,
//     ht 48 -> real margin round((48 - 38) x 10000 / 48) = round(2083.3) = 2083 bp.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedChair, seedCompany, seedPartners, type Role } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedEstimateFixture } from './fixtures/estimate.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

let n = 0;
async function fresh(): Promise<InvoicingCo> {
  n += 1;
  return seedInvoicing(t, `Atelier F${n}`);
}

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

async function adminRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return t.asAdmin((q) => q<T>(sql, params));
}

async function totals(id: string): Promise<[number, number, number]> {
  const r = (
    await adminRows<{ ht: string; vat: string; ttc: string }>(
      'SELECT ht_centimes::text AS ht, vat_centimes::text AS vat, ttc_centimes::text AS ttc FROM invoices WHERE id = $1',
      [id],
    )
  )[0]!;
  return [Number(r.ht), Number(r.vat), Number(r.ttc)];
}

const textRev = async (id: string): Promise<number> =>
  (await adminRows<{ r: number }>('SELECT text_rev AS r FROM invoices WHERE id = $1', [id]))[0]!.r;

const lineIds = async (invoice: string): Promise<string[]> =>
  (await adminRows<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [invoice])).map((r) => r.id);

const createCredit = (c: InvoicingCo, invoice: string, lines: object[]): Promise<string> =>
  val<string>(c.as('office'), 'SELECT app.create_credit_note($1, $2::jsonb)::text AS v', [invoice, JSON.stringify(lines)]);

const postCredit = (c: InvoicingCo, cn: string): Promise<number> => t.asUser(c.as('office'), async (q) => {
    // 1593: the body is no longer callable by app_user; the wrapper returns the id, the number is read back.
    await q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn]);
    return (await q<{ v: number }>('SELECT number AS v FROM public.invoices WHERE id = $1', [cn]))[0]!.v;
  });

const updateHeader = (c: InvoicingCo, inv: string, header: object): Promise<unknown> =>
  t.asUser(c.as('office'), (q) => q('SELECT app.update_invoice_draft($1, $2::jsonb, NULL)', [inv, JSON.stringify(header)]));

describe('1. payment terms are part of the approved text', () => {
  it('first invoice approved, then payment_terms_text changed -> new text_rev, waiting check superseded, post -> check_required; approve -> posts', async () => {
    const c = await fresh();
    const d = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(12000, 'Pose')]);
    // Terms set on the draft (NULL -> text): a change of the text too.
    await updateHeader(c, d, { payment_terms_text: '30 jours fin de mois' });
    expect(await textRev(d)).toBe(2);
    await approveInvoiceText(t, c, d);

    await updateHeader(c, d, { payment_terms_text: 'Paiement à 90 jours' });
    expect(await textRev(d)).toBe(3);
    await expect(postInvoice(t, c.as('office'), d)).rejects.toThrow('check_required');

    // A waiting check of revision 3 is superseded by the next terms change (revision 4).
    const waiting = await val<string>(c.as('office'), 'SELECT app.request_invoice_check($1)::text AS v', [d]);
    await updateHeader(c, d, { payment_terms_text: null });
    expect(await textRev(d)).toBe(4);
    expect((await adminRows<{ s: string }>('SELECT status::text AS s FROM text_checks WHERE id = $1', [waiting]))[0]!.s).toBe('superseded');
    await expect(postInvoice(t, c.as('office'), d)).rejects.toThrow('check_required');

    await approveInvoiceText(t, c, d);
    expect(await postInvoice(t, c.as('office'), d)).toBeGreaterThanOrEqual(1);
  });

  it('the same terms again, or only dates changed -> no new revision; terms + description in one call -> one bump', async () => {
    const c = await fresh();
    const d = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(12000, 'Pose')]);
    await updateHeader(c, d, { payment_terms_text: '30 jours' });
    expect(await textRev(d)).toBe(2);
    await updateHeader(c, d, { payment_terms_text: '30 jours' });
    await updateHeader(c, d, { due_date: '2099-01-01' });
    expect(await textRev(d)).toBe(2);
    await t.asUser(c.as('office'), (q) =>
      q('SELECT app.update_invoice_draft($1, $2::jsonb, $3::jsonb)', [d, JSON.stringify({ payment_terms_text: '60 jours' }), JSON.stringify([serviceLine(12000, 'Pose et réglage')])]),
    );
    expect(await textRev(d)).toBe(3);
  });
});

describe('2. partial credit notes never add up to more than the line', () => {
  let c: InvoicingCo;
  let inv: string;
  let line: string;

  beforeAll(async () => {
    c = await fresh();
    inv = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(500, 'Pose', { qty: 0.004 })]);
    await approveInvoiceText(t, c, inv);
    await postInvoice(t, c.as('office'), inv);
    line = (await lineIds(inv))[0]!;
  });

  it('line 0.004 at 500 -> 2 / 0 / 2; credited 0.001 x 4 (each posted) -> 1, 0, 1, 0: total exactly 2 / 0 / 2', async () => {
    expect(await totals(inv)).toEqual([2, 0, 2]);
    const got: [number, number, number][] = [];
    for (let k = 0; k < 4; k += 1) {
      const cn = await createCredit(c, inv, [{ invoice_line_id: line, qty: 0.001 }]);
      expect(await postCredit(c, cn)).toBe(k + 1);
      got.push(await totals(cn));
    }
    expect(got).toEqual([
      [1, 0, 1],
      [0, 0, 0],
      [1, 0, 1],
      [0, 0, 0],
    ]);
    const sum = (
      await adminRows<{ ht: string; vat: string; ttc: string; q: string }>(
        `SELECT sum(l.ht_centimes)::text AS ht, sum(l.vat_centimes)::text AS vat, sum(l.ttc_centimes)::text AS ttc, sum(l.qty)::text AS q
           FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id
          WHERE l.corrects_line_id = $1 AND i.status = 'posted'`,
        [line],
      )
    )[0]!;
    expect(sum).toEqual({ ht: '2', vat: '0', ttc: '2', q: '0.004' });
  });

  it('a 5th 0.001 -> over_credit', async () => {
    await expect(createCredit(c, inv, [{ invoice_line_id: line, qty: 0.001 }])).rejects.toThrow('over_credit');
  });

  it('drafts count too: two drafts of 0.001 on a fresh line -> 1 then 0 (not 1 + 1)', async () => {
    const c2 = await fresh();
    const inv2 = await createInvoice(t, c2.as('office'), c2.p.customer, [serviceLine(500, 'Pose', { qty: 0.004 })]);
    await approveInvoiceText(t, c2, inv2);
    await postInvoice(t, c2.as('office'), inv2);
    const l2 = (await lineIds(inv2))[0]!;
    const a = await createCredit(c2, inv2, [{ invoice_line_id: l2, qty: 0.001 }]);
    const b = await createCredit(c2, inv2, [{ invoice_line_id: l2, qty: 0.001 }]);
    expect(await totals(a)).toEqual([1, 0, 1]);
    expect(await totals(b)).toEqual([0, 0, 0]);
  });
});

describe('3. quote_margin gives the real margin of the rounded price', () => {
  it('create_quote_from_estimate(P, 0.001, margin 2000) -> HT 48, unit price 57600; quote_margin -> cost 38, margin 2083', async () => {
    n += 1;
    const co = await seedCompany(t, `Atelier M${n}`);
    const fx = await seedEstimateFixture(t, co.companyId);
    await seedChair(t, co.companyId, fx.catalog, fx.product);
    const p = await seedPartners(t, co);
    const as = (role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });

    const q = await val<string>(as('owner'), 'SELECT app.create_quote_from_estimate($1, $2, 0.001, 2000, 2000)::text AS v', [p.customer, fx.product]);
    const h = (
      await adminRows<{ ht: string; vat: string; ttc: string }>(
        'SELECT ht_centimes::text AS ht, vat_centimes::text AS vat, ttc_centimes::text AS ttc FROM quotes WHERE id = $1',
        [q],
      )
    )[0]!;
    expect(h).toEqual({ ht: '48', vat: '10', ttc: '58' });
    expect((await adminRows<{ p: string }>('SELECT unit_price_centimes::text AS p FROM quote_lines WHERE quote_id = $1', [q]))[0]!.p).toBe('57600');
    const m = await t.asUser(as('owner'), (x) =>
      x<{ cost: string; margin: number }>('SELECT estimate_cost_centimes::text AS cost, margin_bp AS margin FROM app.quote_margin($1)', [q]),
    );
    expect(m).toEqual([{ cost: '38', margin: 2083 }]);
  });
});

describe('4. credit notes wait for the Checker on legal details (kept as is)', () => {
  it('customer legal_name changed and waiting -> post_credit_note check_required; approved -> posts', async () => {
    const c = await fresh();
    const inv = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(12000, 'Pose')]);
    await approveInvoiceText(t, c, inv);
    await postInvoice(t, c.as('office'), inv);
    const line = (await lineIds(inv))[0]!;

    await t.asUser(c.as('office'), (q) => q(`SELECT app.update_customer($1, '{"legal_name": "Client 1 SA"}'::jsonb)`, [c.p.customer]));
    // Creating the draft is allowed; posting it is not.
    const cn = await createCredit(c, inv, [{ invoice_line_id: line, qty: 1 }]);
    await expect(postCredit(c, cn)).rejects.toThrow('check_required');
    const w = (await t.asUser(c.as('checker'), (q) => q<{ id: string }>('SELECT id::text FROM app.waiting_checks()')))[0]!.id;
    await t.asUser(c.as('checker'), (q) => q('SELECT app.decide_text_check($1, true)', [w]));
    expect(await postCredit(c, cn)).toBe(1);
  });

  it('company legal details changed and waiting -> post_credit_note check_required; approved -> posts', async () => {
    const c = await fresh();
    const inv = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(12000, 'Pose', { qty: 2 })]);
    await approveInvoiceText(t, c, inv);
    await postInvoice(t, c.as('office'), inv);
    const line = (await lineIds(inv))[0]!;

    await t.asUser(c.as('owner'), (q) => q(`SELECT app.set_company_legal_details('{"phone": "0522000000"}'::jsonb)`));
    const cn = await createCredit(c, inv, [{ invoice_line_id: line, qty: 1 }]);
    await expect(postCredit(c, cn)).rejects.toThrow('check_required');
    const w = (await t.asUser(c.as('checker'), (q) => q<{ id: string }>('SELECT id::text FROM app.waiting_checks()')))[0]!.id;
    await t.asUser(c.as('checker'), (q) => q('SELECT app.decide_text_check($1, true)', [w]));
    expect(await postCredit(c, cn)).toBe(1);
  });
});
