import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { readSheet } from 'read-excel-file/node';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { registerExportRoutes } from '../src/export/routes.js';
import { mapDbError } from '../src/errors.js';
import { runOp } from '../src/executor.js';
import { diskStore } from '../src/files/store.js';
import { webCookies } from '../src/http.js';
import { REGISTRY } from '../src/registry/index.js';
import { bearer, fakeSessions, poolFor } from './helpers.js';

let t: TestDb, company: SeededCompany, second: SeededCompany, pool: ReturnType<typeof poolFor>;
const app = Fastify();
let clock = Date.UTC(2026, 10, 25, 10);
const now = () => new Date(clock);
const session = (c: SeededCompany, role: 'owner' | 'worker' | 'ventes') => ({
  userId: c.userIds[role],
  companyId: c.companyId,
  deviceId: c.deviceId,
});
const sessions = () =>
  fakeSessions({
    // PIN typed now by the wall clock: the database PIN gates (1320) read the real clock, the executor the test clock
    owner: { ...session(company, 'owner'), pinVerifiedAt: new Date(Math.max(Date.now(), now().getTime())) },
    stale: session(company, 'owner'),
    worker: session(company, 'worker'),
    seller: session(company, 'ventes'),
  });
beforeAll(async () => {
  t = await createTestDb();
  company = await seedCompany(t, 'Export A');
  second = await seedCompany(t, 'Export B');
  pool = poolFor(t);
  for (const c of [company, second]) {
    await t.asAdmin((q) =>
      q(
        "INSERT INTO customers(company_id,created_by,photo_path,name,active) SELECT $1,$2,'seed',$3 || ' Atlas ' || n,(n < 96) FROM generate_series(1,100) n",
        [c.companyId, c.userIds.owner, c === company ? 'A' : 'B'],
      ),
    );
  }
  app.setErrorHandler((err, _req, reply) => {
    const mapped = mapDbError(err);
    if (!mapped) console.error(err);
    return reply.code(mapped?.status ?? 500).send({ code: mapped?.code ?? 'internal' });
  });
  registerExportRoutes(app, { pool, sessions: sessions(), now, files: diskStore(mkdtempSync(join(tmpdir(), 'erp-print-'))), cookies: webCookies(false), ipMax: 10_000 });
  await app.ready();
});
beforeEach(() => {
  clock += 61_000;
});
afterAll(async () => {
  await app.close();
  await pool?.end();
  await t?.db.close();
});
const post = (kind: string, payload: object, token = 'owner') =>
  app.inject({ method: 'POST', url: '/v1/export/' + kind, payload, headers: bearer(token) });
const list = { op: 'customers.list', lang: 'fr', format: 'csv', query: {} };
it('exports all filtered pages in registered order, under company RLS, with one audit record', async () => {
  const query = {
    filters: ['active'],
    search: { field: 'name', text: 'Atlas' },
    sort: { field: 'name', dir: 'desc' },
    offset: 80,
    limit: 5,
  };
  const op = REGISTRY.get(list.op)!;
  const read = (offset: number) =>
    runOp(
      { pool, now, sessions: sessions() },
      op,
      'owner',
      op.op.input.parse({ ...query, offset, limit: 80 }),
    ) as Promise<{ rows: { id: string }[] }>;
  const ids = [...(await read(0)).rows, ...(await read(80)).rows].map((r) => r.id);
  expect(ids).toHaveLength(95);
  const res = await post('list', { ...list, query, columns: ['id'] });
  expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  expect(res.body.trimEnd().split('\r\n').slice(1)).toEqual(ids);
  expect(res.headers['content-disposition']).toContain('mosaid-customers.list-2026-11-25.csv');
  expect(
    await t.asAdmin((q) => q('SELECT user_id,params,row_count FROM export_log WHERE target=$1', [list.op])),
  ).toEqual([
    { user_id: company.userIds.owner, params: expect.objectContaining({ filters: ['active'] }), row_count: 95 },
  ]);
});

it('1571: the invoices list file is named in French (mosaid-factures-<date>.csv); other lists keep their op name', async () => {
  const res = await post('list', { op: 'invoices.list', lang: 'fr', format: 'csv', query: {} });
  expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  expect(res.headers['content-disposition']).toBe('attachment; filename="mosaid-factures-2026-11-25.csv"');
});
it('refuses missing list rights, mutation names, and illegal search fields before returning a file', async () => {
  expect((await post('list', list, 'worker')).statusCode).toBe(403);
  for (const input of [
    { ...list, op: 'customers.create' },
    { ...list, query: { search: { field: 'bad', text: 'Atlas' } } },
  ]) {
    const res = await post('list', input);
    expect(res.statusCode).toBe(400);
    expect(res.headers['content-disposition']).toBeUndefined();
  }
});
it('omits protected columns even when explicitly requested', async () => {
  const res = await post('list', { ...list, op: 'stock.items', columns: ['name', 'unitCost'] }, 'seller');
  expect(res.statusCode, res.body).toBe(200);
  expect(res.body.trim()).toBe('Nom');
});
it('refuses the eleventh export for a user across sessions and releases the limit after a minute', async () => {
  for (let n = 0; n < 10; n++) expect((await post('list', list, n % 2 ? 'owner' : 'stale')).statusCode).toBe(200);
  expect((await post('list', list)).statusCode).toBe(429);
  clock += 60_001;
  expect((await post('list', list)).statusCode).toBe(200);
});
it('uses the aging and monthly tax ops for both report formats in both languages', async () => {
  for (const lang of ['fr', 'ar']) {
    for (const [report, params] of [
      ['aged_customers', { asOf: '2026-11-25' }],
      ['aged_suppliers', { asOf: '2026-11-25' }],
      ['tax_report', { year: 2026, month: 11 }],
    ] as const) {
      const pdf = await post('report', { report, params, format: 'pdf', lang });
      expect(pdf.statusCode, pdf.body.slice(0, 150)).toBe(200);
      expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
      const excel = await post('report', { report, params, format: 'xlsx', lang });
      expect(excel.statusCode).toBe(200);
      expect((await readSheet(excel.rawPayload)).length).toBeGreaterThan(0);
    }
    clock += 61_000;
  }
});
it('requires PIN and all three rights for the accountant file and includes every named sheet', async () => {
  const body = { from: '2026-11-01', to: '2026-11-30', lang: 'fr' };
  expect((await post('accountant', body, 'stale')).json()).toEqual({ code: 'pin_required' });
  const res = await post('accountant', body);
  expect(res.statusCode, res.body.slice(0, 150)).toBe(200);
  for (const name of [
    'Lisez-moi',
    'Factures clients',
    'Avoirs clients',
    'Paiements clients',
    'Remboursements clients',
    'Factures fournisseurs',
    'Avoirs fournisseurs',
    'Paiements fournisseurs',
    "Soldes d'ouverture",
    'Dépenses',
    'Rapport de taxes',
    'Balance âgée clients',
    'Balance âgée fournisseurs',
    'Clients',
    'Fournisseurs',
  ]) {
    expect((await readSheet(res.rawPayload, name)).length, name).toBeGreaterThan(0);
  }
});

// Exercise the same concrete filter and search accepted by each list's public contract.
const queries: [string, string, string][] = [
  ['customers.list', 'active', 'name'],
  ['quotes.list', 'mine', 'customer'],
  ['orders.list', 'mine', 'customer'],
  ['deliveries.list', 'mine', 'customer'],
  ['invoices.list', 'mine', 'customer'],
  ['activities.mine', 'overdue', 'summary'],
  ['payments.list', 'recorded', 'partner'],
  ['supplier_payments.list', 'recorded', 'partner'],
  ['bills.list', 'proposed', 'supplier'],
  ['suppliers.list', 'active', 'name'],
  ['purchase_orders.list', 'mine', 'supplier'],
  ['receipts.list', 'draft', 'supplier'],
  ['stock.on_hand', 'warehouse', 'item'],
  ['stock.items', 'active', 'name'],
  ['stock.moves', 'receipts', 'item'],
  ['transfers.list', 'internal', 'item'],
  ['batches.list', 'in_stock', 'item'],
  ['runs.list', 'open', 'product'],
  ['drive_documents.list', 'mine', 'name'],
  ['chantiers.list', 'active', 'name'],
  ['site_requests.list', 'demande', 'project'],
  ['projects.list', 'open', 'name'],
  ['tasks.list', 'open', 'title'],
  ['timesheets.list', 'draft', 'note'],
  ['tenders.list', 'open', 'reference'],
  ['guarantees.list', 'to_set_up', 'tender'],
  ['contracts.list', 'notifie', 'number'],
  ['decomptes.list', 'brouillon', 'contract'],
  ['tender_notices.list', 'aoo', 'words'],
  ['marches_reco.history_list', 'gagne', 'words'],
  ['delivery_returns.list', 'mine', 'customer'],
  ['opportunities.list', 'open', 'name'],
  ['stock_counts.list', 'draft', 'location'],
  ['stock_lots.list', 'expiring', 'item'],
  ['supplier_returns.list', 'draft', 'supplier'],
];
it.each(queries)('%s returns the screen op’s filtered IDs and order', async (op, filter, field) => {
  const entry = REGISTRY.get(op)!;
  const query = { filters: [filter], search: { field, text: 'Atlas' } };
  const data = (await runOp({ pool, now, sessions: sessions() }, entry, 'owner', entry.op.input.parse(query))) as {
    rows: Record<string, unknown>[];
    total: number;
  };
  const secondPage =
    data.total > data.rows.length
      ? ((await runOp(
          { pool, now, sessions: sessions() },
          entry,
          'owner',
          entry.op.input.parse({ ...query, offset: data.rows.length }),
        )) as typeof data)
      : { rows: [] };
  const key = op === 'chantiers.list' ? 'projectId' : op === 'stock.on_hand' ? 'itemId' : 'id';
  const response = await post('list', { ...list, op, query, columns: ['id'] });
  expect(response.statusCode, response.body.slice(0, 160)).toBe(200);
  expect(response.body.trimEnd().split('\r\n').slice(1)).toEqual([...data.rows, ...secondPage.rows].map((r) => r[key]));
});
it.runIf(REGISTRY.get('vat.summary')!.op.input.safeParse({ from: '2026-11-05', to: '2026-11-10' }).success)(
  'issues a partial-period accountant file with the exact-day tax report (0601)',
  async () => {
    const res = await post('accountant', { lang: 'fr', from: '2026-11-05', to: '2026-11-10' });
    expect(res.statusCode, res.body.slice(0, 150)).toBe(200);
    expect((await readSheet(res.rawPayload, 'Rapport de taxes')).length).toBeGreaterThan(0);
    expect((await readSheet(res.rawPayload, 'Dépenses')).length).toBeGreaterThan(0);
  },
);
it.runIf(!REGISTRY.get('vat.summary')!.op.input.safeParse({ from: '2026-11-05', to: '2026-11-10' }).success)(
  'refuses partial-month VAT when only the monthly op is installed',
  async () => {
    const incomplete = await post('accountant', { lang: 'fr', from: '2026-11-05', to: '2026-11-10' });
    expect(incomplete.statusCode).toBe(503);
    expect(incomplete.headers['content-disposition']).toBeUndefined();
  },
);
it('refuses an accountant export when a fresh-PIN session lacks a required right', async () => {
  const res = await post('accountant', { from: '2026-11-01', to: '2026-11-30', lang: 'fr' }, 'seller');
  expect(res.statusCode).toBe(403);
});
it('exports the statement opening, movements and closing from customers.statement', async () => {
  const [customer] = await t.asAdmin((q) =>
    q<{ id: string }>('SELECT id FROM customers WHERE company_id=$1 LIMIT 1', [company.companyId]),
  );
  const params = { customerId: customer!.id, from: '2026-11-01', to: '2026-11-25' };
  const add = REGISTRY.get('customer_open_items.add')!;
  for (const [reference, date, amountCentimes] of [
    ['OPEN-A', '2026-10-01', 12345],
    ['OPEN-B', '2026-11-05', 234],
  ] as const) {
    const data = add.op.input.parse({
      clientEventId: randomUUID(),
      customerId: customer!.id,
      reference,
      date,
      amountCentimes,
    });
    await runOp({ pool, now, sessions: sessions() }, add, 'owner', data);
  }
  const screen = (await runOp(
    { pool, now, sessions: sessions() },
    REGISTRY.get('customers.statement')!,
    'owner',
    params,
  )) as { openingCentimes: number; closingCentimes: number; lines: unknown[] };
  expect(screen.openingCentimes).toBe(12345);
  expect(screen.closingCentimes).toBe(12579);
  const response = await post('report', { report: 'customer_statement', params, format: 'xlsx', lang: 'fr' });
  expect(response.statusCode, response.body.slice(0, 100)).toBe(200);
  const data = await readSheet(response.rawPayload);
  expect(data.length).toBe(3 + screen.lines.length);
  expect(data[1]?.at(-1)).toBe(screen.openingCentimes / 100);
  expect(data.at(-1)?.at(-1)).toBe(screen.closingCentimes / 100);
  const pdf = await post('report', { report: 'customer_statement', params, format: 'pdf', lang: 'ar' });
  expect(pdf.statusCode).toBe(200);
  expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
});
it('never issues simultaneous files for one session', async () => {
  const responses = await Promise.all([post('list', list), post('list', list)]);
  expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 429]);
});
it('serves 20,000 seeded customers and refuses 50,001 before delivering file bytes', async () => {
  const seed = (n: number, offset: number) =>
    t.asAdmin((q) =>
      q(
        `INSERT INTO customers(company_id,created_by,photo_path,name)
    SELECT $1,$2,'seed','Volume ' || lpad((s+$4)::text,6,'0') FROM generate_series(1,$3::int) s`,
        [company.companyId, company.userIds.owner, n, offset],
      ),
    );
  await seed(20_000, 0);
  const payload = { ...list, format: 'xlsx', query: { search: { field: 'name', text: 'Volume ' } } };
  const started = performance.now(),
    baseline = process.memoryUsage().rss;
  let peak = baseline;
  const timer = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().rss);
  }, 30);
  let response;
  try {
    response = await post('list', payload);
  } finally {
    clearInterval(timer);
  }
  const elapsed = Math.round(performance.now() - started),
    rss = Math.ceil((peak - baseline) / 2 ** 20);
  console.info(
    `20,000 seeded customers through HTTP: ${elapsed} ms, +${rss} MiB process RSS, ${response.rawPayload.length} bytes`,
  );
  expect(response.statusCode, response.body.slice(0, 100)).toBe(200);
  const sheet = await readSheet(response.rawPayload);
  expect(sheet).toHaveLength(20_001);
  expect(sheet[1]?.[0]).toBe('Volume 000001');
  expect(sheet.at(-1)?.[0]).toBe('Volume 020000');
  await seed(30_001, 20_000);
  const before = await t.asAdmin((q) => q('SELECT count(*) FROM export_log'));
  const refused = await post('list', { ...payload, format: 'csv' });
  expect(refused.statusCode).toBe(413);
  expect(refused.json()).toEqual({ code: 'export_too_large' });
  expect(refused.headers['content-disposition']).toBeUndefined();
  expect(await t.asAdmin((q) => q('SELECT count(*) FROM export_log'))).toEqual(before);
}, 300_000);
