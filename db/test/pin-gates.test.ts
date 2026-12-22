// 1320 (PIN reduction, 2026-12-04): the database PIN gates themselves, called directly. The op-level behaviour (each
// AMOUNT / ONCE / WHEN op, the 401 through the API) is in api/test/pin-reduction.test.ts.
//   - thresholds: one function, centimes, strictly above; an unknown family is refused
//   - fresh = the bound session of the same company / person / device, not revoked / expired, PIN typed or
//     renewed in the last 60 minutes; a forged hash (another person / company / revoked / no hash) never is
//   - AI channel and connector device: every gate refuses, at 1 centime and with a valid ONCE grant
//   - daily PIN-free total per person and family (Casablanca day); a refusal adds nothing; two people never share it
//   - ONCE: a fresh PIN stores a 7-day grant for that person; other people and sessions without any PIN never use it
//   - the operator switch works only for a superuser / BYPASSRLS login, never for an API-like login
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

const hashOf = (s: string) => createHash('sha256').update(s).digest('hex');

interface SessionSpec {
  company: SeededCompany;
  role?: keyof SeededCompany['userIds'];
  pinMinutesAgo: number | null;
  renewedMinutesAgo?: number | null;
  shared?: boolean;
  revoked?: boolean;
  expired?: boolean;
  deviceId?: string;
}

/** A real auth.sessions row; returns its token hash. */
async function session(spec: SessionSpec): Promise<string> {
  const hash = hashOf(randomUUID());
  const ago = (m: number | null | undefined) => (m === null || m === undefined ? null : new Date(Date.now() - m * 60_000));
  await t.asAdmin((q) => q(
    `INSERT INTO auth.sessions (token_hash, company_id, user_id, device_id, expires_at, pin_verified_at, step_up_renewed_at, shared, revoked_at)
     VALUES ($1, $2, $3, $4, now() + ($5 || ' hours')::interval, $6, $7, $8, CASE WHEN $9 THEN now() END)`,
    [hash, spec.company.companyId, spec.company.userIds[spec.role ?? 'owner'], spec.deviceId ?? spec.company.deviceId,
      spec.expired ? '-1' : '12', ago(spec.pinMinutesAgo), ago(spec.renewedMinutesAgo), spec.shared ?? false, spec.revoked ?? false],
  ));
  return hash;
}

interface Caller {
  company: SeededCompany;
  role?: keyof SeededCompany['userIds'];
  hash: string;
  ai?: boolean;
  deviceId?: string;
}

/** Runs `sql` as an API request would: context + bound hash, in one transaction; returns 'ok' or the error message. */
async function gate(c: Caller, sql: string, params: unknown[] = []): Promise<string> {
  try {
    await t.asAdmin(async (q) => {
      await q(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', $3, true),
                      set_config('app.pin_session_hash', $4, true), set_config('app.ai_channel', $5, true)`,
        [c.company.userIds[c.role ?? 'owner'], c.company.companyId, c.deviceId ?? c.company.deviceId, c.hash, c.ai ? '1' : '0']);
      await q(sql, params);
    });
    return 'ok';
  } catch (e) {
    return (e as Error).message;
  }
}

const amount = (c: Caller, family: string, centimes: number) => gate(c, 'SELECT app.pin_gate_amount($1, $2::bigint)', [family, centimes]);
const once = (c: Caller) => gate(c, "SELECT app.pin_gate_once('opening')");
const plain = (c: Caller) => gate(c, 'SELECT app.pin_gate()');

async function total(c: SeededCompany, role: keyof SeededCompany['userIds'], family: string): Promise<number> {
  const r = await t.asAdmin((q) => q<{ n: string }>(
    `SELECT coalesce(sum(total_centimes), 0)::text AS n FROM public.pin_free_totals WHERE company_id = $1 AND user_id = $2 AND family = $3`,
    [c.companyId, c.userIds[role], family]));
  return Number(r[0]!.n);
}
async function renewedAt(hash: string): Promise<Date | null> {
  const r = await t.asAdmin((q) => q<{ at: Date | null }>('SELECT step_up_renewed_at AS at FROM auth.sessions WHERE token_hash = $1', [hash]));
  return r[0]!.at;
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier PIN');
  B = await seedCompany(t, 'Atelier PIN B');
  // A personal phone (device secret) and a login for every person, so auth.session_context knows the sessions and the
  // window renewal (auth.renew_step_up) is visible.
  await t.asAdmin(async (q) => {
    for (const co of [A, B]) {
      await q('INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop) VALUES ($1, $2, false) ON CONFLICT DO NOTHING', [co.deviceId, hashOf(co.deviceId)]);
      await q('INSERT INTO auth.credentials (user_id) SELECT m.user_id FROM memberships m WHERE m.company_id = $1 ON CONFLICT DO NOTHING', [co.companyId]);
    }
  });
});
afterAll(async () => {
  await t?.db.close();
});

describe('app.pin_threshold', () => {
  it('holds every family in centimes (lead decisions 2026-12-04); an unknown family is refused', async () => {
    const rows = await t.asAdmin((q) => q<{ f: string; v: string }>(
      `SELECT f, app.pin_threshold(f)::text AS v FROM unnest($1::text[]) f`,
      [['supplier_payment', 'cash_move', 'expense', 'staff_advance', 'cash_count', 'scrap', 'credit_note', 'customer_payment_undo', 'stock_adjust', 'customer_credit', 'customer_refund']]));
    expect(Object.fromEntries(rows.map((r) => [r.f, Number(r.v)]))).toEqual({
      supplier_payment: 1_000_000, cash_move: 1_000_000, expense: 200_000, staff_advance: 200_000, cash_count: 200_000,
      scrap: 200_000, credit_note: 500_000, customer_payment_undo: 500_000, stock_adjust: 500_000, customer_credit: 5_000_000,
      customer_refund: 500_000, // 1601: money out to a customer, lower than supplier_payment
    });
    await expect(t.asAdmin((q) => q("SELECT app.pin_threshold('nope')"))).rejects.toThrow('pin_family_unknown');
  });

  it('app_user can execute none of the gate objects nor touch their tables', async () => {
    const rows = await t.asAdmin((q) => q<{ name: string; exec: boolean }>(
      `SELECT p.proname AS name, has_function_privilege('app_user', p.oid, 'EXECUTE') AS exec
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app' AND p.proname IN ('pin_threshold', '_pin_ai', '_pin_session_ok', '_pin_operator', 'pin_gate',
                                                  'pin_gate_amount', 'pin_gate_once', '_pin_stock_value')
        ORDER BY 1`));
    expect(rows).toEqual(['_pin_ai', '_pin_operator', '_pin_session_ok', '_pin_stock_value', 'pin_gate', 'pin_gate_amount', 'pin_gate_once', 'pin_threshold']
      .map((name) => ({ name, exec: false })));
    const tables = await t.asAdmin((q) => q<{ t: string; any: boolean }>(
      `SELECT x AS t, has_table_privilege('app_user', ('public.' || x)::regclass, 'SELECT,INSERT,UPDATE,DELETE') AS any
         FROM unnest(ARRAY['pin_free_totals', 'pin_grants']) x`));
    expect(tables).toEqual([{ t: 'pin_free_totals', any: false }, { t: 'pin_grants', any: false }]);
  });
});

describe('fresh: only the caller\'s own live, personal session with a PIN in the last 60 minutes', () => {
  it('a PIN typed now passes app.pin_gate and renews the window; 61 minutes ago or never -> pin_required', async () => {
    const fresh = await session({ company: A, pinMinutesAgo: 0 });
    expect(await plain({ company: A, hash: fresh })).toBe('ok');
    expect(await renewedAt(fresh)).not.toBeNull();
    expect(await plain({ company: A, hash: await session({ company: A, pinMinutesAgo: 61 }) })).toBe('pin_required');
    expect(await plain({ company: A, hash: await session({ company: A, pinMinutesAgo: null }) })).toBe('pin_required');
    // a renewal inside the window counts (the 60-minute sliding window)
    expect(await plain({ company: A, hash: await session({ company: A, pinMinutesAgo: 90, renewedMinutesAgo: 10 }) })).toBe('ok');
  });

  it('a shared (face-login) session follows the executor rule: PIN typed now is fresh, aged 61 minutes is not', async () => {
    expect(await plain({ company: A, hash: await session({ company: A, pinMinutesAgo: 0, shared: true }) })).toBe('ok');
    expect(await plain({ company: A, hash: await session({ company: A, pinMinutesAgo: 61, shared: true }) })).toBe('pin_required');
  });

  it('a forged hash never is fresh: another person, another company, revoked, expired, another device, empty', async () => {
    const owner = await session({ company: A, pinMinutesAgo: 0 });
    expect(await plain({ company: A, role: 'ventes', hash: owner })).toBe('pin_required');          // another person's session
    expect(await plain({ company: B, hash: owner })).toBe('pin_required');                         // another company
    expect(await plain({ company: A, hash: await session({ company: A, pinMinutesAgo: 0, revoked: true }) })).toBe('pin_required');
    expect(await plain({ company: A, hash: await session({ company: A, pinMinutesAgo: 0, expired: true }) })).toBe('pin_required');
    expect(await plain({ company: A, hash: owner, deviceId: randomUUID() })).toBe('pin_required');  // another device
    expect(await plain({ company: A, hash: '' })).toBe('pin_required');                            // a connector / MCP session
    expect(await plain({ company: A, hash: 'f'.repeat(64) })).toBe('pin_required');                // no such session
  });
});

describe('the AI channel and connectors: never', () => {
  it('app.ai_channel = 1: every gate refuses at 1 centime, with a fresh PIN and with a valid ONCE grant', async () => {
    const fresh = await session({ company: A, role: 'finance', pinMinutesAgo: 0 });
    expect(await once({ company: A, role: 'finance', hash: fresh })).toBe('ok'); // the grant exists now
    const ai: Caller = { company: A, role: 'finance', hash: fresh, ai: true };
    for (const family of ['supplier_payment', 'cash_move', 'expense', 'staff_advance', 'cash_count', 'scrap', 'credit_note', 'customer_payment_undo', 'stock_adjust', 'customer_refund']) {
      expect([family, await amount(ai, family, 1)]).toEqual([family, 'pin_required']);
    }
    expect(await once(ai)).toBe('pin_required');
    expect(await plain(ai)).toBe('pin_required');
  });

  it('a connector device session is refused like the AI channel, even with a PIN time on its row', async () => {
    const [d] = await t.asAdmin((q) => q<{ id: string }>(
      `INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by, kind) VALUES ($1, 'Connecteur', $2, $2, 'connector') RETURNING id::text AS id`,
      [A.companyId, A.userIds.owner]));
    const hash = await session({ company: A, pinMinutesAgo: 0, deviceId: d!.id });
    const c: Caller = { company: A, hash, deviceId: d!.id };
    expect(await amount(c, 'expense', 1)).toBe('pin_required');
    expect(await once(c)).toBe('pin_required');
    expect(await plain(c)).toBe('pin_required');
  });
});

describe('AMOUNT: strictly above the threshold, and the day\'s PIN-free total', () => {
  it('at the threshold without a PIN passes; one centime above -> pin_required; above with a fresh PIN passes and renews; below with a fresh PIN neither renews nor counts', async () => {
    const stale = await session({ company: A, role: 'achats', pinMinutesAgo: null });
    expect(await amount({ company: A, role: 'achats', hash: stale }, 'scrap', 200_001)).toBe('pin_required');
    expect(await total(A, 'achats', 'scrap')).toBe(0);
    expect(await amount({ company: A, role: 'achats', hash: stale }, 'scrap', 200_000)).toBe('ok');
    expect(await total(A, 'achats', 'scrap')).toBe(200_000);

    const fresh = await session({ company: A, role: 'magasin', pinMinutesAgo: 5 });
    expect(await amount({ company: A, role: 'magasin', hash: fresh }, 'scrap', 1_000)).toBe('ok');
    expect(await renewedAt(fresh)).toBeNull();
    expect(await total(A, 'magasin', 'scrap')).toBe(0);
    expect(await amount({ company: A, role: 'magasin', hash: fresh }, 'scrap', 200_001)).toBe('ok');
    expect(await renewedAt(fresh)).not.toBeNull();
    expect(await total(A, 'magasin', 'scrap')).toBe(0);
  });

  it('the daily total: small amounts pass until the total would cross; a refusal adds nothing; the next day starts again; families and people are apart; a negative amount counts by its size', async () => {
    const h = await session({ company: A, role: 'finance', pinMinutesAgo: null });
    const c: Caller = { company: A, role: 'finance', hash: h };
    for (let i = 0; i < 4; i++) expect(await amount(c, 'expense', 50_000)).toBe('ok');  // 2 000 DH exactly
    expect(await total(A, 'finance', 'expense')).toBe(200_000);
    expect(await amount(c, 'expense', 1)).toBe('pin_required');                       // 2 000,01 DH
    expect(await total(A, 'finance', 'expense')).toBe(200_000);                      // the 401 added nothing
    expect(await amount(c, 'cash_count', -150_000)).toBe('ok');                        // another family, |-1 500 DH|
    expect(await amount(c, 'cash_count', -60_000)).toBe('pin_required');               // 1 500 + 600 > 2 000
    expect(await total(A, 'finance', 'cash_count')).toBe(150_000);
    // another person of the same company has a total of his own
    const other = await session({ company: A, role: 'ventes', pinMinutesAgo: null });
    expect(await amount({ company: A, role: 'ventes', hash: other }, 'expense', 200_000)).toBe('ok');
    // the clock moves to the next Casablanca day: yesterday's total no longer counts
    await t.asAdmin((q) => q('UPDATE public.pin_free_totals SET day = day - 1 WHERE company_id = $1 AND user_id = $2', [A.companyId, A.userIds.finance]));
    expect(await amount(c, 'expense', 200_000)).toBe('ok');
    expect(await amount(c, 'expense', 1)).toBe('pin_required');
    // a fresh PIN: any amount passes and nothing is counted
    const fresh = await session({ company: A, role: 'finance', pinMinutesAgo: 1 });
    expect(await amount({ company: A, role: 'finance', hash: fresh }, 'expense', 9_000_000)).toBe('ok');
    expect(await total(A, 'finance', 'expense')).toBe(400_000);
  });

  it('the day is the Casablanca date (app.today)', async () => {
    const h = await session({ company: B, pinMinutesAgo: null });
    expect(await amount({ company: B, hash: h }, 'credit_note', 10)).toBe('ok');
    const r = await t.asAdmin((q) => q<{ ok: boolean }>(
      `SELECT day = (now() AT TIME ZONE 'Africa/Casablanca')::date AS ok FROM public.pin_free_totals WHERE company_id = $1 AND family = 'credit_note'`, [B.companyId]));
    expect(r).toEqual([{ ok: true }]);
  });
});

describe('ONCE: the first opening op asks the PIN, then 7 days free for that person', () => {
  it('no PIN -> refused; with PIN -> passes and stores the grant; 2 hours later without a fresh PIN -> passes; day 8 -> refused; another person / a no-PIN shop session -> refused; a shared session with a fresh PIN passes', async () => {
    const role = 'chef_chantier' as const;
    const stale = await session({ company: B, role, pinMinutesAgo: 130 });
    expect(await once({ company: B, role, hash: stale })).toBe('pin_required');
    const fresh = await session({ company: B, role, pinMinutesAgo: 0 });
    expect(await once({ company: B, role, hash: fresh })).toBe('ok');
    expect(await renewedAt(fresh)).not.toBeNull();
    // 2 hours later (the grant moved back 2 hours), the PIN long expired: free
    await t.asAdmin((q) => q("UPDATE public.pin_grants SET granted_at = now() - interval '2 hours' WHERE company_id = $1 AND user_id = $2", [B.companyId, B.userIds[role]]));
    expect(await once({ company: B, role, hash: stale })).toBe('ok');
    // another person of the company has no grant; a shop account session (no PIN ever) of the same person never uses it
    expect(await once({ company: B, role: 'ventes', hash: await session({ company: B, role: 'ventes', pinMinutesAgo: 130 }) })).toBe('pin_required');
    expect(await once({ company: B, role, hash: await session({ company: B, role, pinMinutesAgo: null, shared: true }) })).toBe('pin_required');
    // a shared session whose person typed the PIN now passes and stores the grant
    const sharedFresh = await session({ company: B, role: 'ventes', pinMinutesAgo: 0, shared: true });
    expect(await once({ company: B, role: 'ventes', hash: sharedFresh })).toBe('ok');
    // the grant is stored: the same person, PIN long expired, now passes without one
    expect(await once({ company: B, role: 'ventes', hash: await session({ company: B, role: 'ventes', pinMinutesAgo: 130 }) })).toBe('ok');
    expect(await once({ company: B, role, hash: '' })).toBe('pin_required');
    // day 8
    await t.asAdmin((q) => q("UPDATE public.pin_grants SET granted_at = now() - interval '7 days 1 minute' WHERE company_id = $1 AND user_id = $2", [B.companyId, B.userIds[role]]));
    expect(await once({ company: B, role, hash: stale })).toBe('pin_required');
    // a new PIN: a new grant
    expect(await once({ company: B, role, hash: await session({ company: B, role, pinMinutesAgo: 0 }) })).toBe('ok');
    expect(await once({ company: B, role, hash: stale })).toBe('ok');
  });
});

describe('the operator switch (seed CLI, test harness): a superuser / BYPASSRLS login only', () => {
  it('app.pin_operator = on lets the superuser test login through; an API-like login (NOBYPASSRLS) setting it is still asked the PIN', async () => {
    const { customer } = await seedPartners(t, A);
    const ctx = { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId };
    const hold = (on: boolean) => t.asUser(ctx, (q) => q('SELECT app.set_customer_credit_hold($1, $2, $3)', [customer, on, 'Impayés']));
    await hold(true);
    await hold(false); // asUser = the operator switch on a superuser login: lifting passes
    await hold(true);
    const login = `pin_probe_${randomUUID().slice(0, 8)}`;
    await t.asAdmin((q) => q(`CREATE ROLE ${login} LOGIN NOSUPERUSER NOBYPASSRLS`));
    await t.asAdmin((q) => q(`GRANT app_user TO ${login}`));
    const probe = await t.asAdmin(async (q) => {
      await q(`SET LOCAL SESSION AUTHORIZATION ${login}`);
      await q('SET LOCAL ROLE app_user');
      await q(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', $3, true),
                      set_config('app.pin_operator', 'on', true)`, [A.userIds.owner, A.companyId, A.deviceId]);
      return q('SELECT app.set_customer_credit_hold($1, false, $2)', [customer, 'Payé']).then(() => 'ok', (e: Error) => e.message);
    });
    expect(probe).toBe('pin_required');
  });
});
