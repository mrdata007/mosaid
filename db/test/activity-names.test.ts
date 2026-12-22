// 1597: app.my_activities names the record of every planned activity (clock menu, activity view): the printed number of a document
// (DV-2026-0086, not 86), the customer / supplier of a draft, the name of an opportunity, the number of a contract.
// And a name never tells more than the person could read on the record itself: compared, role by role, with what the row rules
// give the same person (the function is a definer one, so they do not apply inside it).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROLES, type Role } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { createContract, seedContractsCo, type ContractsCo } from './fixtures/contracts.js';
import { createInvoice, serviceLine } from './fixtures/invoicing.js';

let t: TestDb;
let A: ContractsCo;
let B: ContractsCo;
let todoA = '';
let todoB = '';
let siteOne = '';

interface Rec {
  type: string;
  id: string;
  /** What the owner reads. */
  label: string;
}
const R: Record<string, Rec> = {};

/** The table of each record type (the row rules of which are the reference). */
const TABLE: Record<string, string> = {
  quote: 'quotes', sales_order: 'sales_orders', delivery_note: 'delivery_notes', invoice: 'invoices', customer: 'customers', supplier: 'suppliers',
  purchase_order: 'purchase_orders', receipt: 'receipts', supplier_invoice: 'supplier_invoices', payment: 'payments', expense: 'expenses',
  product: 'products', item: 'items', production_run: 'production_runs', project: 'projects', employee: 'employees', project_task: 'project_tasks',
  opportunity: 'opportunities', tender: 'tenders', guarantee: 'guarantees', public_contract: 'contracts',
};
const CUSTOMER = 'Client 1';
const SUPPLIER = 'Fournisseur 1';

const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
/** An insert or a call answering one id, as the admin. */
const id = async (sql: string, params: unknown[] = []) => (await admin<{ id: string }>(sql, params))[0]!.id;
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const names = async (who: UserCtx): Promise<Map<string, string | null>> =>
  new Map((await t.asUser(who, (q) => q<{ record_id: string; record_label: string | null }>('SELECT record_id::text, record_label FROM app.my_activities()'))).map((r) => [r.record_id, r.record_label]));

const todoOf = (c: ContractsCo) => id(`SELECT id::text FROM activity_types WHERE company_id = $1 AND key = 'todo'`, [c.co.companyId]);
/** One planned activity on a record, for one person (the admin writes it: what is tested is who reads its name). */
const plan = (c: ContractsCo, todo: string, type: string, record: string, user: string) =>
  admin(
    `INSERT INTO record_activities (company_id, record_type, record_id, activity_type_id, summary, due_date, assigned_user_id, created_by)
     VALUES ($1, $2::app.chatter_record_type, $3, $4, 'Relancer', DATE '2026-12-30', $5, $6)`,
    [c.co.companyId, type, record, todo, user, c.co.userIds.owner],
  );
/** A role of its own holding exactly these codes (the rows are written directly: no code is added along), with an activity on every record. */
async function person(name: string, phone: string, codes: string[]): Promise<UserCtx> {
  const role = await val<string>(A.as('owner'), 'SELECT app.create_role($1)::text AS v', [name]);
  const user = await val<string>(A.as('owner'), 'SELECT app.create_member($1, $2, $3, $4)::text AS v', [name, phone, role, `file:${randomUUID()}`]);
  await admin('DELETE FROM role_permissions WHERE company_id = $1 AND role_id = $2', [A.co.companyId, role]);
  await admin('INSERT INTO role_permissions (company_id, role_id, permission_code) SELECT $1, $2, unnest($3::text[])', [A.co.companyId, role, codes]);
  for (const r of Object.values(R)) await plan(A, todoA, r.type, r.id, user);
  return { userId: user, companyId: A.co.companyId };
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedContractsCo(t, 'Atelier Noms');
  B = await seedContractsCo(t, 'Atelier Voisin');
  todoA = await todoOf(A);
  todoB = await todoOf(B);
  const co = A.co.companyId;
  const owner = A.co.userIds.owner;
  const { customer, supplier } = A.p;
  const { warehouse } = A.cat;
  const photo = 'test/x.jpg';
  const add = (key: string, type: string, label: string, record: string) => {
    R[key] = { type, id: record, label };
  };
  const quote = () => val<string>(A.as('ventes'), 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [customer, JSON.stringify([{ description: 'Pose', qty: 1, unit_price_centimes: 1000, vat_rate_bp: 2000 }])]);
  const site = (name: string) => val<string>(A.as('owner'), `SELECT app.create_chantier_once(gen_random_uuid(), NULL, $1, NULL, '{}'::jsonb, 'suivi', NULL)::text AS v`, [name]);
  const storeOf = (project: string) => id('SELECT site_location_id::text AS id FROM chantiers WHERE project_id = $1', [project]);

  // sales
  add('quote draft', 'quote', CUSTOMER, await quote());
  add('quote numbered', 'quote', 'DV-2026-0086', await id(
    `INSERT INTO quotes (company_id, number, year, customer_id, status, quote_date, prices_include_vat, ht_centimes, vat_centimes, ttc_centimes, created_by)
     VALUES ($1, 86, 2026, $2, 'sent', '2026-12-01', false, 1000, 200, 1200, $3) RETURNING id::text`, [co, customer, owner]));
  add('sales order', 'sales_order', 'BC-2026-0007', await id(
    `INSERT INTO sales_orders (company_id, number, year, customer_id, order_date, prices_include_vat, ht_centimes, vat_centimes, ttc_centimes, created_by)
     VALUES ($1, 7, 2026, $2, '2026-12-01', false, 1000, 200, 1200, $3) RETURNING id::text`, [co, customer, owner]));
  const note = (number: number | null) => id(
    `INSERT INTO delivery_notes (company_id, number, year, customer_id, status, delivery_date, location_id, created_by, posted_by, posted_at)
     VALUES ($1, $2::int, CASE WHEN $2::int IS NULL THEN NULL ELSE 2026 END, $3, CASE WHEN $2::int IS NULL THEN 'draft' ELSE 'posted' END::app.delivery_status, '2026-12-01', $4, $5,
             CASE WHEN $2::int IS NULL THEN NULL ELSE $5::uuid END, CASE WHEN $2::int IS NULL THEN NULL ELSE now() END) RETURNING id::text`, [co, number, customer, warehouse, owner]);
  add('delivery draft', 'delivery_note', CUSTOMER, await note(null));
  add('delivery numbered', 'delivery_note', 'BL-2026-10012', await note(10012)); // over 9999: never cut
  add('invoice draft', 'invoice', CUSTOMER, await createInvoice(t, A.as('office'), customer, [serviceLine(1000)]));
  const invoice = (fields: Record<string, unknown>) => {
    const all = { status: 'posted', customer_id: customer, prices_include_vat: false, ht_centimes: 1000, posted_by: owner, posted_at: '2026-12-02T00:00:00Z', created_by: owner, ...fields };
    const keys = Object.keys(all);
    return id(`INSERT INTO invoices (company_id, ${keys.join(', ')}) VALUES ($1, ${keys.map((_, i) => `$${i + 2}`).join(', ')}) RETURNING id::text`, [co, ...Object.values(all)]);
  };
  add('invoice posted', 'invoice', 'FA-2026-0044', await invoice({
    kind: 'invoice', number: 44, year: 2026, display_number: 'FA-2026-0044', invoice_date: '2026-12-02', vat_centimes: 200, ttc_centimes: 1200, seller_legal: '{}', buyer_legal: '{}',
  }));
  add('invoice opening', 'invoice', 'FA 2025-118', await invoice({ kind: 'opening', invoice_date: '2025-12-01', vat_centimes: 0, ttc_centimes: 1000, opening_ref: 'FA 2025-118' }));
  add('invoice opening, no reference', 'invoice', CUSTOMER, await invoice({ kind: 'opening', invoice_date: '2025-12-01', vat_centimes: 0, ttc_centimes: 1000 }));

  // purchases
  const order = (number: number | null) => id(
    `INSERT INTO purchase_orders (company_id, number, year, supplier_id, status, order_date, created_by)
     VALUES ($1, $2::int, CASE WHEN $2::int IS NULL THEN NULL ELSE 2026 END, $3, CASE WHEN $2::int IS NULL THEN 'draft' ELSE 'sent' END::app.po_status,
             CASE WHEN $2::int IS NULL THEN NULL ELSE DATE '2026-12-01' END, $4) RETURNING id::text`, [co, number, supplier, owner]);
  add('purchase order draft', 'purchase_order', SUPPLIER, await order(null));
  add('purchase order numbered', 'purchase_order', 'BCF-2026-0041', await order(41));
  const receipt = (number: number | null, location: string) => id(
    `INSERT INTO receipts (company_id, number, year, supplier_id, status, receipt_date, location_id, drafted_by, posted_by, posted_at)
     VALUES ($1, $2::int, CASE WHEN $2::int IS NULL THEN NULL ELSE 2026 END, $3, CASE WHEN $2::int IS NULL THEN 'draft' ELSE 'posted' END::app.receipt_status, '2026-12-01', $4, $5,
             CASE WHEN $2::int IS NULL THEN NULL ELSE $5::uuid END, CASE WHEN $2::int IS NULL THEN NULL ELSE now() END) RETURNING id::text`, [co, number, supplier, location, owner]);
  siteOne = await site('Villa Un');
  const siteTwo = await site('Villa Deux');
  add('receipt draft', 'receipt', SUPPLIER, await receipt(null, warehouse));
  add('receipt numbered', 'receipt', 'BRF-2026-0003', await receipt(3, warehouse));
  add('receipt of site one', 'receipt', 'BRF-2026-0004', await receipt(4, await storeOf(siteOne)));
  add('receipt of site two', 'receipt', 'BRF-2026-0005', await receipt(5, await storeOf(siteTwo)));
  const bill = (fields: Record<string, unknown>) => {
    const keys = Object.keys(fields);
    return id(`INSERT INTO supplier_invoices (company_id, proposed_by, ${keys.join(', ')}) VALUES ($1, $2, ${keys.map((_, i) => `$${i + 3}`).join(', ')}) RETURNING id::text`, [co, owner, ...Object.values(fields)]);
  };
  add('bill of a supplier', 'supplier_invoice', SUPPLIER, await bill({ kind: 'invoice', photo_path: photo, supplier_id: supplier, supplier_ref: 'F-77' }));
  add('bill, supplier unknown', 'supplier_invoice', 'F-78', await bill({ kind: 'invoice', photo_path: photo, supplier_ref: 'F-78' }));
  add('bill numbered', 'supplier_invoice', '2026/0012', await bill({
    kind: 'invoice', photo_path: photo, supplier_id: supplier, supplier_ref: 'F-79', invoice_date: '2026-12-01', total_centimes: 1200, vat_centimes: 200,
    status: 'confirmed', number: 12, year: 2026, decided_by: owner, decided_at: '2026-12-02T00:00:00Z',
  }));
  add('bill opening', 'supplier_invoice', 'Reprise 9', await bill({
    kind: 'opening', supplier_id: supplier, opening_ref: 'Reprise 9', invoice_date: '2025-12-01', total_centimes: 1200, vat_centimes: 0,
    status: 'confirmed', decided_by: owner, decided_at: '2026-12-02T00:00:00Z',
  }));

  // money
  const payment = (direction: 'in' | 'out', number: number) => id(
    `INSERT INTO payments (company_id, direction, number, year, customer_id, supplier_id, method, amount_centimes, paid_on, status, status_changed_on, photo_path, created_by)
     VALUES ($1, $2, $3, 2026, $4, $5, 'transfer', 100, '2026-12-01', 'cleared', '2026-12-01', $6, $7) RETURNING id::text`,
    [co, direction, number, direction === 'in' ? customer : null, direction === 'out' ? supplier : null, photo, owner]);
  add('payment received', 'payment', '2026/0021', await payment('in', 21));
  add('payment made', 'payment', '2026/0022', await payment('out', 22));
  const category = await id(`INSERT INTO expense_categories (company_id, name, icon) VALUES ($1, 'Gasoil', 'fuel') RETURNING id::text`, [co]);
  const expense = (supplierId: string | null, categoryId: string | null) => id(
    `INSERT INTO expenses (company_id, client_event_id, photo_path, supplier_id, category_id, proposed_by) VALUES ($1, gen_random_uuid(), $2, $3, $4, $5) RETURNING id::text`,
    [co, photo, supplierId, categoryId, owner]);
  add('expense at a supplier', 'expense', SUPPLIER, await expense(supplier, category));
  add('expense of a category', 'expense', 'Gasoil', await expense(null, category));
  add('expense with a number only', 'expense', '2026/0051', await id(
    `INSERT INTO expenses (company_id, client_event_id, photo_path, status, number, year, expense_date, total_centimes, vat_centimes, paid_from, proposed_by, decided_by, decided_at)
     VALUES ($1, gen_random_uuid(), $2, 'confirmed', 51, 2026, '2026-12-01', 1000, 0, 'bank', $3, $3, now()) RETURNING id::text`, [co, photo, owner]));

  // names
  add('customer', 'customer', CUSTOMER, customer);
  add('supplier', 'supplier', SUPPLIER, supplier);
  add('product', 'product', 'P', A.prod.product);
  add('item', 'item', (await admin<{ name: string }>('SELECT name FROM items WHERE id = $1', [A.chair]))[0]!.name, A.chair);
  add('employee', 'employee', 'E1', A.prod.e1);
  add('production run', 'production_run', '2026/0031', await id(
    `INSERT INTO production_runs (company_id, number, year, product_id, quantity, created_by) VALUES ($1, 31, 2026, $2, 1, $3) RETURNING id::text`, [co, A.prod.product, owner]));
  const project = await val<string>(A.as('owner'), 'SELECT app.create_project($1, $2)::text AS v', ['Villa Anfa', `file:${randomUUID()}`]);
  add('project', 'project', 'Villa Anfa', project);
  const task = (p: string, title: string) => val<string>(A.as('owner'), `SELECT app.task_create_once(gen_random_uuid(), $1, $2, NULL, '{}'::jsonb)::text AS v`, [p, title]);
  add('task', 'project_task', 'Poser la porte', await task(project, 'Poser la porte'));
  add('site', 'project', 'Villa Deux', siteTwo);
  add('task of site two', 'project_task', 'Couler la dalle', await task(siteTwo, 'Couler la dalle'));

  // CRM: one opportunity of the owner, one of the salesman
  const opportunity = (who: Role, name: string) => val<string>(A.as(who), `SELECT app.opportunity_create_once(gen_random_uuid(), $1, NULL, '{}'::jsonb)::text AS v`, [name]);
  add('opportunity of the owner', 'opportunity', 'Portail coulissant', await opportunity('owner', 'Portail coulissant'));
  add('opportunity of the salesman', 'opportunity', 'Cuisine Bennani', await opportunity('ventes', 'Cuisine Bennani'));

  // public contracts
  const tender = await val<string>(A.as('ventes'), 'SELECT app.tender_create_once(gen_random_uuid(), $1::jsonb)::text AS v', [
    JSON.stringify({ reference: 'AO 12/2026', buyer_name: 'Commune', object: 'Objet', nature: 'travaux' })]);
  add('tender', 'tender', 'AO 12/2026', tender);
  const contract = await createContract(t, A, { number: 'M-044/2026' });
  add('contract', 'public_contract', 'M-044/2026', contract);
  const guarantee = (fields: { tender?: string; contract?: string; reference?: string }) => id(
    `INSERT INTO guarantees (company_id, tender_id, contract_id, kind, reference, amount_centimes, created_by) VALUES ($1, $2, $3, 'autre', $4, 100000, $5) RETURNING id::text`,
    [co, fields.tender ?? null, fields.contract ?? null, fields.reference ?? null, owner]);
  add('guarantee of a tender', 'guarantee', 'AO 12/2026', await guarantee({ tender, reference: 'CP-1' }));
  add('guarantee of a contract', 'guarantee', 'M-044/2026', await guarantee({ contract, reference: 'CD-1' }));

  for (const r of Object.values(R)) for (const role of ROLES) await plan(A, todoA, r.type, r.id, A.co.userIds[role]);
}, 240_000);

afterAll(async () => {
  await t.db.close();
});

describe('1597 activity names', () => {
  it('the owner reads the name of every record: printed number, else customer / supplier, else its own name', async () => {
    const seen = await names(A.as('owner'));
    expect(Object.fromEntries(Object.entries(R).map(([k, r]) => [k, seen.get(r.id)]))).toEqual(Object.fromEntries(Object.entries(R).map(([k, r]) => [k, r.label])));
  });
});

describe('1597 a name tells no more than the row rules', () => {
  /** Every name `who` reads is on a row the same person can read; a partner's name is on a partner it can read. */
  async function check(who: UserCtx, label: string) {
    const seen = await names(who);
    const leaks: string[] = [];
    await t.asUser(who, async (q) => {
      const partners = new Set((await q<{ name: string }>('SELECT name FROM customers UNION SELECT name FROM suppliers')).map((r) => r.name));
      const contracts = new Set((await q<{ number: string }>('SELECT number FROM contracts')).map((r) => r.number));
      for (const [key, r] of Object.entries(R)) {
        const name = seen.get(r.id) ?? null;
        if (name === null) continue;
        const readable = (await q('SELECT id FROM ' + TABLE[r.type] + ' WHERE id = $1', [r.id])).length === 1;
        if (!readable) leaks.push(`${key}: "${name}" but the record is not readable`);
        if ([CUSTOMER, SUPPLIER].includes(name) && !partners.has(name)) leaks.push(`${key}: "${name}" but no right on partners`);
        if (name === R.contract!.label && !contracts.has(name)) leaks.push(`${key}: "${name}" but no right on contracts`);
      }
    });
    expect(leaks, label).toEqual([]);
    return seen;
  }

  it('every role of the company', async () => {
    const counts: Record<string, number> = {};
    for (const role of ROLES) counts[role] = [...(await check(A.as(role), role)).values()].filter((n) => n !== null).length;
    // the check above is not empty: people do read names, and not all of them
    expect(counts.owner).toBe(Object.keys(R).length);
    expect(counts.ventes).toBeGreaterThan(10);
    expect(counts.worker).toBeLessThan(counts.ventes!);
  });

  it('a salesman reads his own opportunity, never the name of a colleague\'s', async () => {
    const seen = await check(A.as('ventes'), 'ventes');
    expect(await val<boolean>(A.as('ventes'), `SELECT app.has_permission('crm.view_all') AS v`)).toBe(false);
    expect(seen.get(R['opportunity of the salesman']!.id)).toBe('Cuisine Bennani');
    expect(seen.get(R['opportunity of the owner']!.id)).toBeNull();
  });

  it('a buyer of one site: the receipt of another site\'s store has no name', async () => {
    const who = await person('Acheteur site un', '+212600000871', ['purchases.view', 'purchase_prices.view', 'partners.view', 'sites.view']);
    await t.asUser(A.as('owner'), (q) => q('SELECT app.set_chantier_members($1, $2::jsonb)', [siteOne, JSON.stringify([{ user_id: who.userId, role: 'chef' }])]));
    const seen = await check(who, 'site buyer');
    expect(seen.get(R['receipt of site one']!.id)).toBe('BRF-2026-0004');
    expect(seen.get(R['receipt numbered']!.id)).toBe('BRF-2026-0003');
    expect(seen.get(R['receipt of site two']!.id)).toBeNull();
    // neither the other site itself nor its task
    expect(seen.get(R.site!.id)).toBeNull();
    expect(seen.get(R['task of site two']!.id)).toBeNull();
  });

  it('documents without the right on partners: numbers yes, customer and supplier names no', async () => {
    const who = await person('Sans contacts', '+212600000872', ['sales.view', 'purchases.view', 'expenses.view']);
    const seen = await check(who, 'no partners.view');
    expect(seen.get(R['quote numbered']!.id)).toBe('DV-2026-0086');
    expect(seen.get(R['purchase order numbered']!.id)).toBe('BCF-2026-0041');
    for (const key of ['quote draft', 'delivery draft', 'invoice draft', 'purchase order draft', 'receipt draft', 'customer', 'supplier']) expect([key, seen.get(R[key]!.id)]).toEqual([key, null]);
    // what is left to say without the supplier's name
    expect(seen.get(R['bill of a supplier']!.id)).toBe('F-77');
    expect(seen.get(R['expense at a supplier']!.id)).toBe('Gasoil');
  });

  it('tenders without contracts: a contract\'s guarantee shows the bank\'s reference, not the contract', async () => {
    const who = await person('Appels d offres', '+212600000873', ['tenders.view']);
    const seen = await check(who, 'tenders only');
    expect(seen.get(R['guarantee of a tender']!.id)).toBe('AO 12/2026');
    expect(seen.get(R['guarantee of a contract']!.id)).toBe('CD-1');
    expect(seen.get(R.contract!.id)).toBeNull();
  });

  it('nobody without a right reads anything but products, items and production runs (open to every member)', async () => {
    const who = await person('Aucun droit', '+212600000874', []);
    const seen = await check(who, 'no right');
    const named = Object.entries(R).filter(([, r]) => seen.get(r.id) !== null).map(([, r]) => r.type);
    expect([...new Set(named)].sort()).toEqual(['item', 'product', 'production_run']);
  });

  it('another company\'s record has no name, even with an activity pointing at it', async () => {
    for (const r of Object.values(R)) await plan(B, todoB, r.type, r.id, B.co.userIds.owner);
    const seen = await names(B.as('owner'));
    expect(seen.size).toBe(new Set(Object.values(R).map((r) => r.id)).size);
    expect([...seen.values()].filter((n) => n !== null)).toEqual([]);
  });

  it('same owner and rights as before: definer of app_owner, fixed search_path, app_user only', async () => {
    const [f] = await admin<{ definer: boolean; owner: string; path: string; acl: string[] }>(
      `SELECT p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS owner, p.proconfig::text AS path,
              ARRAY(SELECT CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(x.grantee) END FROM aclexplode(p.proacl) x ORDER BY 1)::text[] AS acl
         FROM pg_proc p WHERE p.oid = 'app.my_activities()'::regprocedure`);
    expect(f).toEqual({ definer: true, owner: 'app_owner', path: '{"search_path=app, public, pg_temp"}', acl: ['app_owner', 'app_user'] });
  });
});
