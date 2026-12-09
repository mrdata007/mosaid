// T4 import targets (plan 2026-11-19 §3 T4, D5 all or nothing; Ali Q3: an OPENING BALANCE; REVIEW STOP:
// money): customer_open_items / supplier_open_items through the real routes and the real ops
// (customer_open_items.add / supplier_open_items.add, PIN). Invented companies, names and amounts only.
//   - a file imports; VAT summary and invoices.aggregate do not move, the aging takes the amounts
//   - the same file again -> 0 created
//   - wrong typed total -> totals_mismatch, nothing written; one bad line -> nothing written
//   - no fresh PIN on run -> 401 pin_required, nothing written; no sales.post -> forbidden_role
//   - the op's own codes per line (table); duplicates in the file; another company's ICE -> introuvable
//   - supplier side: the same n° at two suppliers -> "<n°> — <fournisseur>"
//   - template -> parseUpload -> every field auto-mapped
import { randomUUID } from 'node:crypto';
import { CUSTOMER_OPEN_ITEMS_IMPORT_META, SUPPLIER_OPEN_ITEMS_IMPORT_META, type ImportChunkAnswer, type ImportUploadAnswer } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { suggestMapping } from '../src/imports/jobs.js';
import { parseUpload } from '../src/imports/parse.js';
import { customerOpenItemsTarget, madText, uuidFromHash, type OpenItemRecord } from '../src/imports/targets/open-items.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let today = '';
let tomorrow = '';
let supplier2 = '';

const contexts = new Map<string, { s: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c.s, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) } : null;
};
const tok = (c: InvoicingCo, role: Role, fresh = true) => {
  const k = `${c.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { s: { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false }, fresh });
  return k;
};
async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  expect(r.status, `${name}: ${JSON.stringify(r.body)}`).toBe(200);
  return r.body.data as T;
}
async function post(url: string, token: string, payload: object) {
  const res = await app.inject({ method: 'POST', url, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as ImportChunkAnswer & { code?: string } };
}

const CUST_HEAD = 'N° de facture;Client;ICE;Date;Échéance;Reste à payer';
const SUP_HEAD = 'N° de facture;Fournisseur;ICE;Date;Échéance;Reste à payer;N° facture fournisseur';
const csv = (head: string, lines: string[]) => Buffer.from([head, ...lines].join('\r\n') + '\r\n', 'utf8');

/** Upload + mapping (the suggested one) + options; answers the job id and the mapping hash. */
async function prepare(token: string, target: string, body: Buffer, options: object): Promise<{ id: string; hash: string; upload: ImportUploadAnswer }> {
  const id = randomUUID();
  const res = await app.inject({
    method: 'POST',
    url: `/v1/imports?id=${id}&target=${target}&name=ouverture.csv`,
    headers: { ...bearer(token), 'content-type': 'text/csv' },
    payload: body,
  });
  expect(res.statusCode, res.body).toBe(200);
  const upload = res.json() as ImportUploadAnswer;
  expect(upload.missing).toEqual([]);
  const hash = (await data<{ mappingHash: string }>('imports.set_mapping', token, { jobId: id, mapping: upload.suggested, options })).mappingHash;
  return { id, hash, upload };
}
async function checkAll(token: string, jobId: string): Promise<ImportChunkAnswer> {
  let from = 0;
  for (;;) {
    const r = await post(`/v1/imports/${jobId}/check`, token, { fromRow: from });
    if (r.status !== 200) throw new Error(`check ${r.status} ${JSON.stringify(r.body)}`);
    if (r.body.done) return r.body;
    from = r.body.nextRow;
  }
}
async function rowsOf(token: string, jobId: string) {
  const r = await data<{ rows: { line: number; status: string; code: string | null; params: Record<string, unknown> | null }[] }>('imports.rows', token, { jobId, limit: 200 });
  return r.rows;
}
const codes = async (token: string, jobId: string) => (await rowsOf(token, jobId)).map((r) => [r.line, r.status, r.code]);
const cancel = (token: string, jobId: string) => op('imports.cancel', token, { jobId });

const count = async (sql: string, p: unknown[]) => (await t.asAdmin((q) => q<{ n: number }>(sql, p)))[0]!.n;
const openings = (c: InvoicingCo) => count(`SELECT count(*)::int AS n FROM invoices WHERE company_id = $1 AND kind = 'opening'`, [c.co.companyId]);
const supOpenings = (c: InvoicingCo) => count(`SELECT count(*)::int AS n FROM supplier_invoices WHERE company_id = $1 AND kind = 'opening'`, [c.co.companyId]);
const written = async (c: InvoicingCo) => ({
  invoices: await openings(c),
  bills: await supOpenings(c),
  refs: await count(`SELECT count(*)::int AS n FROM import_refs WHERE company_id = $1`, [c.co.companyId]),
  events: await count(`SELECT count(*)::int AS n FROM client_events WHERE company_id = $1`, [c.co.companyId]),
});

type Aging = { partnerId: string; totalOpenCentimes: number }[];

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Négoce Reprise L');
  B = await seedInvoicing(t, 'Négoce Reprise B');
  today = (await t.asUser(L.as('owner'), (q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
  tomorrow = (await t.asUser(L.as('owner'), (q) => q<{ d: string }>(`SELECT (app.today() + 1)::text AS d`)))[0]!.d;
  await t.asAdmin(async (q) => {
    const partner = (table: string, c: InvoicingCo, name: string, ice: string | null) =>
      q<{ id: string }>(
        `INSERT INTO ${table} (company_id, name, photo_path, legal_name, ice, city, legal_rev, created_by)
         VALUES ($1, $2, 'test/partner.jpg', $2, $3, 'Rabat', 1, $4) RETURNING id::text AS id`,
        [c.co.companyId, name, ice, c.co.userIds.owner],
      );
    // two customers of the same name in L (ambiguous), one customer only in B
    await partner('customers', L, 'Bazar Jumeau', null);
    await partner('customers', L, 'Bazar Jumeau', null);
    await partner('customers', B, 'Client Seulement B', '000000000000099');
    supplier2 = (await partner('suppliers', L, 'Fournisseur Deux', '000000000000004'))[0]!.id;
    // data.import for ventes and achats (the owner holds every code)
    for (const role of ['ventes', 'achats'] as const) {
      await q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'data.import')`, [L.co.companyId, L.co.roleIds[role]]);
    }
  });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 180_000);
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('pure helpers', () => {
  it('clientEventId from a hash is a valid, stable uuid; MAD text for messages', () => {
    const a = uuidFromHash('x');
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(uuidFromHash('x')).toBe(a);
    expect(uuidFromHash('y')).not.toBe(a);
    expect(madText(1_250_000)).toBe('12 500,00');
    expect(madText(5)).toBe('0,05');
  });
});

describe('eligible total read-back', () => {
  it('counts exactly the stored centimes and fails closed on an absent or discrepant invoice', () => {
    const target = customerOpenItemsTarget;
    const record = { amountCentimes: 10_000 } as OpenItemRecord;
    const options = { cutoverDate: '2025-12-31', expectedTotalCentimes: 10_000 };
    expect(target.verifiedAmount!(record)).toBeNull();
    for (const [stored, expected] of [[10_000, 10_000], [9_999, null], [null, null]] as const) {
      target.recordId!([{ id: 'x' }, { ttcCentimes: stored }], record, options);
      expect(target.verifiedAmount!(record)).toBe(expected);
    }
  });
});

describe('customer opening invoices', () => {
  it('imports the file as an opening balance: VAT and sales analysis unchanged, aging takes it; the same file again -> 0 created', async () => {
    const owner = tok(L, 'owner');
    const fin = tok(L, 'finance');
    const year = Number(today.slice(0, 4));
    const month = Number(today.slice(5, 7));
    const vat = () => data('vat.summary', fin, { year, month });
    const sales = () => data('invoices.aggregate', tok(L, 'ventes'), { rows: 'month', cols: 'status' });
    const aging = async () => (await data<Aging>('receivables.aging', fin, {})).find((r) => r.partnerId === L.p.customer)?.totalOpenCentimes ?? 0;
    const before = { vat: await vat(), sales: await sales(), aging: await aging(), n: await openings(L) };

    const file = csv(CUST_HEAD, [
      `ODOO/2025/0001;;000000000000002;${today};;1 500,00`,
      `ODOO/2025/0002;client 1;;${today};${today};250,50`,
      `ODOO/2025/0003;Client 1;;01/01/2025;;99`,
    ]);
    const options = { cutoverDate: today, expectedTotalCentimes: 150_000 + 25_050 + 9_900 };
    const { id, hash } = await prepare(owner, 'customer_open_items', file, options);
    expect((await checkAll(owner, id)).counts).toEqual({ ok: 3 });
    expect(await openings(L)).toBe(before.n); // the dry run wrote nothing
    const run = await post(`/v1/imports/${id}/run`, owner, { fromRow: 0, mappingHash: hash });
    expect(run.status, JSON.stringify(run.body)).toBe(200);
    expect(run.body).toMatchObject({ done: true, counts: { created: 3 } });
    expect(await openings(L)).toBe(before.n + 3);
    const refs = await t.asAdmin((q) =>
      q<{ opening_ref: string; ttc_centimes: string; vat_centimes: string }>(
        `SELECT opening_ref, ttc_centimes::text, vat_centimes::text FROM invoices WHERE company_id = $1 AND opening_ref LIKE 'ODOO/2025/%' ORDER BY opening_ref`,
        [L.co.companyId],
      ),
    );
    expect(refs.map((r) => [r.opening_ref, r.ttc_centimes, r.vat_centimes])).toEqual([
      ['ODOO/2025/0001', '150000', '0'],
      ['ODOO/2025/0002', '25050', '0'],
      ['ODOO/2025/0003', '9900', '0'],
    ]);
    // Ali Q3: an opening balance, never revenue / VAT
    expect(await vat()).toEqual(before.vat);
    expect(await sales()).toEqual(before.sales);
    expect(await aging()).toBe(before.aging + options.expectedTotalCentimes);

    // the same file again: every line already imported, nothing created
    const again = await prepare(owner, 'customer_open_items', file, options);
    expect((await checkAll(owner, again.id)).counts).toEqual({ warning: 3 });
    expect((await rowsOf(owner, again.id)).map((r) => r.code)).toEqual(['already_imported', 'already_imported', 'already_imported']);
    const run2 = await post(`/v1/imports/${again.id}/run`, owner, { fromRow: 0, mappingHash: again.hash });
    expect(run2).toMatchObject({ status: 409, body: { code: 'totals_mismatch' } });
    await cancel(owner, again.id);
    expect(await openings(L)).toBe(before.n + 3);
    expect(await aging()).toBe(before.aging + options.expectedTotalCentimes);
  });

  it('wrong typed total -> totals_mismatch, run refused, nothing written', async () => {
    const owner = tok(L, 'owner');
    const before = await written(L);
    const file = csv(CUST_HEAD, [`TOT-1;Client 1;;${today};;100`, `TOT-2;Client 1;;${today};;200`]);
    const { id, hash } = await prepare(owner, 'customer_open_items', file, { cutoverDate: today, expectedTotalCentimes: 30_001 });
    const checked = await checkAll(owner, id);
    const note = { code: 'totals_mismatch', params: { fileTotal: '300,00', expected: '300,01' } };
    expect(checked.counts).toEqual({ ok: 2 });
    expect(checked.fileNotes).toContainEqual(note);
    expect(await data('imports.get', owner, { jobId: id })).toMatchObject({ fileNotes: [note, { code: 'open_file_unchecked', params: null }] });
    expect(await codes(owner, id)).toEqual([[2, 'ok', null], [3, 'ok', null]]);
    const run = await post(`/v1/imports/${id}/run`, owner, { fromRow: 0, mappingHash: hash });
    expect([run.status, run.body.code]).toEqual([409, 'totals_mismatch']);
    expect(await written(L)).toEqual(before);
    await cancel(owner, id);
  });

  it('one bad line -> the file is blocked, nothing written', async () => {
    const owner = tok(L, 'owner');
    const before = await written(L);
    const file = csv(CUST_HEAD, [`BAD-1;Client 1;;${today};;100`, `BAD-2;Client Inconnu;;${today};;200`, `BAD-3;Client 1;;${today};;300`]);
    const { id, hash } = await prepare(owner, 'customer_open_items', file, { cutoverDate: today, expectedTotalCentimes: 60_000 });
    const c = await checkAll(owner, id);
    expect(c.counts.error).toBeGreaterThanOrEqual(1);
    expect((await rowsOf(owner, id)).find((r) => r.line === 3)).toMatchObject({ code: 'not_found_ref', params: { field: 'Client' } });
    const run = await post(`/v1/imports/${id}/run`, owner, { fromRow: 0, mappingHash: hash });
    expect(run.status).toBe(409);
    expect(await written(L)).toEqual(before);
    await cancel(owner, id);
  });

  it('run without a fresh PIN -> 401 pin_required, nothing written; then with it -> created', async () => {
    const owner = tok(L, 'owner');
    const stale = tok(L, 'owner', false);
    const before = await written(L);
    const file = csv(CUST_HEAD, [`PIN-1;Client 1;;${today};;700`]);
    const { id, hash } = await prepare(owner, 'customer_open_items', file, { cutoverDate: today, expectedTotalCentimes: 70_000 });
    expect((await checkAll(owner, id)).counts).toEqual({ ok: 1 });
    const run = await post(`/v1/imports/${id}/run`, stale, { fromRow: 0, mappingHash: hash });
    expect([run.status, run.body.code]).toEqual([401, 'pin_required']);
    expect(await written(L)).toEqual(before);
    const ok = await post(`/v1/imports/${id}/run`, owner, { fromRow: 0, mappingHash: hash });
    expect(ok.body).toMatchObject({ done: true, counts: { created: 1 } });
    expect(await openings(L)).toBe(before.invoices + 1);
  });

  it('data.import without sales.post -> every line forbidden_role, nothing written', async () => {
    const achats = tok(L, 'achats');
    const before = await written(L);
    const file = csv(CUST_HEAD, [`ROLE-1;Client 1;;${today};;100`, `ROLE-2;Client 1;;${today};;100`]);
    const { id, hash } = await prepare(achats, 'customer_open_items', file, { cutoverDate: today, expectedTotalCentimes: 20_000 });
    expect((await checkAll(achats, id)).counts).toEqual({ error: 2 });
    expect((await rowsOf(achats, id)).map((r) => r.code)).toEqual(['forbidden_role', 'forbidden_role']);
    expect((await post(`/v1/imports/${id}/run`, achats, { fromRow: 0, mappingHash: hash })).status).toBe(409);
    expect(await written(L)).toEqual(before);
    await cancel(achats, id);
  });

  it("each line refused with the form's own code (table); file and reference rules; nothing written", async () => {
    const ventes = tok(L, 'ventes');
    // a reference typed by hand before, and a customer holding a lump opening balance
    await data('customer_open_items.add', ventes, { clientEventId: randomUUID(), customerId: L.p.customer, reference: 'MAIN-1', amountCentimes: 1000, date: today });
    const lump = (await t.asUser(L.as('owner'), (q) => q<{ id: string }>(`SELECT app.create_customer('Client Forfait Reprise', 'placeholder:t', '{}'::jsonb)::text AS id`)))[0]!.id;
    await t.asUser(L.as('owner'), (q) => q('SELECT app.set_customer_opening_balance($1, 5000, $2::date)', [lump, today]));
    const before = await written(L);
    const cases: [string, string | null][] = [
      [`TAB-1;Client 1;;${today};;0`, 'invalid_amount'],
      [`TAB-2;Client 1;;${today};2020-01-01;100`, 'due_before_invoice'], // due before the date (database)
      [`TAB-3;Client 1;;${tomorrow};;100`, 'invalid_date'], // after today (database; the cutover is tomorrow)
      [`MAIN-1;Client 1;;${today};;100`, 'duplicate_document'],
      [`TAB-5;Client Forfait Reprise;;${today};;100`, 'already_decided'],
      [`TAB-6;Bazar Jumeau;;${today};;100`, 'ambiguous_match'],
      [`TAB-7;Client Seulement B;000000000000099;${today};;100`, 'not_found_ref'], // B's ICE: introuvable
      [`TAB-8;Client 1;12345;${today};;100`, 'invalid_value'],
      [`TAB-9;Client 1;;${today};;1,234`, 'invalid_value'],
      [`TAB-2;Client 1;;${today};;100`, null],
      [`;Client 1;;${today};;100`, 'required_missing'],
      [`TAB-12;Client 1;;31/02/2025;;100`, 'invalid_value'],
    ];
    const file = csv(CUST_HEAD, cases.map((c) => c[0]));
    // the typed total = the sum of the lines that parse (TAB-2, TAB-3, MAIN-1, TAB-5, TAB-2 again): no totals_mismatch here
    const { id } = await prepare(ventes, 'customer_open_items', file, { cutoverDate: tomorrow, expectedTotalCentimes: 50_000 });
    await checkAll(ventes, id);
    const rows = await rowsOf(ventes, id);
    expect(rows.map((r) => [r.line, r.code])).toEqual(cases.map((c, i) => [i + 2, c[1]]));
    expect(await written(L)).toEqual(before);
    await cancel(ventes, id);

    // a date after the date de reprise (the import's own rule)
    const late = await prepare(ventes, 'customer_open_items', csv(CUST_HEAD, [`LATE-1;Client 1;;${today};;100`]), { cutoverDate: '2025-01-01', expectedTotalCentimes: 10_000 });
    await checkAll(ventes, late.id);
    expect(await codes(ventes, late.id)).toEqual([[2, 'error', 'invalid_date']]);
    await cancel(ventes, late.id);
  });

  it('options missing or another company: check refused / B never matches', async () => {
    const owner = tok(B, 'owner');
    const file = csv(CUST_HEAD, [`OPT-1;Client 1;;${today};;100`]);
    const { id } = await prepare(owner, 'customer_open_items', file, {});
    const r = await post(`/v1/imports/${id}/check`, owner, { fromRow: 0 });
    expect([r.status, r.body.code]).toEqual([400, 'invalid_input']);
    await cancel(owner, id);
  });
});

describe('supplier opening invoices', () => {
  it('the same n° at two suppliers in the file -> "<n°> — <fournisseur>", a n° of one supplier kept as is, supplierRef kept; a missing purchases.post -> forbidden_role', async () => {
    const achats = tok(L, 'achats');
    const before = await supOpenings(L);
    const file = csv(SUP_HEAD, [
      `F-100;Fournisseur 1;;${today};;1 000,00;`,
      `F-100;;000000000000004;${today};${today};500;FD-77`,
      `F-101;Fournisseur 1;;${today};;10;`,
    ]);
    const { id, hash } = await prepare(achats, 'supplier_open_items', file, { cutoverDate: today, expectedTotalCentimes: 151_000 });
    expect((await checkAll(achats, id)).counts).toEqual({ ok: 3 });
    expect((await post(`/v1/imports/${id}/run`, achats, { fromRow: 0, mappingHash: hash })).body).toMatchObject({ done: true, counts: { created: 3 } });
    expect(await supOpenings(L)).toBe(before + 3);
    // a n° only one supplier uses in the file is stored as is
    expect(await count(`SELECT count(*)::int AS n FROM supplier_invoices WHERE company_id = $1 AND opening_ref = 'F-101' AND supplier_ref = 'F-101'`, [L.co.companyId])).toBe(1);
    const rows = await t.asAdmin((q) =>
      q<{ opening_ref: string; supplier_ref: string; supplier_id: string }>(
        `SELECT opening_ref, supplier_ref, supplier_id::text FROM supplier_invoices WHERE company_id = $1 AND opening_ref LIKE 'F-100%' ORDER BY opening_ref`,
        [L.co.companyId],
      ),
    );
    expect(rows).toEqual([
      { opening_ref: 'F-100 — Fournisseur 1', supplier_ref: 'F-100', supplier_id: L.p.supplier },
      { opening_ref: 'F-100 — Fournisseur Deux', supplier_ref: 'FD-77', supplier_id: supplier2 },
    ]);
    const pay = await data<Aging>('payables.aging', tok(L, 'finance'), {});
    expect(pay.find((r) => r.partnerId === supplier2)?.totalOpenCentimes).toBe(50_000);

    // ventes holds data.import but not purchases.post
    const ventes = tok(L, 'ventes');
    const job = await prepare(ventes, 'supplier_open_items', csv(SUP_HEAD, [`F-200;Fournisseur 1;;${today};;100;`]), { cutoverDate: today, expectedTotalCentimes: 10_000 });
    await checkAll(ventes, job.id);
    expect(await codes(ventes, job.id)).toEqual([[2, 'error', 'forbidden_role']]);
    await cancel(ventes, job.id);
    expect(await supOpenings(L)).toBe(before + 3);

    // the same supplier twice with one n° -> duplicate in the file (no rename)
    const dup = await prepare(achats, 'supplier_open_items', csv(SUP_HEAD, [`F-400;Fournisseur 1;;${today};;100;`, `F-400;Fournisseur 1;;${today};;100;`]), { cutoverDate: today, expectedTotalCentimes: 20_000 });
    await checkAll(achats, dup.id);
    expect(await codes(achats, dup.id)).toEqual([[2, 'ok', null], [3, 'error', 'duplicate_in_file']]);
    await cancel(achats, dup.id);
  });

  it('names an early due date on the supplier invoice row', async () => {
    const achats = tok(L, 'achats');
    const job = await prepare(achats, 'supplier_open_items', csv(SUP_HEAD, [`F-300;Fournisseur 1;;${today};2020-01-01;100;`]), { cutoverDate: today, expectedTotalCentimes: 10_000 });
    await checkAll(achats, job.id);
    expect(await codes(achats, job.id)).toEqual([[2, 'error', 'due_before_invoice']]);
    await cancel(achats, job.id);
  });
});

describe('QA (money): replay across files, large files, PIN', () => {
  const supCount = (supplier: string) =>
    count(`SELECT count(*)::int AS n FROM supplier_invoices WHERE company_id = $1 AND kind = 'opening' AND supplier_id = $2 AND opening_ref LIKE 'Q-500%'`, [L.co.companyId, supplier]);

  it('F1: a line imported by file 1, re-sent in file 2 next to another supplier with the same n° -> already_imported, never booked twice; file 1 again -> already_imported', async () => {
    const achats = tok(L, 'achats');
    const line1 = `Q-500;Fournisseur 1;;${today};;100,00;`;
    const f1 = await prepare(achats, 'supplier_open_items', csv(SUP_HEAD, [line1]), { cutoverDate: today, expectedTotalCentimes: 10_000 });
    await checkAll(achats, f1.id);
    expect((await post(`/v1/imports/${f1.id}/run`, achats, { fromRow: 0, mappingHash: f1.hash })).body).toMatchObject({ done: true, counts: { created: 1 } });

    const f2 = await prepare(achats, 'supplier_open_items', csv(SUP_HEAD, [line1, `Q-500;Fournisseur Deux;;${today};;50,00;`]), { cutoverDate: today, expectedTotalCentimes: 5_000 });
    await checkAll(achats, f2.id);
    expect(await codes(achats, f2.id)).toEqual([[2, 'warning', 'already_imported'], [3, 'ok', null]]);
    const r2 = await post(`/v1/imports/${f2.id}/run`, achats, { fromRow: 0, mappingHash: f2.hash });
    expect(r2.body).toMatchObject({ done: true, counts: { already_imported: 1, created: 1 } });
    expect(await supCount(L.p.supplier)).toBe(1);
    expect(await supCount(supplier2)).toBe(1);
    const refs = await t.asAdmin((q) =>
      q<{ opening_ref: string; total: string }>(`SELECT opening_ref, total_centimes::text AS total FROM supplier_invoices WHERE company_id = $1 AND opening_ref LIKE 'Q-500%' ORDER BY opening_ref`, [L.co.companyId]),
    );
    // supplier 1 keeps the reference of file 1; supplier 2, sharing the n° in file 2, is renamed
    expect(refs).toEqual([
      { opening_ref: 'Q-500', total: '10000' },
      { opening_ref: 'Q-500 — Fournisseur Deux', total: '5000' },
    ]);

    const f3 = await prepare(achats, 'supplier_open_items', csv(SUP_HEAD, [line1]), { cutoverDate: today, expectedTotalCentimes: 10_000 });
    await checkAll(achats, f3.id);
    expect((await post(`/v1/imports/${f3.id}/run`, achats, { fromRow: 0, mappingHash: f3.hash })).body.code).toBe('totals_mismatch');
    await cancel(achats, f3.id);
    expect(await supCount(L.p.supplier)).toBe(1);
  });

  it('150 lines: the test in 2 chunks, the run in one transaction; a bad last line -> 409, nothing written', async () => {
    const owner = tok(L, 'owner');
    const before = await written(L);
    const lines = Array.from({ length: 150 }, (_, i) => `QB-${i + 1};Client 1;;${today};;${i + 1},01`);
    const total = Array.from({ length: 150 }, (_, i) => (i + 1) * 100 + 1).reduce((a, b) => a + b, 0);
    const j = await prepare(owner, 'customer_open_items', csv(CUST_HEAD, lines), { cutoverDate: today, expectedTotalCentimes: total });
    const first = await post(`/v1/imports/${j.id}/check`, owner, { fromRow: 0 });
    expect(first.body).toMatchObject({ done: false, nextRow: 100 });
    expect((await checkAll(owner, j.id)).counts).toEqual({ ok: 150 });
    const r = await post(`/v1/imports/${j.id}/run`, owner, { fromRow: 0, mappingHash: j.hash });
    expect(r.body).toMatchObject({ done: true, counts: { created: 150 } });
    expect(await openings(L)).toBe(before.invoices + 150);
    const sum = await count(`SELECT coalesce(sum(ttc_centimes), 0)::int AS n FROM invoices WHERE company_id = $1 AND opening_ref LIKE 'QB-%'`, [L.co.companyId]);
    expect(sum).toBe(total);

    const mid = await written(L);
    const lines2 = Array.from({ length: 150 }, (_, i) => `QC-${i + 1};${i === 149 ? 'Personne' : 'Client 1'};;${today};;1`);
    const j2 = await prepare(owner, 'customer_open_items', csv(CUST_HEAD, lines2), { cutoverDate: today, expectedTotalCentimes: 15_000 });
    await checkAll(owner, j2.id);
    expect((await rowsOf(owner, j2.id)).find((x) => x.line === 151)).toMatchObject({ status: 'error', code: 'not_found_ref' });
    const r2 = await post(`/v1/imports/${j2.id}/run`, owner, { fromRow: 0, mappingHash: j2.hash });
    expect([r2.status, r2.body.code]).toEqual([409, 'totals_mismatch']);
    expect(await written(L)).toEqual(mid);
    await cancel(owner, j2.id);
  });

  it('ONCE (2026-12-04): without the person\'s grant, the dry run with a stale PIN -> 401 pin_required, nothing written; a run with a fresh PIN stores the grant; then a stale PIN passes', async () => {
    const owner = tok(L, 'owner');
    const stale = tok(L, 'owner', false);
    const grants = async () => (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM public.pin_grants WHERE company_id = $1 AND user_id = $2', [L.co.companyId, L.co.userIds.owner])))[0]!.n;
    await t.asAdmin((q) => q('DELETE FROM public.pin_grants WHERE company_id = $1', [L.co.companyId]));
    const before = await written(L);
    const j = await prepare(owner, 'customer_open_items', csv(CUST_HEAD, [`QD-1;Client 1;;${today};;1`]), { cutoverDate: today, expectedTotalCentimes: 100 });
    const r = await post(`/v1/imports/${j.id}/check`, stale, { fromRow: 0 });
    expect([r.status, r.body.code]).toEqual([401, 'pin_required']);
    expect(await written(L)).toEqual(before);
    // the import run with a fresh PIN: the opening items are written and the person's ONCE grant is stored
    await checkAll(owner, j.id);
    const run = await post(`/v1/imports/${j.id}/run`, owner, { fromRow: 0, mappingHash: j.hash });
    expect(run.status).toBe(200);
    expect(await grants()).toBe(1);
    // within the 7 days, the same person's next opening import passes its dry run with a stale PIN
    const j2 = await prepare(owner, 'customer_open_items', csv(CUST_HEAD, [`QD-2;Client 1;;${today};;1`]), { cutoverDate: today, expectedTotalCentimes: 100 });
    expect((await post(`/v1/imports/${j2.id}/check`, stale, { fromRow: 0 })).status).toBe(200);
    await cancel(owner, j2.id);
  });
});

describe('templates', () => {
  it('each template downloads, parses back and every field maps by itself', async () => {
    for (const meta of [CUSTOMER_OPEN_ITEMS_IMPORT_META, SUPPLIER_OPEN_ITEMS_IMPORT_META]) {
      const res = await app.inject({ method: 'GET', url: `/v1/imports/templates/${meta.key}`, headers: bearer(tok(L, 'owner')) });
      expect(res.statusCode).toBe(200);
      const sheet = await parseUpload(res.rawPayload, { maxRows: meta.maxRows });
      const m = suggestMapping(meta, sheet.headers);
      expect(m.missing).toEqual([]);
      expect(Object.keys(m.suggested).sort()).toEqual(meta.fields.map((f) => f.key).sort());
      expect(sheet.rows.length).toBe(1);
    }
  });
});

describe('Wave 2 Odoo customer openings', () => {
  it('checks the eligible total, reports a mismatch on the summary, and posts only accepted invoices', async () => {
    const owner = tok(L, 'owner');
    const before = await openings(L);
    const file = csv('Numéro;Client;Date de facturation;Échéance;Montant dû', [
      'W2-INV-1;Client 1, Adresse de facturation;2025-02-02;;72524.03999999999',
      'W2-INV-2;Client 1;2025-02-02;2025-02-01;91,23',
      'W2-INV-3;Client 1;2025-02-02;;10,01',
      'W2-INV-3;Client 1;2025-02-02;;10,01',
    ]);
    const { id, upload } = await prepare(owner, 'customer_open_items', file, { cutoverDate: today, expectedTotalCentimes: 7_262_529 });
    expect(upload.missing).toEqual([]);
    const mismatch = await checkAll(owner, id);
    expect(await codes(owner, id)).toEqual([[2, 'ok', null], [3, 'error', 'due_before_invoice'], [4, 'ok', null], [5, 'error', 'duplicate_in_file']]);
    expect(mismatch.fileNotes).toContainEqual({ code: 'totals_mismatch', params: { fileTotal: '72 534,05', expected: '72 625,29' } });
    expect(await openings(L)).toBe(before);
    const { mappingHash } = await data<{ mappingHash: string }>('imports.set_mapping', owner, {
      jobId: id, mapping: upload.suggested, options: { cutoverDate: today, expectedTotalCentimes: 7_253_405 },
    });
    expect((await checkAll(owner, id)).fileNotes).toEqual([{ code: 'open_file_unchecked', params: null }]);
    expect((await post(`/v1/imports/${id}/run`, owner, { fromRow: 0, mappingHash })).body).toMatchObject({ done: true, counts: { created: 2, error: 2 } });
    expect(await openings(L)).toBe(before + 2);
  });
});

it('rounds high-precision amounts consistently at the half-centime and preserves ambiguous grouping', async () => {
  const owner = tok(B, 'owner');
  const { id } = await prepare(owner, 'customer_open_items', csv(CUST_HEAD, [
    `W2-T1;Client 1;;${today};;1.0050`,
    `W2-T2;Client 1;;${today};;1.1250`,
    `W2-T3;Client 1;;${today};;1,234`,
  ]), { cutoverDate: today, expectedTotalCentimes: 214 });
  expect(await checkAll(owner, id)).toMatchObject({ counts: { ok: 2, error: 1 }, fileNotes: [{ code: 'open_file_unchecked', params: null }] });
  await cancel(owner, id);
});

it('keeps a checked refusal when the customer is created between check and run', async () => {
  const owner = tok(B, 'owner');
  const { id, hash } = await prepare(owner, 'customer_open_items', csv(CUST_HEAD, [
    `W2-F1;Client 1;;${today};;5`,
    `W2-F2;W2-LATE-PARENT;;${today};;2`,
  ]), { cutoverDate: today, expectedTotalCentimes: 500 });
  expect(await checkAll(owner, id)).toMatchObject({ counts: { ok: 1, error: 1 }, fileNotes: [{ code: 'open_file_unchecked', params: null }] });
  expect((await op('customers.create', owner, { name: 'W2-LATE-PARENT', legal: {} })).status).toBe(200);
  expect((await post(`/v1/imports/${id}/run`, owner, { fromRow: 0, mappingHash: hash })).body).toMatchObject({ counts: { created: 1, error: 1 } });
  expect(await codes(owner, id)).toEqual([[2, 'created', null], [3, 'error', 'not_found_ref']]);
});

describe('#505: Odoo 18 amount_residual_signed without amount_residual', () => {
  it('imports a negative Odoo 18 supplier bill via amountSigned-only to the exact centime, and still rejects mappings with neither amount nor amountSigned', async () => {
    const owner = tok(B, 'owner');
    const before = await supOpenings(B);
    const file = csv('name;partner_id;invoice_date;invoice_date_due;amount_residual_signed;state;payment_state;currency_id;move_type', [
      `BILL/2026/0505;Fournisseur 1;${today};${today};-45678.90;posted;not_paid;MAD;in_invoice`,
    ]);
    const options = { cutoverDate: today, expectedTotalCentimes: 4_567_890 };
    const { id, hash, upload } = await prepare(owner, 'supplier_open_items', file, options);
    expect(upload.missing).toEqual([]);
    expect(upload.suggested.amount).toBeUndefined();
    expect(upload.suggested.amountSigned).toBe(4);
    expect((await checkAll(owner, id)).counts).toEqual({ ok: 1 });
    const run = await post(`/v1/imports/${id}/run`, owner, { fromRow: 0, mappingHash: hash });
    expect(run.status, JSON.stringify(run.body)).toBe(200);
    expect(run.body).toMatchObject({ done: true, counts: { created: 1 } });
    expect(await supOpenings(B)).toBe(before + 1);
    const stored = await t.asAdmin((q) =>
      q<{ opening_ref: string; total_centimes: string }>(
        `SELECT opening_ref, total_centimes::text FROM supplier_invoices WHERE company_id = $1 AND opening_ref = 'BILL/2026/0505'`,
        [B.co.companyId],
      ),
    );
    expect(stored).toEqual([{ opening_ref: 'BILL/2026/0505', total_centimes: '4567890' }]);

    // Mapping with neither amount nor amountSigned is still rejected with 400 invalid_input on /check
    const badId = randomUUID();
    const badRes = await app.inject({
      method: 'POST',
      url: `/v1/imports?id=${badId}&target=supplier_open_items&name=no-amount.csv`,
      headers: { ...bearer(owner), 'content-type': 'text/csv' },
      payload: csv('name;partner_id;invoice_date;move_type', [`BILL/2026/0506;Fournisseur 1;${today};in_invoice`]),
    });
    expect(badRes.statusCode).toBe(200);
    const badUpload = badRes.json() as ImportUploadAnswer;
    expect(badUpload.missing).toEqual(['amount']);
    await data('imports.set_mapping', owner, { jobId: badId, mapping: badUpload.suggested, options });
    const badCheck = await post(`/v1/imports/${badId}/check`, owner, { fromRow: 0 });
    expect([badCheck.status, badCheck.body.code]).toEqual([400, 'invalid_input']);
    await cancel(owner, badId);
  });
});
