import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let C: InvoicingCo;
let Z: InvoicingCo;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const asAuth = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return q<T>(sql, params);
  });
const fails = (p: Promise<unknown>, code: string) => expect(p).rejects.toThrow(new RegExp(`^${code}$`));

async function key(who: UserCtx): Promise<string> {
  return val<string>(who, `SELECT key_id::text AS v FROM app.inbox_upload_key(gen_random_uuid(), $1)`, [`k1:${'A'.repeat(80)}`]);
}
/** One inbox page registered by `who` (POST /v1/files?kind=inbox does the same calls). */
async function page(who: UserCtx, content = randomUUID(), mime = 'image/jpeg'): Promise<string> {
  const id = randomUUID();
  await val(who, `SELECT app.register_inbox_file($1, $2, 1234, $3, $4::uuid)::text AS v`, [id, mime, sha(content), await key(who)]);
  return id;
}
const upload = (who: UserCtx, files: string[], note: string | null = null, event = randomUUID()) =>
  val<string>(who, `SELECT app.inbox_upload_once($1, $2::uuid[], $3)::text AS v`, [event, files, note]);
const item = (id: string) => admin<Record<string, unknown>>(`SELECT * FROM inbox_items WHERE id = $1`, [id]).then((r) => r[0]!);
const get = (who: UserCtx, id: string) => val<Record<string, unknown>>(who, `SELECT app.inbox_get($1) AS v`, [id]);

/** Claims every due item (as the worker) and applies `payload` to `id`. */
async function read(id: string, payload: object): Promise<string> {
  // 1222 (W5-5b): intake.next_jobs only claims items cleared by the RH gatekeeper.
  await asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'clear', 'test')`, [id]);
  const due = await asAuth<{ item_id: string }>(`SELECT item_id::text AS item_id FROM intake.next_jobs(50)`);
  expect(due.map((d) => d.item_id)).toContain(id);
  const pages = await asAuth<{ file_id: string }>(`SELECT file_id::text AS file_id FROM intake.job_pages($1)`, [id]);
  expect(pages.length).toBeGreaterThan(0);
  const r = await asAuth<{ s: string }>(`SELECT intake.apply_reading($1, $2::jsonb, 'fake-reader', 10, 5, 0) AS s`, [id, JSON.stringify(payload)]);
  // Leave nothing else claimed for the next test.
  for (const d of due) if (d.item_id !== id) await asAuth(`SELECT intake.job_failed($1, 'test')`, [d.item_id]);
  return r[0]!.s;
}
const invoice = (fields: object = {}, extra: object = {}) => ({
  class: 'supplier_invoice',
  fields: { partnerName: 'Fournisseur 1 SARL', partnerIce: '000000000000003', reference: `F-${randomUUID().slice(0, 6)}`, documentDate: '2026-11-01', totalCentimes: 1_240_000, vatCentimes: 206_667, ...fields },
  confidence: { reference: 0.97, documentDate: 0.95, totalCentimes: 0.99 },
  lines: [{ description: 'Ciment CPJ 45', qty: 40, totalCentimes: 1_240_000 }],
  ...extra,
});

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Inbox Co');
  Z = await seedInvoicing(t, 'Inbox Z');
  // New-company template codes for the existing roles of the fixture (0012 rule: owners only on upgrade).
  await admin(
    `INSERT INTO role_permissions (company_id, role_id, permission_code)
     SELECT r.company_id, r.id, tp.permission_code FROM company_roles r
       JOIN template_role_permissions tp ON tp.template_key = r.template_key AND tp.permission_code LIKE 'inbox.%'
      WHERE r.company_id IN ($1, $2) ON CONFLICT DO NOTHING`,
    [C.co.companyId, Z.co.companyId],
  );
});

afterAll(async () => {
  await t.db.close();
});

async function fixture() {
  const rep = C.as('rep');
  const fileId = await page(rep);
  const id = await upload(rep, [fileId]);
  expect(await read(id, invoice())).toBe('needs_check');
  const { fields, partnerName } = await get(C.as('owner'), id);
  const supplier = await val<string>(C.as('owner'), "SELECT coalesce(nullif(legal_name, ''), name) AS v FROM suppliers WHERE id=$1", [C.p.supplier]);
  expect(partnerName).toBeTruthy();
  const expected = { fields, supplier, fileId };
  const event = randomUUID();
  const run = (patch: object = {}, key = event, who = C.as('owner')) =>
    val<string>(who, 'SELECT app.inbox_create_bill_draft_once($1,$2,$3,$4::jsonb) AS v',
      [id, C.p.supplier, key, JSON.stringify({ ...expected, ...patch })]);
  return { id, event, run, fields };
}

it('links one proposed bill, replays its event and refuses competing approvals', async () => {
  const { id, run } = await fixture();
  const bill = await run();
  await t.db.exec(readFileSync(new URL('../migrations/1551_agent_inbox_bill_draft_once.sql', import.meta.url), 'utf8'));
  expect(await run()).toBe(bill);
  expect(await item(id)).toMatchObject({ linked_type: 'supplier_invoice', linked_id: bill, status: 'drafted' });
  await fails(run({}, randomUUID()), 'value_changed');
  await expect(run({ supplier: 'Other' })).rejects.toThrow();
  expect(await admin('SELECT number, supplier_id, total_centimes::text AS total FROM supplier_invoices WHERE id=$1', [bill]))
    .toEqual([{ number: null, supplier_id: C.p.supplier, total: '1240000' }]);
});

it('refuses stale values, changed files, cross-company access and unprivileged calls', async () => {
  const { id, run, fields, event } = await fixture();
  await fails(run({ fields: { ...(fields as object), totalCentimes: 999 } }), 'value_changed');
  await fails(run({ fileId: randomUUID() }), 'value_changed');
  await fails(run({ supplier: 'Different' }), 'value_changed');
  await fails(run({}, event, Z.as('owner')), 'not_found');
  await fails(run({}, event, C.as('rep')), 'forbidden_role');
  expect((await item(id)).linked_id).toBeNull();
});

it('preserves the manual workflow but cannot adopt its draft', async () => {
  const { id, run } = await fixture();
  const legacy = () => val(C.as('owner'), 'SELECT app.inbox_create_bill_draft_once($1,NULL,NULL,NULL) AS v', [id]);
  const bill = await legacy();
  expect(await legacy()).toBe(bill);
  await fails(run(), 'value_changed');
});

it('returns only current numeric evidence and rechecks it under the draft lock', async () => {
  const migration = readFileSync(new URL('../migrations/1567_inbox_bill_arithmetic.sql', import.meta.url), 'utf8');
  await t.db.exec(migration);
  await t.db.exec(migration);
  const fileId = await page(C.as('rep'));
  const id = await upload(C.as('rep'), [fileId]);
  const payload = invoice({ htCentimes: 10000, vatCentimes: 2000, totalCentimes: 12000 }, {
    lines: [{ description: 'SECRET OCR', qty: 1, htCentimes: 10000, unitHtCentimes: 10000, vatRateBp: 2000, totalCentimes: 12000 }],
  });
  expect(await read(id, payload)).toBe('needs_check');
  const evidence = (who: UserCtx) => val(who, 'SELECT app.inbox_bill_arithmetic($1) AS v', [id]);
  const arithmetic = await evidence(C.as('achats'));
  expect(arithmetic).toEqual({ revision: expect.any(Number), ht: 10000, vat: 2000, lines: [{ ht: 10000, unit: 10000, rate: 2000 }] });
  const missing = await t.asUser(C.as('finance'), q => q("SELECT p FROM unnest(ARRAY['inbox.process','purchases.view','purchases.draft','partners.view']) p WHERE NOT app.has_permission(p)"));
  expect(missing).toEqual([{ p: 'purchases.draft' }]);
  await fails(evidence(C.as('finance')), 'forbidden_role');
  await admin("INSERT INTO role_permissions(company_id,role_id,permission_code) SELECT company_id,id,'purchases.draft' FROM company_roles WHERE company_id=$1 AND template_key='finance' ON CONFLICT DO NOTHING", [C.co.companyId]);
  expect(await evidence(C.as('finance'))).toEqual(arithmetic);
  await fails(evidence(C.as('worker')), 'forbidden_role');
  expect(await evidence(Z.as('owner'))).toBeNull();
  const { fields } = await get(C.as('achats'), id);
  const supplier = await val<string>(C.as('owner'), "SELECT coalesce(nullif(legal_name, ''), name) AS v FROM suppliers WHERE id=$1", [C.p.supplier]);
  const expected = { fields, supplier, fileId, arithmetic };
  const commit = () => val(C.as('achats'), 'SELECT app.inbox_verified_bill_once($1,$2,$3,$4::jsonb) AS v',
    [id, C.p.supplier, randomUUID(), JSON.stringify(expected)]);
  await admin("UPDATE inbox_items SET hr_gate='pending' WHERE id=$1", [id]);
  expect(await evidence(C.as('achats'))).toBeNull();
  await admin("UPDATE inbox_items SET hr_gate='clear' WHERE id=$1", [id]);
  const proposal = (await item(id)).ai_proposal_id;
  await admin("UPDATE ai_proposals SET source_ref='inbox:wrong' WHERE id=$1", [proposal]);
  expect(await evidence(C.as('achats'))).toBeNull();
  await fails(commit(), 'value_changed');
  await admin("UPDATE ai_proposals SET source_ref=$2, payload=jsonb_set(payload,'{lines,0,htCentimes}',to_jsonb('SECRET OCR'::text)) WHERE id=$1", [proposal, 'inbox:' + id]);
  expect(await evidence(C.as('achats'))).toBeNull();
  await admin('UPDATE ai_proposals SET payload=$2::jsonb WHERE id=$1', [proposal, JSON.stringify(payload)]);
  expect(await evidence(C.as('achats'))).toEqual(arithmetic);
  const [replacement] = await admin(`INSERT INTO ai_proposals(company_id,kind,source_ref,model,input_tokens,output_tokens,cost_micro_usd,payload,created_by,created_at)
    SELECT company_id,kind,source_ref,model,0,0,0,payload,created_by,created_at+interval '1 second' FROM ai_proposals WHERE id=$1 RETURNING id`, [proposal]);
  expect(await evidence(C.as('achats'))).toBeNull();
  await admin('UPDATE inbox_items SET ai_proposal_id=$2 WHERE id=$1', [id, replacement!.id]);
  await fails(commit(), 'value_changed');
  expect((await item(id)).linked_id).toBeNull();

  const current = await evidence(C.as('achats')) as { revision: number; vat: number };
  const event = randomUUID();
  const retry = (patch: object = {}) => val<string>(C.as('achats'),
    'SELECT app.inbox_verified_bill_once($1,$2,$3,$4::jsonb) AS v',
    [id, C.p.supplier, event, JSON.stringify({ ...expected, arithmetic: { ...current, ...patch } })]);
  await fails(retry({ revision: current.revision + 1 }), 'value_changed');
  const bill = await retry();
  expect(await retry()).toBe(bill);
  await fails(retry({ vat: current.vat + 1 }), 'invalid_event');
  await fails(retry({ ht: 10001 }), 'invalid_event');
  await fails(retry({ revision: current.revision + 1 }), 'invalid_event');
  expect(await retry()).toBe(bill);
});
