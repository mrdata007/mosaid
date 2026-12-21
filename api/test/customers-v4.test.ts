// Plan 4b verdict V4 §1, §2, §6 (Brief A), through the API:
//   §1 customers.get: found / unknown / other company -> null; forbidden without partners.view; the four
//      check states (none, waiting after create, approved, rejected); a legal change -> waiting again
//   §2 customers.list rows: activityState none / planned / today / overdue; salesCount / invoiceCount
//      exact with a cancelled order, a draft invoice, a cancelled invoice and a credit note present (none
//      counted); null (not 0) without sales.view; other company's documents never counted; ONE
//      app.record_activity_states call per 80-row page
//   §6 customers.create without photoPath -> placeholder, readable by customers.get, waiting check;
//      a file: path still works; a malformed path refused; duplicate / bad ICE as before; no partners.edit -> 403
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { customersList, PHOTO_PLACEHOLDER_WEB } from '@erp/contract';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: InvoicingCo, role: Role) => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};
async function call(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await call(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
type Cust = {
  id: string;
  name: string;
  photoPath: string;
  activityState: string;
  salesCount: number | null;
  invoiceCount: number | null;
  checkStatus?: string;
};
type Page = { rows: Cust[]; total: number };
const one = async <T>(c: InvoicingCo, sql: string, params: unknown[] = []): Promise<T> =>
  (await t.asUser(c.as('owner'), (q) => q<{ v: T }>(sql, params)))[0]!.v;
const LINES = JSON.stringify([{ description: 'Pose', qty: 1, unit_price_centimes: 10000, vat_rate_bp: 2000 }]);
const newOrder = (c: InvoicingCo, customer: string) => one<string>(c, 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [customer, LINES]);

async function plan(c: InvoicingCo, id: string, days: number) {
  const todo = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM activity_types WHERE company_id = $1 AND key = 'todo'`, [c.co.companyId])))[0]!.id;
  await t.asUser(c.as('owner'), (q) =>
    q(`SELECT app.plan_activity('customer', $1, $2, 's', '', app.today() + $3::int, $4, $5)`, [id, todo, days, c.co.userIds.ventes, randomUUID()]),
  );
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier L');
  B = await seedInvoicing(t, 'Atelier B');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('§6 customers.create without a picture', () => {
  it('no photoPath -> id, placeholder stored, readable by customers.get, Checker check waiting', async () => {
    const { id } = await data<{ id: string }>('customers.create', tok(L, 'ventes'), { name: 'Client sans photo', legal: { city: 'Fès' } });
    const g = await data<Cust>('customers.get', tok(L, 'ventes'), { customerId: id });
    expect(g).toMatchObject({ id, name: 'Client sans photo', photoPath: PHOTO_PLACEHOLDER_WEB, checkStatus: 'waiting', activityState: 'none', salesCount: 0, invoiceCount: 0 });
    expect(PHOTO_PLACEHOLDER_WEB).toBe('placeholder:web');
  });

  it('a file: path still works; a malformed path -> 400; duplicate ICE and bad ICE answer as before; no partners.edit -> 403', async () => {
    const file = `file:${randomUUID()}`;
    const { id } = await data<{ id: string }>('customers.create', tok(L, 'ventes'), { name: 'Avec photo', photoPath: file });
    expect((await data<Cust>('customers.get', tok(L, 'ventes'), { customerId: id })).photoPath).toBe(file);
    for (const photoPath of ['placeholder:web', 'test/x.jpg', 'file:not-a-uuid', '']) {
      expect([photoPath, (await call('customers.create', tok(L, 'ventes'), { name: 'X', photoPath })).status]).toEqual([photoPath, 400]);
    }
    // The seed customer holds ICE 000000000000002 (fixture): duplicate -> the same answer as before Brief A.
    const before = await call('customers.create', tok(L, 'ventes'), { name: 'Doublon', photoPath: `file:${randomUUID()}`, legal: { ice: '000000000000002' } });
    const now = await call('customers.create', tok(L, 'ventes'), { name: 'Doublon', legal: { ice: '000000000000002' } });
    expect(now).toEqual(before);
    expect(now.status).toBeGreaterThanOrEqual(400);
    const bad = await call('customers.create', tok(L, 'ventes'), { name: 'Mauvais ICE', legal: { ice: '12AB' } });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect(bad.status).toBeLessThan(500);
    for (const role of ['achats', 'finance', 'checker', 'worker'] as const) {
      expect([role, await call('customers.create', tok(L, role), { name: 'Refus' })]).toEqual([role, { status: 403, body: { code: 'forbidden_role' } }]);
    }
  });
});

describe('§1 customers.get', () => {
  it('found; unknown id and another company id -> null (same answer); no partners.view -> 403', async () => {
    const g = await data<Cust>('customers.get', tok(L, 'ventes'), { customerId: L.p.customer });
    expect(g).toMatchObject({ id: L.p.customer, checkStatus: 'approved' });
    expect(await call('customers.get', tok(L, 'ventes'), { customerId: randomUUID() })).toEqual({ status: 200, body: { data: null } });
    expect(await call('customers.get', tok(L, 'ventes'), { customerId: B.p.customer })).toEqual({ status: 200, body: { data: null } });
    for (const role of ['worker', 'rh', 'production'] as const) {
      expect([role, await call('customers.get', tok(L, role), { customerId: L.p.customer })]).toEqual([role, { status: 403, body: { code: 'forbidden_role' } }]);
    }
  });

  it('keeps a visible check anonymous when the reviewer cannot read contacts', async () => {
    const { id } = await data<{ id: string }>('customers.create', tok(B, 'ventes'), { name: 'Partenaire réservé', legal: { city: 'Rabat' } });
    await t.asAdmin((q) => q(`DELETE FROM role_permissions WHERE company_id = $1 AND role_id = $2 AND permission_code = 'partners.view'`, [B.co.companyId, B.co.roleIds.checker]));
    try {
      const rows = await data<{ subjectId: string; partnerName: string | null }[]>('checks.waiting', tok(B, 'checker'), { includePartnerName: true });
      expect(rows.find((row) => row.subjectId === id)?.partnerName).toBeNull();
    } finally {
      await t.asAdmin((q) => q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'partners.view')`, [B.co.companyId, B.co.roleIds.checker]));
    }
  });

  it('check states: none, waiting after create, approved, rejected; a legal change puts it back to waiting', async () => {
    const status = async (id: string) => (await data<Cust>('customers.get', tok(L, 'ventes'), { customerId: id })).checkStatus;
    // none: a row inserted without any check (as an old import could leave it).
    const bare = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`INSERT INTO customers (company_id, name, photo_path, created_by) VALUES ($1, 'Sans contrôle', 'test/p.jpg', $2) RETURNING id::text AS id`, [
          L.co.companyId,
          L.co.userIds.owner,
        ]),
      )
    )[0]!.id;
    expect(await status(bare)).toBe('none');
    const waitingCheck = async (id: string) =>
      (await data<{ id: string; subjectId: string }[]>('checks.waiting', tok(L, 'checker'))).find((c) => c.subjectId === id)!.id;

    const { id: a } = await data<{ id: string }>('customers.create', tok(L, 'ventes'), { name: 'Approuvé', legal: { legalName: 'Approuvé SARL' } });
    expect(await status(a)).toBe('waiting');
    const labeled = await data<{ subjectId: string; partnerName: string | null }[]>('checks.waiting', tok(L, 'owner'), { includePartnerName: true });
    expect(labeled.find((row) => row.subjectId === a)?.partnerName).toBe('Approuvé');
    const elsewhere = await data<{ subjectId: string }[]>('checks.waiting', tok(B, 'owner'), { includePartnerName: true });
    expect(elsewhere.some((row) => row.subjectId === a)).toBe(false);
    const legacy = await data<{ subjectId: string }[]>('checks.waiting', tok(L, 'checker'));
    expect(legacy.find((row) => row.subjectId === a)).not.toHaveProperty('partnerName');
    await data('checks.decide', tok(L, 'checker'), { checkId: await waitingCheck(a), approve: true });
    expect(await status(a)).toBe('approved');

    const { id: r } = await data<{ id: string }>('customers.create', tok(L, 'ventes'), { name: 'Rejeté', legal: { legalName: 'Rejeté SARL' } });
    await data('checks.decide', tok(L, 'checker'), { checkId: await waitingCheck(r), approve: false, note: 'nom faux' });
    expect(await status(r)).toBe('rejected');
    // No check note or checker name in the answer.
    const g = await data<Record<string, unknown>>('customers.get', tok(L, 'ventes'), { customerId: r });
    expect(JSON.stringify(g)).not.toContain('nom faux');

    await data('customers.update', tok(L, 'ventes'), { customerId: a, fields: { legalName: 'Approuvé SA' } });
    expect(await status(a)).toBe('waiting');
  });
});

describe('§2 customers.list counters and clock', () => {
  let C: InvoicingCo;
  let other = '';
  beforeAll(async () => {
    // Own company: exact counts, nothing from the tests above.
    C = await seedInvoicing(t, 'Atelier C');
    other = await t.asAdmin(
      async (q) =>
        (
          await q<{ id: string }>(`INSERT INTO customers (company_id, name, photo_path, created_by) VALUES ($1, 'Autre', 'test/p.jpg', $2) RETURNING id::text AS id`, [
            C.co.companyId,
            C.co.userIds.owner,
          ])
        )[0]!.id,
    );
    const cust = C.p.customer;
    // Orders: 2 open, 1 closed, 1 cancelled -> salesCount 3.
    await newOrder(C, cust);
    await newOrder(C, cust);
    await one(C, 'SELECT app.close_sales_order($1)::text AS v', [await newOrder(C, cust)]);
    await one(C, 'SELECT app.cancel_sales_order($1)::text AS v', [await newOrder(C, cust)]);
    // Invoices: 2 posted, 1 draft, 1 cancelled draft, 1 posted credit note -> invoiceCount 2.
    const first = await createInvoice(t, C.as('office'), cust, [serviceLine(10000)]);
    await approveInvoiceText(t, C, first);
    await postInvoice(t, C.as('office'), first);
    const second = await createInvoice(t, C.as('office'), cust, [serviceLine(20000)]);
    await postInvoice(t, C.as('office'), second);
    await createInvoice(t, C.as('office'), cust, [serviceLine(300)]);
    const cancelled = await createInvoice(t, C.as('office'), cust, [serviceLine(400)]);
    await one(C, 'SELECT app.cancel_draft_invoice($1)::text AS v', [cancelled]);
    const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [second])))[0]!.id;
    const cn = (
      await t.asUser(C.as('office'), (q) => q<{ v: string }>('SELECT app.create_credit_note($1, $2::jsonb)::text AS v', [second, JSON.stringify([{ invoice_line_id: line, qty: 1 }])]))
    )[0]!.v;
    await t.asUser(C.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn]));
    // Company B: orders and an invoice on its own customer must never show in C.
    await newOrder(B, B.p.customer);
  });

  it('counts exact: cancelled order, draft / cancelled invoice and credit note not counted; zero for a customer with nothing', async () => {
    const page = await data<Page>('customers.list', tok(C, 'ventes'), { limit: 80 });
    const by = Object.fromEntries(page.rows.map((r) => [r.id, r]));
    expect(by[C.p.customer]).toMatchObject({ salesCount: 3, invoiceCount: 2 });
    expect(by[other]).toMatchObject({ salesCount: 0, invoiceCount: 0 });
    // customers.get: same numbers.
    expect(await data<Cust>('customers.get', tok(C, 'ventes'), { customerId: C.p.customer })).toMatchObject({ salesCount: 3, invoiceCount: 2 });
    // Company B's own customer: its one order only.
    const b = await data<Page>('customers.list', tok(B, 'owner'), {});
    expect(b.rows.find((r) => r.id === B.p.customer)).toMatchObject({ salesCount: 1, invoiceCount: 0 });
  });

  it('a caller without sales.view (achats) gets null, not 0, on the list and on get', async () => {
    const page = await data<Page>('customers.list', tok(C, 'achats'), {});
    expect(page.rows.length).toBeGreaterThan(0);
    for (const r of page.rows) expect([r.salesCount, r.invoiceCount]).toEqual([null, null]);
    expect(await data<Cust>('customers.get', tok(C, 'achats'), { customerId: C.p.customer })).toMatchObject({ salesCount: null, invoiceCount: null });
    expect((await call('customers.list', tok(C, 'worker'), {})).status).toBe(403);
  });

  it('activityState: none / planned / today / overdue (list and get)', async () => {
    const ids: string[] = [];
    for (const name of ['Clock none', 'Clock planned', 'Clock today', 'Clock overdue']) {
      ids.push((await data<{ id: string }>('customers.create', tok(C, 'ventes'), { name })).id);
    }
    await plan(C, ids[1]!, 5);
    await plan(C, ids[2]!, 0);
    await plan(C, ids[3]!, -3);
    await plan(C, ids[3]!, 4); // the worst one wins
    const page = await data<Page>('customers.list', tok(C, 'ventes'), { limit: 80, search: { field: 'name', text: 'clock' } });
    const by = Object.fromEntries(page.rows.map((r) => [r.id, r.activityState]));
    expect(ids.map((id) => by[id])).toEqual(['none', 'planned', 'today', 'overdue']);
    expect((await data<Cust>('customers.get', tok(C, 'ventes'), { customerId: ids[3]! })).activityState).toBe('overdue');
  });

  it('ONE app.record_activity_states call per 80-row page (counted by Postgres on the registry SQL)', async () => {
    await t.asAdmin(async (q) => {
      for (let i = 0; i < 85; i++) {
        await q(`INSERT INTO customers (company_id, name, photo_path, created_by) VALUES ($1, $2, 'test/p.jpg', $3)`, [
          C.co.companyId,
          `Masse ${String(i).padStart(3, '0')}`,
          C.co.userIds.owner,
        ]);
      }
    });
    const e = REGISTRY.get('customers.list')!;
    const callsFor = (input: object) =>
      t.asAdmin(async (q) => {
        await q(`SET LOCAL track_functions = 'all'`);
        const count = async () =>
          Number(
            (
              await q<{ n: string | number | null }>(
                `SELECT coalesce(pg_stat_get_xact_function_calls('app.record_activity_states(app.chatter_record_type, uuid[])'::regprocedure), 0) AS n`,
              )
            )[0]?.n ?? 0,
          );
        const before = await count();
        await q(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', $3, true)`, [
          C.co.userIds.ventes,
          C.co.companyId,
          C.co.deviceId,
        ]);
        await q('SET LOCAL ROLE app_user');
        const rows = await q<{ list: unknown[] | null }>(e.sql, (e.params as (i: unknown) => unknown[])(customersList.input.parse(input)));
        await q('RESET ROLE');
        return { rows: rows[0]?.list?.length ?? 0, calls: (await count()) - before };
      });
    expect(await callsFor({ limit: 80 })).toEqual({ rows: 80, calls: 1 });
    expect(await callsFor({ limit: 80, offset: 80 })).toMatchObject({ calls: 1 });
    expect(await callsFor({ limit: 5 })).toEqual({ rows: 5, calls: 1 });
  });
});
