// 1610: leads of the free guide 2027 (REVIEW STOP: public endpoint, personal data).
// The API side (Zod, honeypot, form token, rate limits, neutral answers, Brevo call) is in api/test/guide-leads.test.ts.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
}, 240_000);

afterAll(async () => {
  await t.db.close();
});

beforeEach(async () => {
  await t.asAdmin(async (q) => {
    await q('DELETE FROM auth.guide_leads');
    await q('DELETE FROM auth.guide_brevo_calls');
  });
});

const asAuth = <T>(fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return fn(q);
  });

interface SubmitRow {
  outcome: string;
  lead_id: string | null;
  claimed: boolean;
  cap_hit: boolean;
  new_today: number;
  email: string | null;
  first_name: string | null;
}

const submit = (over: Partial<{ email: string; name: string; sector: string; lang: string; ready: boolean; brevoMax: number; utm: string | null }> = {}) =>
  asAuth((q) =>
    q<SubmitRow>(
      `SELECT outcome, lead_id::text, claimed, cap_hit, new_today, email, first_name
         FROM auth.submit_guide_lead($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        over.email ?? ' Salma@Exemple.MA ',
        over.name ?? ' Salma ',
        over.sector ?? 'btp',
        over.lang ?? 'fr',
        'meta',
        over.utm === undefined ? 'facebook' : over.utm,
        'paid',
        'guide-btp',
        '',
        over.ready ?? true,
        over.brevoMax ?? 150,
      ],
    ),
  ).then((r) => r[0]!);

const rows = () =>
  t.asAdmin((q) =>
    q<Record<string, unknown>>(
      `SELECT email, first_name, sector, language, source, utm_source, utm_content, brevo_attempts, brevo_error,
              brevo_synced_at IS NOT NULL AS synced, brevo_given_up_at IS NOT NULL AS given_up
         FROM auth.guide_leads ORDER BY created_at`,
    ),
  );

const result = (id: string, ok: boolean, error: string | null, retry: boolean | null) =>
  asAuth((q) => q<{ r: string }>('SELECT auth.guide_lead_brevo_result($1::uuid, $2, $3, $4) AS r', [id, ok, error, retry])).then((r) => r[0]!.r);

/** Moves the lease and the retry time into the past (as if the delay had passed). */
const timePasses = () =>
  t.asAdmin((q) =>
    q(`UPDATE auth.guide_leads SET brevo_claimed_at = now() - interval '20 minutes', brevo_next_at = now() - interval '1 second' WHERE brevo_claimed_at IS NOT NULL`),
  );
const nextIn = (id: string) =>
  t.asAdmin((q) => q<{ m: number }>(`SELECT round(extract(epoch FROM brevo_next_at - now()) / 60)::int AS m FROM auth.guide_leads WHERE id = $1`, [id])).then((r) => r[0]!.m);
const callsToday = () => asAuth((q) => q<{ calls_today: number }>('SELECT calls_today FROM auth.guide_lead_status()')).then((r) => r[0]!.calls_today);

describe('auth.guide_leads: table rules', () => {
  it('auth schema rule for both tables: owner app_owner, RLS on, no policy, no grant to app_auth / app_user', async () => {
    const r = await t.asAdmin((q) =>
      q<{ name: string; owner: string; rls: boolean; policies: number; auth_sel: boolean; user_sel: boolean }>(`
        SELECT c.relname AS name, pg_get_userbyid(c.relowner) AS owner, c.relrowsecurity AS rls,
               (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies,
               has_table_privilege('app_auth', c.oid, 'SELECT') AS auth_sel,
               has_table_privilege('app_user', c.oid, 'SELECT') AS user_sel
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'auth' AND c.relname IN ('guide_leads', 'guide_brevo_calls') ORDER BY 1`),
    );
    expect(r).toEqual([
      { name: 'guide_brevo_calls', owner: 'app_owner', rls: true, policies: 0, auth_sel: false, user_sel: false },
      { name: 'guide_leads', owner: 'app_owner', rls: true, policies: 0, auth_sel: false, user_sel: false },
    ]);
    await expect(asAuth((q) => q('SELECT * FROM auth.guide_leads'))).rejects.toThrow(/permission denied/);
  });

  it('no column for an IP address, a company or a token', async () => {
    const cols = await t.asAdmin((q) =>
      q<{ c: string }>(`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'auth' AND table_name = 'guide_leads'`),
    );
    expect(cols.map((x) => x.c).filter((n) => /ip|company|token/.test(n))).toEqual([]);
  });

  it('functions: fixed search_path; only app_auth may run the public ones; helpers nobody', async () => {
    const fns = await t.asAdmin((q) =>
      q<{ name: string; secdef: boolean; config: string[] | null; auth: boolean; usr: boolean }>(`
        SELECT p.proname AS name, p.prosecdef AS secdef, p.proconfig AS config,
               has_function_privilege('app_auth', p.oid, 'EXECUTE') AS auth,
               has_function_privilege('app_user', p.oid, 'EXECUTE') AS usr
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'auth' AND p.proname ~ 'guide_(lead|brevo)' ORDER BY 1`),
    );
    expect(fns.map((f) => f.name)).toEqual([
      '_guide_lead_delay',
      '_guide_lead_opt',
      '_guide_lead_try_claim',
      'guide_brevo_cap_alert_once',
      'guide_lead_brevo_result',
      'guide_lead_claim_batch',
      'guide_lead_claim_batch_offers',
      'guide_lead_requeue',
      'guide_lead_status',
      'guide_leads_purge',
      'submit_guide_lead',
      'submit_guide_lead_offer',
    ]);
    for (const f of fns) {
      expect(f.usr, f.name).toBe(false);
      expect(f.auth, f.name).toBe(!f.name.startsWith('_'));
      expect((f.config ?? []).some((c) => c.startsWith('search_path=')), f.name).toBe(true);
      if (!f.name.startsWith('_')) expect(f.secdef, f.name).toBe(true);
    }
  });
});

describe('auth.submit_guide_lead', () => {
  it('stores a normalised row (lower-cased e-mail, trimmed name, empty UTM = NULL), claims the call and counts it', async () => {
    const r = await submit();
    expect(r).toMatchObject({ outcome: 'new', claimed: true, cap_hit: false, new_today: 1, email: 'salma@exemple.ma', first_name: 'Salma' });
    expect(await rows()).toEqual([
      {
        email: 'salma@exemple.ma',
        first_name: 'Salma',
        sector: 'btp',
        language: 'fr',
        source: 'meta',
        utm_source: 'facebook',
        utm_content: null,
        brevo_attempts: 1,
        brevo_error: null,
        synced: false,
        given_up: false,
      },
    ]);
    expect(await callsToday()).toBe(1);
  });

  it('same e-mail twice (any case) = one row, first answers kept, no second claim while the first is live', async () => {
    const a = await submit();
    const b = await submit({ email: 'SALMA@exemple.ma', name: 'Autre', sector: 'negoce' });
    expect(b).toMatchObject({ outcome: 'existing', lead_id: a.lead_id, claimed: false, first_name: 'Salma' });
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ first_name: 'Salma', sector: 'btp', brevo_attempts: 1 });
    expect(await callsToday()).toBe(1);
  });

  it('once synced, never claimed again (no double send); a repeated report is a no-op', async () => {
    const a = await submit();
    expect(await result(a.lead_id!, true, null, null)).toBe('synced');
    await timePasses();
    expect(await submit()).toMatchObject({ outcome: 'existing', claimed: false });
    expect(await result(a.lead_id!, true, null, null)).toBe('noop');
    expect((await rows())[0]).toMatchObject({ synced: true, brevo_error: null, brevo_attempts: 1 });
  });

  it('every accepted form is stored (no cap on rows); new_today counts the day', async () => {
    for (let i = 0; i < 5; i++) await submit({ email: `n${i}@exemple.ma` });
    expect((await submit({ email: 'n9@exemple.ma' })).new_today).toBe(6);
  });

  it('Brevo not configured: stored with brevo_error not_configured, never claimed, nothing counted', async () => {
    expect(await submit({ ready: false })).toMatchObject({ outcome: 'new', claimed: false, cap_hit: false });
    expect((await rows())[0]).toMatchObject({ brevo_error: 'not_configured', brevo_attempts: 0 });
    expect(await callsToday()).toBe(0);
  });

  it('daily cap on Brevo calls: over it the lead is stored, not claimed, cap_hit; one alert a day', async () => {
    expect(await submit({ email: 'a1@exemple.ma', brevoMax: 1 })).toMatchObject({ claimed: true, cap_hit: false });
    expect(await submit({ email: 'a2@exemple.ma', brevoMax: 1 })).toMatchObject({ outcome: 'new', claimed: false, cap_hit: true });
    expect(await rows()).toHaveLength(2);
    const once = (max: number) => asAuth((q) => q<{ r: boolean }>('SELECT auth.guide_brevo_cap_alert_once($1) AS r', [max])).then((r) => r[0]!.r);
    expect(await once(99)).toBe(false);
    expect(await once(1)).toBe(true);
    expect(await once(1)).toBe(false);
  });

  it('retries count against the daily cap (real calls, not rows)', async () => {
    const a = await submit({ brevoMax: 2 });
    expect(await result(a.lead_id!, false, 'network', true)).toBe('retry');
    await timePasses();
    expect(await submit({ brevoMax: 2 })).toMatchObject({ claimed: true });
    expect(await callsToday()).toBe(2);
    expect(await submit({ email: 'other@exemple.ma', brevoMax: 2 })).toMatchObject({ claimed: false, cap_hit: true });
  });

  it('refuses bad input (invalid_input), nothing stored', async () => {
    for (const over of [
      { email: 'pas-un-email' },
      { email: 'a@b' },
      { email: 'a b@exemple.ma' },
      { name: '' },
      { name: 'x'.repeat(41) },
      { name: 'Sal\nma' },
      { name: 'Cliquez http://evil.example' },
      { name: 'Salma 2' },
      { sector: 'services' },
      { lang: 'en' },
      { utm: 'x'.repeat(101) },
    ]) {
      await expect(submit(over), JSON.stringify(over)).rejects.toThrow(/invalid_input/);
    }
    expect(await rows()).toHaveLength(0);
  });
});

describe('retries: growing delays, give up, re-arm', () => {
  it('delays 15 min, 1 h, 3 h, 6 h, 12 h, 24 h, 24 h, 24 h, then given up after 9 calls; requeue re-arms', async () => {
    const a = await submit({ brevoMax: 100 });
    const waits: number[] = [];
    for (let call = 1; call <= 9; call++) {
      const r = await result(a.lead_id!, false, 'brevo_503', true);
      if (call < 9) {
        expect(r, `call ${call}`).toBe('retry');
        waits.push(await nextIn(a.lead_id!));
        // not before its time (lease aged, retry time not reached)
        await t.asAdmin((q) => q(`UPDATE auth.guide_leads SET brevo_claimed_at = now() - interval '20 minutes'`));
        expect(await submit({ brevoMax: 100 })).toMatchObject({ claimed: false });
        await timePasses();
        expect(await submit({ brevoMax: 100 })).toMatchObject({ claimed: true });
      } else {
        expect(r).toBe('given_up');
      }
    }
    expect(waits).toEqual([15, 60, 180, 360, 720, 1440, 1440, 1440]);
    await timePasses();
    expect(await submit({ brevoMax: 100 })).toMatchObject({ claimed: false });
    expect((await rows())[0]).toMatchObject({ given_up: true, brevo_error: 'brevo_503', brevo_attempts: 9 });
    const st = await asAuth((q) => q<{ given_up: number; waiting: number }>('SELECT given_up, waiting FROM auth.guide_lead_status()'));
    expect(st[0]).toMatchObject({ given_up: 1, waiting: 0 });
    expect(await asAuth((q) => q<{ n: number }>('SELECT auth.guide_lead_requeue() AS n')).then((r) => r[0]!.n)).toBe(1);
    expect(await submit({ brevoMax: 100 })).toMatchObject({ claimed: true });
    expect((await rows())[0]).toMatchObject({ given_up: false, brevo_attempts: 1 });
  });

  it('a permanent refusal (4xx) gives up at once', async () => {
    const a = await submit();
    expect(await result(a.lead_id!, false, 'brevo_400', false)).toBe('given_up');
    await timePasses();
    expect(await submit()).toMatchObject({ claimed: false });
  });
});

describe('auth.guide_lead_claim_batch (retry job)', () => {
  it('claims the waiting rows NEWEST first, skips synced / given-up / live claims', async () => {
    const a = await submit({ email: 'c1@exemple.ma', ready: false });
    await t.asAdmin((q) => q(`UPDATE auth.guide_leads SET created_at = now() - interval '2 days' WHERE id = $1`, [a.lead_id]));
    const b = await submit({ email: 'c2@exemple.ma', ready: false });
    const c = await submit({ email: 'c3@exemple.ma' }); // live claim
    const d = await submit({ email: 'c4@exemple.ma', ready: false });
    await t.asAdmin((q) => q(`UPDATE auth.guide_leads SET brevo_given_up_at = now() WHERE id = $1`, [d.lead_id]));
    const batch = await asAuth((q) => q<{ lead_id: string; email: string }>('SELECT lead_id::text, email FROM auth.guide_lead_claim_batch(50, 150)'));
    expect(batch.map((x) => x.email)).toEqual(['c2@exemple.ma', 'c1@exemple.ma']);
    expect(batch.map((x) => x.lead_id)).toEqual([b.lead_id, a.lead_id]);
    expect(c.claimed).toBe(true);
    expect(await asAuth((q) => q('SELECT * FROM auth.guide_lead_claim_batch(50, 150)'))).toHaveLength(0);
  });

  it('stops at the daily cap of Brevo calls (newest served first)', async () => {
    for (const n of [1, 2, 3]) {
      await submit({ email: `d${n}@exemple.ma`, ready: false });
      await t.asAdmin((q) => q(`UPDATE auth.guide_leads SET created_at = now() - make_interval(mins => $2) WHERE email = $1`, [`d${n}@exemple.ma`, 10 - n]));
    }
    await submit({ email: 'd0@exemple.ma' }); // 1 call today already
    const batch = await asAuth((q) => q<{ email: string }>('SELECT email FROM auth.guide_lead_claim_batch(50, 2)'));
    expect(batch.map((x) => x.email)).toEqual(['d3@exemple.ma']);
    expect(await callsToday()).toBe(2);
  });
});

describe('retention: auth.guide_leads_purge', () => {
  it('deletes rows older than the given months (dry run counts only)', async () => {
    const old = await submit({ email: 'old@exemple.ma' });
    await submit({ email: 'new@exemple.ma' });
    await t.asAdmin((q) => q(`UPDATE auth.guide_leads SET created_at = now() - interval '25 months' WHERE id = $1`, [old.lead_id]));
    const purge = (dry: boolean) => asAuth((q) => q<{ n: number }>('SELECT auth.guide_leads_purge(24, $1) AS n', [dry])).then((r) => r[0]!.n);
    expect(await purge(true)).toBe(1);
    expect(await rows()).toHaveLength(2);
    expect(await purge(false)).toBe(1);
    expect((await rows()).map((r) => r.email)).toEqual(['new@exemple.ma']);
    await expect(asAuth((q) => q('SELECT auth.guide_leads_purge(0, false)'))).rejects.toThrow(/invalid_input/);
  });
});
