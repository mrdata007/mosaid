// 1457: the lifecycle e-mail outbox. One test per event (the hook on the real table), the dedupe, the gate (test company, no verified
// e-mail, shop account), the params allowlist (no secret can enter), the sender's functions (claim, retry, backoff, expiry), the demo
// lead, and trial_lock_7d in the billing job's due list.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
const sql = <T extends object>(text: string, params: unknown[] = []) => t.db.query<T>(text, params);
const asMailer = async <T extends object>(text: string, params: unknown[] = []): Promise<T[]> => {
  await t.db.exec('BEGIN');
  try {
    await t.db.exec('SET LOCAL ROLE app_mailer');
    const rows = await t.db.query<T>(text, params);
    await t.db.exec('COMMIT');
    return rows;
  } catch (e) {
    await t.db.exec('ROLLBACK');
    throw e;
  }
};

interface Row {
  id: string;
  company_id: string | null;
  user_id: string | null;
  event: string;
  recipient: string;
  recipient_name: string;
  lang: string;
  params: Record<string, string | number>;
  status: string;
  attempts: number;
  dedupe_key: string;
}
// The login-path hooks only note a candidate; the sender's app.lifecycle_promote turns candidates into outbox rows.
const settle = () => asMailer(`SELECT app.lifecycle_promote(1000)`);
const rows = async (event: string, company?: string) => {
  await settle();
  return sql<Row>(`SELECT * FROM app.lifecycle_event_outbox WHERE event = $1 AND ($2::uuid IS NULL OR company_id = $2) ORDER BY created_at, id`, [event, company ?? null]);
};

let seq = 0;
async function company(opts: { test?: boolean; email?: boolean; verified?: boolean; lang?: 'fr' | 'ar' } = {}) {
  const co = await seedCompany(t, `Lifecycle ${++seq} SARL`);
  const owner = co.userIds.owner;
  if (opts.email !== false) {
    await sql(`INSERT INTO auth.credentials (user_id, email, email_verified_at) VALUES ($1, $2, $3)`, [
      owner, `owner${seq}-${randomUUID().slice(0, 6)}@mosaid.test`, (opts.verified ?? true) ? new Date().toISOString() : null,
    ]);
  }
  if (opts.lang) await sql(`UPDATE public.users SET preferred_language = $2 WHERE id = $1`, [owner, opts.lang]);
  if (opts.test) await sql(`INSERT INTO app.test_companies (company_id) VALUES ($1)`, [co.companyId]);
  return { id: co.companyId, owner, userIds: co.userIds as Record<string, string> };
}

async function device(companyId: string, userId: string): Promise<string> {
  const d = await sql<{ id: string }>(
    `INSERT INTO public.enrolled_devices (company_id, label, user_id, enrolled_by) VALUES ($1, 'Navigateur', $2, $2) RETURNING id::text AS id`,
    [companyId, userId],
  );
  return d[0]!.id;
}
async function session(companyId: string, userId: string): Promise<string> {
  const dev = await device(companyId, userId);
  const s = await sql<{ id: string }>(
    `INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at)
     VALUES (encode(sha256(convert_to(gen_random_uuid()::text, 'UTF8')), 'hex'), $1, $2, $3, now() + interval '1 hour') RETURNING id::text AS id`,
    [userId, companyId, dev],
  );
  return s[0]!.id;
}
const authEvent = (companyId: string, userId: string, deviceId: string | null, kind: string, by: string | null = null) =>
  sql(`INSERT INTO auth.events (company_id, user_id, device_id, kind, by_user_id) VALUES ($1, $2, $3, $4, $5)`, [companyId, userId, deviceId, kind, by]);

beforeAll(async () => {
  t = await createTestDb();
}, 240_000);
afterAll(async () => {
  await t.db.close();
});

describe('welcome_first_login and trial_started (first session)', () => {
  it('queues one welcome for the first session only, with NOM and ENTREPRISE, in the person\'s language', async () => {
    const c = await company({ lang: 'ar' });
    await session(c.id, c.owner);
    await session(c.id, c.owner);
    const w = (await rows('welcome_first_login', c.id));
    expect(w).toHaveLength(1);
    expect(w[0]!.lang).toBe('ar');
    expect(w[0]!.status).toBe('pending');
    expect(w[0]!.dedupe_key).toBe(`welcome_first_login:${c.owner}`);
    expect(Object.keys(w[0]!.params).sort()).toEqual(['ENTREPRISE', 'NOM']);
    expect(w[0]!.params.ENTREPRISE).toMatch(/^Lifecycle \d+ SARL$/);
  });

  it('trial_started: once per company, owner only, with the three tips and the guide link', async () => {
    const c = await company();
    await sql(`UPDATE public.companies SET plan_state = 'trial', trial_ends_on = current_date + 30 WHERE id = $1`, [c.id]);
    await session(c.id, c.owner);
    await session(c.id, c.owner);
    const r = await rows('trial_started', c.id);
    expect(r).toHaveLength(1);
    expect(Object.keys(r[0]!.params).sort()).toEqual(['ENTREPRISE', 'GUIDE_URL', 'NOM', 'TIP1_TEXT', 'TIP1_TITLE', 'TIP2_TEXT', 'TIP2_TITLE', 'TIP3_TEXT', 'TIP3_TITLE']);
    expect(r[0]!.params.GUIDE_URL).toBe('https://app.mosaid.ma');
  });

  it('trial_started: not for an active company, not for a company older than 14 days, not for a non-owner', async () => {
    const a = await company();
    await sql(`UPDATE public.companies SET plan_state = 'active' WHERE id = $1`, [a.id]);
    await session(a.id, a.owner);
    expect(await rows('trial_started', a.id)).toHaveLength(0);
    const o = await company();
    await sql(`UPDATE public.companies SET plan_state = 'trial', trial_ends_on = current_date + 30, created_at = now() - interval '20 days' WHERE id = $1`, [o.id]);
    await session(o.id, o.owner);
    expect(await rows('trial_started', o.id)).toHaveLength(0);
    const n = await company();
    await sql(`UPDATE public.companies SET plan_state = 'trial', trial_ends_on = current_date + 30 WHERE id = $1`, [n.id]);
    const other = Object.entries(n.userIds).find(([k]) => k !== 'owner' && k !== 'admin_nobody')![1];
    await sql(`INSERT INTO auth.credentials (user_id, email, email_verified_at) VALUES ($1, $2, now())`, [other, `other${seq}@mosaid.test`]);
    await session(n.id, other);
    expect(await rows('trial_started', n.id)).toHaveLength(0);
    expect(await rows('welcome_first_login', n.id)).toHaveLength(1); // the welcome is for everybody
  });

  it('a person with an earlier session never gets a welcome', async () => {
    const c = await company();
    await session(c.id, c.owner);
    await settle();
    await sql(`DELETE FROM app.lifecycle_event_outbox WHERE company_id = $1`, [c.id]);
    await session(c.id, c.owner);
    expect(await rows('welcome_first_login', c.id)).toHaveLength(0);
  });
});

describe('the gate', () => {
  it('no e-mail, an unverified e-mail and a test company queue nothing', async () => {
    for (const o of [{ email: false }, { verified: false }, { test: true }]) {
      const c = await company(o);
      await session(c.id, c.owner);
      await settle();
      expect(await sql(`SELECT 1 FROM app.lifecycle_event_outbox WHERE company_id = $1`, [c.id])).toHaveLength(0);
    }
  });

  it('a shop account never gets one', async () => {
    const c = await company();
    const shop = await sql<{ id: string }>(`INSERT INTO public.users (display_name, is_shop_account) VALUES ('Boutique', true) RETURNING id::text AS id`);
    await sql(`INSERT INTO public.memberships (company_id, user_id, role_id) SELECT $1, $2, id FROM public.company_roles WHERE company_id = $1 AND NOT is_owner LIMIT 1`, [c.id, shop[0]!.id]).catch(() => undefined);
    const r = await sql<{ ok: boolean }>(`SELECT app._lifecycle_enqueue($1, $2, 'welcome_first_login', 'x:shop', '{}'::jsonb) AS ok`, [c.id, shop[0]!.id]);
    expect(r[0]!.ok).toBe(false);
  });

  it('params are cut to the event\'s allowlist: a password, a PIN, a token or a phone can never enter', async () => {
    const c = await company();
    const r = await sql<{ ok: boolean }>(
      `SELECT app._lifecycle_enqueue($1, $2, 'pin_locked', 'x:allow', $3::jsonb) AS ok`,
      [c.id, c.owner, JSON.stringify({ NOM: 'Ali', LOCK_MINUTES: '15', PASSWORD: 'secret', PIN: '123456', TOKEN: 'abc', PHONE: '+212600000000', ICE: '123', RIB: '1', nested: { a: 1 } })],
    );
    expect(r[0]!.ok).toBe(true);
    const p = (await sql<Row>(`SELECT * FROM app.lifecycle_event_outbox WHERE dedupe_key = 'x:allow'`))[0]!.params;
    expect(p).toEqual({ NOM: 'Ali', LOCK_MINUTES: '15' });
  });

  it('every event kind has an allowlist and none of them names a secret', async () => {
    const kinds = ['welcome_first_login', 'trial_started', 'team_invite', 'payment_received', 'plan_changed', 'plan_chosen_transfer', 'new_device_login', 'pin_locked', 'trial_lock_7d', 'demo_lead'];
    for (const k of kinds) {
      const a = (await sql<{ a: string[] }>(`SELECT app._lifecycle_params_allowed($1) AS a`, [k]))[0]!.a;
      expect(a.length, k).toBeGreaterThan(0);
      // (the demo lead is the prospect's own file: it carries the phone he typed, never an ICE)
      expect(a.filter((x) => /^(password|pin|token|code|ice|secret|rib_full)/i.test(x) || (k !== 'demo_lead' && /phone|tel/i.test(x))), k).toEqual([]);
    }
  });
});

describe('pin_locked', () => {
  it('a worker: the lock minutes; once per hour; an admin: empty minutes', async () => {
    const c = await company();
    const worker = c.owner; // the seeded owner stands for "the person": the lock row decides the minutes
    await sql(`INSERT INTO auth.credentials (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [worker]);
    await sql(`UPDATE auth.credentials SET locked_at = now(), locked_until = now() + interval '30 minutes' WHERE user_id = $1`, [worker]);
    await authEvent(c.id, worker, null, 'locked');
    await authEvent(c.id, worker, null, 'locked'); // the same hour: nothing more
    const r = await rows('pin_locked', c.id);
    expect(r).toHaveLength(1);
    expect(r[0]!.params).toEqual({ NOM: expect.any(String), LOCK_MINUTES: '30' });
    // until unlocked
    await sql(`DELETE FROM app.lifecycle_event_outbox WHERE company_id = $1`, [c.id]);
    await sql(`UPDATE auth.credentials SET locked_until = NULL WHERE user_id = $1`, [worker]);
    await authEvent(c.id, worker, null, 'locked');
    expect((await rows('pin_locked', c.id))[0]!.params.LOCK_MINUTES).toBe('');
  });
});

describe('new_device_login', () => {
  it('not for the first device, one per later device, words only for the device, Western digits for the time', async () => {
    const c = await company({ lang: 'fr' });
    const d1 = await device(c.id, c.owner);
    await authEvent(c.id, c.owner, d1, 'device_enrolled', c.owner);
    expect(await rows('new_device_login', c.id)).toHaveLength(0);
    const d2 = await device(c.id, c.owner);
    await authEvent(c.id, c.owner, d2, 'web_device_by_password');
    await authEvent(c.id, c.owner, d2, 'web_device_by_password');
    const r = await rows('new_device_login', c.id);
    expect(r).toHaveLength(1);
    expect(r[0]!.params.APPAREIL).toBe('navigateur web');
    expect(r[0]!.params.QUAND).toMatch(/^\d{2}\/\d{2}\/\d{4} à \d{2}:\d{2}$/);
    expect(Object.keys(r[0]!.params).sort()).toEqual(['APPAREIL', 'ENTREPRISE', 'NOM', 'QUAND']);
  });

  it('not for the browser of the person\'s own activation', async () => {
    const c = await company();
    const d1 = await device(c.id, c.owner);
    await authEvent(c.id, c.owner, d1, 'device_enrolled', c.owner);
    const d2 = await device(c.id, c.owner);
    await t.db.exec('BEGIN');
    await authEvent(c.id, c.owner, d2, 'web_device_by_password');
    await authEvent(c.id, c.owner, d2, 'account_activated');
    await t.db.exec('COMMIT');
    expect(await rows('new_device_login', c.id)).toHaveLength(0);
  });
});

describe('team_invite', () => {
  it('an access sheet given by a member, to a member with a verified e-mail', async () => {
    const c = await company();
    const member = Object.entries(c.userIds).find(([k]) => k !== 'owner')![1];
    await sql(`INSERT INTO auth.credentials (user_id, email, email_verified_at) VALUES ($1, $2, now())`, [member, `m${seq}@mosaid.test`]);
    await authEvent(c.id, member, null, 'credentials_issued', c.owner);
    await authEvent(c.id, member, null, 'credentials_issued', c.owner);
    const r = await rows('team_invite', c.id);
    expect(r).toHaveLength(1);
    expect(Object.keys(r[0]!.params).sort()).toEqual(['COMPANY_NAME', 'INVITER_NAME', 'MEMBER_NAME', 'ROLE_NAME']);
    expect(r[0]!.user_id).toBe(member);
  });
  it('a sheet of Mosaid staff (no inviter) or a member without a verified e-mail: nothing', async () => {
    const c = await company();
    const member = Object.entries(c.userIds).find(([k]) => k !== 'owner')![1];
    await authEvent(c.id, member, null, 'credentials_issued', c.owner);
    await settle(); // no verified e-mail yet: nothing
    await sql(`INSERT INTO auth.credentials (user_id, email, email_verified_at) VALUES ($1, $2, now())`, [member, `m2${seq}@mosaid.test`]);
    await authEvent(c.id, member, null, 'credentials_issued', null);
    expect(await rows('team_invite', c.id)).toHaveLength(0);
  });
});

describe('payment, plan change, plan chosen', () => {
  it('plan_chosen_transfer: TTC first, the reference, RISMA\'s account; a second choice is another event', async () => {
    const c = await company({ lang: 'fr' });
    const ht = (await sql<{ v: string }>(`SELECT app._subscription_price_centimes('pro', 'quarterly')::text AS v`))[0]!.v;
    await sql(
      `INSERT INTO app.company_subscriptions (company_id, plan_tier, period, amount_ht_centimes, list_ht_centimes, payment_ref, status)
       VALUES ($1, 'pro', 'quarterly', $2::bigint, $2::bigint, $3, 'pending')`,
      [c.id, ht, `MOS-${c.id.replaceAll('-', '').slice(0, 4)}-2612`],
    );
    const r = await rows('plan_chosen_transfer', c.id);
    expect(r).toHaveLength(1);
    const p = r[0]!.params;
    expect(p.PERIODE).toBe('Trimestrielle (3 mois)');
    expect(p.PAYMENT_REF).toBe(`MOS-${c.id.replaceAll('-', '').slice(0, 4)}-2612`);
    const ttc = Number(ht) + Math.round(Number(ht) * 0.2);
    expect(String(p.MONTANT_TTC).replace(/ /g, ' ')).toBe(`${Math.floor(ttc / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ')},${String(ttc % 100).padStart(2, '0')} MAD`);
    expect(String(p.MONTANT_TTC)).toContain(' '.repeat(Math.floor(ttc / 100) >= 1000 ? 1 : 0));
    // a status change alone (payment recorded) is not a new choice
    await sql(`UPDATE app.company_subscriptions SET status = 'active' WHERE company_id = $1`, [c.id]);
    expect(await rows('plan_chosen_transfer', c.id)).toHaveLength(1);
    await sql(`UPDATE app.company_subscriptions SET chosen_at = clock_timestamp() + interval '1 second', period = 'yearly' WHERE company_id = $1`, [c.id]);
    expect(await rows('plan_chosen_transfer', c.id)).toHaveLength(2);
  });

  it('1518: plan_chosen_transfer of a first quarterly period states the quarter + the setup fee (VAT on the total)', async () => {
    const c = await company({ lang: 'fr' });
    await sql(
      `INSERT INTO app.company_subscriptions (company_id, plan_tier, period, amount_ht_centimes, list_ht_centimes, payment_ref, status, setup_ht_centimes)
       VALUES ($1, 'atelier', 'quarterly', 89700, 89700, $2, 'pending', 99000)`,
      [c.id, `MOS-${c.id.replaceAll('-', '').slice(0, 4)}-2612`],
    );
    const p = (await rows('plan_chosen_transfer', c.id))[0]!.params;
    const plain = (v: unknown) => String(v).replace(/\s/g, ' ');
    expect(plain(p.MONTANT_HT)).toBe('1 887,00 MAD'); // 897,00 + 990,00
    expect(plain(p.MONTANT_TVA)).toBe('377,40 MAD');
    expect(plain(p.MONTANT_TTC)).toBe('2 264,40 MAD');
  });

  it('payment_received: one per payment, amounts TTC first, the end of the period as dd/mm/yyyy', async () => {
    const c = await company({ lang: 'fr' });
    await sql(
      `INSERT INTO app.subscription_payments (company_id, recorded_by, received_on, reference, plan_tier, plan_label, period, period_start, period_end,
                                              list_ht_centimes, ht_centimes, vat_bp, vat_centimes, ttc_centimes, invoice_number, invoice_date, buyer, seller)
       VALUES ($1, $2, '2026-12-01', 'MOS-ABCD-2612', 'pro', 'Pro', 'quarterly', '2026-12-01', '2027-02-28', 120000, 120000, 2000, 24000, 144000,
               $3, '2026-12-01', '{}'::jsonb, '{}'::jsonb)`,
      [c.id, c.owner, `F-LC-${seq}`],
    );
    const r = await rows('payment_received', c.id);
    expect(r).toHaveLength(1);
    expect(r[0]!.params.PAID_UNTIL).toBe('28/02/2027');
    expect(String(r[0]!.params.MONTANT_TTC)).toBe('1 440,00 MAD');
    expect(String(r[0]!.params.MONTANT_HT)).toBe('1 200,00 MAD');
    expect(String(r[0]!.params.MONTANT_TVA)).toBe('240,00 MAD');
    expect(r[0]!.params.PAYMENT_REF).toBe('MOS-ABCD-2612');
    expect(Object.keys(r[0]!.params)).not.toContain('INVOICE_URL');
  });

  it('plan_changed: a downgrade carries IS_DOWNGRADE, an upgrade does not; no change of tier, no e-mail', async () => {
    const c = await company();
    await sql(`INSERT INTO public.company_plan_tier_events (company_id, from_tier, to_tier, note) VALUES ($1, 'marches', 'atelier', 'staff')`, [c.id]);
    await sql(`INSERT INTO public.company_plan_tier_events (company_id, from_tier, to_tier, note) VALUES ($1, 'atelier', 'pro', 'staff')`, [c.id]);
    await sql(`INSERT INTO public.company_plan_tier_events (company_id, from_tier, to_tier, note) VALUES ($1, 'pro', 'pro', 'same')`, [c.id]).catch(() => undefined);
    const r = await rows('plan_changed', c.id);
    expect(r).toHaveLength(2);
    expect(r[0]!.params.IS_DOWNGRADE).toBe('oui');
    expect(r[1]!.params.IS_DOWNGRADE).toBeUndefined();
    expect(r[1]!.params.EFFECTIVE_DATE).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
    expect(Number(r[1]!.params.NEW_MAX_LOGINS)).toBeGreaterThan(0);
  });

  const payment = (c: { id: string; owner: string }, invoice: string) =>
    sql(
      `INSERT INTO app.subscription_payments (company_id, recorded_by, received_on, reference, plan_tier, plan_label, period, period_start, period_end,
                                              list_ht_centimes, ht_centimes, vat_bp, vat_centimes, ttc_centimes, invoice_number, invoice_date, buyer, seller)
       VALUES ($1, $2, '2026-12-01', $3, 'pro', 'Pro', 'quarterly', '2026-12-01', '2027-02-28', 120000, 120000, 2000, 24000, 144000,
               $4, '2026-12-01', '{}'::jsonb, '{}'::jsonb)`,
      [c.id, c.owner, `MOS-${invoice.slice(-4)}-2612`, invoice],
    );

  it('plan_changed: a staff note that only LOOKS like a payment note is still told; the tier a recorded payment sets is not (payment e-mail only)', async () => {
    const c = await company();
    await sql(`INSERT INTO public.company_plan_tier_events (company_id, from_tier, to_tier, note) VALUES ($1, 'atelier', 'pro', 'Paiement par chèque, passage en Pro')`, [c.id]);
    expect(await rows('plan_changed', c.id)).toHaveLength(1);
    // the real path of 1392: the tier event first, the payment row after, in ONE transaction
    const d = await company();
    await t.db.exec('BEGIN');
    try {
      await sql(`INSERT INTO public.company_plan_tier_events (company_id, from_tier, to_tier, note) VALUES ($1, 'atelier', 'pro', 'Paiement F-LC-REAL')`, [d.id]);
      await payment(d, 'F-LC-REAL');
      await t.db.exec('COMMIT');
    } catch (e) {
      await t.db.exec('ROLLBACK');
      throw e;
    }
    expect(await rows('plan_changed', d.id)).toHaveLength(0);
    expect(await rows('payment_received', d.id)).toHaveLength(1);
  });

  it('a failure inside the e-mail hooks never rolls back the payment, the tier change or the plan choice', async () => {
    const def = (await sql<{ d: string }>(`SELECT pg_get_functiondef('app._lifecycle_owner(uuid)'::regprocedure) AS d`))[0]!.d;
    const c = await company();
    await sql(`CREATE OR REPLACE FUNCTION app._lifecycle_owner(p_company uuid) RETURNS uuid LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$`);
    try {
      await payment(c, 'F-LC-BOOM');
      await sql(`INSERT INTO public.company_plan_tier_events (company_id, from_tier, to_tier, note) VALUES ($1, 'atelier', 'pro', 'staff')`, [c.id]);
      await sql(
        `INSERT INTO app.company_subscriptions (company_id, plan_tier, period, amount_ht_centimes, list_ht_centimes, payment_ref, status)
         VALUES ($1, 'pro', 'quarterly', 120000, 120000, 'MOS-b00b-2612', 'pending')`,
        [c.id],
      );
    } finally {
      await sql(def);
    }
    expect(await sql(`SELECT 1 FROM app.subscription_payments WHERE company_id = $1 AND invoice_number = 'F-LC-BOOM'`, [c.id])).toHaveLength(1);
    expect(await sql(`SELECT 1 FROM public.company_plan_tier_events WHERE company_id = $1`, [c.id])).toHaveLength(1);
    expect(await sql(`SELECT 1 FROM app.company_subscriptions WHERE company_id = $1`, [c.id])).toHaveLength(1);
    await settle();
    expect(await sql(`SELECT 1 FROM app.lifecycle_event_outbox WHERE company_id = $1`, [c.id])).toHaveLength(0);
  });
});

describe('login-safe hooks', () => {
  it('the session and auth-event triggers read no table but their own candidate table (a login can never wait on another lock)', async () => {
    for (const fn of ['app._lifecycle_note_session()', 'app._lifecycle_note_event()']) {
      const def = (await sql<{ d: string }>(`SELECT pg_get_functiondef('${fn}'::regprocedure) AS d`))[0]!.d;
            const body = def.slice(def.indexOf('$function$'));
      expect(body, fn).toContain('INSERT INTO app.lifecycle_candidates');
      expect(body, fn).not.toMatch(/(FROM|JOIN|UPDATE|SELECT|PERFORM)/);
      expect(def, fn).toMatch(/lock_timeout/);
    }
    // and no trigger of this migration on those two tables is a constraint (deferred) one that reads
    const trg = await sql<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger WHERE tgname LIKE 'lifecycle_%' AND tgrelid IN ('auth.sessions'::regclass, 'auth.events'::regclass) AND NOT tgisinternal ORDER BY 1`);
    expect(trg.map((r) => r.tgname)).toEqual(['lifecycle_note_event', 'lifecycle_note_session']);
  });

  it('a candidate is taken once; one older than 3 days is dropped; the table is empty after a promote', async () => {
    const c = await company();
    await session(c.id, c.owner);
    expect(Number((await sql<{ n: string }>(`SELECT count(*) AS n FROM app.lifecycle_candidates WHERE user_id = $1`, [c.owner]))[0]!.n)).toBe(1);
    await sql(`UPDATE app.lifecycle_candidates SET created_at = now() - interval '4 days' WHERE user_id = $1`, [c.owner]);
    await settle();
    expect(await sql(`SELECT 1 FROM app.lifecycle_candidates WHERE user_id = $1`, [c.owner])).toHaveLength(0);
    expect(await sql(`SELECT 1 FROM app.lifecycle_event_outbox WHERE company_id = $1`, [c.id])).toHaveLength(0);
  });
});

describe('demo_lead', () => {
  it('a new stored request is queued once, with the lead\'s fields; the company need not exist', async () => {
    const id = randomUUID();
    await sql(
      `INSERT INTO public.demo_requests (id, first_name, last_name, email, company_size, company_name, ice, city, trade, phone, lang)
       VALUES ($1, 'Sara', 'Alami', 'sara@exemple.ma', '1-10', 'Atelier Alami', '001234567000089', 'Casablanca', 'atelier', '+212612345678', 'ar')`,
      [id],
    );
    const r = await rows('demo_lead');
    const mine = r.find((x) => x.dedupe_key === `demo_lead:${id}`)!;
    expect(mine.company_id).toBeNull();
    expect(mine.lang).toBe('ar');
    expect(mine.params).toMatchObject({ request_id: id, company: 'Atelier Alami', name: 'Sara Alami', phone: '+212612345678', email: 'sara@exemple.ma', city: 'Casablanca', trade: 'atelier' });
    expect(String(mine.params.created_at)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Object.keys(mine.params).sort()).toEqual(['city', 'company', 'created_at', 'email', 'name', 'phone', 'request_id', 'trade']);
    expect(Object.keys(mine.params)).not.toContain('ice');
  });
});

describe('the sender functions', () => {
  const seedRow = async (key: string, event = 'pin_locked') => {
    const c = await company();
    await sql(`SELECT app._lifecycle_enqueue($1, $2, $3, $4, '{"NOM":"A"}'::jsonb)`, [c.id, c.owner, event, key]);
    return (await sql<Row>(`SELECT * FROM app.lifecycle_event_outbox WHERE dedupe_key = $1`, [key]))[0]!;
  };
  const claimAll = () => asMailer<{ id: string; attempts: number }>(`SELECT id, attempts FROM app.lifecycle_claim(200)`);

  it('claim -> done; a second claim finds nothing; the row keeps no error', async () => {
    const r = await seedRow('s:done');
    expect((await claimAll()).map((x) => x.id)).toContain(r.id);
    expect((await asMailer<{ st: string }>(`SELECT app.lifecycle_finish($1, true) AS st`, [r.id]))[0]!.st).toBe('done');
    expect((await claimAll()).map((x) => x.id)).not.toContain(r.id);
    const after = (await sql<{ status: string; sent_at: string | null; last_error: string | null }>(`SELECT status, sent_at, last_error FROM app.lifecycle_event_outbox WHERE id = $1`, [r.id]))[0]!;
    expect(after.status).toBe('done');
    expect(after.sent_at).not.toBeNull();
    expect(after.last_error).toBeNull();
  });

  it('a failed try goes back to pending with a backoff, not due at once; after 6 tries it is failed; a permanent error is failed at once', async () => {
    const r = await seedRow('s:retry');
    await claimAll();
    expect((await asMailer<{ st: string }>(`SELECT app.lifecycle_finish($1, false, 'http_503', true) AS st`, [r.id]))[0]!.st).toBe('pending');
    const due = (await sql<{ ahead: boolean; e: string }>(`SELECT next_attempt_at > now() + interval '9 minutes' AS ahead, last_error AS e FROM app.lifecycle_event_outbox WHERE id = $1`, [r.id]))[0]!;
    expect(due.ahead).toBe(true);
    expect(due.e).toBe('http_503');
    expect((await claimAll()).map((x) => x.id)).not.toContain(r.id);
    for (let i = 2; i <= 6; i++) {
      await sql(`UPDATE app.lifecycle_event_outbox SET next_attempt_at = now() - interval '1 second' WHERE id = $1`, [r.id]);
      const got = (await claimAll()).find((x) => x.id === r.id);
      expect(got?.attempts).toBe(i);
      const st = (await asMailer<{ st: string }>(`SELECT app.lifecycle_finish($1, false, 'network', true) AS st`, [r.id]))[0]!.st;
      expect(st).toBe(i < 6 ? 'pending' : 'failed');
    }
    const perm = await seedRow('s:perm');
    await claimAll();
    expect((await asMailer<{ st: string }>(`SELECT app.lifecycle_finish($1, false, 'http_400', false) AS st`, [perm.id]))[0]!.st).toBe('failed');
  });

  it('a row older than 3 days expires and is never claimed; a demo lead waits 14 days; a crashed sender\'s row comes back', async () => {
    const old = await seedRow('s:old');
    await sql(`UPDATE app.lifecycle_event_outbox SET created_at = now() - interval '4 days' WHERE id = $1`, [old.id]);
    expect((await claimAll()).map((x) => x.id)).not.toContain(old.id);
    expect((await sql<{ status: string }>(`SELECT status FROM app.lifecycle_event_outbox WHERE id = $1`, [old.id]))[0]!.status).toBe('expired');
    const lead = randomUUID();
    await sql(`INSERT INTO public.demo_requests (id, first_name, last_name, email, company_size, company_name, ice) VALUES ($1, 'A', 'B', 'ab@exemple.ma', '1-10', 'AB SARL', '001234567000090')`, [lead]);
    await sql(`UPDATE app.lifecycle_event_outbox SET created_at = now() - interval '5 days' WHERE dedupe_key = $1`, [`demo_lead:${lead}`]);
    expect((await asMailer<{ id: string }>(`SELECT id FROM app.lifecycle_claim(200, ARRAY['demo_lead'])`)).length).toBeGreaterThan(0);
    const crash = await seedRow('s:crash');
    await claimAll();
    await sql(`UPDATE app.lifecycle_event_outbox SET updated_at = now() - interval '20 minutes' WHERE id = $1`, [crash.id]);
    expect((await claimAll()).map((x) => x.id)).toContain(crash.id);
  });

  it('claim can be limited to some events; the sender role cannot read the table', async () => {
    const a = await seedRow('s:ev1', 'pin_locked');
    const got = await asMailer<{ id: string; event: string }>(`SELECT id, event FROM app.lifecycle_claim(200, ARRAY['team_invite'])`);
    expect(got.map((x) => x.id)).not.toContain(a.id);
    await expect(asMailer(`SELECT * FROM app.lifecycle_event_outbox`)).rejects.toThrow();
  });

  it('a test company\'s pending row is expired at the next claim', async () => {
    const r = await seedRow('s:testco');
    await sql(`INSERT INTO app.test_companies (company_id) VALUES ($1)`, [r.company_id]);
    expect((await claimAll()).map((x) => x.id)).not.toContain(r.id);
  });
});

describe('trial_lock_7d (the billing job)', () => {
  const today = async () => (await sql<{ d: string }>(`SELECT app._casablanca_day(now())::text AS d`))[0]!.d;
  const plus = async (d: string, n: number) => (await sql<{ d: string }>(`SELECT ($1::date + $2::int)::text AS d`, [d, n]))[0]!.d;

  it('is due on day 23 and the catch-up day 24 after the trial end, not before, not after', async () => {
    const c = await company();
    const d = await today();
    const tend = await plus(d, -23);
    await sql(`UPDATE public.companies SET plan_state = 'trial', trial_ends_on = $2::date, created_at = now() - interval '60 days' WHERE id = $1`, [c.id, tend]);
    const kinds = async (day: string) => (await asMailer<{ company_id: string; kind: string }>(`SELECT company_id, kind FROM app.billing_mail_due($1::date)`, [day])).filter((r) => r.company_id === c.id).map((r) => r.kind);
    expect(await kinds(await plus(tend, 22))).not.toContain('trial_lock_7d');
    expect(await kinds(await plus(tend, 23))).toEqual(['trial_lock_7d']);
    expect(await kinds(await plus(tend, 24))).toEqual(['trial_lock_7d']);
    expect(await kinds(await plus(tend, 25))).not.toContain('trial_lock_7d');
  });

  it('claim + enqueue is idempotent: one lifecycle row, the log row blocks a second claim, the key is company + kind + anchor', async () => {
    const c = await company();
    const d = await today();
    const tend = await plus(d, -23);
    await sql(`UPDATE public.companies SET plan_state = 'trial', trial_ends_on = $2::date, created_at = now() - interval '60 days' WHERE id = $1`, [c.id, tend]);
    const claim = async () => (await asMailer<{ ok: boolean }>(`SELECT app.billing_mail_claim($1, 'trial_lock_7d', $2::date, $3::date) AS ok`, [c.id, tend, d]))[0]!.ok;
    expect(await claim()).toBe(true);
    const enqueue = () => asMailer<{ ok: boolean }>(`SELECT app.lifecycle_enqueue_billing($1, 'trial_lock_7d', $2::date, $3::jsonb) AS ok`, [c.id, tend, JSON.stringify({ NOM: 'A', ENTREPRISE: 'B', READONLY_LAST_DAY: '01/01/2027', LOCK_DATE: '02/01/2027', PASSWORD: 'x' })]);
    expect((await enqueue())[0]!.ok).toBe(true);
    expect((await enqueue())[0]!.ok).toBe(false);
    expect(await claim()).toBe(false);
    const r = await rows('trial_lock_7d', c.id);
    expect(r).toHaveLength(1);
    expect(r[0]!.params).toEqual({ NOM: 'A', ENTREPRISE: 'B', READONLY_LAST_DAY: '01/01/2027', LOCK_DATE: '02/01/2027' });
    expect(r[0]!.dedupe_key).toBe(`trial_lock_7d:${c.id}:${tend}`);
    await expect(asMailer(`SELECT app.lifecycle_enqueue_billing($1, 'pin_locked', $2::date, '{}'::jsonb)`, [c.id, tend])).rejects.toThrow();
  });

  it('a test company is never due', async () => {
    const c = await company({ test: true });
    const d = await today();
    const tend = await plus(d, -23);
    await sql(`UPDATE public.companies SET plan_state = 'trial', trial_ends_on = $2::date WHERE id = $1`, [c.id, tend]);
    expect((await asMailer<{ company_id: string }>(`SELECT company_id FROM app.billing_mail_due($1::date)`, [d])).filter((r) => r.company_id === c.id)).toHaveLength(0);
  });
});
