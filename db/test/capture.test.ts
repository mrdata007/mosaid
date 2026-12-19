// 1579 Capture (REVIEW STOP: AI path, money, stock). A person sends a photo / PDF in one of four modes; Mosaid IA reads
// it; nothing is booked until a person approves:
//   - switch off by default, owner only; upload refused while off; rate limit; mode set once;
//   - worker side: intake.apply_capture (app_auth only) writes the result, the item waits for a person;
//   - who sees the reading: inbox access + the mode's right (receipt: expenses; stock photo: stock); the sender
//     without the right sees the status only; another company sees nothing;
//   - approve: receipt -> an expense PROPOSAL (not confirmed, no cash); stock photo / handwritten -> a suggestion
//     only (no stock movement); replay-safe; frozen after; reject.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

async function page(who: UserCtx): Promise<string> {
  const k = await val<string>(who, `SELECT key_id::text AS v FROM app.inbox_upload_key(gen_random_uuid(), $1)`, [`k1:${'A'.repeat(80)}`]);
  const id = randomUUID();
  await val(who, `SELECT app.register_inbox_file($1, 'image/jpeg', 1234, $2, $3::uuid)::text AS v`, [id, sha(randomUUID()), k]);
  return id;
}
const capture = async (who: UserCtx, mode: string, event = randomUUID(), files?: string[]) =>
  val<string>(who, `SELECT app.capture_upload_once($1, $2::uuid[], NULL, $3)::text AS v`, [event, files ?? [await page(who)], mode]);
const item = (id: string) => admin<Record<string, unknown>>(`SELECT * FROM inbox_items WHERE id = $1`, [id]).then((r) => r[0]!);
const result = (id: string) => admin<Record<string, unknown>>(`SELECT * FROM capture_results WHERE item_id = $1`, [id]).then((r) => r[0]);
const get = (who: UserCtx, id: string) => val<Record<string, unknown>>(who, `SELECT app.capture_get($1) AS v`, [id]);
const list = (who: UserCtx, filter = 'all') =>
  t.asUser(who, (q) => q<{ v: Record<string, unknown> }>(`SELECT app.capture_list($1, 100, 0) AS v`, [filter])).then((r) => r.map((x) => x.v));
const approve = (who: UserCtx, id: string, target: string, fields: object, event = randomUUID()) =>
  val<string>(who, `SELECT app.capture_approve_once($1, $2, $3, $4::jsonb)::text AS v`, [event, id, target, JSON.stringify(fields)]);

/** Clears the RH gate, claims every due item as the worker, applies `payload` to `id` as a capture. */
async function read(id: string, payload: Record<string, unknown>): Promise<string> {
  await asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'clear', 'test')`, [id]);
  const due = await asAuth<{ item_id: string }>(`SELECT item_id::text AS item_id FROM intake.next_jobs(50)`);
  expect(due.map((d) => d.item_id)).toContain(id);
  const mode = (await asAuth<{ m: string | null }>(`SELECT intake.capture_mode($1) AS m`, [id]))[0]!.m;
  const r = await asAuth<{ s: string }>(`SELECT intake.apply_capture($1, $2, $3::jsonb, 'fake-reader', 10, 5, 0) AS s`, [id, mode, JSON.stringify(payload)]);
  for (const d of due) if (d.item_id !== id) await asAuth(`SELECT intake.job_failed($1, 'test')`, [d.item_id]);
  return r[0]!.s;
}
const RECEIPT = {
  mode: 'receipt',
  fields: { merchantName: 'Station Afriquia Ain Sebaa', merchantIce: '001234567000089', documentDate: '2026-12-10', totalCentimes: 50_000, vatCentimes: 8_333, category: 'fuel' },
  confidence: { merchantName: 0.95, documentDate: 0.9, totalCentimes: 0.97, vatCentimes: 0.6 },
};
const STOCK = { mode: 'stock_photo', estimate: { itemLabel: 'Sacs de ciment 50 kg', unit: 'sac', qty: 120, qtyLow: 100, qtyHigh: 140, countable: true }, confidence: { qty: 0.55 } };
const HAND = {
  mode: 'handwritten',
  kind: 'stock_count',
  language: 'mixed',
  header: { date: '2026-12-15', name: 'Youssef' },
  confidence: { date: 0.9, name: 0.7 },
  lines: [
    { item: 'Ciment', qty: 40, unit: 'sac', confidence: { item: 0.9, qty: 0.85, unit: 0.9 } },
    { item: 'رمل', qty: 3, unit: 'm3', confidence: { item: 0.6, qty: 0.5, unit: 0.8 } },
  ],
};

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Capture Co');
  Z = await seedInvoicing(t, 'Capture Z');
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

describe('switch', () => {
  it('is off by default; upload refused while off; only the owner turns it on', async () => {
    const s = (await t.asUser(C.as('achats'), (q) => q<Record<string, unknown>>(`SELECT * FROM app.capture_status()`)))[0]!;
    expect(s).toMatchObject({ on: false, is_owner: false, can_submit: true, can_process: true });
    await fails(capture(C.as('driver'), 'receipt'), 'capture_off');
    await fails(val(C.as('admin'), `SELECT app.set_company_capture(true) AS v`), 'forbidden_role');
    expect(await val(C.as('owner'), `SELECT app.set_company_capture(true) AS v`)).toBe(true);
    await val(Z.as('owner'), `SELECT app.set_company_capture(true) AS v`);
  });

  it('needs inbox.submit and a known mode; the mode is set once, a replay with another mode is refused', async () => {
    await fails(capture(C.as('magasin'), 'stock_photo'), 'forbidden_role');
    await fails(capture(C.as('driver'), 'selfie'), 'invalid_event');
    const ev = randomUUID();
    const f = [await page(C.as('driver'))];
    const id = await capture(C.as('driver'), 'receipt', ev, f);
    expect(await capture(C.as('driver'), 'receipt', ev, f)).toBe(id);
    await fails(capture(C.as('driver'), 'stock_photo', ev, f), 'invalid_event');
    expect((await item(id)).capture_mode).toBe('receipt');
    await fails(admin(`UPDATE inbox_items SET capture_mode = 'stock_photo' WHERE id = $1`, [id]), 'immutable_row');
  });

  it('rate limit: 30 captures an hour a person', async () => {
    const who = C.as('rep');
    await admin(
      `INSERT INTO inbox_items (company_id, sender_user_id, client_event_id, next_attempt_at, capture_mode, status, check_reason)
       SELECT $1, $2, gen_random_uuid(), now(), 'stock_photo', 'needs_check', 'test' FROM generate_series(1, 30)`,
      [C.co.companyId, C.co.userIds.rep],
    );
    await fails(capture(who, 'stock_photo'), 'quota_exceeded');
  });
});

describe('reading, visibility, approve', () => {
  it('receipt: the worker stores the reading; finance sees it, achats and another company do not; the driver sees the status only', async () => {
    const id = await capture(C.as('driver'), 'receipt');
    expect(await read(id, RECEIPT)).toBe('needs_check');
    expect(await item(id)).toMatchObject({ status: 'needs_check', check_reason: 'capture_review', class: 'other' });
    expect(await result(id)).toMatchObject({ status: 'pending', low_count: 1, mode: 'receipt' });
    const fin = await get(C.as('finance'), id);
    expect(fin).toMatchObject({ mode: 'receipt', review: 'waiting', full: true, lowCount: 1 });
    expect((fin.reading as { fields: { totalCentimes: number } }).fields.totalCentimes).toBe(50_000);
    expect((fin.files as unknown[]).length).toBe(1);
    const mine = await get(C.as('driver'), id);
    expect(mine).toMatchObject({ full: false, reading: null, review: 'waiting', mine: true });
    await expect(get(C.as('achats'), id)).resolves.toMatchObject({ full: false, reading: null });
    await fails(get(Z.as('owner'), id), 'not_found');
    expect((await list(Z.as('owner'))).map((r) => r.id)).not.toContain(id);
    expect((await list(C.as('finance'), 'open')).map((r) => r.id)).toContain(id);
    // capture_results is never read directly by app_user.
    await expect(t.asUser(C.as('owner'), (q) => q(`SELECT * FROM capture_results`))).rejects.toThrow(/permission denied/);
  });

  it('receipt approve -> an expense PROPOSAL with the edited amount (no cash, not confirmed); replay-safe; frozen after', async () => {
    const id = await capture(C.as('driver'), 'receipt');
    await read(id, RECEIPT);
    await fails(approve(C.as('achats'), id, 'expense', { total_centimes: 50_000 }), 'not_found');
    await fails(approve(C.as('finance'), id, 'stock_suggestion', { qty: 1 }), 'invalid_input');
    await fails(approve(C.as('finance'), id, 'expense', { total_centimes: 0 }), 'invalid_amount');
    const ev = randomUUID();
    const fields = { total_centimes: 52_000, vat_centimes: 8_667, expense_date: '2026-12-10', paid_from: 'cash' };
    const exp = await approve(C.as('finance'), id, 'expense', fields, ev);
    expect(await approve(C.as('finance'), id, 'expense', fields, ev)).toBe(exp);
    const e = (await admin(`SELECT status::text AS status, total_centimes, number, photo_path FROM expenses WHERE id = $1`, [exp]))[0]!;
    expect(e).toMatchObject({ status: 'proposed', number: null });
    expect(Number(e.total_centimes)).toBe(52_000);
    expect(String(e.photo_path)).toMatch(/^file:/);
    expect(await result(id)).toMatchObject({ status: 'approved', target: 'expense', linked_expense_id: exp });
    expect(await item(id)).toMatchObject({ status: 'done' });
    expect((await get(C.as('finance'), id)).review).toBe('approved');
    await fails(approve(C.as('finance'), id, 'expense', fields), 'already_decided');
    await fails(val(C.as('finance'), `SELECT app.capture_reject($1)::text AS v`, [id]), 'already_decided');
    await fails(admin(`UPDATE capture_results SET low_count = 0 WHERE item_id = $1`, [id]), 'immutable_row');
  });

  it('stock photo approve -> a suggestion only: no stock movement, no count; finance cannot see it', async () => {
    const id = await capture(C.as('production'), 'stock_photo');
    await read(id, STOCK);
    await expect(get(C.as('finance'), id)).resolves.toMatchObject({ full: false, reading: null });
    const moves = async () => Number((await admin<{ n: string }>(`SELECT count(*)::text AS n FROM stock_movements WHERE company_id = $1`, [C.co.companyId]))[0]!.n);
    const counts = async () => Number((await admin<{ n: string }>(`SELECT count(*)::text AS n FROM stock_counts WHERE company_id = $1`, [C.co.companyId]))[0]!.n);
    const [m0, c0] = [await moves(), await counts()];
    await fails(approve(C.as('achats'), id, 'stock_suggestion', { qty: -1 }), 'invalid_input');
    await fails(approve(C.as('achats'), id, 'stock_suggestion', { qty: 10, item_id: randomUUID() }), 'not_found');
    await fails(approve(C.as('achats'), id, 'stock_suggestion', { qty: 10, price: 3 }), 'invalid_event');
    const out = await approve(C.as('achats'), id, 'stock_suggestion', { qty: 115, label: 'Sacs de ciment 50 kg', unit: 'sac' });
    expect(out).toBe(id);
    expect(await result(id)).toMatchObject({ status: 'approved', target: 'stock_suggestion', approved: { qty: 115, label: 'Sacs de ciment 50 kg', unit: 'sac' } });
    expect([await moves(), await counts()]).toEqual([m0, c0]);
  });

  it('handwritten: Arabic / French lines kept; approve as a note or a stock suggestion; reject', async () => {
    const id = await capture(C.as('production'), 'handwritten');
    await read(id, HAND);
    expect((await result(id))!.low_count).toBe(3);
    const r = await get(C.as('achats'), id);
    expect((r.reading as typeof HAND).lines[1]!.item).toBe('رمل');
    await fails(approve(C.as('achats'), id, 'note', { lines: [] }), 'invalid_input');
    await approve(C.as('achats'), id, 'note', { date: '2026-12-15', lines: [{ item: 'Ciment', qty: 40, unit: 'sac' }, { item: 'رمل', qty: 3.5, unit: 'm3' }] });
    expect(await result(id)).toMatchObject({ status: 'approved', target: 'note' });

    const id2 = await capture(C.as('production'), 'handwritten');
    await read(id2, HAND);
    await fails(val(C.as('production'), `SELECT app.capture_reject($1)::text AS v`, [id2]), 'forbidden_role');
    await val(C.as('achats'), `SELECT app.capture_reject($1)::text AS v`, [id2]);
    expect(await result(id2)).toMatchObject({ status: 'rejected' });
    expect(await item(id2)).toMatchObject({ status: 'rejected' });
    expect((await list(C.as('achats'), 'done')).map((x) => x.id)).toEqual(expect.arrayContaining([id, id2]));
  });

  it('not before the reading; the worker refuses a payload of another mode; app_user cannot call the worker functions', async () => {
    const id = await capture(C.as('production'), 'stock_photo');
    await fails(approve(C.as('achats'), id, 'stock_suggestion', { qty: 1 }), 'not_ready');
    expect((await get(C.as('achats'), id)).review).toBe('hr_check');
    await expect(read(id, { ...HAND })).rejects.toThrow(/invalid_event/);
    await expect(t.asUser(C.as('owner'), (q) => q(`SELECT intake.apply_capture($1, 'stock_photo', '{}'::jsonb, 'x', 1, 1, 0)`, [id]))).rejects.toThrow(/permission denied/);
  });

  it('invoice mode keeps the existing reader path (apply_reading, draft bill), no capture result', async () => {
    const id = await capture(C.as('achats'), 'invoice');
    await asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'clear', 'test')`, [id]);
    const due = await asAuth<{ item_id: string }>(`SELECT item_id::text AS item_id FROM intake.next_jobs(50)`);
    expect(due.map((d) => d.item_id)).toContain(id);
    expect((await asAuth<{ m: string }>(`SELECT intake.capture_mode($1) AS m`, [id]))[0]!.m).toBe('invoice');
    const s = await asAuth<{ s: string }>(`SELECT intake.apply_reading($1, $2::jsonb, 'fake-reader', 10, 5, 0) AS s`, [
      id,
      JSON.stringify({ class: 'other', fields: {}, confidence: {}, lines: [] }),
    ]);
    for (const d of due) if (d.item_id !== id) await asAuth(`SELECT intake.job_failed($1, 'test')`, [d.item_id]);
    expect(s[0]!.s).toBe('proposed');
    expect(await result(id)).toBeUndefined();
    await fails(approve(C.as('achats'), id, 'note', { lines: [{ item: 'x' }] }), 'invalid_transition');
  });
});
