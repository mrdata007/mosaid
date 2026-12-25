// 1594 (Ali 2026-12-21): a stock write-off (stock.post, a NEGATIVE 'adjustment') asks the PIN above 5 000 DH of value
// at cost, the stock count line of 1320 ('stock_adjust'), in app.post_stock_movement_once. Fictitious companies only.
//   - privileges: the wrapper stays definer / app_owner / fixed search_path and app_user's; the new helper is nobody's
//   - as an API request (role app_user, the session hash bound): above the limit with no PIN, a 61-minute-old PIN,
//     another person's or another company's fresh PIN -> pin_required (the code every AMOUNT op uses), nothing written;
//     the caller's own fresh PIN -> done and the 60-minute window renewed
//   - at the limit without a PIN passes; a positive adjustment, an opening, a receipt never ask nor count
//   - the day's PIN-free total across several small write-offs, shared with the stock counts; a refusal adds nothing
//   - the AI channel: a write-off refused at any amount, even with a fresh PIN; a positive adjustment is not gated
//   - a replayed clientEventId neither asks nor counts again; the no-event path is gated too
//   - the raw migration runs twice on a migrated database and the gate still holds
// The value at cost is app._pin_stock_value (the count gate's): CMUP outbound value, here 10 DH a plank.
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Role } from '../src/seed.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let A: InvoicingCo;
let B: InvoicingCo;

const hashOf = (s: string) => createHash('sha256').update(s).digest('hex');
const WRAPPER = 'app.post_stock_movement_once(uuid,uuid,uuid,uuid,app.movement_type,numeric,bigint,text,uuid,uuid,timestamp with time zone,bigint)';
const HELPER = 'app._pin_stock_writeoff(uuid,app.movement_type,numeric)';

/** A real auth.sessions row (PIN typed `pinMinutesAgo` minutes ago, or never); returns its token hash. */
async function session(c: InvoicingCo, role: Role, pinMinutesAgo: number | null): Promise<string> {
  const hash = hashOf(randomUUID());
  const at = pinMinutesAgo === null ? null : new Date(Date.now() - pinMinutesAgo * 60_000);
  await t.asAdmin((q) =>
    q(
      `INSERT INTO auth.sessions (token_hash, company_id, user_id, device_id, expires_at, pin_verified_at)
       VALUES ($1, $2, $3, $4, now() + interval '12 hours', $5)`,
      [hash, c.co.companyId, c.co.userIds[role], c.co.deviceId, at],
    ),
  );
  return hash;
}

/** The caller as an API request binds it: role app_user, the person's own context, the session hash ('' = none). */
const api = (c: InvoicingCo, role: Role, pinSessionHash: string): UserCtx => ({ ...c.as(role), deviceId: c.co.deviceId, pinSessionHash });

async function outcome(ctx: UserCtx, sql: string, params: unknown[], ai = false): Promise<string> {
  try {
    await t.asUser(ctx, async (q) => {
      if (ai) await q("SELECT set_config('app.ai_channel', '1', true)");
      await q(sql, params);
    });
    return 'ok';
  } catch (e) {
    return (e as Error).message;
  }
}

const POST = `SELECT app.post_stock_movement_once($1, $2, $3, NULL, $4::app.movement_type, $5::numeric, $6::bigint, 'manual', NULL, NULL, now(), 0)`;
/** stock.post as the registry runs it: a manual adjustment of `qty` planks (negative = a write-off) in A's depot. */
const adjust = (ctx: UserCtx, qty: number, opts: { event?: string | null; ai?: boolean } = {}) =>
  outcome(ctx, POST, [opts.event === undefined ? randomUUID() : opts.event, A.cat.wood, A.cat.warehouse, 'adjustment', qty, null], opts.ai);
/** An opening / receipt of screws (another item: the planks keep their 10 DH cost). */
const receive = (ctx: UserCtx, type: 'opening' | 'receipt', qty: number, centimes: number) =>
  outcome(ctx, POST, [randomUUID(), A.cat.screw, A.cat.warehouse, type, qty, centimes]);

async function n(sql: string, params: unknown[] = []): Promise<number> {
  return Number((await t.asAdmin((q) => q<{ n: string }>(sql, params)))[0]!.n);
}
const level = () => n('SELECT coalesce(sum(qty_base), 0)::text AS n FROM stock_levels WHERE item_id = $1 AND location_id = $2', [A.cat.wood, A.cat.warehouse]);
const moves = () => n('SELECT count(*)::text AS n FROM stock_movements WHERE company_id = $1', [A.co.companyId]);
const total = (role: Role = 'owner', c: InvoicingCo = A) =>
  n(`SELECT coalesce(sum(total_centimes), 0)::text AS n FROM public.pin_free_totals WHERE company_id = $1 AND user_id = $2 AND family = 'stock_adjust'`,
    [c.co.companyId, c.co.userIds[role]]);
const renewedAt = async (hash: string) =>
  (await t.asAdmin((q) => q<{ at: Date | null }>('SELECT step_up_renewed_at AS at FROM auth.sessions WHERE token_hash = $1', [hash])))[0]!.at;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'Atelier Rebut PIN');
  B = await seedInvoicing(t, 'Atelier Rebut PIN B');
  await t.asAdmin(async (q) => {
    for (const c of [A, B]) {
      await q('INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop) VALUES ($1, $2, false) ON CONFLICT DO NOTHING', [
        c.co.deviceId, hashOf(c.co.deviceId),
      ]);
      await q('INSERT INTO auth.credentials (user_id) SELECT m.user_id FROM memberships m WHERE m.company_id = $1 ON CONFLICT DO NOTHING', [c.co.companyId]);
    }
  });
  // 10 000 planks at 10 DH (1 000 centimes each): 500 planks = 5 000 DH at cost. Operator mode (the test harness).
  await t.asUser(A.as('owner'), (q) =>
    q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 10000, 10000000, 'test_opening', NULL)`, [A.cat.wood, A.cat.warehouse]));
});
afterAll(async () => {
  await t?.db.close();
});
beforeEach(async () => {
  await t.asAdmin((q) => q('DELETE FROM public.pin_free_totals WHERE company_id IN ($1, $2)', [A.co.companyId, B.co.companyId]));
});

describe('1594 privileges', () => {
  it('the wrapper stays definer / app_owner / fixed search_path, executable by app_user only; the gate helper by nobody', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ f: string; user_x: boolean; public_x: boolean; definer: boolean; owner: string; path: boolean }>(
        `SELECT f, has_function_privilege('app_user', f, 'EXECUTE') AS user_x,
                EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                         WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_x,
                p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS owner,
                EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%') AS path
           FROM unnest($1::text[]) f JOIN pg_proc p ON p.oid = f::regprocedure ORDER BY f`,
        [[WRAPPER, HELPER]],
      ),
    );
    expect(rows.map((r) => [r.f.split('(')[0], r.user_x, r.public_x, r.definer, r.owner, r.path])).toEqual([
      ['app._pin_stock_writeoff', false, false, false, 'app_owner', true],
      ['app.post_stock_movement_once', true, false, true, 'app_owner', true],
    ]);
  });
});

describe('a write-off above 5 000 DH at cost', () => {
  it('no PIN ever typed, a 61-minute-old PIN, no session at all -> pin_required; nothing written, nothing counted', async () => {
    const before = [await level(), await moves()];
    for (const hash of [await session(A, 'owner', null), await session(A, 'owner', 61), '']) {
      expect(await adjust(api(A, 'owner', hash), -500.001)).toBe('pin_required');
    }
    expect([await level(), await moves()]).toEqual(before);
    expect(await total()).toBe(0);
  });

  it('another person\'s or another company\'s fresh PIN never counts', async () => {
    const before = [await level(), await moves()];
    const colleague = await session(A, 'office', 0);
    const elsewhere = await session(B, 'owner', 0);
    expect(await adjust(api(A, 'owner', colleague), -600)).toBe('pin_required');
    expect(await adjust(api(A, 'owner', elsewhere), -600)).toBe('pin_required');
    expect([await level(), await moves()]).toEqual(before);
  });

  it('the caller\'s own fresh PIN -> done (one movement of -5 000,01 DH at cost) and the 60-minute window renewed', async () => {
    const start = await level();
    const fresh = await session(A, 'office', 5);
    expect(await adjust(api(A, 'office', fresh), -500.001)).toBe('ok');
    expect(await level()).toBe(start - 500.001);
    const last = await t.asAdmin((q) => q<{ q: string; v: string }>(
      `SELECT qty_base::text AS q, value_centimes::text AS v FROM stock_movements WHERE company_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`, [A.co.companyId]));
    expect(last[0]).toEqual({ q: '-500.001', v: '-500001' });
    expect(await renewedAt(fresh)).not.toBeNull();
    expect(await total('office')).toBe(0);
  });
});

describe('what never asks', () => {
  it('a write-off of exactly 5 000 DH without a PIN passes (strictly above asks) and is counted', async () => {
    const start = await level();
    expect(await adjust(api(A, 'owner', await session(A, 'owner', null)), -500)).toBe('ok');
    expect(await level()).toBe(start - 500);
    expect(await total()).toBe(500_000);
  });

  it('a positive adjustment, an opening and a receipt of any value: no PIN, nothing counted', async () => {
    const none = api(A, 'owner', await session(A, 'owner', null));
    const start = await level();
    expect(await adjust(none, 2_000)).toBe('ok');
    expect(await receive(none, 'opening', 100, 9_000_000)).toBe('ok');
    expect(await receive(none, 'receipt', 100, 9_000_000)).toBe('ok');
    expect(await level()).toBe(start + 2_000);
    expect(await total()).toBe(0);
  });
});

describe('the day\'s PIN-free total (stock_adjust: one ceiling for write-offs and counts)', () => {
  it('2 000 + 2 000 DH pass; the next 2 000 DH would cross 5 000 DH -> pin_required and adds nothing; a fresh PIN then passes', async () => {
    const none = api(A, 'owner', await session(A, 'owner', null));
    const start = await level();
    expect(await adjust(none, -200)).toBe('ok');
    expect(await adjust(none, -200)).toBe('ok');
    expect(await total()).toBe(400_000);
    const n0 = await moves();
    expect(await adjust(none, -200)).toBe('pin_required');
    expect(await total()).toBe(400_000);
    expect(await moves()).toBe(n0);
    expect(await level()).toBe(start - 400);
    expect(await adjust(api(A, 'owner', await session(A, 'owner', 0)), -200)).toBe('ok');
    expect(await total()).toBe(400_000);
  });

  it('a stock count of the same day shares the ceiling; another person has their own total', async () => {
    const none = api(A, 'owner', await session(A, 'owner', null));
    const start = await level();
    // a count that removes 300 planks (3 000 DH) through stock.count's own gate
    expect(await outcome(none, 'SELECT app.count_stock_once($1, $2, $3, NULL, $4::numeric)', [randomUUID(), A.cat.wood, A.cat.warehouse, start - 300])).toBe('ok');
    expect(await total()).toBe(300_000);
    expect(await adjust(none, -250)).toBe('pin_required');
    expect(await adjust(api(A, 'office', await session(A, 'office', null)), -250)).toBe('ok');
    expect(await total('office')).toBe(250_000);
  });
});

describe('the AI channel and the replay', () => {
  it('the AI channel: a write-off of one plank is refused even with a fresh PIN; a positive adjustment is not gated', async () => {
    const fresh = api(A, 'owner', await session(A, 'owner', 0));
    const n0 = await moves();
    expect(await adjust(fresh, -1, { ai: true })).toBe('pin_required');
    expect(await moves()).toBe(n0);
    expect(await adjust(fresh, 1, { ai: true })).toBe('ok');
  });

  it('a replayed clientEventId answers the first id without asking nor counting; the no-event path is gated too', async () => {
    const none = api(A, 'owner', await session(A, 'owner', null));
    const event = randomUUID();
    const first = await t.asUser(none, (q) => q<{ id: string }>(`${POST}::text AS id`, [event, A.cat.wood, A.cat.warehouse, 'adjustment', -100, null]));
    expect(await total()).toBe(100_000);
    const again = await t.asUser(none, (q) => q<{ id: string }>(`${POST}::text AS id`, [event, A.cat.wood, A.cat.warehouse, 'adjustment', -100, null]));
    expect(again[0]!.id).toBe(first[0]!.id);
    expect(await total()).toBe(100_000);
    expect(await adjust(none, -500.001, { event: null })).toBe('pin_required');
    expect(await adjust(none, -100, { event: null })).toBe('ok');
    expect(await total()).toBe(200_000);
  });

  it('operator mode (seed CLI, test harness: superuser login) is not asked, as for every gate', async () => {
    expect(await adjust(A.as('owner'), -600)).toBe('ok');
  });
});

describe('1594 replay', () => {
  it('the raw SQL runs twice on a migrated database; the privileges and the gate are unchanged', async () => {
    const sql = await readFile(join(MIGRATIONS_DIR, '1594_pin_stock_writeoff.sql'), 'utf8');
    await t.db.exec(sql);
    await t.db.exec(sql);
    const grants = await t.asAdmin((q) => q<{ u: boolean; h: boolean }>(
      `SELECT has_function_privilege('app_user', $1::regprocedure, 'EXECUTE') AS u, has_function_privilege('app_user', $2::regprocedure, 'EXECUTE') AS h`,
      [WRAPPER, HELPER]));
    expect(grants[0]).toEqual({ u: true, h: false });
    expect(await adjust(api(A, 'owner', await session(A, 'owner', null)), -500.001)).toBe('pin_required');
  });
});
