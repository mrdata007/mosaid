// Plan 3 Task 8: supplier invoices by photo -> AI proposal -> a person confirms; supplier credit
// notes; supplier opening balances.
//   propose_supplier_invoice (purchases.draft, shop-safe) never moves stock and never fails on
//   content (needs_check + reason). confirm_supplier_invoice (purchases.post) runs the machine checks
//   and then, per line: matched to a posted receipt line -> the price difference as one revaluation
//   (or only stored when the stock is gone); an item line not matched -> received now (a posted
//   receipt); a line without an item -> no stock (a project cost, Task 13). Credit note: return_qty
//   -> supplier_return at CMUP; total of credit notes on one invoice <= its total.
// Basis ttc unless said. Fixed past dates.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, seedPartners, type Role, type SeededCatalog, type SeededCompany, type SeededPartners } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { useSeedCostBasis } from '../src/seed.js';

// S4: new companies are 'ht' (0727). This suite models an outside-VAT company, stock valued TTC: its pinned
// numbers include the VAT, so it seeds 'ttc' explicitly (the HT behaviour is in cost-basis-default.test.ts).
useSeedCostBasis('ttc');

let t: TestDb;
let B: SeededCompany;

beforeAll(async () => {
  t = await createTestDb();
  B = await seedCompany(t, 'Atelier B');
  await seedCatalog(t, B.companyId);
  await seedPartners(t, B);
});

afterAll(async () => {
  await t.db.close();
});

interface Co {
  co: SeededCompany;
  cat: SeededCatalog;
  p: SeededPartners;
  as: (role: Role) => UserCtx;
}

let n = 0;
async function fresh(basis: 'ttc' | 'ht' = 'ttc'): Promise<Co> {
  n += 1;
  const co = await seedCompany(t, `Atelier F${n}`);
  const cat = await seedCatalog(t, co.companyId);
  const p = await seedPartners(t, co);
  const as = (role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
  if (basis === 'ht') await t.asUser(as('owner'), (q) => q(`SELECT app.set_company_cost_basis('ht')`));
  return { co, cat, p, as };
}

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

const DATE = '2026-01-15';

const propose = (c: UserCtx, header: object, lines: object[], kind = 'invoice', ai: string | null = null, event = crypto.randomUUID()): Promise<string> =>
  val<string>(c, `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', $2, $3::jsonb, $4::jsonb, $5::app.payable_kind)::text AS v`, [
    event,
    ai,
    JSON.stringify(header),
    JSON.stringify(lines),
    kind,
  ]);

const confirm = (c: UserCtx, id: string): Promise<number> => val<number>(c, 'SELECT app.confirm_supplier_invoice($1) AS v', [id]);

interface Inv {
  status: string;
  number: number | null;
  kind: string;
  check_reason: string | null;
  total: number;
}
async function inv(id: string): Promise<Inv> {
  const rows = await t.asAdmin((q) =>
    q<Omit<Inv, 'total'> & { total: string }>(
      'SELECT status::text, number, kind::text, check_reason, total_centimes::text AS total FROM supplier_invoices WHERE id = $1',
      [id],
    ),
  );
  return { ...rows[0]!, total: Number(rows[0]!.total) };
}

interface Move {
  type: string;
  qty: string;
  value: number;
  vat: number;
  source_type: string;
}
async function moves(company: string): Promise<Move[]> {
  const rows = await t.asAdmin((q) =>
    q<Omit<Move, 'value' | 'vat'> & { value: string; vat: string }>(
      `SELECT movement_type::text AS type, qty_base::text AS qty, value_centimes::text AS value, vat_centimes::text AS vat, source_type
         FROM stock_movements WHERE company_id = $1 ORDER BY seq`,
      [company],
    ),
  );
  return rows.map((r) => ({ ...r, value: Number(r.value), vat: Number(r.vat) }));
}

async function costs(item: string): Promise<{ qty: string; value: number }> {
  const rows = await t.asAdmin((q) =>
    q<{ qty: string; value: string }>('SELECT total_qty_base::text AS qty, total_value_centimes::text AS value FROM item_costs WHERE item_id = $1', [
      item,
    ]),
  );
  return { qty: rows[0]!.qty, value: Number(rows[0]!.value) };
}

const woodHeader = (c: Co, extra: object = {}) => ({
  supplier_id: c.p.supplier,
  supplier_ref: 'F-778',
  invoice_date: DATE,
  total_centimes: 120000,
  vat_centimes: 20000,
  ...extra,
});
const woodLine = (c: Co, extra: object = {}) => ({
  item_id: c.cat.wood,
  unit_id: c.cat.piece,
  qty: 10,
  line_total_centimes: 120000,
  vat_centimes: 20000,
  ...extra,
});

/** A posted receipt of 10 WOOD at the given TTC total (VAT 0). Returns the receipt line id. */
async function postedReceipt(c: Co, total: number, qty = 10): Promise<{ receipt: string; line: string }> {
  const receipt = await val<string>(c.as('magasin'), `SELECT app.draft_receipt($1, $2, 'test/bl.jpg', NULL, $3::jsonb)::text AS v`, [
    crypto.randomUUID(),
    c.p.supplier,
    JSON.stringify([{ item_id: c.cat.wood, unit_id: c.cat.piece, qty }]),
  ]);
  await t.asUser(c.as('admin'), (q) =>
    q('SELECT app.update_receipt_draft($1, $2::jsonb, $3::jsonb)', [
      receipt,
      '{}',
      JSON.stringify([{ item_id: c.cat.wood, unit_id: c.cat.piece, qty, line_total_centimes: total, vat_centimes: 0 }]),
    ]),
  );
  await t.asUser(c.as('admin'), (q) => q('SELECT app.post_receipt($1)', [receipt]));
  const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM receipt_lines WHERE receipt_id = $1', [receipt])))[0]!.id;
  return { receipt, line };
}

describe('photo -> proposal -> confirm (item not received yet)', () => {
  let c: Co;
  let s1: string;
  let ai: string;

  beforeAll(async () => {
    c = await fresh();
  });

  it('warehouse proposes -> proposed; stock unchanged; cannot read it back or confirm', async () => {
    const wh = { ...c.as('magasin'), deviceId: c.co.deviceId };
    ai = await val<string>(wh, `SELECT app.log_ai_proposal('supplier_invoice', NULL, 'test-model', 10, 10, 0, '{}'::jsonb)::text AS v`);
    const event = crypto.randomUUID();
    s1 = await propose(wh, woodHeader(c), [woodLine(c)], 'invoice', ai, event);
    expect(await inv(s1)).toMatchObject({ status: 'proposed', number: null, kind: 'invoice', check_reason: null });
    expect(await propose(wh, woodHeader(c), [woodLine(c)], 'invoice', ai, event)).toBe(s1);
    expect(await moves(c.co.companyId)).toEqual([]);
    expect((await t.asUser(wh, (q) => q('SELECT id FROM supplier_invoices'))).length).toBe(0);
    expect((await t.asUser(wh, (q) => q('SELECT id FROM supplier_invoice_lines'))).length).toBe(0);
    await expect(confirm(wh, s1)).rejects.toThrow('forbidden_role');
    await expect(confirm(c.as('office'), s1)).rejects.toThrow('forbidden_role');
    await expect(confirm({ userId: B.userIds.admin, companyId: B.companyId }, s1)).rejects.toThrow('not_found');
  });

  it('bad shape -> invalid_event (blank photo, unknown key, wrong type, opening kind)', async () => {
    const wh = c.as('magasin');
    await expect(
      t.asUser(wh, (q) =>
        q(`SELECT app.propose_supplier_invoice($1, ' ', NULL, $2::jsonb, '[]'::jsonb)`, [crypto.randomUUID(), JSON.stringify(woodHeader(c))]),
      ),
    ).rejects.toThrow('invalid_event');
    await expect(propose(wh, { ...woodHeader(c), colour: 'red' }, [])).rejects.toThrow('invalid_event');
    await expect(propose(wh, { ...woodHeader(c), total_centimes: '120000' }, [])).rejects.toThrow('invalid_event');
    await expect(propose(wh, woodHeader(c), [{ ...woodLine(c), colour: 1 }])).rejects.toThrow('invalid_event');
    await expect(propose(wh, woodHeader(c), [], 'opening')).rejects.toThrow('invalid_event');
  });

  it('admin confirms -> number 1; a posted receipt; receipt +10 / 120000 / VAT 20000; AI proposal confirmed', async () => {
    expect(await confirm(c.as('admin'), s1)).toBe(1);
    expect(await inv(s1)).toMatchObject({ status: 'confirmed', number: 1 });
    const receipts = await t.asAdmin((q) =>
      q<{ status: string; supplier_ref: string; receipt_date: string }>(
        'SELECT status::text, supplier_ref, receipt_date::text FROM receipts WHERE company_id = $1',
        [c.co.companyId],
      ),
    );
    expect(receipts).toEqual([{ status: 'posted', supplier_ref: 'F-778', receipt_date: DATE }]);
    expect(await moves(c.co.companyId)).toEqual([{ type: 'receipt', qty: '10.000', value: 120000, vat: 20000, source_type: 'receipt_line' }]);
    const a = await t.asAdmin((q) => q<{ status: string }>('SELECT status::text FROM ai_proposals WHERE id = $1', [ai]));
    expect(a[0]!.status).toBe('confirmed');
    await expect(confirm(c.as('admin'), s1)).rejects.toThrow('already_decided');
    // The receipt made by the invoice cannot be cancelled while the invoice stands.
    const r = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM receipts WHERE company_id = $1', [c.co.companyId])))[0]!.id;
    await expect(t.asUser(c.as('admin'), (q) => q(`SELECT app.cancel_receipt_once(gen_random_uuid(), $1, 'x')`, [r]))).rejects.toThrow('document_linked');
  });

  it("same supplier, reference ' f-778 ' -> duplicate_document; same reference, other supplier -> fine", async () => {
    const dup = await propose(c.as('magasin'), woodHeader(c, { supplier_ref: ' f-778 ' }), [woodLine(c)]);
    expect(await inv(dup)).toMatchObject({ status: 'needs_check', check_reason: 'duplicate_document' });
    await expect(confirm(c.as('admin'), dup)).rejects.toThrow('duplicate_document');
    const s2 = await val<string>(c.as('admin'), `SELECT app.create_supplier('Bois du Sud', 'test/s2.jpg')::text AS v`);
    const other = await propose(c.as('magasin'), woodHeader(c, { supplier_id: s2 }), [woodLine(c)]);
    expect(await confirm(c.as('admin'), other)).toBe(2);
  });

  it('credit note 12000 / VAT 2000 on invoice 1 returning 1 WOOD -> supplier_return -1 / -12000; 200000 -> over_credit', async () => {
    const cn = await propose(
      c.as('magasin'),
      { supplier_id: c.p.supplier, supplier_ref: 'AV-1', invoice_date: DATE, total_centimes: 12000, vat_centimes: 2000, corrects_id: s1 },
      [{ item_id: c.cat.wood, unit_id: c.cat.piece, line_total_centimes: 12000, vat_centimes: 2000, return_qty: 1 }],
      'credit_note',
    );
    expect(await inv(cn)).toMatchObject({ status: 'proposed', kind: 'credit_note' });
    expect(await confirm(c.as('admin'), cn)).toBe(3);
    const last = (await moves(c.co.companyId)).at(-1)!;
    expect(last).toEqual({ type: 'supplier_return', qty: '-1.000', value: -12000, vat: 0, source_type: 'supplier_invoice_line' });

    const big = await propose(
      c.as('magasin'),
      { supplier_id: c.p.supplier, supplier_ref: 'AV-2', invoice_date: DATE, total_centimes: 200000, vat_centimes: 0, corrects_id: s1 },
      [{ description: 'remise', line_total_centimes: 200000, vat_centimes: 0 }],
      'credit_note',
    );
    await expect(confirm(c.as('admin'), big)).rejects.toThrow('over_credit');
    // 120000 - 12000 = 108000 still creditable: exactly that passes.
    await t.asUser(c.as('admin'), (q) =>
      q('SELECT app.update_supplier_invoice($1, $2::jsonb, $3::jsonb)', [
        big,
        JSON.stringify({ total_centimes: 108000 }),
        JSON.stringify([{ description: 'remise', line_total_centimes: 108000, vat_centimes: 0 }]),
      ]),
    );
    expect(await confirm(c.as('admin'), big)).toBe(4);
  });

  it('confirmed is immutable for app_owner (header and lines)', async () => {
    const asAppOwner = (sql: string): Promise<unknown> =>
      t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_owner');
        return q(sql, [s1]);
      });
    await expect(asAppOwner('UPDATE supplier_invoices SET total_centimes = 1 WHERE id = $1')).rejects.toThrow('immutable_row');
    await expect(asAppOwner(`UPDATE supplier_invoices SET status = 'proposed' WHERE id = $1`)).rejects.toThrow('immutable_row');
    await expect(asAppOwner('DELETE FROM supplier_invoice_lines WHERE supplier_invoice_id = $1')).rejects.toThrow('immutable_row');
    await expect(asAppOwner('UPDATE supplier_invoice_lines SET line_total_centimes = 1 WHERE supplier_invoice_id = $1')).rejects.toThrow(
      'immutable_row',
    );
    await expect(
      t.asUser(c.as('admin'), (q) => q('SELECT app.update_supplier_invoice($1, $2::jsonb, NULL)', [s1, '{"supplier_ref":"x"}'])),
    ).rejects.toThrow('already_decided');
  });
});

describe('basis ht, totals, reject', () => {
  it('basis ht: the same invoice -> value 100000, VAT 20000', async () => {
    const c = await fresh('ht');
    const s = await propose(c.as('magasin'), woodHeader(c), [woodLine(c)]);
    await confirm(c.as('admin'), s);
    expect(await moves(c.co.companyId)).toEqual([{ type: 'receipt', qty: '10.000', value: 100000, vat: 20000, source_type: 'receipt_line' }]);
  });

  it('header 120000, lines 119000 -> needs_check at proposal; confirm -> totals_mismatch, nothing posted', async () => {
    const c = await fresh();
    const s = await propose(c.as('magasin'), woodHeader(c), [woodLine(c, { line_total_centimes: 119000 })]);
    expect(await inv(s)).toMatchObject({ status: 'needs_check', check_reason: 'totals_mismatch' });
    await expect(confirm(c.as('admin'), s)).rejects.toThrow('totals_mismatch');
    expect(await moves(c.co.companyId)).toEqual([]);
    expect(await inv(s)).toMatchObject({ status: 'needs_check', number: null });
  });

  it('no supplier -> needs_check no_supplier; confirm -> invalid_event; reject -> rejected (AI proposal rejected)', async () => {
    const c = await fresh();
    const ai = await val<string>(c.as('magasin'), `SELECT app.log_ai_proposal('supplier_invoice', NULL, 'm', 1, 1, 0, '{}'::jsonb)::text AS v`);
    const s = await propose(c.as('magasin'), woodHeader(c, { supplier_id: B.companyId }), [woodLine(c)], 'invoice', ai);
    expect(await inv(s)).toMatchObject({ status: 'needs_check', check_reason: 'no_supplier' });
    await expect(confirm(c.as('admin'), s)).rejects.toThrow('invalid_event');
    await expect(t.asUser(c.as('office'), (q) => q('SELECT app.reject_supplier_invoice($1)', [s]))).rejects.toThrow('forbidden_role');
    await t.asUser(c.as('admin'), (q) => q('SELECT app.reject_supplier_invoice($1)', [s]));
    expect(await inv(s)).toMatchObject({ status: 'rejected', number: null });
    const a = await t.asAdmin((q) => q<{ status: string }>('SELECT status::text FROM ai_proposals WHERE id = $1', [ai]));
    expect(a[0]!.status).toBe('rejected');
    await expect(t.asUser(c.as('admin'), (q) => q('SELECT app.reject_supplier_invoice($1)', [s]))).rejects.toThrow('already_decided');
  });

  it('invoice date in the future -> invalid_date; no line -> empty_document', async () => {
    const c = await fresh();
    const tomorrow = await val<string>(c.as('admin'), `SELECT (app.today() + 1)::text AS v`);
    const s = await propose(c.as('magasin'), woodHeader(c, { invoice_date: tomorrow }), [woodLine(c)]);
    expect(await inv(s)).toMatchObject({ status: 'needs_check', check_reason: 'invalid_date' });
    await expect(confirm(c.as('admin'), s)).rejects.toThrow('invalid_date');
    const e = await propose(c.as('magasin'), woodHeader(c, { supplier_ref: 'E-1', total_centimes: 0, vat_centimes: 0 }), []);
    await expect(confirm(c.as('admin'), e)).rejects.toThrow('empty_document');
  });
});

describe('matched to a receipt: only the price difference', () => {
  it('receipt 10 WOOD at 100000, invoice matched at 120000 -> one revaluation +20000; value 120000, CMUP 12000', async () => {
    const c = await fresh();
    const { line } = await postedReceipt(c, 100000);
    const s = await propose(c.as('magasin'), woodHeader(c), [woodLine(c, { receipt_line_id: line })]);
    await confirm(c.as('admin'), s);
    const ms = await moves(c.co.companyId);
    expect(ms).toEqual([
      { type: 'receipt', qty: '10.000', value: 100000, vat: 0, source_type: 'receipt_line' },
      { type: 'revaluation', qty: '0.000', value: 20000, vat: 0, source_type: 'supplier_invoice_line' },
    ]);
    expect(await costs(c.cat.wood)).toEqual({ qty: '10.000', value: 120000 });
    expect(Number(await val<string>(c.as('owner'), 'SELECT cmup_centimes::text AS v FROM item_cmup WHERE item_id = $1', [c.cat.wood]))).toBe(12000);
    const l = await t.asAdmin((q) =>
      q<{ diff: string; posted: boolean }>(
        'SELECT price_diff_centimes::text AS diff, price_diff_posted AS posted FROM supplier_invoice_lines WHERE supplier_invoice_id = $1',
        [s],
      ),
    );
    expect(l[0]).toEqual({ diff: '20000', posted: true });
    // The receipt line is fully invoiced: matching it again is more than remains (0030).
    const again = await propose(c.as('magasin'), woodHeader(c, { supplier_ref: 'F-779' }), [woodLine(c, { receipt_line_id: line })]);
    await expect(confirm(c.as('admin'), again)).rejects.toThrow('over_invoiced');
  });

  it('same case after all 10 were issued -> no movement, price_diff 20000, posted false', async () => {
    const c = await fresh();
    const { line } = await postedReceipt(c, 100000);
    await t.asUser(c.as('owner'), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'issue_production', 10, NULL, 'test', NULL)`, [c.cat.wood, c.cat.warehouse]),
    );
    const s = await propose(c.as('magasin'), woodHeader(c), [woodLine(c, { receipt_line_id: line })]);
    await confirm(c.as('admin'), s);
    expect((await moves(c.co.companyId)).map((m) => m.type)).toEqual(['receipt', 'issue_production']);
    const l = await t.asAdmin((q) =>
      q<{ diff: string; posted: boolean }>(
        'SELECT price_diff_centimes::text AS diff, price_diff_posted AS posted FROM supplier_invoice_lines WHERE supplier_invoice_id = $1',
        [s],
      ),
    );
    expect(l[0]).toEqual({ diff: '20000', posted: false });
    expect(await costs(c.cat.wood)).toEqual({ qty: '0.000', value: 0 });
  });

  it('a receipt line of another supplier or another item -> invalid_event', async () => {
    const c = await fresh();
    const { line } = await postedReceipt(c, 100000);
    const s2 = await val<string>(c.as('admin'), `SELECT app.create_supplier('Autre', 'test/a.jpg')::text AS v`);
    const s = await propose(c.as('magasin'), woodHeader(c, { supplier_id: s2 }), [woodLine(c, { receipt_line_id: line })]);
    await expect(confirm(c.as('admin'), s)).rejects.toThrow('invalid_event');
  });
});

describe('lines without an item: project costs', () => {
  it("'Transport' 6000 / VAT 1000 on PRJ -> no stock; assign to PRJ2; onto a closed project -> project_closed", async () => {
    const c = await fresh();
    const project = async (name: string): Promise<string> => {
      const id = await val<string>(c.as('office'), `SELECT app.create_project($1, 'test/p.jpg')::text AS v`, [name]);
      await t.asUser(c.as('office'), (q) => q('SELECT app.accept_project($1, 500000)', [id]));
      return id;
    };
    const prj = await project('PRJ');
    const prj2 = await project('PRJ2');
    const prj3 = await project('PRJ3');
    await t.asUser(c.as('owner'), (q) => q('SELECT app.close_project($1)', [prj3]));

    const s = await propose(
      c.as('magasin'),
      { supplier_id: c.p.supplier, supplier_ref: 'T-1', invoice_date: DATE, total_centimes: 6000, vat_centimes: 1000 },
      [{ description: 'Transport', line_total_centimes: 6000, vat_centimes: 1000, project_id: prj }],
    );
    await confirm(c.as('admin'), s);
    expect(await moves(c.co.companyId)).toEqual([]);
    const lineId = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM supplier_invoice_lines WHERE supplier_invoice_id = $1', [s])))[0]!.id;
    const projectOf = async (): Promise<string> =>
      (await t.asAdmin((q) => q<{ p: string }>('SELECT project_id::text AS p FROM supplier_invoice_lines WHERE id = $1', [lineId])))[0]!.p;
    expect(await projectOf()).toBe(prj);

    const assign = (c2: UserCtx, p: string): Promise<unknown> =>
      t.asUser(c2, (q) => q(`SELECT app.assign_cost_to_project('supplier_invoice_line', $1, $2)`, [lineId, p]));
    await assign(c.as('owner'), prj2);
    expect(await projectOf()).toBe(prj2);
    await expect(assign(c.as('owner'), prj3)).rejects.toThrow('project_closed');
    await expect(assign(c.as('office'), prj)).rejects.toThrow('forbidden_role');
    // An unknown source -> invalid_event. ('expense' was unknown until Task 13 / 0034 made it a source:
    // a supplier line id given as an expense is now simply not found.)
    await expect(t.asUser(c.as('owner'), (q) => q(`SELECT app.assign_cost_to_project('payment', $1, $2)`, [lineId, prj]))).rejects.toThrow(
      'invalid_event',
    );
    await expect(t.asUser(c.as('owner'), (q) => q(`SELECT app.assign_cost_to_project('expense', $1, $2)`, [lineId, prj]))).rejects.toThrow(
      'not_found',
    );
    await expect(assign({ userId: B.userIds.owner, companyId: B.companyId }, prj)).rejects.toThrow('not_found');
    expect(await projectOf()).toBe(prj2);
  });

  it('a project on an item line -> invalid_event at the manager edit; a closed project at proposal -> needs_check', async () => {
    const c = await fresh();
    const id = await val<string>(c.as('office'), `SELECT app.create_project('P', 'test/p.jpg')::text AS v`);
    await t.asUser(c.as('office'), (q) => q('SELECT app.accept_project($1, 500000)', [id]));
    await t.asUser(c.as('owner'), (q) => q('SELECT app.close_project($1)', [id]));
    const s = await propose(
      c.as('magasin'),
      { supplier_id: c.p.supplier, supplier_ref: 'T-2', invoice_date: DATE, total_centimes: 6000, vat_centimes: 1000 },
      [{ description: 'Transport', line_total_centimes: 6000, vat_centimes: 1000, project_id: id }],
    );
    expect(await inv(s)).toMatchObject({ status: 'needs_check', check_reason: 'project_closed' });
    await expect(confirm(c.as('admin'), s)).rejects.toThrow('project_closed');
    await expect(
      t.asUser(c.as('admin'), (q) =>
        q('SELECT app.update_supplier_invoice($1, NULL, $2::jsonb)', [s, JSON.stringify([woodLine(c, { project_id: id })])]),
      ),
    ).rejects.toThrow('invalid_event');
  });
});

describe('opening balances', () => {
  it("set_supplier_opening_balance(S1, 500000, '2025-01-01') -> kind opening, confirmed, no number; again -> already_decided", async () => {
    const c = await fresh();
    const id = await val<string>(c.as('admin'), `SELECT app.set_supplier_opening_balance($1, 500000, '2025-01-01')::text AS v`, [c.p.supplier]);
    expect(await inv(id)).toEqual({ status: 'confirmed', number: null, kind: 'opening', check_reason: null, total: 500000 });
    await expect(
      t.asUser(c.as('admin'), (q) => q(`SELECT app.set_supplier_opening_balance($1, 1000, '2025-01-01')`, [c.p.supplier])),
    ).rejects.toThrow('already_decided');
    await expect(t.asUser(c.as('office'), (q) => q(`SELECT app.set_supplier_opening_balance($1, 1, '2025-01-01')`, [c.p.supplier]))).rejects.toThrow(
      'forbidden_role',
    );
    await expect(
      t.asUser({ userId: B.userIds.admin, companyId: B.companyId }, (q) =>
        q(`SELECT app.set_supplier_opening_balance($1, 1, '2025-01-01')`, [c.p.supplier]),
      ),
    ).rejects.toThrow('not_found');
    const s2 = await val<string>(c.as('admin'), `SELECT app.create_supplier('S2', 'test/s2.jpg')::text AS v`);
    await expect(t.asUser(c.as('admin'), (q) => q(`SELECT app.set_supplier_opening_balance($1, 0, '2025-01-01')`, [s2]))).rejects.toThrow(
      'invalid_amount',
    );
    await expect(t.asUser(c.as('admin'), (q) => q(`SELECT app.set_supplier_opening_balance($1, 1, app.today() + 1)`, [s2]))).rejects.toThrow(
      'invalid_date',
    );
    expect(await moves(c.co.companyId)).toEqual([]);
  });
});

describe('receipt allocation', () => {
  it.each([1, 2, 10, 50, 100, 200])('revalues only the four remaining units across %i lines', async count => {
    const c = await fresh();
    const { line } = await postedReceipt(c, 100000);
    await t.asUser(c.as('owner'), q => q(
      "SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'issue_production', 6, NULL, 'test', NULL)",
      [c.cat.wood, c.cat.warehouse]));
    const id = await propose(c.as('magasin'), woodHeader(c), Array.from({ length: count }, () =>
      woodLine(c, { receipt_line_id: line, qty: 10 / count, line_total_centimes: 120000 / count, vat_centimes: 20000 / count })));
    const start = performance.now();
    await confirm(c.as('admin'), id);
    console.info('receipt allocation', count, (performance.now() - start).toFixed(1), 'ms');
    expect(await costs(c.cat.wood)).toEqual({ qty: '4.000', value: 48000 });
    expect((await moves(c.co.companyId)).filter(m => m.type === 'revaluation').reduce((a, m) => a + m.value, 0)).toBe(8000);
    expect(await t.asAdmin(q => q(`SELECT sum(price_diff_unposted_centimes)::int AS remainder
      FROM supplier_invoice_lines WHERE supplier_invoice_id=$1`, [id]))).toEqual([{ remainder: 12000 }]);
  });

  it('deducts earlier confirmed partial bills from the eligible four units', async () => {
    const c = await fresh();
    const { line } = await postedReceipt(c, 100000);
    await t.asUser(c.as('owner'), q => q(
      "SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'issue_production', 6, NULL, 'test', NULL)",
      [c.cat.wood, c.cat.warehouse]));
    for (const qty of [3, 7]) {
      const id = await propose(c.as('magasin'), woodHeader(c, {
        supplier_ref: 'PART-' + qty, total_centimes: qty * 12000, vat_centimes: qty * 2000,
      }), [woodLine(c, { receipt_line_id: line, qty, line_total_centimes: qty * 12000, vat_centimes: qty * 2000 })]);
      await confirm(c.as('admin'), id);
    }
    expect(await costs(c.cat.wood)).toEqual({ qty: '4.000', value: 48000 });
    expect((await moves(c.co.companyId)).filter(m => m.type === 'revaluation').map(m => m.value)).toEqual([6000, 2000]);
  });

  it.each([true, false])('reconciles receipt cents across thirds, separate invoices = %s', async separate => {
    const c = await fresh();
    const { line } = await postedReceipt(c, 10000, 3);
    const amounts = [3333, 3333, 3334];
    for (const [i, parts] of (separate ? amounts.map(x => [x]) : [amounts]).entries()) {
      const id = await propose(c.as('magasin'), woodHeader(c, {
        supplier_ref: 'THIRDS-' + i, total_centimes: parts.reduce((a, x) => a + x, 0), vat_centimes: 0,
      }), parts.map(x => woodLine(c, { receipt_line_id: line, qty: 1, line_total_centimes: x, vat_centimes: 0 })));
      await confirm(c.as('admin'), id);
    }
    expect(await costs(c.cat.wood)).toEqual({ qty: '3.000', value: 10000 });
    expect((await moves(c.co.companyId)).reduce((a, m) => a + m.value, 0)).toBe(10000);
  });
});
