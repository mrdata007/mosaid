// 1593: app.post_credit_note and app.record_supplier_payment are no longer callable by app_user, so the PIN gate of
// credit_notes.post (credit_note, 5 000 DH TTC) and supplier_payments.record (supplier_payment, 10 000 DH), which 1320
// placed in their _once wrappers, cannot be skipped. Same class as 1580 part 3. Fictitious companies only.
//   - privileges: the two bodies are not executable by app_user; the wrappers are (definer, app_owner, fixed search_path)
//   - a direct call as app_user is refused (permission denied), even with a fresh PIN and even in operator mode
//   - through the wrapper, as an API request: above the threshold without a PIN -> pin_required (the code every AMOUNT
//     op uses); with the caller's own fresh PIN -> done; another person's or another company's PIN never counts
//   - at the threshold without a PIN still passes (the PIN stays rare: nothing new is asked)
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let A: InvoicingCo;
let B: InvoicingCo;

const hashOf = (s: string) => createHash('sha256').update(s).digest('hex');

const BODIES = [
  'app.post_credit_note(uuid)',
  'app.record_supplier_payment(uuid,app.payment_method,bigint,date,jsonb,uuid,jsonb,text,uuid,uuid)',
];
const WRAPPERS = [
  'app.post_credit_note_once(uuid,uuid)',
  'app.record_supplier_payment_once(uuid,uuid,app.payment_method,bigint,date,jsonb,uuid,jsonb,uuid)',
  'app.record_supplier_payment_noted(uuid,uuid,app.payment_method,bigint,date,jsonb,uuid,jsonb,uuid)',
];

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

async function outcome(ctx: UserCtx, sql: string, params: unknown[]): Promise<string> {
  try {
    await t.asUser(ctx, (q) => q(sql, params));
    return 'ok';
  } catch (e) {
    return (e as Error).message;
  }
}

/** A posted 12 000 DH TTC service invoice and a draft credit note of all of it (12 000 DH TTC, above 5 000 DH). */
async function draftCreditNote(c: InvoicingCo, ttcHt = 1_000_000): Promise<string> {
  const office = c.as('office');
  const inv = (
    await t.asUser(office, (q) =>
      q<{ v: string }>('SELECT app.create_invoice($1, $2::jsonb, $3::date, $4::date)::text AS v', [
        c.p.customer, JSON.stringify([serviceLine(ttcHt, 'Pose PIN')]), '2026-12-01', '2026-12-31',
      ]),
    )
  )[0]!.v;
  await approveInvoiceText(t, c, inv);
  await t.asUser(office, (q) => q('SELECT app.post_invoice($1, NULL)', [inv]));
  const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv])))[0]!.id;
  return (
    await t.asUser(office, (q) =>
      q<{ v: string }>('SELECT app.create_credit_note($1, $2::jsonb, $3::date)::text AS v', [inv, JSON.stringify([{ invoice_line_id: line, qty: 1 }]), '2026-12-02']),
    )
  )[0]!.v;
}

const statusOf = async (id: string) =>
  (await t.asAdmin((q) => q<{ s: string }>('SELECT status::text AS s FROM invoices WHERE id = $1', [id])))[0]!.s;

const postCredit = (ctx: UserCtx, cn: string) => outcome(ctx, 'SELECT app.post_credit_note_once($1, $2)', [randomUUID(), cn]);
const paySupplier = (ctx: UserCtx, c: InvoicingCo, centimes: number) =>
  outcome(ctx, `SELECT app.record_supplier_payment_once($1, $2, 'transfer', $3::bigint, '2026-12-03', '{}'::jsonb, NULL, '[]'::jsonb)`, [
    randomUUID(), c.p.supplier, centimes,
  ]);

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'Atelier Avoir PIN');
  B = await seedInvoicing(t, 'Atelier Avoir PIN B');
  await t.asAdmin(async (q) => {
    for (const c of [A, B]) {
      await q('INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop) VALUES ($1, $2, false) ON CONFLICT DO NOTHING', [
        c.co.deviceId, hashOf(c.co.deviceId),
      ]);
      await q('INSERT INTO auth.credentials (user_id) SELECT m.user_id FROM memberships m WHERE m.company_id = $1 ON CONFLICT DO NOTHING', [c.co.companyId]);
    }
  });
});
afterAll(async () => {
  await t?.db.close();
});

describe('1593 privileges: the bodies only through their gated wrappers', () => {
  it('app_user may not execute the two bodies; the wrappers (definer, app_owner, fixed search_path) still may', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ f: string; user_x: boolean; public_x: boolean; owner_x: boolean; definer: boolean; owner: string; path: boolean }>(
        `SELECT f, has_function_privilege('app_user', f, 'EXECUTE') AS user_x,
                EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                         WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_x,
                has_function_privilege('app_owner', f, 'EXECUTE') AS owner_x,
                p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS owner,
                EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%') AS path
           FROM unnest($1::text[]) f JOIN pg_proc p ON p.oid = f::regprocedure`,
        [[...BODIES, ...WRAPPERS]],
      ),
    );
    expect(rows).toHaveLength(BODIES.length + WRAPPERS.length);
    for (const r of rows) {
      expect(r.user_x, r.f).toBe(!BODIES.includes(r.f));
      expect(r.public_x, r.f).toBe(false);
      expect(r.owner_x, r.f).toBe(true);
      expect(r.owner, r.f).toBe('app_owner');
      expect(r.path, r.f).toBe(true);
      // _noted (the registry's entry for supplier_payments.record) is an invoker SQL function over the _once wrapper.
      if (!r.f.startsWith('app.record_supplier_payment_noted(')) expect(r.definer, r.f).toBe(true);
    }
  });

  it('a direct call as app_user is refused, in operator mode and with a fresh PIN alike; nothing is written', async () => {
    const cn = await draftCreditNote(A);
    const fresh = await session(A, 'office', 0);
    for (const ctx of [A.as('office'), api(A, 'office', fresh)]) {
      expect(await outcome(ctx, 'SELECT app.post_credit_note($1)', [cn])).toMatch(/permission denied/i);
      expect(
        await outcome(ctx, `SELECT app.record_supplier_payment($1, 'transfer', 5000000, '2026-12-03')`, [A.p.supplier]),
      ).toMatch(/permission denied/i);
    }
    expect(await statusOf(cn)).toBe('draft');
  });
});

describe('1593 credit_notes.post: the 5 000 DH gate cannot be skipped', () => {
  it('no PIN -> pin_required; another person\'s or another company\'s fresh PIN -> pin_required; own fresh PIN -> posted', async () => {
    const cn = await draftCreditNote(A);
    expect(await postCredit(api(A, 'office', ''), cn)).toBe('pin_required');
    expect(await postCredit(api(A, 'office', await session(A, 'office', 61)), cn)).toBe('pin_required'); // 61 minutes: stale
    expect(await postCredit(api(A, 'office', await session(A, 'owner', 0)), cn)).toBe('pin_required'); // another person
    expect(await postCredit(api(A, 'office', await session(B, 'office', 0)), cn)).toBe('pin_required'); // another company
    expect(await statusOf(cn)).toBe('draft');
    expect(await postCredit(api(A, 'office', await session(A, 'office', 0)), cn)).toBe('ok');
    expect(await statusOf(cn)).toBe('posted');
  });

  it('at or below 5 000 DH TTC no PIN is asked (the PIN stays rare)', async () => {
    const cn = await draftCreditNote(A, 400_000); // 4 800 DH TTC
    expect(await postCredit(api(A, 'office', ''), cn)).toBe('ok');
    expect(await statusOf(cn)).toBe('posted');
  });
});

describe('1593 supplier_payments.record: the 10 000 DH gate cannot be skipped', () => {
  it('no PIN -> pin_required; another person\'s or another company\'s fresh PIN -> pin_required; own fresh PIN -> recorded', async () => {
    const before = await t.asAdmin((q) => q<{ n: string }>(`SELECT count(*)::text AS n FROM payments WHERE company_id = $1 AND direction = 'out'`, [A.co.companyId]));
    expect(await paySupplier(api(A, 'owner', ''), A, 1_000_001)).toBe('pin_required');
    expect(await paySupplier(api(A, 'owner', await session(A, 'office', 0)), A, 1_000_001)).toBe('pin_required'); // another person
    expect(await paySupplier(api(A, 'owner', await session(B, 'owner', 0)), A, 1_000_001)).toBe('pin_required'); // another company
    const mid = await t.asAdmin((q) => q<{ n: string }>(`SELECT count(*)::text AS n FROM payments WHERE company_id = $1 AND direction = 'out'`, [A.co.companyId]));
    expect(mid[0]!.n).toBe(before[0]!.n);
    expect(await paySupplier(api(A, 'owner', await session(A, 'owner', 0)), A, 1_000_001)).toBe('ok');
    expect(await paySupplier(api(B, 'owner', ''), B, 1_000_000)).toBe('ok'); // at the threshold: no PIN
  });
});
