// 1579 (REVIEW STOP: AI path, company data, money, stock): Mosaid Capture Slice 1A DB tests.
// Covers:
//   - companies.capture_on default false; owner-only app.set_company_capture; capture_status;
//   - inbox_items.capture_mode immutable trigger;
//   - public.capture_results RLS, no app_user/app_auth grant, frozen trigger once decided;
//   - app.capture_upload_once: capture_off, replay safety, mode-mismatch refusal, 30/hr/user & 300/day/company limits;
//   - RH wall refusal: hr_gate <> 'clear' never claimed by intake.next_jobs, blocked by trigger;
//   - All 4 modes (invoice, receipt, handwritten, stock_photo), low_count calculation;
//   - Visibility matrix by role & mode (receipt needs expenses.*, stock_photo needs stock.view_movements);
//   - Approve: receipt -> expense proposal via app.propose_expense, handwritten -> note | stock_suggestion,
//     stock_photo -> stock_suggestion (ZERO stock movements, ZERO count lines, ZERO stock level changes),
//     replay safety, invalid stock range rejected;
//   - Reject; cross-company isolation; intake.capture_context & intake.apply_capture app_auth-only.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let C: InvoicingCo;
let Z: InvoicingCo;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> =>
  (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  t.asAdmin((q) => q<T>(sql, params));
const asAuth = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return q<T>(sql, params);
  });
const fails = (p: Promise<unknown>, code: string) => expect(p).rejects.toThrow(new RegExp(`^${code}$`));

async function key(who: UserCtx): Promise<string> {
  return val<string>(who, `SELECT key_id::text AS v FROM app.inbox_upload_key(gen_random_uuid(), $1)`, [`k1:${'A'.repeat(80)}`]);
}
async function page(who: UserCtx, content = randomUUID(), mime = 'image/jpeg'): Promise<string> {
  const id = randomUUID();
  await val(who, `SELECT app.register_inbox_file($1, $2, 1234, $3, $4::uuid)::text AS v`, [id, mime, sha(content), await key(who)]);
  return id;
}
const upload = (who: UserCtx, files: string[], mode: string, note: string | null = null, event = randomUUID()) =>
  val<string>(who, `SELECT app.capture_upload_once($1, $2::uuid[], $3, $4)::text AS v`, [event, files, note, mode]);
const item = (id: string) => admin<Record<string, unknown>>(`SELECT * FROM inbox_items WHERE id = $1`, [id]).then((r) => r[0]!);
const get = (who: UserCtx, id: string) => val<Record<string, unknown>>(who, `SELECT app.capture_get($1) AS v`, [id]);
const list = (who: UserCtx, filter = 'all') =>
  t.asUser(who, (q) => q<{ v: Record<string, unknown> }>(`SELECT app.capture_list($1, 100, 0) AS v`, [filter])).then((r) => r.map((x) => x.v));

async function clearAndClaim(id: string) {
  await asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'clear', 'test')`, [id]);
  const due = await asAuth<{ item_id: string }>(`SELECT item_id::text AS item_id FROM intake.next_jobs(50)`);
  expect(due.map((d) => d.item_id)).toContain(id);
  for (const d of due) {
    if (d.item_id !== id) await asAuth(`SELECT intake.job_failed($1, 'test')`, [d.item_id]);
  }
}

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

describe('company switch & schema guards', () => {
  it('capture_on defaults to false; only owner may toggle; upload refuses capture_off', async () => {
    const st = (await t.asUser(C.as('owner'), (q) => q(`SELECT * FROM app.capture_status()`)))[0]!;
    expect(st).toMatchObject({ on: false, is_owner: true, can_submit: true, can_process: true });

    const f = await page(C.as('owner'));
    await fails(upload(C.as('owner'), [f], 'receipt'), 'capture_off');

    // Non-owner cannot toggle
    await fails(val(C.as('driver'), `SELECT app.set_company_capture(true) AS v`), 'forbidden_role');
    await fails(val(C.as('chef_chantier'), `SELECT app.set_company_capture(true) AS v`), 'forbidden_role');

    // Owner toggles ON
    expect(await val<boolean>(C.as('owner'), `SELECT app.set_company_capture(true) AS v`)).toBe(true);
    const st2 = (await t.asUser(C.as('driver'), (q) => q(`SELECT * FROM app.capture_status()`)))[0]!;
    expect(st2).toMatchObject({ on: true, is_owner: false });
  });

  it('capture_mode is immutable once set', async () => {
    const f = await page(C.as('owner'));
    const id = await upload(C.as('owner'), [f], 'receipt');
    await fails(admin(`UPDATE inbox_items SET capture_mode = 'handwritten' WHERE id = $1`, [id]), 'immutable_row');
    await fails(admin(`UPDATE inbox_items SET capture_mode = NULL WHERE id = $1`, [id]), 'immutable_row');
  });

  it('capture_results has no app_user or app_auth privilege; intake.* functions are app_auth only', async () => {
    await expect(t.asUser(C.as('owner'), (q) => q(`SELECT * FROM public.capture_results`))).rejects.toThrow(/permission denied/);
    await expect(asAuth(`SELECT * FROM public.capture_results`)).rejects.toThrow(/permission denied/);
    await expect(t.asUser(C.as('owner'), (q) => q(`SELECT * FROM intake.capture_context(gen_random_uuid())`))).rejects.toThrow(/permission denied/);
    await expect(
      t.asUser(C.as('owner'), (q) => q(`SELECT intake.apply_capture(gen_random_uuid(), 'receipt', '{}', 'm', 0, 0, 0)`)),
    ).rejects.toThrow(/permission denied/);
    await expect(
      t.asUser(C.as('owner'), (q) => q(`SELECT * FROM intake.next_jobs_for(1, true, true)`)),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('upload replay safety & RH wall', () => {
  it('replay with same event and mode returns same id; different mode raises invalid_event', async () => {
    const ev = randomUUID();
    const f = await page(C.as('owner'));
    const id1 = await upload(C.as('owner'), [f], 'receipt', 'carburant', ev);
    const id2 = await upload(C.as('owner'), [f], 'receipt', 'carburant', ev);
    expect(id2).toBe(id1);
    await fails(upload(C.as('owner'), [f], 'handwritten', 'carburant', ev), 'invalid_event');
  });

  it('RH wall: pending/unknown/hr items are never claimed by intake.next_jobs and appear in waiting_hr', async () => {
    const f = await page(C.as('owner'));
    const id = await upload(C.as('owner'), [f], 'receipt');
    expect((await item(id)).hr_gate).toBe('pending');
    const due1 = await asAuth<{ item_id: string }>(`SELECT item_id::text AS item_id FROM intake.next_jobs(50)`);
    expect(due1.map((d) => d.item_id)).not.toContain(id);

    await asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'unknown', 'photo_no_text')`, [id]);
    const due2 = await asAuth<{ item_id: string }>(`SELECT item_id::text AS item_id FROM intake.next_jobs(50)`);
    expect(due2.map((d) => d.item_id)).not.toContain(id);

    // Waiting HR filter lists it
    const waiting = await list(C.as('owner'), 'waiting_hr');
    expect(waiting.map((r) => r.id)).toContain(id);
    expect(waiting.find((r) => r.id === id)?.review).toBe('waiting_hr');

    // Lock (b): trigger refuses reading/proposed while hr_gate <> 'clear'
    await expect(admin(`UPDATE inbox_items SET status = 'reading' WHERE id = $1`, [id])).rejects.toThrow(/hr_gate_blocked/);

    // Human confirms not HR -> clear -> now claimable
    await val(C.as('owner'), `SELECT app.inbox_confirm_not_hr($1) AS v`, [id]);
    await clearAndClaim(id);
    const ctx = (await asAuth<{ capture_mode: string; plan_tier: string; throttle_state: string }>(`SELECT * FROM intake.capture_context($1)`, [id]))[0]!;
    expect(ctx.capture_mode).toBe('receipt');
    expect(['trial', 'basic', 'pro', 'marches']).toContain(ctx.plan_tier);
    expect(['ok', 'warning_80', 'exhausted']).toContain(ctx.throttle_state);
  });
});

describe('all 4 modes, approval, stock zero-movement invariant, frozen & isolation', () => {
  it('receipt -> apply_capture -> approve creates expense proposal via propose_expense (no cash movement)', async () => {
    const f = await page(C.as('owner'));
    const id = await upload(C.as('owner'), [f], 'receipt');
    await clearAndClaim(id);

    const payload = {
      mode: 'receipt',
      merchantName: 'Station Afriquia',
      date: '2026-12-19',
      currency: 'MAD',
      htCentimes: 20000,
      vatCentimes: 4000,
      ttcCentimes: 24000,
      vatRateBp: 2000,
      ice: null,
      categoryHint: 'fuel',
      lines: [{ description: 'Gasoil', qty: 20, unitPriceCentimes: 1200, totalCentimes: 24000, confidence: 0.72 }],
      confidence: { merchantName: 0.95, date: 0.65, ttcCentimes: 0.92 },
    };
    const res = await asAuth<{ s: string }>(
      `SELECT intake.apply_capture($1, 'receipt', $2::jsonb, 'gemini-helium', 500, 120, 1650) AS s`,
      [id, JSON.stringify(payload)],
    );
    expect(res[0]!.s).toBe('needs_check');

    const card = await get(C.as('owner'), id);
    expect(card).toMatchObject({ mode: 'receipt', review: 'waiting', lowCount: 2, full: true });
    expect((card.files as { fileId: string; pageNo: number; mime: string }[])[0]).toMatchObject({ fileId: f, pageNo: 1, mime: 'image/jpeg' });

    // Cross-company cannot see it
    await fails(get(Z.as('owner'), id), 'not_found');
    expect(await list(Z.as('owner'), 'all')).toEqual([]);

    // To validate filter includes it
    expect((await list(C.as('owner'), 'to_validate')).map((r) => r.id)).toContain(id);

    // Driver (no inbox.view / expenses.*) cannot approve
    await fails(
      val(C.as('driver'), `SELECT app.capture_approve_once(gen_random_uuid(), $1, 'expense', '{"total_centimes": 24000}'::jsonb) AS v`, [id]),
      'forbidden_role',
    );

    const cashBefore = (await admin<{ n: string }>(`SELECT count(*)::text AS n FROM cash_movements WHERE company_id = $1`, [C.co.companyId]))[0]!.n;
    const approveEvent = randomUUID();
    const fields = { total_centimes: 24000, vat_centimes: 4000, expense_date: '2026-12-19', paid_from: 'cash' };
    const expId = await val<string>(
      C.as('owner'),
      `SELECT app.capture_approve_once($1, $2, 'expense', $3::jsonb)::text AS v`,
      [approveEvent, id, JSON.stringify(fields)],
    );
    // Replay returns the same expense proposal ID
    const expId2 = await val<string>(
      C.as('owner'),
      `SELECT app.capture_approve_once($1, $2, 'expense', $3::jsonb)::text AS v`,
      [approveEvent, id, JSON.stringify(fields)],
    );
    expect(expId2).toBe(expId);

    const cashAfter = (await admin<{ n: string }>(`SELECT count(*)::text AS n FROM cash_movements WHERE company_id = $1`, [C.co.companyId]))[0]!.n;
    expect(cashAfter).toBe(cashBefore);

    const exp = (await admin<Record<string, unknown>>(`SELECT status::text, total_centimes::int, photo_path FROM expenses WHERE id = $1`, [expId]))[0]!;
    expect(exp).toMatchObject({ status: 'proposed', total_centimes: 24000, photo_path: `file:${f}` });

    // Result is frozen once approved
    await fails(
      admin(`UPDATE public.capture_results SET low_count = 0 WHERE company_id = $1 AND item_id = $2`, [C.co.companyId, id]),
      'immutable_row',
    );
    await fails(
      admin(`DELETE FROM public.capture_results WHERE company_id = $1 AND item_id = $2`, [C.co.companyId, id]),
      'immutable_row',
    );
    // Double approve with new event fails already_decided
    await fails(
      val(C.as('owner'), `SELECT app.capture_approve_once(gen_random_uuid(), $1, 'expense', $2::jsonb) AS v`, [id, JSON.stringify(fields)]),
      'already_decided',
    );
  });

  it('stock_photo -> approve stores suggestion ONLY: ZERO stock movements, count lines, or level changes', async () => {
    const f = await page(C.as('owner'));
    const id = await upload(C.as('owner'), [f], 'stock_photo');
    await clearAndClaim(id);

    const payload = {
      mode: 'stock_photo',
      locationHint: 'Rayon A',
      items: [{ label: 'Cartons eau', estimate: 24, min: 22, max: 26, unit: 'cartons', confidence: 0.74 }],
      disclaimerCode: 'visual_estimate_only',
      confidence: { locationHint: 0.85 },
    };
    await asAuth(`SELECT intake.apply_capture($1, 'stock_photo', $2::jsonb, 'gemini-helium', 600, 100, 1650)`, [id, JSON.stringify(payload)]);

    // Invalid range (min > estimate) refused
    await fails(
      val(
        C.as('owner'),
        `SELECT app.capture_approve_once(gen_random_uuid(), $1, 'stock_suggestion', $2::jsonb) AS v`,
        [id, JSON.stringify({ items: [{ label: 'Cartons eau', estimate: 20, min: 25, max: 30 }] })],
      ),
      'invalid_input',
    );

    const movesBefore = (await admin<{ n: string }>(`SELECT count(*)::text AS n FROM stock_movements WHERE company_id = $1`, [C.co.companyId]))[0]!.n;
    const countsBefore = (await admin<{ n: string }>(`SELECT count(*)::text AS n FROM stock_count_lines WHERE company_id = $1`, [C.co.companyId]))[0]!.n;
    const levelsBefore = (await admin<{ n: string }>(`SELECT count(*)::text AS n FROM stock_levels WHERE company_id = $1`, [C.co.companyId]))[0]!.n;

    await val(
      C.as('owner'),
      `SELECT app.capture_approve_once(gen_random_uuid(), $1, 'stock_suggestion', $2::jsonb) AS v`,
      [id, JSON.stringify({ location_hint: 'Rayon A', items: [{ label: 'Cartons eau', estimate: 24, min: 22, max: 26, unit: 'cartons' }] })],
    );

    expect((await admin<{ n: string }>(`SELECT count(*)::text AS n FROM stock_movements WHERE company_id = $1`, [C.co.companyId]))[0]!.n).toBe(movesBefore);
    expect((await admin<{ n: string }>(`SELECT count(*)::text AS n FROM stock_count_lines WHERE company_id = $1`, [C.co.companyId]))[0]!.n).toBe(countsBefore);
    expect((await admin<{ n: string }>(`SELECT count(*)::text AS n FROM stock_levels WHERE company_id = $1`, [C.co.companyId]))[0]!.n).toBe(levelsBefore);

    const done = await get(C.as('owner'), id);
    expect(done).toMatchObject({ mode: 'stock_photo', status: 'done', target: 'stock_suggestion', review: 'approved' });
  });

  it('handwritten -> note save and reject', async () => {
    const f1 = await page(C.as('owner'));
    const id1 = await upload(C.as('owner'), [f1], 'handwritten');
    await clearAndClaim(id1);
    const payload = {
      mode: 'handwritten',
      title: 'Liste chantier',
      date: '2026-12-19',
      noteText: 'Ciment 10 sacs',
      lines: [{ text: 'Ciment CPJ45', qty: 10, unit: 'sacs', amountCentimes: null, confidence: 0.7 }],
      suggestedTarget: 'note',
      confidence: { title: 0.9 },
    };
    await asAuth(`SELECT intake.apply_capture($1, 'handwritten', $2::jsonb, 'gemini-helium', 400, 90, 1275)`, [id1, JSON.stringify(payload)]);
    await val(
      C.as('owner'),
      `SELECT app.capture_approve_once(gen_random_uuid(), $1, 'note', $2::jsonb) AS v`,
      [id1, JSON.stringify({ title: 'Liste chantier', note_text: 'Ciment 10 sacs', lines: [{ text: 'Ciment CPJ45', qty: 10, unit: 'sacs' }] })],
    );
    expect((await get(C.as('owner'), id1)).target).toBe('note');

    // Reject path
    const f2 = await page(C.as('owner'));
    const id2 = await upload(C.as('owner'), [f2], 'handwritten');
    await clearAndClaim(id2);
    await asAuth(`SELECT intake.apply_capture($1, 'handwritten', $2::jsonb, 'gemini-helium', 400, 90, 1275)`, [id2, JSON.stringify(payload)]);
    await val(C.as('owner'), `SELECT app.capture_reject($1) AS v`, [id2]);
    expect((await get(C.as('owner'), id2)).review).toBe('rejected');
    expect((await list(C.as('owner'), 'done')).map((r) => r.id)).toContain(id2);
  });

  it('RH wall: confirm_not_hr refuses capture items while hr_gate = pending, while auth.inbox_apply_hr_gate still clears PDFs', async () => {
    const f1 = await page(C.as('owner'));
    const id1 = await upload(C.as('owner'), [f1], 'receipt');
    expect((await item(id1)).hr_gate).toBe('pending');
    // Human confirm_not_hr MUST fail while hr_gate = 'pending' on a capture item
    await fails(val(C.as('owner'), `SELECT app.inbox_confirm_not_hr($1) AS v`, [id1]), 'not_ready');
    expect((await item(id1)).hr_gate).toBe('pending');
    // Pending capture item shows up in waiting_hr tab (never vanishes between tabs)
    expect((await list(C.as('owner'), 'waiting_hr')).map((r) => r.id)).toContain(id1);
    expect((await list(C.as('owner'), 'to_validate')).map((r) => r.id)).not.toContain(id1);

    // Server-side local HR gatekeeper can still mark a clean PDF 'clear'
    const f2 = await page(C.as('owner'), randomUUID(), 'application/pdf');
    const id2 = await upload(C.as('owner'), [f2], 'receipt');
    await asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'clear', 'clean_pdf')`, [id2]);
    expect((await item(id2)).hr_gate).toBe('clear');
    // Cleared item still in 'received' status appears in to_validate (not vanished!)
    expect((await list(C.as('owner'), 'to_validate')).map((r) => r.id)).toContain(id2);
    expect((await list(C.as('owner'), 'waiting_hr')).map((r) => r.id)).not.toContain(id2);
  });

  it('intake.next_jobs_for isolates inbox vs capture readers and never fails the disabled side', async () => {
    // Ordinary inbox item (due) + exhausted reading inbox item (should NOT be failed by capture-only claim)
    const fInbox = await page(C.as('owner'));
    const inboxId = await val<string>(C.as('owner'), `SELECT app.inbox_upload_once($1, $2::uuid[], NULL)::text AS v`, [randomUUID(), [fInbox]]);
    await asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'clear', 'test')`, [inboxId]);

    const fStale = await page(C.as('owner'));
    const staleInboxId = await val<string>(C.as('owner'), `SELECT app.inbox_upload_once($1, $2::uuid[], NULL)::text AS v`, [randomUUID(), [fStale]]);
    await asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'clear', 'test')`, [staleInboxId]);
    await admin(
      `UPDATE public.inbox_items SET status = 'reading', attempts = 5, next_attempt_at = now() - interval '1 minute' WHERE id = $1`,
      [staleInboxId],
    );

    const fCap = await page(C.as('owner'));
    const capId = await upload(C.as('owner'), [fCap], 'handwritten');
    await asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'clear', 'test')`, [capId]);

    // Both false -> empty, neither touched
    expect(await asAuth(`SELECT * FROM intake.next_jobs_for(50, false, false)`)).toEqual([]);
    expect((await item(staleInboxId)).status).toBe('reading');

    // Capture-only -> claims ONLY capId; does NOT claim inboxId or fail staleInboxId
    const capOnly = await asAuth<{ item_id: string }>(`SELECT item_id::text AS item_id FROM intake.next_jobs_for(50, false, true)`);
    expect(capOnly.map((d) => d.item_id)).toContain(capId);
    expect(capOnly.map((d) => d.item_id)).not.toContain(inboxId);
    expect((await item(inboxId)).status).toBe('received');
    expect((await item(staleInboxId)).status).toBe('reading');

    // Release capId back to received for inbox-only check
    await asAuth(`SELECT intake.job_failed($1, 'test')`, [capId]);
    await admin(`UPDATE public.inbox_items SET next_attempt_at = now() - interval '1 second' WHERE id = $1`, [capId]);

    // Inbox-only -> claims inboxId (and fails staleInboxId), NEVER claims capId
    const inboxOnly = await asAuth<{ item_id: string }>(`SELECT item_id::text AS item_id FROM intake.next_jobs_for(50, true, false)`);
    expect(inboxOnly.map((d) => d.item_id)).toContain(inboxId);
    expect(inboxOnly.map((d) => d.item_id)).not.toContain(capId);
    expect((await item(capId)).status).toBe('received');
    expect((await item(staleInboxId)).status).toBe('failed');

    // Cleanup claimed inbox items
    for (const d of inboxOnly) await asAuth(`SELECT intake.job_failed($1, 'test')`, [d.item_id]);
  });

  it('invoice capture NEVER auto-drafts in intake.apply_reading even with exact ICE match', async () => {
    const ice = '000000000000003';
    const f = await page(C.as('owner'));
    const id = await upload(C.as('owner'), [f], 'invoice');
    await clearAndClaim(id);

    const billsBefore = (await admin<{ n: string }>(`SELECT count(*)::text AS n FROM public.supplier_invoices WHERE company_id = $1`, [C.co.companyId]))[0]!.n;
    const payload = {
      class: 'supplier_invoice',
      fields: { partnerName: 'Fournisseur 1 SARL', partnerIce: ice, reference: `CAP-INV-${randomUUID().slice(0, 6)}`, documentDate: '2026-12-01', totalCentimes: 120000, vatCentimes: 20000 },
      confidence: { reference: 0.99, documentDate: 0.99, totalCentimes: 0.99 },
      lines: [{ description: 'Ciment', qty: 10, totalCentimes: 120000 }],
    };
    const r = await asAuth<{ s: string }>(`SELECT intake.apply_reading($1, $2::jsonb, 'gemini-helium', 500, 150, 1200) AS s`, [id, JSON.stringify(payload)]);
    expect(r[0]!.s).toBe('needs_check');

    const row = await item(id);
    expect(row).toMatchObject({ status: 'needs_check', check_reason: 'capture_review', linked_id: null, match_basis: 'ice' });
    expect((await admin<{ n: string }>(`SELECT count(*)::text AS n FROM public.supplier_invoices WHERE company_id = $1`, [C.co.companyId]))[0]!.n).toBe(billsBefore);
  });

  it('receipt approve rejects invalid amounts and future expense_date instead of silently blanking them', async () => {
    const f = await page(C.as('owner'));
    const id = await upload(C.as('owner'), [f], 'receipt');
    await clearAndClaim(id);
    await asAuth(
      `SELECT intake.apply_capture($1, 'receipt', $2::jsonb, 'gemini-helium', 300, 80, 900)`,
      [id, JSON.stringify({ mode: 'receipt', merchantName: 'Station', date: '2026-12-01', currency: 'MAD', ttcCentimes: 10000, lines: [], confidence: {} })],
    );

    const approve = (fields: object) =>
      val(C.as('owner'), `SELECT app.capture_approve_once(gen_random_uuid(), $1, 'expense', $2::jsonb) AS v`, [id, JSON.stringify(fields)]);

    await fails(approve({ total_centimes: 0 }), 'invalid_amount');
    await fails(approve({ total_centimes: -500 }), 'invalid_amount');
    await fails(approve({ total_centimes: 10000, vat_centimes: -1 }), 'invalid_amount');
    await fails(approve({ total_centimes: 10000, vat_centimes: 10001 }), 'invalid_amount');
    await fails(approve({ total_centimes: 10000, expense_date: '2099-01-01' }), 'invalid_input');
    // Still pending after all refusals
    expect((await item(id)).status).toBe('needs_check');
  });

  it('rate limits: 30 captures/hr per user refused with quota_exceeded', async () => {
    const u = C.as('driver');
    // Pre-seed 30 capture rows in the last hour for driver (no cleanup DELETE needed: immutable trigger).
    await admin(
      `INSERT INTO inbox_items (company_id, client_event_id, channel, sender_user_id, received_at, next_attempt_at, capture_mode)
       SELECT $1, gen_random_uuid(), 'upload', $2, now() - interval '5 minutes', now(), 'receipt'
         FROM generate_series(1, 30)`,
      [C.co.companyId, u.userId],
    );
    const f = await page(u);
    await fails(upload(u, [f], 'receipt'), 'quota_exceeded');
  });

  it('rate limits: 300 captures/day per company refused with quota_exceeded', async () => {
    await val<boolean>(Z.as('owner'), `SELECT app.set_company_capture(true) AS v`);
    const u = Z.as('owner');
    await admin(
      `INSERT INTO inbox_items (company_id, client_event_id, channel, sender_user_id, received_at, next_attempt_at, capture_mode)
       SELECT $1, gen_random_uuid(), 'upload', $2, now() - interval '2 hours', now(), 'receipt'
         FROM generate_series(1, 300)`,
      [Z.co.companyId, Z.as('driver').userId],
    );
    const f = await page(u);
    await fails(upload(u, [f], 'receipt'), 'quota_exceeded');
  });
});
