// Load into a migrated test database (PGlite, or real Postgres with TEST_DATABASE_URL — the db
// package's harness), through the app.* functions as the owner. Fake companies, fake ICEs.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../../db/src/testing.js';
import { runCli } from '../src/cli.js';
import { loadPlan, type RunAsOwner } from '../src/load.js';
import { buildPlan, type Plan } from '../src/plan.js';
import { CSV_FILES, EXPECTED, makeXlsxFixtures, TODAY } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let C: SeededCompany;
let plan: Plan;

const runner =
  (co: SeededCompany, role: Role): RunAsOwner =>
  (fn) =>
    t.asUser({ userId: co.userIds[role], companyId: co.companyId }, (q) => fn(q));

interface Counts {
  customers: number;
  suppliers: number;
  items: number;
  units: number;
  customerOpenings: number;
  supplierOpenings: number;
  numberedInvoices: number;
  refs: number;
  customerOpenSum: number;
  supplierOpenSum: number;
}

async function counts(co: SeededCompany): Promise<Counts> {
  const rows = await t.asAdmin((q) =>
    q<Record<keyof Counts, string>>(
      `SELECT (SELECT count(*) FROM customers WHERE company_id = $1)::text AS customers,
              (SELECT count(*) FROM suppliers WHERE company_id = $1)::text AS suppliers,
              (SELECT count(*) FROM items WHERE company_id = $1)::text AS items,
              (SELECT count(*) FROM units WHERE company_id = $1)::text AS units,
              (SELECT count(*) FROM invoices WHERE company_id = $1 AND kind = 'opening')::text AS "customerOpenings",
              (SELECT count(*) FROM supplier_invoices WHERE company_id = $1 AND kind = 'opening')::text AS "supplierOpenings",
              (SELECT count(*) FROM invoices WHERE company_id = $1 AND number IS NOT NULL)::text AS "numberedInvoices",
              (SELECT count(*) FROM import_refs WHERE company_id = $1)::text AS refs,
              (SELECT coalesce(sum(ttc_centimes), 0) FROM invoices WHERE company_id = $1 AND kind = 'opening' AND opening_ref IS NOT NULL)::text AS "customerOpenSum",
              (SELECT coalesce(sum(total_centimes), 0) FROM supplier_invoices WHERE company_id = $1 AND kind = 'opening' AND opening_ref IS NOT NULL)::text AS "supplierOpenSum"`,
      [co.companyId],
    ),
  );
  return Object.fromEntries(Object.entries(rows[0]!).map(([k, v]) => [k, Number(v)])) as unknown as Counts;
}

const ZERO: Counts = {
  customers: 0,
  suppliers: 0,
  items: 0,
  units: 0,
  customerOpenings: 0,
  supplierOpenings: 0,
  numberedInvoices: 0,
  refs: 0,
  customerOpenSum: 0,
  supplierOpenSum: 0,
};

/** The CLI with its --load connection pointed at the test database (session path included). */
async function cli(argv: string[]): Promise<{ code: number; out: string; connected: boolean }> {
  const out: string[] = [];
  let connected = false;
  const code = await runCli(argv, {
    out: (s) => out.push(s),
    connect: async () => {
      connected = true;
      return { exec: (s) => t.db.exec(s), query: (s, p) => t.db.query(s, p), close: async () => undefined };
    },
  });
  return { code, out: out.join('\n'), connected };
}

const allFiles = (): string[] => [
  '--customers',
  CSV_FILES.customers,
  '--suppliers',
  CSV_FILES.suppliers,
  '--products',
  CSV_FILES.products,
  '--customer-invoices',
  CSV_FILES.customer_invoices,
  '--supplier-bills',
  CSV_FILES.supplier_bills,
  '--today',
  TODAY,
];
const loadArgs = (co: SeededCompany, user: string): string[] => ['--load', '--database-url', 'postgres://test-harness', '--company', co.companyId, '--as-owner', user];

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier Fictif A');
  B = await seedCompany(t, 'Atelier Fictif B');
  C = await seedCompany(t, 'Atelier Fictif C');
  plan = await buildPlan(CSV_FILES, TODAY);
});

afterAll(async () => {
  await t.db.close();
});

describe('safety before any write', () => {
  it('a dry run writes nothing', async () => {
    const r = await cli(allFiles());
    expect(r.code).toBe(0);
    expect(r.connected).toBe(false);
    expect(await counts(A)).toEqual(ZERO);
  });

  it('--load with rejected rows and no --allow-rejected is refused before connecting', async () => {
    const r = await cli([...allFiles(), ...loadArgs(A, A.userIds.owner)]);
    expect(r.code).toBe(1);
    expect(r.connected).toBe(false);
    expect(r.out).toContain('LOAD REFUSED');
    expect(await counts(A)).toEqual(ZERO);
  });

  it('not an owner (admin) -> not_owner, nothing written', async () => {
    const res = await loadPlan(plan, runner(A, 'admin'), { allowRejected: true });
    expect(res.loads).toEqual([]);
    expect(res.failed?.entity).toBe('customers');
    expect(res.failed?.message).toContain('not_owner');
    expect(await counts(A)).toEqual(ZERO);
  });
});

describe('load as the owner (CLI, one transaction per file)', () => {
  it('loads every valid row; open items equal the dry-run totals; nothing numbered by us', async () => {
    const r = await cli([...allFiles(), ...loadArgs(A, A.userIds.owner), '--allow-rejected']);
    expect(r.code, r.out).toBe(0);
    expect(r.connected).toBe(true);
    expect(r.out).toContain('Customers: created 6 | linked to existing 0 | already imported 0');
    expect(r.out).toContain('Open customer invoices: created 5');
    expect(r.out).toContain('amount due loaded now 165 735,06 MAD (file 165 735,06 MAD) OK');
    expect(await counts(A)).toEqual({
      customers: 6,
      suppliers: 4,
      items: 4,
      units: 3,
      customerOpenings: 5,
      supplierOpenings: 3,
      numberedInvoices: 0,
      refs: 6 + 1 + 4 + 4 + 5 + 3, // + 1: Delta Doublon (same ICE as Alpha) points at Alpha
      customerOpenSum: EXPECTED.customerResidual,
      supplierOpenSum: EXPECTED.supplierResidual,
    });
  });

  it('partners carry name, ICE, IF, address, phone, company flag; each is created already approved (owner import)', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ name: string; ice: string | null; legal_name: string | null; address: string | null; city: string | null; phone: string | null; is_company: boolean; photo_path: string }>(
        `SELECT name, ice, legal_name, address, city, phone, is_company, photo_path FROM customers WHERE company_id = $1 ORDER BY name`,
        [A.companyId],
      ),
    );
    expect(rows.find((r) => r.name === 'Société Fictive Alpha SARL')).toEqual({
      name: 'Société Fictive Alpha SARL',
      ice: '999999999000001',
      legal_name: 'Société Fictive Alpha SARL',
      address: '12, Rue Imaginaire, 20000',
      city: 'Casablanca',
      phone: '+212 600-000001',
      is_company: true,
      photo_path: 'placeholder:odoo-import',
    });
    expect(rows.find((r) => r.name === 'Mohamed Fictif')).toMatchObject({ is_company: false, legal_name: null });
    expect(rows.find((r) => r.name === 'Gamma Démo SARLAU')?.ice).toBeNull();
    const sup = await t.asAdmin((q) => q<{ tax_id: string | null }>(`SELECT tax_id FROM suppliers WHERE company_id = $1 AND name = 'Transport Démo'`, [A.companyId]));
    expect(sup[0]?.tax_id).toBe('7654321');
    // Migration 0582: contacts a company OWNER imports from Odoo are approved on creation (the owner is
    // the one who checks). A non-owner cannot load at all (not_owner above), so nothing stays waiting.
    const checks = await t.asAdmin((q) =>
      q<{ status: string; n: string }>(
        `SELECT status, count(*)::text AS n FROM text_checks WHERE company_id = $1 AND subject_type IN ('customer', 'supplier') GROUP BY status`,
        [A.companyId],
      ),
    );
    expect(Object.fromEntries(checks.map((c) => [c.status, Number(c.n)]))).toEqual({ approved: 10 });
  });

  it('open items: Odoo number as reference, Odoo dates, right partner; supplier own ref kept', async () => {
    const inv = await t.asAdmin((q) =>
      q<{ opening_ref: string; invoice_date: string; due_date: string | null; ttc: string; customer: string }>(
        `SELECT i.opening_ref, i.invoice_date::text, i.due_date::text, i.ttc_centimes::text AS ttc, c.name AS customer
           FROM invoices i JOIN customers c ON c.id = i.customer_id WHERE i.company_id = $1 ORDER BY i.opening_ref`,
        [A.companyId],
      ),
    );
    expect(inv).toEqual([
      { opening_ref: 'INV/2025/00101', invoice_date: '2025-01-15', due_date: '2025-02-14', ttc: '1200000', customer: 'Société Fictive Alpha SARL' },
      { opening_ref: 'INV/2025/00102', invoice_date: '2025-02-03', due_date: '2025-03-05', ttc: '240050', customer: 'Beta Exemple SA' },
      { opening_ref: 'INV/2025/00103', invoice_date: '2025-03-10', due_date: null, ttc: '15000000', customer: 'Province Fictive de Test' },
      { opening_ref: 'INV/2025/00107', invoice_date: '2025-04-01', due_date: '2025-04-01', ttc: '10000', customer: 'Mohamed Fictif' },
      { opening_ref: 'INV/2025/00109', invoice_date: '2025-04-14', due_date: '2025-05-14', ttc: '123456', customer: "Commune Fictive d'Exemple" },
    ]);
    const bills = await t.asAdmin((q) =>
      q<{ opening_ref: string; supplier_ref: string | null; total: string; supplier: string }>(
        `SELECT b.opening_ref, b.supplier_ref, b.total_centimes::text AS total, s.name AS supplier
           FROM supplier_invoices b JOIN suppliers s ON s.id = b.supplier_id WHERE b.company_id = $1 ORDER BY b.opening_ref`,
        [A.companyId],
      ),
    );
    expect(bills).toEqual([
      { opening_ref: 'BILL/2025/00031', supplier_ref: 'F-2025-778', total: '840000', supplier: 'Fournisseur Bois Fictif SARL' },
      { opening_ref: 'BILL/2025/00032', supplier_ref: 'QE-1150', total: '53040', supplier: 'Quincaillerie Exemple' },
      { opening_ref: 'BILL/2025/00034', supplier_ref: 'A-1', total: '99999', supplier: 'Société Fictive Alpha SARL' },
    ]);
  });

  it('the app aging shows the same totals the report gave', async () => {
    const ctx = { userId: A.userIds.owner, companyId: A.companyId };
    const rec = await t.asUser(ctx, (q) => q<{ s: string }>(`SELECT sum(total_open_centimes)::text AS s FROM app.receivables_aging($1::date)`, [TODAY]));
    const pay = await t.asUser(ctx, (q) => q<{ s: string }>(`SELECT sum(total_open_centimes)::text AS s FROM app.payables_aging($1::date)`, [TODAY]));
    expect(Number(rec[0]?.s)).toBe(EXPECTED.customerResidual);
    expect(Number(pay[0]?.s)).toBe(EXPECTED.supplierResidual);
  });

  it('products: code, name, unit; sale price / cost / category kept in the owner-only import record', async () => {
    const items = await t.asAdmin((q) =>
      q<{ code: string; name: string; unit: string }>(
        `SELECT i.code, i.name, u.code AS unit FROM items i JOIN units u ON u.id = i.base_unit_id WHERE i.company_id = $1 ORDER BY i.code`,
        [A.companyId],
      ),
    );
    expect(items).toEqual([
      { code: 'BOIS-CH-01', name: 'Planche chêne 2m', unit: 'Unités' },
      { code: 'ODOO-13', name: 'Colle vinylique', unit: 'L' },
      { code: 'PEINT-01', name: 'Peinture laque blanche', unit: 'kg' },
      { code: 'VIS-4x40', name: 'Vis 4x40 (boîte 200)', unit: 'Unités' },
    ]);
    const data = await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) =>
      q<{ data: Record<string, unknown> }>(`SELECT data FROM import_refs WHERE entity = 'product' AND external_ref = 'odoo:__export__.product_template_11_a'`),
    );
    expect(data[0]?.data).toMatchObject({ sale_price_centimes: 45000, cost_centimes: 31050, category: 'Tout / Bois' });
  });
});

describe('re-run: idempotent', () => {
  it('the same CSV files again -> 0 new rows, every record "already imported"', async () => {
    const before = await counts(A);
    const r = await cli([...allFiles(), ...loadArgs(A, A.userIds.owner), '--allow-rejected']);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('Customers: created 0 | linked to existing 0 | already imported 6');
    expect(r.out).toContain('Suppliers: created 0 | linked to existing 0 | already imported 4');
    expect(r.out).toContain('Products: created 0 | linked to existing 0 | already imported 4');
    expect(r.out).toContain('Open customer invoices: created 0 | linked to existing 0 | already imported 5');
    expect(r.out).toContain('Open supplier bills: created 0 | linked to existing 0 | already imported 3');
    expect(await counts(A)).toEqual(before);
  });

  it('the same data as XLSX -> 0 new rows too', async () => {
    const before = await counts(A);
    const xplan = await buildPlan(await makeXlsxFixtures(), TODAY);
    const res = await loadPlan(xplan, runner(A, 'owner'), { allowRejected: true });
    expect(res.failed).toBeUndefined();
    expect(res.loads.map((l) => [l.entity, l.created, l.linked, l.alreadyImported])).toEqual([
      ['customers', 0, 0, 6],
      ['suppliers', 0, 0, 4],
      ['products', 0, 0, 4],
      ['customer_invoices', 0, 0, 5],
      ['supplier_bills', 0, 0, 3],
    ]);
    expect(await counts(A)).toEqual(before);
  });
});

describe('all-or-nothing per file, linking, cross-company isolation', () => {
  let manualCustomer: string;

  beforeAll(async () => {
    // Company B already has "Beta Exemple SA" (typed by hand) and, by mistake, INV/2025/00103 as an
    // open item of another amount on another customer.
    const ctx = { userId: B.userIds.owner, companyId: B.companyId };
    await t.asUser(ctx, (q) => q(`SELECT app.create_customer('Beta Exemple SA', 'photos/beta.jpg', '{}'::jsonb)`));
    manualCustomer = (
      await t.asUser(ctx, (q) => q<{ id: string }>(`SELECT app.create_customer('Client Manuel B', 'photos/m.jpg', '{}'::jsonb)::text AS id`))
    )[0]!.id;
    await t.asUser(ctx, (q) => q(`SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, 'INV/2025/00103', 100, '2025-03-10'::date, NULL)`, [manualCustomer]));
  });

  it("A's owner cannot load into B (not a member) -> not_owner, B unchanged", async () => {
    const before = await counts(B);
    const r = await cli([...allFiles(), ...loadArgs(B, A.userIds.owner), '--allow-rejected']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('not_owner');
    expect(await counts(B)).toEqual(before);
  });

  it('B load: partner files commit, the invoice file fails as a whole, bills never tried; A untouched', async () => {
    const aBefore = await counts(A);
    const res = await loadPlan(plan, runner(B, 'owner'), { allowRejected: true });
    expect(res.loads.map((l) => [l.entity, l.created, l.linked])).toEqual([
      ['customers', 5, 1], // Beta linked to the hand-typed one, not duplicated
      ['suppliers', 4, 0],
      ['products', 4, 0],
    ]);
    expect(res.failed?.entity).toBe('customer_invoices');
    expect(res.failed?.message).toContain('INV/2025/00103 is already an open item with another amount');
    const b = await counts(B);
    expect(b.customers).toBe(2 + 5);
    expect(b.customerOpenings).toBe(1); // only the hand-made one: INV/2025/00101, 00102 rolled back
    expect(b.customerOpenSum).toBe(100);
    expect(b.supplierOpenings).toBe(0);
    expect(b.refs).toBe(6 + 1 + 4 + 4); // + 1: Delta Doublon's ref points at Alpha
    expect(await counts(A)).toEqual(aBefore);
  });

  it("B's owner sees none of A's import records; A's owner none of B's", async () => {
    const seen = await t.asUser({ userId: B.userIds.owner, companyId: B.companyId }, (q) =>
      q<{ company_id: string }>(`SELECT DISTINCT company_id::text FROM import_refs`),
    );
    expect(seen).toEqual([{ company_id: B.companyId }]);
    const seenA = await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) =>
      q<{ company_id: string }>(`SELECT DISTINCT company_id::text FROM import_refs`),
    );
    expect(seenA).toEqual([{ company_id: A.companyId }]);
  });

  it('open items whose partner is not in the ERP are refused at load; without --allow-rejected nothing is written', async () => {
    const billsOnly = await buildPlan({ supplier_bills: CSV_FILES.supplier_bills }, TODAY);
    const res = await loadPlan(billsOnly, runner(C, 'owner'), { allowRejected: false });
    expect(res.failed?.entity).toBe('supplier_bills');
    expect(res.failed?.rejected.map((i) => i.code)).toEqual(['partner_not_found', 'partner_not_found', 'partner_not_found', 'partner_not_found']);
    expect(await counts(C)).toEqual(ZERO);
  });
});
