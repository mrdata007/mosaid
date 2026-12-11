import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openPg } from '../src/db.js';
import { SEED_DISPLAY_NAMES, seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
let a: SeededCompany;
let b: SeededCompany;
beforeAll(async () => {
  t = await createTestDb();
  a = await seedCompany(t, 'Atelier L2');
  b = await seedCompany(t, 'Autre atelier L2');
});
afterAll(async () => { await t?.db.close(); });

const user = (c: SeededCompany, role: Role) => ({ companyId: c.companyId, userId: c.userIds[role], deviceId: c.deviceId });
async function card(type = 'customer', role: Role = 'office', company = a, snapshot = {}) {
  const [row] = await t.asAdmin(q => q<{ id: string }>(
    `INSERT INTO text_checks (company_id, subject_type, subject_id, subject_rev, snapshot, requested_by)
     VALUES ($1,$2,gen_random_uuid(),1,$3,$4) RETURNING id`, [company.companyId, type, JSON.stringify(snapshot), company.userIds[role]]));
  return { checkId: row!.id, expectedRev: 1 };
}
interface Item { checkId: string; expectedRev: number }
interface Result {
  batchId: string;
  results: { checkId: string; outcome: string }[];
  counts: { approved: number; rejected: number; skipped: number };
}
const sql = 'SELECT app.decide_text_checks_once($1,$2,$3,$4::jsonb) AS result';
const decide = async (items: object[], event = randomUUID(), approve = true, note: string | null = null, role: Role = 'owner') =>
  (await t.asUser(user(a, role), q => q<{ result: Result }>(sql, [event, approve, note, JSON.stringify(items)])))[0]!.result;

const args = ['waiting', null, null, null, null, null, null, null, null, 'asc'];
interface Page {
  total: number;
  rows: { id: string; subjectType: string; requestedByName: string; decidedByName: string | null; partnerName: string | null; note: string | null; batchSize: number | null }[];
  facets: { types: { type: string; count: number }[]; requesters: { id: string; name: string; count: number }[] };
}
const page = async (filters: unknown[] = args, offset = 0, limit = 50, c = a) =>
  (await t.asUser(user(c, 'owner'), q => q<{ p: Page }>('SELECT app.text_checks_page($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS p', [...filters, offset, limit])))[0]!.p;
const ids = (filters: unknown[] = args, c = a) => t.asUser(user(c, 'owner'), q => q<{ id: string; subject_rev: number }>(
  'SELECT * FROM app.text_checks_bulk_ids($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', filters));
const count = async (c: SeededCompany) => (await t.asUser(user(c, 'owner'), q => q<{ n: number }>('SELECT app.text_checks_count() AS n')))[0]!.n;

it('records 100 approvals, replays their original result and rejects a different payload under the same event', async () => {
  const items: Item[] = [];
  for (let i = 0; i < 100; i++) items.push(await card());
  const event = randomUUID();
  const r = await decide(items, event);
  expect(r.counts).toEqual({ approved: 100, rejected: 0, skipped: 0 });
  expect(r.results).toHaveLength(100);
  expect(await decide(items, event)).toEqual(r);
  await expect(decide(items, event, false, 'Correction')).rejects.toThrow('invalid_event');
  const rows = await t.asAdmin(q => q<{ n: number }>('SELECT count(*)::int AS n FROM text_checks WHERE batch_id=$1 AND status=\'approved\'', [r.batchId]));
  expect(rows[0]!.n).toBe(100);
  expect(await t.asAdmin(q => q('SELECT id FROM text_check_batches WHERE client_event_id=$1', [event]))).toHaveLength(1);
});

it('records mixed refusals, keeps skipped checks intact and attributes the decision to its batch', async () => {
  const good = await card('supplier');
  const old = await card();
  const done = await card();
  const own = await card('customer', 'checker');
  const bill = await card('supplier_invoice');
  const foreign = await card('supplier', 'office', b);
  await t.asUser(user(a, 'owner'), q => q('SELECT app.decide_text_check_at($1,true,NULL,1)', [done.checkId]));
  const r = await decide([good, { ...old, expectedRev: 7 }, done, own, bill, foreign], randomUUID(), false, 'Pièce manquante', 'checker');
  expect(r.counts).toEqual({ approved: 0, rejected: 1, skipped: 5 });
  expect(Object.fromEntries(r.results.map(x => [x.checkId, x.outcome]))).toEqual({
    [good.checkId]: 'rejected', [old.checkId]: 'stale', [done.checkId]: 'already_decided',
    [own.checkId]: 'forbidden_role', [bill.checkId]: 'not_bulk', [foreign.checkId]: 'not_found',
  });
  const history = await page(['decided', ['supplier'], null, null, 'rejected', a.userIds.checker, null, null, null, 'desc']);
  expect(history.rows).toEqual([expect.objectContaining({ id: good.checkId, requestedByName: SEED_DISPLAY_NAMES.office, decidedByName: SEED_DISPLAY_NAMES.checker, note: 'Pièce manquante', batchSize: 6 })]);
  expect(await t.asAdmin(q => q("SELECT id FROM text_checks WHERE id=ANY($1) AND batch_id IS NULL AND status='waiting'", [[old.checkId, own.checkId, bill.checkId, foreign.checkId]]))).toHaveLength(4);
});

it('validates the full chunk and the reason before deciding a card', async () => {
  const x = await card();
  for (const items of [[], [x, x], [{ checkId: x.checkId }], [x, { checkId: randomUUID(), expectedRev: null }], Array.from({ length: 101 }, () => ({ checkId: randomUUID(), expectedRev: 1 }))]) {
    await expect(decide(items)).rejects.toThrow('invalid_event');
  }
  await expect(decide([x], randomUUID(), false, ' ')).rejects.toThrow('invalid_event');
  expect((await t.asAdmin(q => q<{ status: string }>('SELECT status FROM text_checks WHERE id=$1', [x.checkId])))[0]!.status).toBe('waiting');
});

it('requires text.check for each function and exposes only the caller’s company batches for SELECT', async () => {
  const x = await card();
  const r = await decide([x]);
  await expect(decide([x], randomUUID(), true, null, 'worker')).rejects.toThrow('forbidden_role');
  for (const [query, params] of [
    ['SELECT app.text_checks_count()', []],
    ['SELECT app.text_checks_page($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,0,50)', args],
    ['SELECT * FROM app.text_checks_bulk_ids($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', args],
  ] as const) await expect(t.asUser(user(a, 'worker'), q => q(query, [...params]))).rejects.toThrow('forbidden_role');
  for (const ctx of [user(a, 'worker'), user(b, 'owner')]) {
    expect(await t.asUser(ctx, q => q('SELECT id FROM text_check_batches WHERE id=$1', [r.batchId]))).toEqual([]);
  }
  expect(await t.asUser(user(a, 'checker'), q => q('SELECT id FROM text_check_batches WHERE id=$1', [r.batchId]))).toHaveLength(1);
  await expect(t.asUser(user(a, 'owner'), q => q('UPDATE text_check_batches SET note=NULL WHERE id=$1', [r.batchId]))).rejects.toThrow(/permission denied/);
});

it('pages 600 contacts oldest first with stable ids, total and named facets; searches names and supplier references', async () => {
  const c = await seedCompany(t, 'Société pagination');
  await t.asUser(user(c, 'office'), q => q("SELECT app.create_customer('Client démo ' || n,'test/photo','{}') FROM generate_series(1,600) n"));
  const baseline = await count(c);
  expect(baseline).toBeGreaterThanOrEqual(600);
  const filters = ['waiting', ['customer'], c.userIds.office, 'today', null, null, null, null, 'Client démo', 'asc'];
  const first = await page(filters, 0, 50, c);
  const second = await page(filters, 50, 50, c);
  expect(first.total).toBe(600);
  expect(first.rows).toHaveLength(50);
  expect(new Set([...first.rows, ...second.rows].map(r => r.id)).size).toBe(100);
  expect(first.facets.types).toEqual([{ type: 'customer', count: 600 }]);
  expect(first.facets.requesters).toEqual([{ id: c.userIds.office, name: SEED_DISPLAY_NAMES.office, count: 600 }]);
  const limited = [...filters]; limited[8] = 'DÉMO 600';
  expect((await page(limited, 0, 50, c)).rows[0]?.partnerName).toBe('Client démo 600');
  expect(await ids(limited, c)).toEqual([{ id: (await page(limited, 0, 50, c)).rows[0]!.id, subject_rev: 1 }]);
  const ref = await card('supplier_invoice', 'office', c, { supplier_ref: 'FAC-L2-900' });
  expect((await page(['waiting', null, null, null, null, null, null, null, 'fac-l2-900', 'asc'], 0, 50, c)).rows[0]?.id).toBe(ref.checkId);
  expect(await ids(['waiting', null, null, null, null, null, null, null, 'fac-l2-900', 'asc'], c)).toEqual([]);
  await t.asAdmin(q => q(`INSERT INTO text_checks(company_id,subject_type,subject_id,subject_rev,snapshot,requested_by)
    SELECT $1,'supplier',gen_random_uuid(),1,'{}',$2 FROM generate_series(1,1500)`, [c.companyId, c.userIds.office]));
  expect(await ids(args, c)).toHaveLength(2000);
});

it('omits Marchés subjects with pack off or a lower plan, including counts and history; never decides them in bulk', async () => {
  const c = await seedCompany(t, 'Atelier sans pack');
  const before = await count(c);
  const tender = await card('tender_bid', 'office', c);
  for (const [pack, tier] of [[false, 'marches'], [true, 'pro']]) {
    await t.asAdmin(q => q('UPDATE companies SET construction_pack=$2, plan_tier=$3 WHERE id=$1', [c.companyId, pack, tier]));
    expect(await count(c)).toBe(before);
    expect((await page(args, 0, 50, c)).rows.map(row => row.id)).not.toContain(tender.checkId);
    expect((await ids(args, c)).map(row => row.id)).not.toContain(tender.checkId);
  }
  const [r] = await t.asUser(user(c, 'owner'), q => q<{ result: Result }>(sql, [randomUUID(), true, null, JSON.stringify([tender])]));
  expect(r!.result.results[0]?.outcome).toBe('not_bulk');
});

it.runIf(process.env.TEST_DATABASE_URL)('overlapping transactions decide every card exactly once on PG16', async () => {
  const shared = [await card(), await card(), await card()];
  const concurrent = async (items: Item[]) => {
    const db = await openPg(t.url!);
    try {
      await db.exec('BEGIN');
      await db.exec("SET LOCAL statement_timeout = '8s'; SET LOCAL ROLE app_user");
      await db.query("SELECT set_config('app.company_id',$1,true),set_config('app.user_id',$2,true)", [a.companyId, a.userIds.owner]);
      const [row] = await db.query<{ result: Result }>(sql, [randomUUID(), true, null, JSON.stringify(items)]);
      await db.exec('COMMIT');
      return row!.result.counts;
    } finally { await db.close(); }
  };
  const [left, right] = await Promise.all([concurrent(shared), concurrent([...shared].reverse())]);
  expect(left.approved + right.approved).toBe(3);
  expect(left.skipped + right.skipped).toBe(3);
});

it('approves new contacts from the owner’s Odoo import and leaves a linked existing contact waiting', async () => {
  const owner = user(a, 'owner');
  const [existing] = await t.asUser(owner, q => q<{ id: string }>("SELECT app.create_customer('Client existant','test/photo','{}') AS id"));
  const rows = await t.asUser(owner, async q => {
    const [contact] = await q<{ id: string }>("SELECT app.create_supplier('Import test','placeholder:odoo-import','{}') AS id");
    await q("SELECT app.record_import_ref('supplier','odoo:l2-new',$1,$2)", [contact!.id, JSON.stringify({ odoo_ref: 'odoo:l2-new' })]);
    await q("SELECT app.record_import_ref('customer','odoo:l2-linked',$1,$2)", [existing!.id, JSON.stringify({ linked_existing: true })]);
    return q<{ status: string }>("SELECT status FROM text_checks WHERE subject_id=ANY($1) ORDER BY subject_type", [[existing!.id, contact!.id]]);
  });
  expect(rows.map(r => r.status)).toEqual(['waiting','approved']);
});
