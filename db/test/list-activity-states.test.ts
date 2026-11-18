// 0057 (a): app.record_activity_states(type, ids[]) — the clock column of a list page in one call.
// States none / planned / today / overdue (worst planned activity of anyone), done and cancelled
// activities ignored, the See code checked once (forbidden_role), the company wall (another company's
// id gives no row, its activities never count), unsupported types and oversize arrays refused.
// (b) (c) the shared filter functions are proven equal to the list through the API
// (api/test/list-filters-shared.test.ts).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { seedCompany, seedPartners, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
const quotes: Record<'none' | 'planned' | 'today' | 'overdue' | 'mixed' | 'done', string> = {
  none: '',
  planned: '',
  today: '',
  overdue: '',
  mixed: '',
  done: '',
};
let quoteB = '';

const ctx = (c: SeededCompany, role: Role): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId });
const as = <T = Record<string, unknown>>(c: UserCtx, sql: string, params: unknown[] = []) => t.asUser(c, (q: Db['query']) => q<T>(sql, params));
const states = async (c: UserCtx, type: string, ids: string[]) =>
  Object.fromEntries(
    (await as<{ record_id: string; activity_state: string }>(c, 'SELECT record_id::text, activity_state FROM app.record_activity_states($1, $2::uuid[])', [type, ids])).map(
      (r) => [r.record_id, r.activity_state],
    ),
  );

async function newQuote(c: SeededCompany, customer: string): Promise<string> {
  const rows = await as<{ v: string }>(ctx(c, 'owner'), `SELECT app.create_quote($1, $2::jsonb)::text AS v`, [
    customer,
    JSON.stringify([{ description: 'Pose', qty: 1, unit_price_centimes: 1000, vat_rate_bp: 2000 }]),
  ]);
  return rows[0]!.v;
}
/** Plans an activity (as the owner, assigned to `assignee`) due `days` from today (Casablanca). */
async function plan(c: SeededCompany, quote: string, days: number, assignee: Role = 'owner'): Promise<string> {
  const type = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM activity_types WHERE company_id = $1 AND key = 'todo'`, [c.companyId])))[0]!.id;
  const rows = await as<{ v: string }>(
    ctx(c, 'owner'),
    `SELECT app.plan_activity('quote', $1, $2, 's', '', (app.today() + $3::int), $4, $5)::text AS v`,
    [quote, type, days, c.userIds[assignee], randomUUID()],
  );
  return rows[0]!.v;
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  const custA = (await seedPartners(t, A)).customer;
  const custB = (await seedPartners(t, B)).customer;
  for (const k of Object.keys(quotes) as (keyof typeof quotes)[]) quotes[k] = await newQuote(A, custA);
  quoteB = await newQuote(B, custB);
  await plan(A, quotes.planned, 3);
  await plan(A, quotes.today, 0, 'ventes');
  await plan(A, quotes.overdue, -2);
  // mixed: planned + today + overdue (assigned to different people) -> the worst one, overdue.
  await plan(A, quotes.mixed, 5);
  await plan(A, quotes.mixed, 0);
  await plan(A, quotes.mixed, -1, 'ventes');
  // done: an overdue activity marked done and an overdue one cancelled -> none.
  const d1 = await plan(A, quotes.done, -3);
  const d2 = await plan(A, quotes.done, -3);
  await as(ctx(A, 'owner'), `SELECT app.complete_activity($1, NULL)`, [d1]);
  await t.asAdmin((q) => q(`UPDATE record_activities SET state = 'cancelled' WHERE id = $1`, [d2]));
  // Company B: an overdue activity on its own quote.
  await plan(B, quoteB, -5);
});
afterAll(async () => {
  await t.db.close();
});

describe('0057 record_activity_states', () => {
  it('none / planned / today / overdue, the worst of several, done and cancelled ignored', async () => {
    const s = await states(ctx(A, 'ventes'), 'quote', Object.values(quotes));
    expect(s).toEqual({
      [quotes.none]: 'none',
      [quotes.planned]: 'planned',
      [quotes.today]: 'today',
      [quotes.overdue]: 'overdue',
      [quotes.mixed]: 'overdue',
      [quotes.done]: 'none',
    });
  });

  it('company wall: B never sees a state for A ids, A gets no row for a B id or an unknown id', async () => {
    expect(await states(ctx(B, 'owner'), 'quote', Object.values(quotes))).toEqual({});
    const s = await states(ctx(A, 'owner'), 'quote', [quoteB, randomUUID(), quotes.overdue]);
    expect(s).toEqual({ [quotes.overdue]: 'overdue' });
    // B's own quote: overdue for B.
    expect(await states(ctx(B, 'owner'), 'quote', [quoteB])).toEqual({ [quoteB]: 'overdue' });
  });

  it('wrong type for the ids gives no row (a quote id is not a sales order)', async () => {
    expect(await states(ctx(A, 'owner'), 'sales_order', [quotes.overdue])).toEqual({});
  });

  it('without sales.view (worker) -> forbidden_role, even for an empty page', async () => {
    await expect(states(ctx(A, 'worker'), 'quote', [quotes.overdue])).rejects.toThrow('forbidden_role');
    await expect(states(ctx(A, 'worker'), 'quote', [])).rejects.toThrow('forbidden_role');
  });

  it('empty page -> no row; duplicates and nulls are fine; > 1000 ids or an unsupported type -> invalid_event', async () => {
    expect(await states(ctx(A, 'owner'), 'quote', [])).toEqual({});
    const rows = await as<{ record_id: string }>(ctx(A, 'owner'), 'SELECT record_id::text FROM app.record_activity_states($1, ARRAY[$2::uuid, $2::uuid, NULL])', [
      'quote',
      quotes.today,
    ]);
    expect(rows.map((r) => r.record_id)).toEqual([quotes.today]);
    const many = Array.from({ length: 1001 }, () => randomUUID());
    await expect(states(ctx(A, 'owner'), 'quote', many)).rejects.toThrow('invalid_event');
    for (const ty of ['payment', 'product', 'item', 'production_run']) {
      await expect(states(ctx(A, 'owner'), ty, [quotes.today]), ty).rejects.toThrow('invalid_event');
    }
  });

  it('is SECURITY DEFINER with a pinned search_path; app_user still cannot read record_activities or the one-id function', async () => {
    const f = await t.asAdmin((q) =>
      q<{ secdef: boolean; config: string[] | null }>(
        `SELECT prosecdef AS secdef, proconfig AS config FROM pg_proc WHERE oid = 'app.record_activity_states(app.chatter_record_type, uuid[])'::regprocedure`,
      ),
    );
    expect(f[0]!.secdef).toBe(true);
    expect(f[0]!.config?.some((c) => c.startsWith('search_path='))).toBe(true);
    await expect(as(ctx(A, 'owner'), 'SELECT 1 FROM public.record_activities')).rejects.toThrow(/permission denied/);
    await expect(as(ctx(A, 'owner'), 'SELECT app.record_activity_state($1, $2)', ['quote', quotes.today])).rejects.toThrow(/permission denied/);
  });
});
