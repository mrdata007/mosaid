// 0042: what the Odoo importer (tools/odoo-import) needs from the database.
// - import_refs: one row per imported Odoo record (company + entity + Odoo ref unique), owner only.
// - Opening open items: several per customer / supplier, each with the Odoo number as its
//   reference (invoices.opening_ref / supplier_invoices.opening_ref). Never numbered by us.
// Test data only: fake companies, fake ICEs.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let custA: string;
let custA2: string;
let supA: string;
let custB: string;

const as = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });

async function one<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<T>(sql, params));
  return rows[0]!;
}

const customer = async (c: UserCtx, name: string): Promise<string> =>
  (await one<{ id: string }>(c, `SELECT app.create_customer($1, 'placeholder:odoo-import', '{}'::jsonb)::text AS id`, [name])).id;
const supplier = async (c: UserCtx, name: string): Promise<string> =>
  (await one<{ id: string }>(c, `SELECT app.create_supplier($1, 'placeholder:odoo-import', '{}'::jsonb)::text AS id`, [name])).id;

const custItem = (c: UserCtx, cust: string, ref: string | null, amount: number, date: string, due: string | null) =>
  one<{ id: string }>(c, 'SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, $2, $3, $4::date, $5::date)::text AS id', [cust, ref, amount, date, due]);
const supItem = (c: UserCtx, sup: string, ref: string | null, supRef: string | null, amount: number, date: string, due: string | null) =>
  one<{ id: string }>(c, 'SELECT app.add_supplier_open_item_once(gen_random_uuid(), $1, $2, $3, $4, $5::date, $6::date)::text AS id', [sup, ref, supRef, amount, date, due]);

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier Fictif A');
  B = await seedCompany(t, 'Atelier Fictif B');
  custA = await customer(as(A, 'owner'), 'Client Fictif Un');
  custA2 = await customer(as(A, 'owner'), 'Client Fictif Deux');
  supA = await supplier(as(A, 'owner'), 'Fournisseur Fictif Un');
  custB = await customer(as(B, 'owner'), 'Client Fictif B');
});

afterAll(async () => {
  await t.db.close();
});

describe('customer open items', () => {
  it('several open items per customer, each with its Odoo number, posted, no number of ours', async () => {
    const a = await custItem(as(A, 'owner'), custA, 'INV/2025/00011', 120000, '2025-01-10', '2025-02-10');
    const b = await custItem(as(A, 'owner'), custA, 'INV/2025/00012', 30050, '2025-01-12', null);
    const rows = await t.asAdmin((q) =>
      q<{ id: string; kind: string; status: string; number: number | null; opening_ref: string; ttc: string; vat: string }>(
        `SELECT id::text, kind::text, status::text, number, opening_ref, ttc_centimes::text AS ttc, vat_centimes::text AS vat
           FROM invoices WHERE id IN ($1, $2) ORDER BY opening_ref`,
        [a.id, b.id],
      ),
    );
    expect(rows.map((r) => [r.kind, r.status, r.number, r.opening_ref, r.ttc, r.vat])).toEqual([
      ['opening', 'posted', null, 'INV/2025/00011', '120000', '0'],
      ['opening', 'posted', null, 'INV/2025/00012', '30050', '0'],
    ]);
  });

  it('they show in the receivables aging with their own due dates', async () => {
    const rows = await t.asUser(as(A, 'owner'), (q) =>
      q<{ customer_id: string; total: string }>(
        `SELECT customer_id::text, total_open_centimes::text AS total FROM app.receivables_aging('2025-03-01') WHERE customer_id = $1`,
        [custA],
      ),
    );
    expect(rows[0]?.total).toBe('150050');
  });

  it('same Odoo number twice in the company -> duplicate_document (any customer)', async () => {
    await expect(custItem(as(A, 'owner'), custA2, 'INV/2025/00011', 100, '2025-01-10', null)).rejects.toThrow('duplicate_document');
  });

  it('a lump opening balance and itemised open items never mix for one customer', async () => {
    await expect(
      one(as(A, 'owner'), `SELECT app.set_customer_opening_balance($1, 500, '2025-01-01'::date)`, [custA]),
    ).rejects.toThrow('already_decided');
    await one(as(A, 'owner'), `SELECT app.set_customer_opening_balance($1, 500, '2025-01-01'::date)`, [custA2]);
    await expect(custItem(as(A, 'owner'), custA2, 'INV/2025/00099', 100, '2025-01-10', null)).rejects.toThrow('already_decided');
  });

  it('bad input: blank ref -> invalid_event; amount <= 0 -> invalid_amount; future or due before date -> invalid_date', async () => {
    await expect(custItem(as(A, 'owner'), custA, '  ', 100, '2025-01-10', null)).rejects.toThrow('invalid_event');
    await expect(custItem(as(A, 'owner'), custA, null, 100, '2025-01-10', null)).rejects.toThrow('invalid_event');
    await expect(custItem(as(A, 'owner'), custA, 'X1', 0, '2025-01-10', null)).rejects.toThrow('invalid_amount');
    await expect(custItem(as(A, 'owner'), custA, 'X1', 100, '2999-01-10', null)).rejects.toThrow('invalid_date');
    await expect(custItem(as(A, 'owner'), custA, 'X1', 100, '2025-01-10', '2025-01-09')).rejects.toThrow('invalid_date');
  });

  it('needs sales.post (achats -> forbidden_role); another company customer -> not_found', async () => {
    await expect(custItem(as(A, 'achats'), custA, 'X2', 100, '2025-01-10', null)).rejects.toThrow('forbidden_role');
    await expect(custItem(as(A, 'owner'), custB, 'X3', 100, '2025-01-10', null)).rejects.toThrow('not_found');
  });

  it('company B may use the same Odoo number as A (unique per company)', async () => {
    const r = await custItem(as(B, 'owner'), custB, 'INV/2025/00011', 100, '2025-01-10', null);
    expect(r.id).toBeTruthy();
  });
});

describe('supplier open items', () => {
  it('several per supplier, Odoo number as reference and the supplier own ref kept', async () => {
    const a = await supItem(as(A, 'owner'), supA, 'BILL/2025/00001', 'F-778', 50000, '2025-01-05', '2025-02-05');
    await supItem(as(A, 'owner'), supA, 'BILL/2025/00002', null, 25000, '2025-01-06', null);
    const r = await t.asAdmin((q) =>
      q<{ kind: string; status: string; opening_ref: string; supplier_ref: string; number: number | null }>(
        'SELECT kind::text, status::text, opening_ref, supplier_ref, number FROM supplier_invoices WHERE id = $1',
        [a.id],
      ),
    );
    expect(r[0]).toEqual({ kind: 'opening', status: 'confirmed', opening_ref: 'BILL/2025/00001', supplier_ref: 'F-778', number: null });
    const aging = await t.asUser(as(A, 'owner'), (q) =>
      q<{ total: string }>(`SELECT total_open_centimes::text AS total FROM app.payables_aging('2025-03-01') WHERE supplier_id = $1`, [supA]),
    );
    expect(aging[0]?.total).toBe('75000');
  });

  it('duplicate Odoo number -> duplicate_document; lump balance after items -> already_decided', async () => {
    await expect(supItem(as(A, 'owner'), supA, 'BILL/2025/00001', null, 1, '2025-01-05', null)).rejects.toThrow('duplicate_document');
    await expect(one(as(A, 'owner'), `SELECT app.set_supplier_opening_balance($1, 500, '2025-01-01'::date)`, [supA])).rejects.toThrow(
      'already_decided',
    );
  });

  it('needs purchases.post (ventes -> forbidden_role); due before date -> invalid_event (as the supplier opening)', async () => {
    await expect(supItem(as(A, 'ventes'), supA, 'B9', null, 1, '2025-01-05', null)).rejects.toThrow('forbidden_role');
    await expect(supItem(as(A, 'owner'), supA, 'B9', null, 1, '2025-01-05', '2025-01-04')).rejects.toThrow('invalid_event');
  });
});

describe('import_refs', () => {
  const record = (c: UserCtx, entity: string, ref: string, target: string, data: object = {}) =>
    one<{ id: string }>(c, 'SELECT app.record_import_ref($1, $2, $3, $4::jsonb)::text AS id', [entity, ref, target, JSON.stringify(data)]);
  const find = async (c: UserCtx, entity: string, ref: string): Promise<string | null> =>
    (await one<{ id: string | null }>(c, 'SELECT app.find_import_ref($1, $2)::text AS id', [entity, ref])).id;

  it('owner records and finds a ref; the same ref twice -> duplicate_document', async () => {
    await record(as(A, 'owner'), 'customer', '__export__.res_partner_1', custA, { email: 'x@example.invalid' });
    expect(await find(as(A, 'owner'), 'customer', '__export__.res_partner_1')).toBe(custA);
    expect(await find(as(A, 'owner'), 'supplier', '__export__.res_partner_1')).toBeNull();
    await expect(record(as(A, 'owner'), 'customer', '__export__.res_partner_1', custA2)).rejects.toThrow('duplicate_document');
  });

  it('target must exist in the company table of the entity -> not_found', async () => {
    await expect(record(as(A, 'owner'), 'supplier', 'p2', custA)).rejects.toThrow('not_found');
    await expect(record(as(A, 'owner'), 'customer', 'p3', custB)).rejects.toThrow('not_found');
  });

  it('unknown entity, blank ref or a non-object data -> invalid_event', async () => {
    await expect(record(as(A, 'owner'), 'tender', 'p4', custA)).rejects.toThrow('invalid_event');
    await expect(record(as(A, 'owner'), 'customer', ' ', custA)).rejects.toThrow('invalid_event');
    await expect(
      one(as(A, 'owner'), `SELECT app.record_import_ref('customer', 'p5', $1, '[1]'::jsonb)`, [custA]),
    ).rejects.toThrow('invalid_event');
  });

  it('owner only: admin -> forbidden_role on both functions and 0 rows from the table', async () => {
    await expect(record(as(A, 'admin'), 'customer', 'p6', custA2)).rejects.toThrow('forbidden_role');
    await expect(find(as(A, 'admin'), 'customer', '__export__.res_partner_1')).rejects.toThrow('forbidden_role');
    const rows = await t.asUser(as(A, 'admin'), (q) => q('SELECT * FROM import_refs'));
    expect(rows).toEqual([]);
  });

  it('company B sees none of A refs; B may record the same ref for its own record', async () => {
    expect(await find(as(B, 'owner'), 'customer', '__export__.res_partner_1')).toBeNull();
    const rows = await t.asUser(as(B, 'owner'), (q) => q('SELECT * FROM import_refs'));
    expect(rows).toEqual([]);
    await record(as(B, 'owner'), 'customer', '__export__.res_partner_1', custB);
  });

  it('app_user cannot insert, update or delete import_refs directly', async () => {
    await expect(
      t.asUser(as(A, 'owner'), (q) =>
        q(`INSERT INTO import_refs (company_id, entity, external_ref, target_id, imported_by) VALUES ($1, 'customer', 'z', $2, $3)`, [
          A.companyId,
          custA,
          A.userIds.owner,
        ]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(t.asUser(as(A, 'owner'), (q) => q(`DELETE FROM import_refs`))).rejects.toThrow(/permission denied/);
  });
});
