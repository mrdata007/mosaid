// 1580 at the database: the customer portal's code limits (10 codes per contact per 24 h, a pause after 10 wrong codes in
// an hour, answers shaped as today) and the PIN-gated bodies no longer callable by app_user (only through their _once
// wrappers). The Débloquer maintenant cap is in lockout-recovery.test.ts. Fictitious companies and contacts only.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

let t: TestDb;
let A: InvoicingCo;
let portalCode = '';
let seq = 0;

async function asPortal<T>(fn: (q: TestDb['db']['query']) => Promise<T>): Promise<T> {
  await t.db.exec('BEGIN');
  try {
    await t.db.exec('SET LOCAL ROLE app_portal');
    const res = await fn(t.db.query.bind(t.db));
    await t.db.exec('COMMIT');
    return res;
  } catch (err) {
    await t.db.exec('ROLLBACK');
    throw err;
  }
}

type Req = Record<string, unknown>;
const request = async (email: string, tag = `c${seq++}`) => {
  const code = sha256(`code-${tag}`);
  const link = sha256(`link-${tag}`);
  const r = (
    await asPortal((q) => q<{ r: Req }>('SELECT portal.request_code($1, $2, $3, $4) AS r', [portalCode, email, code, link]))
  )[0]!.r;
  return { r, code, link };
};
const verify = async (email: string, codeHash: string) =>
  (
    await asPortal((q) =>
      q<{ r: Req }>('SELECT portal.verify_code($1, $2, $3, $4) AS r', [portalCode, email, codeHash, sha256(`sess-${seq++}`)]),
    )
  )[0]!.r;
const redeem = async (linkHash: string) =>
  (await asPortal((q) => q<{ r: Req }>('SELECT portal.redeem_link($1, $2, $3) AS r', [portalCode, linkHash, sha256(`sess-${seq++}`)])))[0]!
    .r;
const wrong = async (email: string, n: number) => {
  for (let i = 0; i < n; i++) expect(await verify(email, sha256(`wrong-${seq++}`))).toEqual({ ok: false, unavailable: false });
};

/**
 * A portal contact of a new customer of A (fictitious), invited 2 days ago (codes moved back in time below stay after
 * the invitation; 1580 counts only the codes since the latest one).
 */
async function contact(email: string): Promise<string> {
  const cust = (
    await t.asUser(A.as('owner'), (q) =>
      q<{ id: string }>(`SELECT app.create_customer($1, 'test/customer.jpg', '{}'::jsonb)::text AS id`, [`Client ${email}`]),
    )
  )[0]!.id;
  await t.asUser(A.as('owner'), (q) => q(`SELECT app.portal_contact_invite($1::uuid, 'Contact', $2, 'fr')`, [cust, email]));
  return (
    await t.asAdmin((q) =>
      q<{ id: string }>(`UPDATE public.portal_contacts SET invited_at = now() - interval '2 days' WHERE email = $1 RETURNING id::text AS id`, [
        email,
      ]),
    )
  )[0]!.id;
}
const customerOf = async (contactId: string) =>
  (await t.asAdmin((q) => q<{ c: string }>('SELECT customer_id::text AS c FROM public.portal_contacts WHERE id = $1', [contactId])))[0]!.c;
const reinvite = async (contactId: string, email: string) => {
  const cust = await customerOf(contactId);
  await t.asUser(A.as('owner'), (q) => q(`SELECT app.portal_contact_invite($1::uuid, 'Contact', $2, 'fr')`, [cust, email]));
};
/** Moves this contact's codes back in time (the clock cannot be moved in a test). */
const age = (contactId: string, interval: string) =>
  t.asAdmin((q) =>
    q(`UPDATE portal.login_codes SET created_at = created_at - $2::interval, expires_at = expires_at - $2::interval WHERE contact_id = $1`, [
      contactId,
      interval,
    ]),
  );

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'Atlas Portail (fictif)', { live: true });
  await t.asUser(A.as('owner'), (q) => q('SELECT app.set_customer_portal(true)'));
  portalCode = (await t.asAdmin((q) => q<{ c: string }>('SELECT portal_code AS c FROM public.companies WHERE id = $1', [A.co.companyId])))[0]!
    .c;
});
afterAll(async () => {
  await t.db.close();
});

describe('1580 portal codes: a pause after 10 wrong codes in an hour', () => {
  it('the right code still works after a few wrong ones (legit flow unchanged)', async () => {
    await contact('ok@client.ma');
    const a = await request('ok@client.ma');
    expect(a.r.send).toBe(true);
    await wrong('ok@client.ma', 3);
    expect(await verify('ok@client.ma', a.code)).toMatchObject({ ok: true, unavailable: false });
  });

  it('10 wrong -> no new code, the right code refused, answers shaped as an unknown e-mail / the hourly limit; the link still works; an hour later all is back', async () => {
    const id = await contact('pause@client.ma');
    const c1 = await request('pause@client.ma');
    expect(c1.r.send).toBe(true);
    await wrong('pause@client.ma', 5); // c1 burned (5 tries)
    const c2 = await request('pause@client.ma');
    expect(c2.r.send).toBe(true);
    await wrong('pause@client.ma', 4); // 9 wrong in the hour
    const c3 = await request('pause@client.ma'); // still allowed (9 < 10); c2 is invalidated
    expect(c3.r.send).toBe(true);
    await wrong('pause@client.ma', 1); // 10 wrong in the hour: paused

    // The right, live code (1 try used of 5) is refused, with the very answer of a wrong code / an unknown e-mail.
    const paused = await verify('pause@client.ma', c3.code);
    const unknown = await verify('nobody@client.ma', c3.code);
    expect(paused).toEqual({ ok: false, unavailable: false });
    expect(paused).toEqual(unknown);
    // No new code: the same answer as the hourly limit.
    const c4 = await request('pause@client.ma');
    expect(c4.r).toEqual({ send: false, unavailable: false, rateLimited: true });
    // The paused try did not count a try on c3 (still 1).
    expect(
      (await t.asAdmin((q) => q<{ a: number }>('SELECT attempts AS a FROM portal.login_codes WHERE code_hash = $1', [c3.code])))[0]!.a,
    ).toBe(1);

    // The one-time link (cannot be guessed) still lets the real customer in.
    expect(await redeem(c3.link)).toMatchObject({ ok: true, unavailable: false });

    // An hour later: a new code, and the right one opens a session.
    await age(id, '61 minutes');
    const c5 = await request('pause@client.ma');
    expect(c5.r.send).toBe(true);
    expect(await verify('pause@client.ma', c5.code)).toMatchObject({ ok: true });
  });

  it('an unknown e-mail: same answers as before 1580', async () => {
    expect((await request('ghost@client.ma')).r).toEqual({ send: false, unavailable: false });
    expect(await verify('ghost@client.ma', sha256('x'))).toEqual({ ok: false, unavailable: false });
  });
});

describe('1580 portal codes: at most 10 per contact in 24 hours', () => {
  it('10 codes in 24 h (none in the last hour) -> no 11th, shaped as the hourly limit; one older than 24 h frees a place', async () => {
    const id = await contact('daily@client.ma');
    // 5 codes now (the hourly limit), moved 2 h back; 5 more; moved back again: 10 codes in 24 h, none in the last hour.
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 5; i++) expect((await request('daily@client.ma')).r.send).toBe(true);
      await age(id, '2 hours');
    }
    const n = (
      await t.asAdmin((q) =>
        q<{ n: number }>(`SELECT count(*)::int AS n FROM portal.login_codes WHERE contact_id = $1 AND kind = 'code'`, [id]),
      )
    )[0]!.n;
    expect(n).toBe(10);
    expect((await request('daily@client.ma')).r).toEqual({ send: false, unavailable: false, rateLimited: true });
    // The oldest 5 leave the 24 h window: codes again.
    await t.asAdmin((q) =>
      q(
        `UPDATE portal.login_codes SET created_at = created_at - interval '21 hours', expires_at = expires_at - interval '21 hours'
          WHERE contact_id = $1 AND created_at < now() - interval '3 hours'`,
        [id],
      ),
    );
    const again = await request('daily@client.ma');
    expect(again.r.send).toBe(true);
    expect(await verify('daily@client.ma', again.code)).toMatchObject({ ok: true });
  });

  it('the hourly limit is unchanged: the 6th code in an hour -> rateLimited', async () => {
    await contact('hourly@client.ma');
    for (let i = 0; i < 5; i++) expect((await request('hourly@client.ma')).r.send).toBe(true);
    expect((await request('hourly@client.ma')).r).toEqual({ send: false, unavailable: false, rateLimited: true });
  });
});

describe('1580 portal codes: the company unblocks its customer by inviting him again', () => {
  it('paused by a stranger -> the invitation sent again -> a code at once, and the right code opens a session', async () => {
    const id = await contact('stranger@client.ma');
    await request('stranger@client.ma');
    await wrong('stranger@client.ma', 5);
    await request('stranger@client.ma');
    await wrong('stranger@client.ma', 5); // 10 wrong in the hour: paused
    expect((await request('stranger@client.ma')).r).toEqual({ send: false, unavailable: false, rateLimited: true });
    await reinvite(id, 'stranger@client.ma');
    const c = await request('stranger@client.ma');
    expect(c.r.send).toBe(true);
    expect(await verify('stranger@client.ma', c.code)).toMatchObject({ ok: true });
  });

  it('10 codes in 24 h -> revoked and invited again -> codes again; the hourly limit still holds', async () => {
    const id = await contact('capped@client.ma');
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 5; i++) expect((await request('capped@client.ma')).r.send).toBe(true);
      await age(id, '2 hours');
    }
    expect((await request('capped@client.ma')).r).toEqual({ send: false, unavailable: false, rateLimited: true });
    await t.asUser(A.as('owner'), (q) => q('SELECT app.portal_contact_revoke($1::uuid)', [id]));
    expect((await request('capped@client.ma')).r).toEqual({ send: false, unavailable: false }); // revoked = unknown
    await reinvite(id, 'capped@client.ma');
    for (let i = 0; i < 5; i++) expect((await request('capped@client.ma')).r.send).toBe(true);
    expect((await request('capped@client.ma')).r).toEqual({ send: false, unavailable: false, rateLimited: true }); // 1252 hourly
  });
});

describe('1580 PIN-gated bodies: only through their _once wrappers', () => {
  const BODIES = [
    'app.add_customer_open_item(uuid,text,bigint,date,date)',
    'app.add_supplier_open_item(uuid,text,text,bigint,date,date)',
    'app.cancel_delivery_note(uuid,text)',
    'app.cancel_receipt(uuid,text)',
  ];
  const WRAPPERS = [
    'app.add_customer_open_item_once(uuid,uuid,text,bigint,date,date)',
    'app.add_supplier_open_item_once(uuid,uuid,text,text,bigint,date,date)',
    'app.cancel_delivery_note_once(uuid,uuid,text)',
    'app.cancel_receipt_once(uuid,uuid,text)',
    'app.cancel_direct_receipt_once(uuid,uuid,text)',
  ];

  it('app_user may not execute the bodies; the wrappers (definer, app_owner) still may', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ f: string; user_x: boolean; owner_x: boolean; definer: boolean; owner: string }>(
        `SELECT f, has_function_privilege('app_user', f, 'EXECUTE') AS user_x,
                has_function_privilege('app_owner', f, 'EXECUTE') AS owner_x,
                p.prosecdef AS definer, pg_get_userbyid(p.proowner) AS owner
           FROM unnest($1::text[]) f JOIN pg_proc p ON p.oid = f::regprocedure`,
        [[...BODIES, ...WRAPPERS]],
      ),
    );
    for (const r of rows) {
      expect(r.user_x, r.f).toBe(!BODIES.includes(r.f));
      expect(r.owner_x, r.f).toBe(true);
      expect(r.owner, r.f).toBe('app_owner');
    }
    for (const w of WRAPPERS) expect(rows.find((r) => r.f === w)!.definer, w).toBe(true);
  });

  it('a direct call as app_user -> permission denied; the wrapper asks the PIN without a session and works with it (operator)', async () => {
    await expect(
      t.asUser(A.as('owner'), (q) => q(`SELECT app.add_customer_open_item($1, 'DIRECT-1', 100, current_date - 1, current_date)`, [A.p.customer])),
    ).rejects.toThrow(/permission denied/i);
    await expect(
      t.asUser(A.as('owner'), (q) =>
        q(`SELECT app.add_supplier_open_item($1, 'DIRECT-2', 'F-1', 100, current_date - 1, current_date)`, [A.p.supplier]),
      ),
    ).rejects.toThrow(/permission denied/i);
    await expect(
      t.asUser(A.as('owner'), (q) => q(`SELECT app.cancel_receipt(gen_random_uuid(), 'x')`)),
    ).rejects.toThrow(/permission denied/i);
    await expect(
      t.asUser(A.as('owner'), (q) => q(`SELECT app.cancel_delivery_note(gen_random_uuid(), 'x')`)),
    ).rejects.toThrow(/permission denied/i);
    // Like an API request with no PIN session: the wrapper's gate refuses.
    await expect(
      t.asUser({ ...A.as('owner'), pinSessionHash: '' }, (q) =>
        q(`SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, 'GATED-1', 100, current_date - 1, current_date)`, [A.p.customer]),
      ),
    ).rejects.toThrow('pin_required');
    const id = (
      await t.asUser(A.as('owner'), (q) =>
        q<{ id: string }>(`SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, 'GATED-1', 100, current_date - 1, current_date)::text AS id`, [
          A.p.customer,
        ]),
      )
    )[0]!.id;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
  });
});
