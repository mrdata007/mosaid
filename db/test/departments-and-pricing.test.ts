// 0036: department roles, prices typed without VAT, invoice number format lock, stable VAT months
// [Ali 2026-11-17].
//   1. Templates of a NEW company: owner, admin, achats, ventes, finance, rh, magasin, production,
//      checker, worker, rep, driver (no office). Upgrade: existing companies keep office untouched;
//      their warehouse role becomes magasin (same role, same members, same codes); the missing
//      department roles are added.
//   2. New companies type prices WITHOUT VAT (prices_include_vat default false); VAT is added at the
//      bottom, rounded line by line. Existing companies keep their setting.
//   3. The invoice number format is locked (format_locked) while invoicing is live and once a
//      numbered invoice / credit note exists.
//   4. A VAT month never changes after the fact: a later bounce, cancelled expense, credit note or
//      released allocation shows in the month it happens, as a negative line [Verify accountant].
//
// Hand-computed (test rate 2000 bp, test values only):
//   HT lines: 3 x 3333 -> HT 9999, VAT round(1999.8) = 2000; 1 x 2 -> HT 2, VAT round(0.4) = 0 (twice).
//   Totals 10003 / 2000 / 12003 (one rounding on the total would give 2001).
//   INV = 3 CHAIR at 10000 TTC -> 30000 / VAT 5000; credit note 1 CHAIR -> 10000 / VAT 1667.
//   Paid 15000, credit note, then 5000: 2500 (round(15000 x 5000 / 30000)), then 3333 - 2500 = 833.
import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPglite, type Db } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { DRAFT_ONLY_TEMPLATES, NEW_COMPANY_TEMPLATES, TEMPLATE_NAMES, TEMPLATE_ROLES } from '../src/permissions.js';
import type { Role } from '../src/seed.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, chairLine, goLive, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';
import { giveFixtureSupplierTaxId } from './fixtures/ledger-expense.js';

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

const sorted = (xs: readonly string[]): string[] => [...xs].sort();

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

let n = 0;
async function fresh(live = true): Promise<InvoicingCo> {
  n += 1;
  const c = await seedInvoicing(t, `Atelier D${n}`, { live });
  await t.asUser(c.as('owner'), (q) =>
    q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 20, 760000, 'test', NULL)`, [c.chair, c.cat.warehouse]),
  );
  return c;
}

// ---------------------------------------------------------------------------------------------
// 1. Department templates
// ---------------------------------------------------------------------------------------------


/** Codes added to the department templates after 0036 (0045 chatter, 0064 drive, 0066 projets, 0068 tenders, 0079 chantiers, 0115 inbox, 0130 contracts, 0145 crm, 0165 credit). */
const LATER_CODES = ['chatter.post', 'drive.view', 'drive.upload', 'sites.view', 'sites.view_all', 'tasks.manage', 'timesheets.log', 'timesheets.approve', 'tenders.view', 'tenders.manage', 'inbox.submit', 'inbox.view', 'inbox.process', 'contracts.view', 'contracts.manage', 'crm.view', 'crm.manage', 'credit.manage', 'stock_value.view', 'ledger.view', 'ledger.post_manual', 'ledger.setup'];
// sage-task-3: the upgrade fixture ends at 0036.
LATER_CODES.push('bank.view', 'bank.import', 'bank.reconcile');
LATER_CODES.push('payroll.view', 'payroll.prepare', 'payroll.declare', 'payroll.pay');
LATER_CODES.push('cheques.prepare', 'cheques.issue'); // 0991
LATER_CODES.push('cash_forecast.manage'); // 1190
LATER_CODES.push('collection.view', 'collection.send'); // 1200
LATER_CODES.push('payments.propose'); // 1300
LATER_CODES.push('team_chat.use'); // 1628

describe('templates of a company created after 0036', () => {
  let companyId: string;

  beforeAll(async () => {
    companyId = (await t.asAdmin((q) => q<{ id: string }>(`INSERT INTO companies (name) VALUES ('Neuve') RETURNING id::text AS id`)))[0]!.id;
    await t.asAdmin((q) => q('SELECT app.create_template_roles($1)', [companyId]));
  });

  it('12 roles, no office: keys, French department names, draft_only = worker and magasin, codes = TEMPLATE_ROLES', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ id: string; template_key: Role; name: string; is_owner: boolean; draft_only: boolean }>(
        'SELECT id::text, template_key, name, is_owner, draft_only FROM company_roles WHERE company_id = $1',
        [companyId],
      ),
    );
    expect(sorted(rows.map((r) => r.template_key))).toEqual(sorted(NEW_COMPANY_TEMPLATES));
    expect(rows.some((r) => r.template_key === 'office')).toBe(false);
    expect(sorted(rows.filter((r) => r.draft_only).map((r) => r.template_key))).toEqual(sorted(DRAFT_ONLY_TEMPLATES));
    expect(rows.filter((r) => r.is_owner).map((r) => r.template_key)).toEqual(['owner']);
    for (const r of rows) {
      expect([r.template_key, r.name]).toEqual([r.template_key, TEMPLATE_NAMES[r.template_key]]);
      const codes = (
        await t.asAdmin((q) => q<{ c: string }>('SELECT permission_code AS c FROM role_permissions WHERE role_id = $1', [r.id]))
      ).map((x) => x.c);
      expect([r.template_key, sorted(codes)]).toEqual([r.template_key, r.is_owner ? [] : sorted(TEMPLATE_ROLES[r.template_key])]);
    }
    const names = rows.map((r) => r.name);
    for (const fr of ['Achats', 'Ventes', 'Finance', 'RH', 'Magasin', 'Production']) expect(names).toContain(fr);
  });

  it('department lists [Ali 2026-11-17]: ventes has no costs.view; finance has costs.view, vat.view, cash.manage; rh has wages.edit', () => {
    expect(TEMPLATE_ROLES.ventes).not.toContain('costs.view');
    expect(TEMPLATE_ROLES.ventes).toEqual(expect.arrayContaining(['sales.manage', 'sales.post', 'payments.record', 'partners.edit']));
    expect(TEMPLATE_ROLES.achats).toEqual(
      expect.arrayContaining(['purchases.manage', 'purchases.post', 'supplier_payments.record', 'purchase_prices.view']),
    );
    expect(TEMPLATE_ROLES.achats).not.toContain('sales.view');
    expect(TEMPLATE_ROLES.finance).toEqual(
      expect.arrayContaining(['cash.manage', 'payments.record', 'supplier_payments.record', 'expenses.confirm', 'vat.view', 'costs.view']),
    );
    expect(sorted(TEMPLATE_ROLES.rh)).toEqual([
      'chatter.post', 'drive.upload', 'drive.view', 'employees.edit', 'employees.view', 'inbox.submit',
      'payroll.declare', 'payroll.pay', 'payroll.prepare', 'payroll.view', 'team_chat.use', 'wages.edit', 'wages.view',
    ]);
    expect(sorted(TEMPLATE_ROLES.production)).toEqual(
      sorted(['production.draft', 'production.manage', 'production.confirm', 'stock.post', 'stock.view_movements', 'chatter.post', 'drive.view', 'drive.upload',
             'tasks.manage', 'timesheets.log', 'timesheets.approve', 'inbox.submit', 'team_chat.use']),
    );
  });
});

describe('upgrade of a company created before 0036', () => {
  let db: Db;
  let dir: string;
  let oldCo: string;
  let clashCo: string;
  const ids: Record<string, string> = {};
  const before: Record<string, string[]> = {};
  let whUser: string;

  const codesOf = async (roleId: string): Promise<string[]> =>
    sorted((await db.query<{ c: string }>('SELECT permission_code AS c FROM role_permissions WHERE role_id = $1', [roleId])).map((r) => r.c));

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'db-0036-'));
    for (const f of readdirSync(MIGRATIONS_DIR)) if (/^\d{4}_.*\.sql$/.test(f) && f < '0036') copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
    db = await openPglite();
    await migrate(db, dir);
    const one = async (sql: string, params: unknown[] = []): Promise<string> => (await db.query<{ id: string }>(sql, params))[0]!.id;
    oldCo = await one(`INSERT INTO companies (name) VALUES ('Ancienne') RETURNING id::text AS id`);
    await db.query('SELECT app.create_template_roles($1)', [oldCo]);
    for (const r of await db.query<{ id: string; k: string }>('SELECT id::text, template_key AS k FROM company_roles WHERE company_id = $1', [oldCo])) {
      ids[r.k] = r.id;
      before[r.k] = await codesOf(r.id);
    }
    whUser = await one(`INSERT INTO users (display_name) VALUES ('Dépôt') RETURNING id::text AS id`);
    await db.query('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [oldCo, whUser, ids.warehouse]);
    const offUser = await one(`INSERT INTO users (display_name) VALUES ('Bureau') RETURNING id::text AS id`);
    await db.query('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [oldCo, offUser, ids.office]);
    // A company whose CEO already made a role called "finance": the template must not clash.
    clashCo = await one(`INSERT INTO companies (name) VALUES ('Clash') RETURNING id::text AS id`);
    await db.query('SELECT app.create_template_roles($1)', [clashCo]);
    await db.query(`INSERT INTO company_roles (company_id, name) VALUES ($1, 'finance')`, [clashCo]);

    copyFileSync(join(MIGRATIONS_DIR, '0036_departments_and_pricing.sql'), join(dir, '0036_departments_and_pricing.sql'));
    expect(await migrate(db, dir)).toEqual(['0036']);
  });

  afterAll(async () => {
    await db.close();
  });

  it('office keeps its id, name and codes; admin, checker, worker, rep, driver keep theirs', async () => {
    for (const k of ['office', 'admin', 'checker', 'worker', 'rep', 'driver']) {
      const r = await db.query<{ id: string; name: string }>('SELECT id::text, name FROM company_roles WHERE company_id = $1 AND template_key = $2', [oldCo, k]);
      expect([k, r]).toEqual([k, [{ id: ids[k], name: k }]]);
      expect([k, await codesOf(ids[k]!)]).toEqual([k, before[k]]);
    }
    expect(before.office!.length).toBe(23);
  });

  it('warehouse -> magasin: same role id, named Magasin, still draft_only, same codes; its member still holds purchases.draft', async () => {
    const r = await db.query<{ id: string; name: string; draft_only: boolean }>(
      `SELECT id::text, name, draft_only FROM company_roles WHERE company_id = $1 AND template_key = 'magasin'`,
      [oldCo],
    );
    expect(r).toEqual([{ id: ids.warehouse, name: 'Magasin', draft_only: true }]);
    expect(await codesOf(ids.warehouse!)).toEqual(before.warehouse);
    expect(await codesOf(ids.warehouse!)).toEqual(sorted(TEMPLATE_ROLES.magasin));
    const none = await db.query(`SELECT 1 FROM company_roles WHERE template_key = 'warehouse'`);
    expect(none.length).toBe(0);
    await db.exec('BEGIN');
    try {
      await db.query('SET LOCAL ROLE app_user');
      await db.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [whUser, oldCo]);
      const ok = await db.query<{ a: boolean; b: boolean }>(`SELECT app.has_permission('purchases.draft') AS a, app.has_permission('stock.post') AS b`);
      expect(ok).toEqual([{ a: true, b: false }]);
    } finally {
      await db.exec('ROLLBACK');
    }
  });

  it('the five missing department roles are added with their template codes; a name clash keeps the CEO role and skips the template', async () => {
    for (const k of ['achats', 'ventes', 'finance', 'rh', 'production'] as const) {
      const r = await db.query<{ id: string; name: string }>('SELECT id::text, name FROM company_roles WHERE company_id = $1 AND template_key = $2', [oldCo, k]);
      expect([k, r.length, r[0]?.name]).toEqual([k, 1, TEMPLATE_NAMES[k]]);
      // chatter.post (0045) and the drive codes (0064) are not in the templates at 0036.
      expect([k, await codesOf(r[0]!.id)]).toEqual([k, sorted(TEMPLATE_ROLES[k].filter((c) => !LATER_CODES.includes(c)))]);
    }
    const clash = await db.query<{ k: string | null; name: string }>(
      `SELECT template_key AS k, name FROM company_roles WHERE company_id = $1 AND lower(name) = 'finance'`,
      [clashCo],
    );
    expect(clash).toEqual([{ k: null, name: 'finance' }]);
  });

  it('prices: the old company keeps prices with VAT; a company created afterwards types them without VAT', async () => {
    const old = await db.query<{ v: boolean }>('SELECT prices_include_vat AS v FROM companies WHERE id = $1', [oldCo]);
    expect(old).toEqual([{ v: true }]);
    const nw = await db.query<{ v: boolean }>(`INSERT INTO companies (name) VALUES ('Après') RETURNING prices_include_vat AS v`);
    expect(nw).toEqual([{ v: false }]);
  });
});

// ---------------------------------------------------------------------------------------------
// 2. Prices typed without VAT
// ---------------------------------------------------------------------------------------------

describe('a new company types prices without VAT; VAT added at the bottom, line by line', () => {
  let c: InvoicingCo;
  const lines = (): object[] => [serviceLine(3333, 'Pose', { qty: 3 }), serviceLine(2, 'Vis'), serviceLine(2, 'Cheville')];

  beforeAll(async () => {
    c = await fresh();
    // The new-company default (0036), applied to this fixture company.
    await t.asAdmin((q) => q('UPDATE companies SET prices_include_vat = DEFAULT WHERE id = $1', [c.co.companyId]));
  });

  it('the company default is false', async () => {
    expect(await val<boolean>(c.as('worker'), 'SELECT app.company_prices_include_vat() AS v')).toBe(false);
  });

  it('quote: lines HT 9999 / 2 / 2; VAT once per rate (W3-A4, BR-CO-17) = round(10003 x 20 %) = 2001, put on the biggest line', async () => {
    const q = await val<string>(c.as('ventes'), 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [c.p.customer, JSON.stringify(lines())]);
    const h = await t.asAdmin((x) =>
      x<{ incl: boolean; ht: string; vat: string; ttc: string }>(
        'SELECT prices_include_vat AS incl, ht_centimes::text AS ht, vat_centimes::text AS vat, ttc_centimes::text AS ttc FROM quotes WHERE id = $1',
        [q],
      ),
    );
    expect(h).toEqual([{ incl: false, ht: '10003', vat: '2001', ttc: '12004' }]);
    const l = await t.asAdmin((x) =>
      x<{ p: string; ht: string; vat: string; ttc: string }>(
        'SELECT unit_price_centimes::text AS p, ht_centimes::text AS ht, vat_centimes::text AS vat, ttc_centimes::text AS ttc FROM quote_lines WHERE quote_id = $1 ORDER BY position',
        [q],
      ),
    );
    expect(l).toEqual([
      { p: '3333', ht: '9999', vat: '2001', ttc: '12000' },
      { p: '2', ht: '2', vat: '0', ttc: '2' },
      { p: '2', ht: '2', vat: '0', ttc: '2' },
    ]);
  });

  it('invoice posted by ventes: same split, totals 10003 / 2001 / 12004 (VAT once per rate)', async () => {
    const id = await val<string>(c.as('ventes'), `SELECT app.create_invoice($1, $2::jsonb, '2025-03-02')::text AS v`, [
      c.p.customer,
      JSON.stringify(lines()),
    ]);
    await approveInvoiceText(t, c, id);
    await t.asUser(c.as('ventes'), (q) => q('SELECT app.post_invoice($1)', [id]));
    const h = await t.asAdmin((x) =>
      x<{ s: string; incl: boolean; ht: string; vat: string; ttc: string }>(
        'SELECT status::text AS s, prices_include_vat AS incl, ht_centimes::text AS ht, vat_centimes::text AS vat, ttc_centimes::text AS ttc FROM invoices WHERE id = $1',
        [id],
      ),
    );
    expect(h).toEqual([{ s: 'posted', incl: false, ht: '10003', vat: '2001', ttc: '12004' }]);
    const l = await t.asAdmin((x) =>
      x<{ vat: string }>('SELECT vat_centimes::text AS vat FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [id]),
    );
    expect(l.map((r) => r.vat)).toEqual(['2001', '0', '0']);
  });
});

// ---------------------------------------------------------------------------------------------
// 3. Invoice number format lock
// ---------------------------------------------------------------------------------------------

describe('invoice number format locked once invoicing is live', () => {
  const setFormat = (c: InvoicingCo, f: string): Promise<unknown> =>
    t.asUser(c.as('owner'), (q) => q('SELECT app.set_invoice_number_format($1)', [f]));
  const display = async (id: string): Promise<string | null> =>
    (await t.asAdmin((q) => q<{ d: string | null }>('SELECT display_number AS d FROM invoices WHERE id = $1', [id])))[0]!.d;

  it('before going live the owner sets it; live -> format_locked; switched off with numbers issued -> still format_locked', async () => {
    const c = await fresh(false);
    await setFormat(c, '{kind_prefix}/{year}/{number:00000}');
    await goLive(t, c.co.companyId);
    await expect(setFormat(c, '{kind_prefix}-{year}-{number:0000}')).rejects.toThrow('format_locked');
    const id = await val<string>(c.as('office'), `SELECT app.create_invoice($1, $2::jsonb, '2025-03-02')::text AS v`, [
      c.p.customer,
      JSON.stringify([chairLine(c, 1, 10000)]),
    ]);
    await approveInvoiceText(t, c, id);
    await t.asUser(c.as('office'), (q) => q('SELECT app.post_invoice($1, $2)', [id, c.cat.warehouse]));
    expect(await display(id)).toBe('FA/2025/00001');
    await t.asUser(c.as('owner'), (q) => q('SELECT app.set_invoicing_live(false)'));
    await expect(setFormat(c, '{kind_prefix}-{year}-{number:0000}')).rejects.toThrow('format_locked');
    const f = await t.asAdmin((q) => q<{ f: string }>('SELECT invoice_number_format AS f FROM companies WHERE id = $1', [c.co.companyId]));
    expect(f).toEqual([{ f: '{kind_prefix}/{year}/{number:00000}' }]);
  });

  it('a direct write as app_owner is refused too (backstop); the same value is a no-op', async () => {
    const c = await fresh(true);
    await expect(
      t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_owner');
        await q(`UPDATE companies SET invoice_number_format = '{year}{kind_prefix}{number}' WHERE id = $1`, [c.co.companyId]);
      }),
    ).rejects.toThrow('format_locked');
    await t.asAdmin((q) => q('UPDATE companies SET invoice_number_format = invoice_number_format WHERE id = $1', [c.co.companyId]));
  });

  it('a live company: bad format -> invalid_event first; admin -> forbidden_role', async () => {
    const c = await fresh(true);
    await expect(setFormat(c, '{year}-{number}')).rejects.toThrow('invalid_event');
    await expect(t.asUser(c.as('admin'), (q) => q(`SELECT app.set_invoice_number_format('{kind_prefix}{year}{number}')`))).rejects.toThrow(
      'forbidden_role',
    );
  });
});

// ---------------------------------------------------------------------------------------------
// 4. Stable VAT months
// ---------------------------------------------------------------------------------------------

async function summary(c: UserCtx, year: number, month: number): Promise<[string, string, number | null, number, number][]> {
  const rows = await t.asUser(c, (q) =>
    q<{ side: string; source: string; rate: number | null; base: string; vat: string }>(
      `SELECT side, source, vat_rate_bp AS rate, base_ht_centimes::text AS base, vat_centimes::text AS vat FROM app.vat_summary($1, $2)`,
      [year, month],
    ),
  );
  return rows.map((r) => [r.side, r.source, r.rate, Number(r.base), Number(r.vat)]);
}

async function settled(c: UserCtx, year: number, month: number): Promise<[string, number][]> {
  const rows = await t.asUser(c, (q) =>
    q<{ side: string; vat: string }>('SELECT side, vat_centimes::text AS vat FROM app.vat_settled_summary($1, $2)', [year, month]),
  );
  return rows.map((r) => [r.side, Number(r.vat)]);
}

async function thisMonth(): Promise<[number, number]> {
  const r = await t.asAdmin((q) =>
    q<{ y: number; m: number }>('SELECT extract(year FROM app.today())::int AS y, extract(month FROM app.today())::int AS m'),
  );
  return [r[0]!.y, r[0]!.m];
}

async function postedInvoice(c: InvoicingCo, qty: number, date: string): Promise<string> {
  const id = await val<string>(c.as('office'), 'SELECT app.create_invoice($1, $2::jsonb, $3::date)::text AS v', [
    c.p.customer,
    JSON.stringify([chairLine(c, qty, 10000)]),
    date,
  ]);
  await approveInvoiceText(t, c, id);
  await t.asUser(c.as('office'), (q) => q('SELECT app.post_invoice($1, $2)', [id, c.cat.warehouse]));
  return id;
}

const payIn = (c: InvoicingCo, method: string, amount: number, on: string, doc: string, instrument: object = {}): Promise<string> =>
  val<string>(
    c.as('office'),
    `SELECT app.record_customer_payment($1, $2::app.payment_method, $3, $4::date, $5::jsonb, NULL, $6::jsonb)::text AS v`,
    [c.p.customer, method, amount, on, JSON.stringify(instrument), JSON.stringify([{ document_id: doc, amount_centimes: amount }])],
  );

async function creditOneChair(c: InvoicingCo, inv: string, date: string): Promise<void> {
  const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv])))[0]!.id;
  const cn = await val<string>(c.as('office'), 'SELECT app.create_credit_note($1, $2::jsonb, $3::date)::text AS v', [
    inv,
    JSON.stringify([{ invoice_line_id: line, qty: 1 }]),
    date,
  ]);
  await t.asUser(c.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn]));
}

describe('a VAT month never changes after the fact [Verify accountant]', () => {
  it('cancelled expense: March 2025 keeps +4000 in both summaries; the cancellation month shows -4000 (expense_cancelled)', async () => {
    const c = await fresh();
    await giveFixtureSupplierTaxId(t, c.p.supplier); // 1599: only an expense whose VAT is recoverable is counted
    const e = await val<string>(c.as('driver'), `SELECT app.propose_expense($1, 'test/t.jpg', NULL, $2::jsonb)::text AS v`, [
      crypto.randomUUID(),
      JSON.stringify({ total_centimes: 24000, vat_centimes: 4000, supplier_id: c.p.supplier }),
    ]);
    await t.asUser(c.as('finance'), (q) => q(`SELECT app.confirm_expense($1, '{"expense_date": "2025-03-12", "paid_from": "bank"}'::jsonb)`, [e]));
    const march = [['deductible', 'expense', null, 20000, 4000]];
    expect(await summary(c.as('finance'), 2025, 3)).toEqual(march);
    await t.asUser(c.as('finance'), (q) => q(`SELECT app.cancel_expense($1, 'doublon')`, [e]));
    expect(await summary(c.as('finance'), 2025, 3)).toEqual(march);
    expect(await settled(c.as('finance'), 2025, 3)).toEqual([['deductible', 4000]]);
    const [y, m] = await thisMonth();
    expect(await summary(c.as('finance'), y, m)).toEqual([['deductible', 'expense_cancelled', null, -20000, -4000]]);
    expect(await settled(c.as('finance'), y, m)).toEqual([['deductible', -4000]]);
  });

  it('cheque cleared 2025-04-10, bounced 2025-05-03: April keeps 5000, May -5000', async () => {
    const c = await fresh();
    const inv = await postedInvoice(c, 3, '2025-04-01');
    const ch = await payIn(c, 'cheque', 30000, '2025-04-02', inv, { number: 'CH-9' });
    await t.asUser(c.as('office'), (q) => q(`SELECT app.set_payment_status($1, 'cleared', '2025-04-10')`, [ch]));
    expect(await settled(c.as('finance'), 2025, 4)).toEqual([['collected', 5000]]);
    await t.asUser(c.as('office'), (q) => q(`SELECT app.set_payment_status($1, 'bounced', '2025-05-03')`, [ch]));
    expect(await settled(c.as('finance'), 2025, 4)).toEqual([['collected', 5000]]);
    expect(await settled(c.as('finance'), 2025, 5)).toEqual([['collected', -5000]]);
  });

  it('paid in full in June, credit note 1 CHAIR on 2025-07-05: June keeps 5000; July -1667 in both summaries', async () => {
    const c = await fresh();
    const inv = await postedInvoice(c, 3, '2025-06-01');
    await payIn(c, 'transfer', 30000, '2025-06-10', inv);
    expect(await settled(c.as('finance'), 2025, 6)).toEqual([['collected', 5000]]);
    await creditOneChair(c, inv, '2025-07-05');
    expect(await settled(c.as('finance'), 2025, 6)).toEqual([['collected', 5000]]);
    expect(await settled(c.as('finance'), 2025, 7)).toEqual([['collected', -1667]]);
    expect(await summary(c.as('finance'), 2025, 6)).toEqual([['collected', 'invoice', 2000, 25000, 5000]]);
    expect(await summary(c.as('finance'), 2025, 7)).toEqual([['collected', 'credit_note', 2000, -8333, -1667]]);
  });

  it('paid 15000 in September, credit note in October, 5000 in November: 2500, no row, 833 (total 3333)', async () => {
    const c = await fresh();
    const inv = await postedInvoice(c, 3, '2025-09-01');
    await payIn(c, 'transfer', 15000, '2025-09-10', inv);
    await creditOneChair(c, inv, '2025-10-05');
    await payIn(c, 'transfer', 5000, '2025-11-05', inv);
    expect(await settled(c.as('finance'), 2025, 9)).toEqual([['collected', 2500]]);
    expect(await settled(c.as('finance'), 2025, 10)).toEqual([]);
    expect(await settled(c.as('finance'), 2025, 11)).toEqual([['collected', 833]]);
  });

  it('transfer of August cancelled on 2025-09-02: August keeps 5000, September -5000', async () => {
    const c = await fresh();
    const inv = await postedInvoice(c, 3, '2025-08-01');
    const p = await payIn(c, 'transfer', 30000, '2025-08-05', inv);
    await t.asUser(c.as('office'), (q) => q(`SELECT app.set_payment_status($1, 'cancelled', '2025-09-02')`, [p]));
    expect(await settled(c.as('finance'), 2025, 8)).toEqual([['collected', 5000]]);
    expect(await settled(c.as('finance'), 2025, 9)).toEqual([['collected', -5000]]);
  });

  it('allocation released by hand today: August keeps 5000, this month -5000', async () => {
    const c = await fresh();
    const inv = await postedInvoice(c, 3, '2025-08-01');
    const p = await payIn(c, 'transfer', 30000, '2025-08-05', inv);
    const a = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM payment_allocations WHERE payment_id = $1', [p])))[0]!.id;
    await t.asUser(c.as('office'), (q) => q('SELECT app.release_allocation($1)', [a]));
    expect(await settled(c.as('finance'), 2025, 8)).toEqual([['collected', 5000]]);
    const [y, m] = await thisMonth();
    expect(await settled(c.as('finance'), y, m)).toEqual([['collected', -5000]]);
  });

  it('cheque cleared and bounced the same day: never counted, no row', async () => {
    const c = await fresh();
    const inv = await postedInvoice(c, 3, '2025-04-01');
    const ch = await payIn(c, 'cheque', 30000, '2025-04-02', inv, { number: 'CH-10' });
    await t.asUser(c.as('office'), (q) => q(`SELECT app.set_payment_status($1, 'cleared', '2025-04-10')`, [ch]));
    await t.asUser(c.as('office'), (q) => q(`SELECT app.set_payment_status($1, 'bounced', '2025-04-10')`, [ch]));
    expect(await settled(c.as('finance'), 2025, 4)).toEqual([]);
  });
});
