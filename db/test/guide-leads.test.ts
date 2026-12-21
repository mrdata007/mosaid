// 1591: leads of the free guide 2027 (REVIEW STOP: public endpoint, personal data).
// The API side (Zod, honeypot, rate limits, neutral answers, Brevo call) is in api/test/guide-leads.test.ts.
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
  await t.asAdmin((q) => q('DELETE FROM auth.guide_leads'));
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
  email: string | null;
  first_name: string | null;
}

const submit = (over: Partial<{ email: string; name: string; sector: string; lang: string; ready: boolean; brevoMax: number; newMax: number; utm: string | null }> = {}) =>
  asAuth((q) =>
    q<SubmitRow>(
      `SELECT outcome, lead_id::text, claimed, email, first_name
         FROM auth.submit_guide_lead($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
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
        over.newMax ?? 1000,
      ],
    ),
  ).then((r) => r[0]!);

const rows = () =>
  t.asAdmin((q) =>
    q<Record<string, unknown>>(
      `SELECT email, first_name, sector, language, source, utm_source, utm_content, brevo_attempts, brevo_error,
              brevo_synced_at IS NOT NULL AS synced, brevo_claimed_at IS NOT NULL AS claimed_once
         FROM auth.guide_leads ORDER BY created_at`,
    ),
  );

const result = (id: string, ok: boolean, error: string | null, retry: boolean | null) =>
  asAuth((q) => q<{ r: boolean }>('SELECT auth.guide_lead_brevo_result($1::uuid, $2, $3, $4) AS r', [id, ok, error, retry])).then((r) => r[0]!.r);

const ageClaim = () => t.asAdmin((q) => q(`UPDATE auth.guide_leads SET brevo_claimed_at = now() - interval '20 minutes'`));

describe('auth.guide_leads: table rules', () => {
  it('auth schema rule: owner app_owner, RLS on, no policy, no grant to app_auth / app_user', async () => {
    const [r] = await t.asAdmin((q) =>
      q<{ owner: string; rls: boolean; policies: number; auth_sel: boolean; user_sel: boolean }>(`
        SELECT pg_get_userbyid(c.relowner) AS owner, c.relrowsecurity AS rls,
               (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies,
               has_table_privilege('app_auth', c.oid, 'SELECT') AS auth_sel,
               has_table_privilege('app_user', c.oid, 'SELECT') AS user_sel
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'auth' AND c.relname = 'guide_leads'`),
    );
    expect(r).toEqual({ owner: 'app_owner', rls: true, policies: 0, auth_sel: false, user_sel: false });
    await expect(asAuth((q) => q('SELECT * FROM auth.guide_leads'))).rejects.toThrow(/permission denied/);
  });

  it('no column for an IP address, a company or a token', async () => {
    const cols = await t.asAdmin((q) =>
      q<{ c: string }>(`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'auth' AND table_name = 'guide_leads'`),
    );
    const names = cols.map((x) => x.c);
    expect(names.filter((n) => /ip|company|token/.test(n))).toEqual([]);
  });

  it('functions: SECURITY DEFINER with a fixed search_path; only app_auth may run the public ones; helpers nobody', async () => {
    const fns = await t.asAdmin((q) =>
      q<{ name: string; secdef: boolean; config: string[] | null; auth: boolean; usr: boolean }>(`
        SELECT p.proname AS name, p.prosecdef AS secdef, p.proconfig AS config,
               has_function_privilege('app_auth', p.oid, 'EXECUTE') AS auth,
               has_function_privilege('app_user', p.oid, 'EXECUTE') AS usr
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'auth' AND p.proname LIKE '%guide_lead%' ORDER BY 1`),
    );
    expect(fns.map((f) => f.name)).toEqual(['_guide_lead_opt', '_guide_lead_try_claim', 'guide_lead_brevo_result', 'guide_lead_claim_batch', 'submit_guide_lead']);
    for (const f of fns) {
      expect(f.usr, f.name).toBe(false);
      expect(f.auth, f.name).toBe(!f.name.startsWith('_'));
      expect((f.config ?? []).some((c) => c.startsWith('search_path=')), f.name).toBe(true);
      if (!f.name.startsWith('_guide_lead_opt')) expect(f.secdef, f.name).toBe(true);
    }
  });
});

describe('auth.submit_guide_lead', () => {
  it('stores a normalised row (lower-cased e-mail, trimmed name, empty UTM = NULL) and claims the Brevo call', async () => {
    const r = await submit();
    expect(r).toMatchObject({ outcome: 'new', claimed: true, email: 'salma@exemple.ma', first_name: 'Salma' });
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
        claimed_once: true,
      },
    ]);
  });

  it('same e-mail twice (any case) = one row, first answers kept, no second claim while the first is live', async () => {
    const a = await submit();
    const b = await submit({ email: 'SALMA@exemple.ma', name: 'Autre', sector: 'negoce' });
    expect(b).toMatchObject({ outcome: 'existing', lead_id: a.lead_id, claimed: false, first_name: 'Salma' });
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ first_name: 'Salma', sector: 'btp', brevo_attempts: 1 });
  });

  it('once synced, never claimed again (no double send), even after the claim window', async () => {
    const a = await submit();
    expect(await result(a.lead_id!, true, null, null)).toBe(true);
    await ageClaim();
    expect(await submit()).toMatchObject({ outcome: 'existing', claimed: false });
    // a repeated report is a no-op (replay-safe)
    expect(await result(a.lead_id!, true, null, null)).toBe(false);
    expect((await rows())[0]).toMatchObject({ synced: true, brevo_error: null, brevo_attempts: 1 });
  });

  it('a retryable failure is claimed again after 15 minutes; a permanent one never', async () => {
    const a = await submit();
    expect(await result(a.lead_id!, false, 'network', true)).toBe(true);
    expect(await submit()).toMatchObject({ claimed: false });
    await ageClaim();
    expect(await submit()).toMatchObject({ claimed: true });
    expect(await result(a.lead_id!, false, 'brevo_400', false)).toBe(true);
    await ageClaim();
    expect(await submit()).toMatchObject({ claimed: false });
    expect((await rows())[0]).toMatchObject({ brevo_error: 'brevo_400', brevo_attempts: 5, synced: false });
  });

  it('Brevo not configured: stored with brevo_error not_configured, never claimed', async () => {
    expect(await submit({ ready: false })).toMatchObject({ outcome: 'new', claimed: false });
    expect((await rows())[0]).toMatchObject({ brevo_error: 'not_configured', brevo_attempts: 0 });
  });

  it('daily cap on Brevo calls: over it the lead is stored but not claimed', async () => {
    expect(await submit({ email: 'a1@exemple.ma', brevoMax: 1 })).toMatchObject({ outcome: 'new', claimed: true });
    expect(await submit({ email: 'a2@exemple.ma', brevoMax: 1 })).toMatchObject({ outcome: 'new', claimed: false });
    expect(await rows()).toHaveLength(2);
  });

  it('daily cap on new rows: over it nothing is stored (daily_limit); an existing e-mail still answers existing', async () => {
    await submit({ email: 'b1@exemple.ma', newMax: 1 });
    expect(await submit({ email: 'b2@exemple.ma', newMax: 1 })).toMatchObject({ outcome: 'daily_limit', lead_id: null, claimed: false });
    expect(await submit({ email: 'b1@exemple.ma', newMax: 1 })).toMatchObject({ outcome: 'existing' });
    expect(await rows()).toHaveLength(1);
  });

  it('refuses bad input (invalid_input), nothing stored', async () => {
    for (const over of [
      { email: 'pas-un-email' },
      { email: 'a@b' },
      { email: 'a b@exemple.ma' },
      { name: '' },
      { name: 'x'.repeat(61) },
      { name: 'Sal\nma' },
      { sector: 'services' },
      { lang: 'en' },
      { utm: 'x'.repeat(101) },
    ]) {
      await expect(submit(over), JSON.stringify(over)).rejects.toThrow(/invalid_input/);
    }
    expect(await rows()).toHaveLength(0);
  });
});

describe('auth.guide_lead_claim_batch (retry job)', () => {
  it('claims the waiting rows oldest first, skips synced / given-up / live claims, respects the daily cap', async () => {
    const a = await submit({ email: 'c1@exemple.ma', ready: false });
    const b = await submit({ email: 'c2@exemple.ma', ready: false });
    const c = await submit({ email: 'c3@exemple.ma' }); // live claim
    const d = await submit({ email: 'c4@exemple.ma', ready: false });
    await t.asAdmin((q) => q(`UPDATE auth.guide_leads SET brevo_attempts = 5 WHERE id = $1`, [d.lead_id]));
    const batch = await asAuth((q) => q<{ lead_id: string; email: string }>('SELECT lead_id::text, email FROM auth.guide_lead_claim_batch(50, 150)'));
    expect(batch.map((x) => x.email)).toEqual(['c1@exemple.ma', 'c2@exemple.ma']);
    expect(batch.map((x) => x.lead_id)).toEqual([a.lead_id, b.lead_id]);
    expect(c.claimed).toBe(true);
    // claimed now: a second run takes nothing
    expect(await asAuth((q) => q('SELECT * FROM auth.guide_lead_claim_batch(50, 150)'))).toHaveLength(0);
  });

  it('stops at the daily cap of Brevo calls', async () => {
    for (const n of [1, 2, 3]) await submit({ email: `d${n}@exemple.ma`, ready: false });
    await submit({ email: 'd0@exemple.ma' }); // 1 call today already
    const batch = await asAuth((q) => q('SELECT * FROM auth.guide_lead_claim_batch(50, 2)'));
    expect(batch).toHaveLength(1);
  });
});
