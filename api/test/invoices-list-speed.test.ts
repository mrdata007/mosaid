// G8 (docs/reviews/ui-review-2026-11-30.md): invoices.list (Ventes › Factures and Comptabilité › Factures clients)
// at the rehearsal company's size: 13 000 products, 170 customers, 330 suppliers, 189 invoices (179 posted, 10 drafts,
// some made by the office), 90 customer payments (half paid in full, half in part), and other companies' invoices in
// the same table (live holds several companies). Checks, through the API (executor, RLS, the registry's SQL):
//  1. the page, the total, the footer sums and the groups are the same as with the origin/main SQL (rebuilt here by
//     putting the old lines back, so a later edit of the op fails loudly instead of comparing two new texts);
//  2. the plan reads invoices / customers with the company as a value: no per-row app.current_company_id() /
//     app.current_user_id() call in a scan's filter (origin/main: "Filter: company_id = app.current_company_id()",
//     one SECURITY DEFINER memberships + users lookup per invoice row read);
//  3. a loose time budget: median of 5 calls ([invoices-list-speed] printed). PGlite is WASM and the CI runner is
//     shared, so the bound is generous; the structure (2) is what catches a regression.
// PGlite here; on Postgres 16 set TEST_DATABASE_URL.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

const ITEMS = 13_000;
const CUSTOMERS = 170;
const SUPPLIERS = 330;
const INVOICES = 189;
const OTHER_COMPANIES = 4;
let t: TestDb;
let L: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (role: Role) => {
  const k = `${L.co.companyId}.${role}`;
  contexts.set(k, { userId: L.co.userIds[role], companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: false });
  return k;
};

const entry = REGISTRY.get('invoices.list')!;
const SQL = entry.sql;
// origin/main (before G8): the company and the user read inside the WHERE
const MAIN_SQL = SQL.replace(
  /\n {10}-- G8 \(ui-review[\s\S]*?me AS MATERIALIZED \(SELECT app\.current_company_id\(\) AS company_id, app\.current_user_id\(\) AS user_id\),/,
  '',
)
  .replace(
    `              FROM me
              JOIN public.invoices i ON i.company_id = me.company_id
              JOIN public.customers c ON c.company_id = i.company_id AND c.id = i.customer_id
             WHERE (NOT ('mine' = ANY ($1::text[])) OR i.created_by = me.user_id)`,
    `              FROM public.invoices i
              JOIN public.customers c ON c.company_id = i.company_id AND c.id = i.customer_id
             WHERE i.company_id = app.current_company_id()
               AND (NOT ('mine' = ANY ($1::text[])) OR i.created_by = app.current_user_id())`,
  );

type ListInput = { filters: string[]; groupBy: string | null; search: { field: string; text: string } | null; sort: { field: string; dir: string }; offset: number; limit: number; groupKey: { value: string | null } | null };
const list = (over: Partial<ListInput> = {}): ListInput => ({
  filters: ['invoices'],
  groupBy: null,
  search: null,
  sort: { field: 'date', dir: 'desc' },
  offset: 0,
  limit: 80,
  groupKey: null,
  ...over,
});
const params = (input: ListInput): unknown[] => (entry.params as (i: unknown) => unknown[])(entry.op.input.parse(input));

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier Répétition');
  await t.asAdmin(async (q) => {
    await q('UPDATE companies SET prices_include_vat = false WHERE id = $1', [L.co.companyId]);
    await q(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id)
       SELECT $1, 'TEST-' || lpad(g::text, 5, '0'), 'Article ' || g, 'placeholder:web', $2 FROM generate_series(1, ${ITEMS}) g`,
      [L.co.companyId, L.cat.piece],
    );
    await q(
      `INSERT INTO customers (company_id, name, photo_path, legal_name, ice, city, address, payment_terms_days, legal_rev, created_by)
       SELECT $1, 'Client ' || lpad(g::text, 3, '0'), 'placeholder:web', 'Client ' || g || ' SARL', lpad((100 + g)::text, 15, '0'),
              'Agadir', g || ' rue Test', 30, 1, $2
         FROM generate_series(2, ${CUSTOMERS}) g`,
      [L.co.companyId, L.co.userIds.owner],
    );
    // each buyer's legal details approved by the checker (as seedPartners does for Client 1)
    await q(
      `INSERT INTO text_checks (company_id, subject_type, subject_id, subject_rev, snapshot, status, requested_by, decided_by, decided_at)
       SELECT $1, 'customer', c.id, 1, jsonb_build_object('legal_name', c.legal_name), 'approved', $2, $3, now()
         FROM customers c WHERE c.company_id = $1 AND c.id <> $4`,
      [L.co.companyId, L.co.userIds.owner, L.co.userIds.checker, L.p.customer],
    );
    await q(
      `INSERT INTO suppliers (company_id, name, photo_path, created_by)
       SELECT $1, 'Fournisseur ' || g, 'placeholder:web', $2 FROM generate_series(2, ${SUPPLIERS}) g`,
      [L.co.companyId, L.co.userIds.owner],
    );
  });
  await t.asUser(L.as('owner'), (q) => q("SELECT app.set_company_cost_basis('ht')"));
  const customers = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM customers WHERE company_id = $1 ORDER BY name', [L.co.companyId]))).map((r) => r.id);
  for (let i = 0; i < INVOICES; i++) {
    const d = new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
    const lines = Array.from({ length: 1 + (i % 4) }, (_, k) => serviceLine(10_000 + i * 37 + k * 991, `Prestation ${k}`));
    const id = await createInvoice(t, L.as(i % 10 === 3 ? 'office' : 'owner'), customers[i % customers.length]!, lines, d);
    if (i % 20 === 7) continue; // 10 drafts
    await approveInvoiceText(t, L, id);
    await postInvoice(t, L.as('owner'), id);
  }
  // about half the posted invoices paid, in full or in part (Payé / Partiellement réglé / Non payée / En retard)
  const posted = await t.asAdmin((q) =>
    q<{ id: string; customer_id: string; ttc: number; invoice_date: string }>(
      `SELECT id::text AS id, customer_id::text AS customer_id, ttc_centimes::int AS ttc, invoice_date::text AS invoice_date
         FROM invoices WHERE company_id = $1 AND status = 'posted' ORDER BY invoice_date`,
      [L.co.companyId],
    ),
  );
  for (const [k, inv] of posted.entries()) {
    if (k % 2 === 1) continue;
    const amount = k % 4 === 0 ? inv.ttc : Math.floor(inv.ttc / 2);
    await t.asUser(L.as('owner'), (q) =>
      q(`SELECT app.record_customer_payment_once($1, $2, 'transfer', $3, $4, '{}', NULL, $5::jsonb)`, [
        randomUUID(),
        inv.customer_id,
        amount,
        inv.invoice_date,
        JSON.stringify([{ document_id: inv.id, amount_centimes: amount }]),
      ]),
    );
  }
  // other companies' invoices in the same table (copies, triggers off: only their rows matter here)
  for (let k = 0; k < OTHER_COMPANIES; k++) {
    const o = await seedInvoicing(t, `Autre ${k}`);
    await t.asAdmin(async (q) => {
      await q('SET LOCAL session_replication_role = replica');
      for (let rep = 0; rep < 3; rep++)
        await q(
          `INSERT INTO invoices
           SELECT (jsonb_populate_record(NULL::invoices, to_jsonb(i) || jsonb_build_object(
                     'id', gen_random_uuid(), 'company_id', $2::uuid, 'customer_id', $3::uuid, 'created_by', $4::uuid,
                     'number', i.number + $5::int * 1000, 'display_number', i.display_number || '-' || $5::text))).*
             FROM invoices i WHERE i.company_id = $1`,
          [L.co.companyId, o.co.companyId, o.p.customer, o.co.userIds.owner, rep],
        );
    });
  }
  await t.asAdmin(async (q) => {
    for (const tb of ['items', 'customers', 'suppliers', 'invoices', 'invoice_lines', 'payments', 'payment_allocations', 'payment_status_history']) await q(`ANALYZE ${tb}`);
  });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 900_000);
afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

async function viaApi(role: Role, input: ListInput): Promise<unknown> {
  const res = await app.inject({ method: 'POST', url: '/v1/op/invoices.list', headers: bearer(tok(role)), payload: input });
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { data: unknown }).data;
}
/** The origin/main SQL, run as the same user with the same parameters, mapped like the op. */
async function viaMain(role: Role, input: ListInput): Promise<unknown> {
  const rows = await t.asUser(L.as(role), (q) => q<Record<string, unknown>>(MAIN_SQL, params(input)));
  return entry.op.output.parse(entry.map!(rows));
}
type PlanNode = { 'Node Type': string; 'Relation Name'?: string; Filter?: string; 'Index Cond'?: string; 'Recheck Cond'?: string; 'Join Filter'?: string; Plans?: PlanNode[] };
function scans(n: PlanNode, out: PlanNode[] = []): PlanNode[] {
  if (n['Relation Name']) out.push(n);
  for (const c of n.Plans ?? []) scans(c, out);
  return out;
}
async function plan(sql: string, input: ListInput): Promise<PlanNode[]> {
  const rows = await t.asUser(L.as('owner'), (q) => q<{ 'QUERY PLAN': unknown }>(`EXPLAIN (FORMAT JSON) ${sql}`, params(input)));
  const raw = rows[0]!['QUERY PLAN'];
  const doc = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { Plan: PlanNode }[];
  return scans(doc[0]!.Plan).filter((s) => s['Relation Name'] === 'invoices' || s['Relation Name'] === 'customers');
}
const perRowCalls = (nodes: PlanNode[]) =>
  nodes.filter((s) => /current_(company|user)_id\(\)/.test(`${s.Filter ?? ''} ${s['Join Filter'] ?? ''} ${s['Index Cond'] ?? ''} ${s['Recheck Cond'] ?? ''}`));

describe(`invoices.list at the rehearsal size: ${INVOICES} invoices, ${ITEMS} items, ${CUSTOMERS} customers, ${SUPPLIERS} suppliers`, () => {
  it('the same page, total, footer sums and groups as the origin/main SQL, for what the two screens send', async () => {
    expect(MAIN_SQL).not.toBe(SQL);
    expect(MAIN_SQL).toContain('WHERE i.company_id = app.current_company_id()');
    expect(MAIN_SQL).not.toContain('me.');
    const cases: [Role, ListInput][] = [
      ['owner', list()],
      ['owner', list({ offset: 80 })],
      ['owner', list({ offset: 160 })],
      ['owner', list({ filters: ['invoices', 'unpaid'] })],
      ['owner', list({ filters: ['invoices', 'overdue'] })],
      ['owner', list({ filters: ['invoices', 'paid'] })],
      ['owner', list({ filters: ['invoices', 'draft'] })],
      ['owner', list({ filters: ['invoices', 'posted'], sort: { field: 'total', dir: 'asc' } })],
      ['owner', list({ filters: ['invoices', 'mine'] })],
      ['office', list({ filters: ['invoices', 'mine'] })],
      ['owner', list({ groupBy: 'customer' })],
      ['owner', list({ groupBy: 'status', filters: ['invoices', 'unpaid'] })],
      ['owner', list({ groupBy: 'customer', groupKey: { value: null } })],
      ['owner', list({ search: { field: 'customer', text: 'client 01' }, sort: { field: 'customer', dir: 'desc' } })],
      ['owner', list({ filters: ['credit_notes'] })],
      ['office', list({ sort: { field: 'due', dir: 'asc' } })],
    ];
    const groupKey = ((await viaApi('owner', list({ groupBy: 'customer' }))) as { groups: { key: string }[] }).groups[3]!.key;
    cases.push(['owner', list({ groupBy: 'customer', groupKey: { value: groupKey } })]);
    let rows = 0;
    for (const [role, input] of cases) {
      const got = await viaApi(role, input);
      expect(got, JSON.stringify(input)).toEqual(await viaMain(role, input));
      rows += (got as { rows: unknown[] }).rows.length;
    }
    // the dataset really has every case (not equal because both are empty)
    const all = (await viaApi('owner', list())) as { total: number; totals: { openCentimes: number }; rows: { paymentState: string }[] };
    expect(all.total).toBe(INVOICES);
    expect(all.totals.openCentimes).toBeGreaterThan(0);
    const states = new Set(all.rows.map((r) => r.paymentState));
    for (const st of ['partial', 'not_paid', null]) expect(states, [...states].join()).toContain(st);
    expect(states.has('paid') || states.has('in_payment'), [...states].join()).toBe(true);
    expect(((await viaApi('office', list({ filters: ['invoices', 'mine'] }))) as { total: number }).total).toBe(19);
    expect(rows).toBeGreaterThan(400);
  }, 300_000);

  it('plan: invoices and customers are read with the company as a value, never a per-row call (origin/main: one per row)', async () => {
    for (const input of [list(), list({ filters: ['invoices', 'mine', 'unpaid'] }), list({ groupBy: 'customer' })]) {
      const nodes = await plan(SQL, input);
      expect(nodes.some((s) => s['Relation Name'] === 'invoices')).toBe(true);
      expect(perRowCalls(nodes), JSON.stringify(nodes.map(({ Plans: _p, ...n }) => n))).toEqual([]);
    }
    // the check does see the origin/main shape
    expect(perRowCalls(await plan(MAIN_SQL, list())).length).toBeGreaterThan(0);
  }, 120_000);

  it('time: median of 5 calls within a loose budget', async () => {
    const runs: number[] = [];
    for (let i = 0; i < 6; i++) {
      const t0 = performance.now();
      await viaApi('owner', list());
      if (i > 0) runs.push(performance.now() - t0); // the first call warms the plans
    }
    const median = runs.sort((a, b) => a - b)[2]!;
    console.info(`[invoices-list-speed] ${process.env.TEST_DATABASE_URL ? 'Postgres' : 'PGlite'}: median ${median.toFixed(0)} ms (${runs.map((x) => x.toFixed(0)).join(', ')})`);
    expect(median).toBeLessThan(process.env.TEST_DATABASE_URL ? 300 : 1_500);
  }, 120_000);
});
