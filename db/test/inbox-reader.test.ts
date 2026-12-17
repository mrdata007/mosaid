// 0200 (REVIEW STOP: AI path, budget). The real inbox reader's database side:
//   - budget reserve before a paid call (shared with the tender runs), only by the holder of the claim
//     (attempt number, lease not over); over budget -> not_read 'ai_budget', no reservation;
//   - one ai_usage row 'inbox_read' per reservation with the cost computed here, also a
//     failed-but-billed one, ALWAYS written (a worst case booked meanwhile is replaced, never added);
//   - a dead reservation (lease over / worker gone) is booked at its worst case, once;
//   - job_not_read reasons; every new intake function app_auth only.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let C: InvoicingCo;

const OPUS = 'claude-opus-5-5';
const WORST = 120_000 * 4 + 4_000 * 20; // micro-USD at Opus prices (0140)
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const asAuth = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return q<T>(sql, params);
  });
const fails = (p: Promise<unknown>, code: string) => expect(p).rejects.toThrow(new RegExp(`^${code}$`));

/** A new item sent by achats, claimed by the worker (status reading). Other due items are sent back. */
async function claimed(): Promise<string> {
  const who = C.as('achats');
  const key = await val<string>(who, `SELECT key_id::text AS v FROM app.inbox_upload_key(gen_random_uuid(), $1)`, [`k1:${'A'.repeat(80)}`]);
  const file = randomUUID();
  await val(who, `SELECT app.register_inbox_file($1, 'image/jpeg', 1234, $2, $3::uuid)::text AS v`, [file, sha(randomUUID()), key]);
  const id = await val<string>(who, `SELECT app.inbox_upload_once($1, $2::uuid[], NULL)::text AS v`, [randomUUID(), [file]]);
  // 1222 (W5-5b): intake.next_jobs only claims items cleared by the RH gatekeeper.
  await asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'clear', 'test')`, [id]);
  const due = await asAuth<{ item_id: string }>(`SELECT item_id::text AS item_id FROM intake.next_jobs(50)`);
  expect(due.map((d) => d.item_id)).toContain(id);
  for (const d of due) if (d.item_id !== id) await asAuth(`SELECT intake.job_failed($1, 't')`, [d.item_id]);
  return id;
}
const item = (id: string) => admin<Record<string, unknown>>(`SELECT * FROM inbox_items WHERE id = $1`, [id]).then((r) => r[0]!);
/** The reservation each item got last (as the worker keeps it). */
const tokens = new Map<string, string>();
/** Reserve as the holder of the current claim (or as `attempt`). */
async function reserve(id: string, model = OPUS, attempt?: number): Promise<string> {
  const a = attempt ?? Number((await item(id)).attempts);
  const r = (await asAuth<{ outcome: string; reserve_id: string | null }>(`SELECT outcome, reserve_id::text AS reserve_id FROM intake.read_reserve($1, $2, $3)`, [id, model, a]))[0]!;
  if (r.reserve_id) tokens.set(id, r.reserve_id);
  return r.outcome;
}
const usage = async (id: string, i: number, o: number, ok: boolean, token = tokens.get(id) ?? randomUUID(), model = OPUS) =>
  Number((await asAuth<{ c: string }>(`SELECT intake.read_usage($1, $2, $3, $4, $5, 0, 0, $6)::text AS c`, [id, token, model, i, o, ok]))[0]!.c);
const rows = () =>
  admin<{ model: string; input_tokens: number; output_tokens: number; cost: string; outcome: string; user_id: string }>(
    `SELECT model, input_tokens, output_tokens, cost_micro_usd::text AS cost, outcome, user_id::text AS user_id
       FROM ai_usage WHERE company_id = $1 AND task = 'inbox_read' ORDER BY created_at, id`,
    [C.co.companyId],
  );
const committed = async () => Number((await admin<{ c: string }>(`SELECT app._ai_committed($1)::text AS c`, [C.co.companyId]))[0]!.c);
const setLimit = (micro: number | null) => admin(`SELECT app.admin_set_ai_budget($1, $2)`, [C.co.companyId, micro]);
const leaseOver = (id: string) => admin(`UPDATE inbox_items SET next_attempt_at = now() - interval '1 second' WHERE id = $1`, [id]);

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Inbox Reader Co');
  // Multiple concurrent worst-case reservations exceed the entire trial allowance.
  await t.asAdmin(q => q("UPDATE companies SET plan_state='active', plan_tier='pro' WHERE id=$1", [C.co.companyId]));
  await admin(
    `INSERT INTO role_permissions (company_id, role_id, permission_code)
     SELECT r.company_id, r.id, tp.permission_code FROM company_roles r
       JOIN template_role_permissions tp ON tp.template_key = r.template_key AND tp.permission_code LIKE 'inbox.%'
      WHERE r.company_id = $1 ON CONFLICT DO NOTHING`,
    [C.co.companyId],
  );
});

afterAll(async () => {
  await t.db.close();
});

describe('worst case and grants', () => {
  it('inbox_read worst case = 120 000 in + 4 000 out at the model price', async () => {
    const r = await admin<{ w: string }>(`SELECT app._ai_worst_case('inbox_read', $1)::text AS w`, [OPUS]);
    expect(Number(r[0]!.w)).toBe(WORST);
    // 0140 values unchanged.
    const tr = await admin<{ w: string }>(`SELECT app._ai_worst_case('tender_read', $1)::text AS w`, [OPUS]);
    expect(Number(tr[0]!.w)).toBe(400_000 * 4 + 16_000 * 20);
  });

  it('the new intake functions: app_auth only, never app_user or PUBLIC', async () => {
    const fns = await admin<{ sig: string; app_user: boolean; app_auth: boolean }>(`
      SELECT p.oid::regprocedure::text AS sig, has_function_privilege('app_user', p.oid, 'EXECUTE') AS app_user,
             has_function_privilege('app_auth', p.oid, 'EXECUTE') AS app_auth
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'intake' AND p.proname IN ('read_reserve', 'read_usage', 'job_not_read', '_read_dead')
       ORDER BY p.oid::regprocedure::text COLLATE "C"`);
    expect(fns.map((f) => [f.sig.split('(')[0], f.app_user, f.app_auth])).toEqual([
      ['intake._read_dead', false, false],
      ['intake.job_not_read', false, true],
      ['intake.read_reserve', false, true],
      ['intake.read_usage', false, true],
    ]);
    await expect(t.asUser(C.as('owner'), (q) => q(`SELECT * FROM intake.read_reserve(gen_random_uuid(), 'claude-opus-5-5', 1)`))).rejects.toThrow(
      /permission denied/,
    );
  });
});

describe('reserve, call, usage', () => {
  it('reserve -> counted in flight, lease renewed; usage -> one row priced here, reservation cleared', async () => {
    const id = await claimed();
    await admin(`UPDATE inbox_items SET next_attempt_at = now() + interval '1 minute' WHERE id = $1`, [id]);
    const before = await committed();
    expect(await reserve(id)).toBe('ok');
    const it1 = await item(id);
    expect(it1).toMatchObject({ status: 'reading', ai_reserved_model: OPUS, ai_reserve_id: tokens.get(id) });
    // The lease is renewed for the call (10 minutes from the reservation).
    expect(new Date(it1.next_attempt_at as string).getTime() - Date.now()).toBeGreaterThan(9 * 60_000);
    expect(await committed()).toBe(before + WORST);
    const n = (await rows()).length;
    expect(await usage(id, 3000, 400, true)).toBe(3000 * 4 + 400 * 20);
    const r = (await rows()).slice(n);
    expect(r).toEqual([{ model: OPUS, input_tokens: 3000, output_tokens: 400, cost: String(20_000), outcome: 'ok', user_id: C.co.userIds.achats }]);
    expect(await item(id)).toMatchObject({ ai_reserve_id: null, ai_reserved_at: null, ai_reserved_model: null });
    expect(await committed()).toBe(before + 20_000);
    // The same reservation again (a retried write): replaced, never added.
    await usage(id, 3000, 400, true);
    expect((await rows()).length).toBe(n + 1);
    await asAuth(`SELECT intake.job_failed($1, 't')`, [id]);
  });

  it('a failed-but-billed call is an echec row; a call never billed writes nothing', async () => {
    const id = await claimed();
    expect(await reserve(id)).toBe('ok');
    const n = (await rows()).length;
    await usage(id, 2000, 4000, false);
    expect((await rows()).slice(n)).toMatchObject([{ input_tokens: 2000, output_tokens: 4000, outcome: 'echec', cost: String(2000 * 4 + 4000 * 20) }]);
    expect(await reserve(id)).toBe('ok');
    await usage(id, 0, 0, false);
    expect((await rows()).length).toBe(n + 1);
    expect(await item(id)).toMatchObject({ ai_reserved_at: null });
    await asAuth(`SELECT intake.job_failed($1, 't')`, [id]);
  });

  it('bad input and an unpriced model are refused', async () => {
    const id = await claimed();
    await fails(reserve(id, 'gpt-x'), 'invalid_input');
    await fails(usage(id, -1, 0, true), 'invalid_input');
    await fails(usage(randomUUID(), 1, 1, true), 'not_found');
    await fails(asAuth(`SELECT intake.read_usage($1, NULL, $2, 1, 1, 0, 0, true)`, [id, OPUS]), 'invalid_input');
    expect(await reserve(randomUUID(), OPUS, 1)).toBe('stale');
    await asAuth(`SELECT intake.job_failed($1, 't')`, [id]);
  });
});

describe('two workers (QA fix 1)', () => {
  it('a claim taken over by another worker, or a lease already over: stale, no reservation', async () => {
    const id = await claimed();
    const mine = Number((await item(id)).attempts);
    // Our lease runs out; another worker claims the item (attempt + 1).
    await leaseOver(id);
    expect(await reserve(id, OPUS, mine)).toBe('stale');
    const due = await asAuth<{ item_id: string; attempt: number }>(`SELECT item_id::text AS item_id, attempt FROM intake.next_jobs(50)`);
    const theirs = due.find((d) => d.item_id === id)!.attempt;
    expect(theirs).toBe(mine + 1);
    expect(await reserve(id, OPUS, mine)).toBe('stale');
    expect(await item(id)).toMatchObject({ ai_reserve_id: null });
    expect(await reserve(id, OPUS, theirs)).toBe('ok');
    await usage(id, 1, 1, true);
    for (const d of due) await asAuth(`SELECT intake.job_failed($1, 't')`, [d.item_id]);
  });

  it('a late call is ALWAYS counted: its real tokens replace the worst case booked meanwhile, the new reservation is kept', async () => {
    const id = await claimed();
    expect(await reserve(id)).toBe('ok');
    const late = tokens.get(id)!;
    const n = (await rows()).length;
    // Worker A's call outlives the lease: the next round books the worst case and claims the item again.
    await leaseOver(id);
    const due = await asAuth<{ item_id: string }>(`SELECT item_id::text AS item_id FROM intake.next_jobs(50)`);
    expect((await rows()).slice(n)).toMatchObject([{ input_tokens: 120_000, output_tokens: 4_000, cost: String(WORST), outcome: 'echec' }]);
    // Worker B reserves under the new claim.
    expect(await reserve(id)).toBe('ok');
    const fresh = tokens.get(id)!;
    expect(fresh).not.toBe(late);
    // Worker A's tokens finally come back: written, replacing the estimate (one row for that reservation).
    expect(await usage(id, 3000, 400, true, late)).toBe(20_000);
    expect((await rows()).slice(n)).toMatchObject([{ input_tokens: 3000, output_tokens: 400, cost: String(20_000), outcome: 'ok' }]);
    // B's reservation is untouched.
    expect(await item(id)).toMatchObject({ ai_reserve_id: fresh });
    await usage(id, 10, 10, true, fresh);
    expect((await rows()).length).toBe(n + 2);
    for (const d of due) await asAuth(`SELECT intake.job_failed($1, 't')`, [d.item_id]);
  });
});

describe('over budget', () => {
  it('not_read ai_budget, no reservation; retry reopens it once the limit allows', async () => {
    const id = await claimed();
    await setLimit(Math.max(0, (await committed()) + WORST - 1));
    expect(await reserve(id)).toBe('ai_budget');
    expect(await item(id)).toMatchObject({ status: 'not_read', check_reason: 'ai_budget', ai_reserved_at: null, next_attempt_at: null });
    // Exactly at the limit: allowed.
    await setLimit((await committed()) + WORST);
    await val(C.as('achats'), `SELECT app.inbox_retry($1)::text AS v`, [id]);
    // 1222 (Fable P1-7): a retry needs a fresh local RH verdict before the reader may claim it again.
    expect(await item(id)).toMatchObject({ hr_gate: 'pending', hr_gate_reason: null });
    await asAuth(`SELECT * FROM auth.inbox_apply_hr_gate($1::uuid, 'clear', 'test')`, [id]);
    const due = await asAuth<{ item_id: string }>(`SELECT item_id::text AS item_id FROM intake.next_jobs(50)`);
    expect(due.map((d) => d.item_id)).toContain(id);
    expect(await reserve(id)).toBe('ok');
    await usage(id, 10, 10, true);
    await setLimit(null);
    for (const d of due) await asAuth(`SELECT intake.job_failed($1, 't')`, [d.item_id]);
  });
});

describe('dead reservations', () => {
  it('lease over -> worst case booked once as echec, reservation cleared, item claimed again', async () => {
    const id = await claimed();
    expect(await reserve(id)).toBe('ok');
    const n = (await rows()).length;
    await leaseOver(id);
    const due = await asAuth<{ item_id: string }>(`SELECT item_id::text AS item_id FROM intake.next_jobs(50)`);
    expect(due.map((d) => d.item_id)).toContain(id);
    expect((await rows()).slice(n)).toEqual([
      { model: OPUS, input_tokens: 120_000, output_tokens: 4_000, cost: String(WORST), outcome: 'echec', user_id: C.co.userIds.achats },
    ]);
    expect(await item(id)).toMatchObject({ status: 'reading', ai_reserved_at: null });
    await asAuth(`SELECT * FROM intake.next_jobs(50)`);
    expect((await rows()).length).toBe(n + 1);
    for (const d of due) await asAuth(`SELECT intake.job_failed($1, 't')`, [d.item_id]);
  });

  it('a reservation left on an item that left reading (error with no tokens) is booked at its worst case', async () => {
    const id = await claimed();
    expect(await reserve(id)).toBe('ok');
    const n = (await rows()).length;
    await asAuth(`SELECT intake.job_failed($1, 'read_failed')`, [id]);
    await asAuth(`SELECT * FROM intake.next_jobs(50)`).then((due) => Promise.all(due.map((d) => asAuth(`SELECT intake.job_failed($1, 't')`, [d.item_id]))));
    expect((await rows()).slice(n)).toMatchObject([{ input_tokens: 120_000, cost: String(WORST), outcome: 'echec' }]);
    expect(await item(id)).toMatchObject({ ai_reserve_id: null });
  });

  it('a running call (lease not over) is left alone', async () => {
    const id = await claimed();
    expect(await reserve(id)).toBe('ok');
    const n = (await rows()).length;
    await asAuth(`SELECT * FROM intake.next_jobs(50)`);
    expect((await rows()).length).toBe(n);
    expect(await item(id)).toMatchObject({ ai_reserved_model: OPUS });
    await usage(id, 1, 1, true);
    await asAuth(`SELECT intake.job_failed($1, 't')`, [id]);
  });
});

describe('job_not_read', () => {
  it('known reasons only (incl. apply_failed); the item is not read and not claimed again', async () => {
    const id = await claimed();
    await fails(asAuth(`SELECT intake.job_not_read($1, 'whatever')`, [id]), 'invalid_input');
    await asAuth(`SELECT intake.job_not_read($1, 'too_many_pages')`, [id]);
    expect(await item(id)).toMatchObject({ status: 'not_read', check_reason: 'too_many_pages', next_attempt_at: null });
    const due = await asAuth<{ item_id: string }>(`SELECT item_id::text AS item_id FROM intake.next_jobs(50)`);
    expect(due.map((d) => d.item_id)).not.toContain(id);
    for (const d of due) await asAuth(`SELECT intake.job_failed($1, 't')`, [d.item_id]);
    const b = await claimed();
    await asAuth(`SELECT intake.job_not_read($1, 'apply_failed')`, [b]);
    expect(await item(b)).toMatchObject({ status: 'not_read', check_reason: 'apply_failed' });
  });
});
