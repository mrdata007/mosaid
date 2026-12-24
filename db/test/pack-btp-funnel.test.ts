// 1619: Pack BTP & Marchés publics ad funnel — multi-offer guide_leads, self_signups UTM attribution,
// and zero-PII funnel_attribution_summary RPC.
import { createHash } from 'node:crypto';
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
    await q('DELETE FROM auth.self_signups');
    await q('DELETE FROM app.lifecycle_event_outbox');
  });
});

const asAuth = <T>(fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return fn(q);
  });

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

describe('1619 multi-offer auth.guide_leads', () => {
  it('allows the same e-mail to claim both guide-2027 and pack-btp independently while sharing the daily Brevo cap', async () => {
    const [g1] = await asAuth((q) =>
      q<{ outcome: string; offer: string; claimed: boolean; cap_hit: boolean; lead_id: string }>(
        `SELECT outcome, offer, claimed, cap_hit, lead_id::text
           FROM auth.submit_guide_lead_offer($1, $2, 'btp', 'fr', 'guide-2027', 'meta', 'paid', 'g27', 'v1', true, 2, 'guide-2027')`,
        ['karim@btp-atlas.ma', 'Karim'],
      ),
    );
    expect(g1).toMatchObject({ outcome: 'new', offer: 'guide-2027', claimed: true, cap_hit: false });

    const [p1] = await asAuth((q) =>
      q<{ outcome: string; offer: string; claimed: boolean; cap_hit: boolean; lead_id: string }>(
        `SELECT outcome, offer, claimed, cap_hit, lead_id::text
           FROM auth.submit_guide_lead_offer($1, $2, 'marches', 'fr', 'pack-btp', 'meta', 'paid', 'pack_btp_v1', 'fr_bpde', true, 2, 'pack-btp')`,
        ['karim@btp-atlas.ma', 'Karim'],
      ),
    );
    expect(p1).toMatchObject({ outcome: 'new', offer: 'pack-btp', claimed: true, cap_hit: false });
    expect(p1!.lead_id).not.toBe(g1!.lead_id);

    // Duplicate (email, offer) is idempotent and keeps first answers.
    const [p1Dup] = await asAuth((q) =>
      q<{ outcome: string; offer: string; first_name: string; claimed: boolean }>(
        `SELECT outcome, offer, first_name, claimed
           FROM auth.submit_guide_lead_offer($1, $2, 'autre', 'ar', 'other', NULL, NULL, NULL, NULL, true, 2, 'pack-btp')`,
        ['karim@btp-atlas.ma', 'Autre'],
      ),
    );
    expect(p1Dup).toMatchObject({ outcome: 'existing', offer: 'pack-btp', first_name: 'Karim', claimed: false });

    // Third new lead hits the shared daily cap of 2 across both offers.
    const [p2] = await asAuth((q) =>
      q<{ outcome: string; claimed: boolean; cap_hit: boolean }>(
        `SELECT outcome, claimed, cap_hit
           FROM auth.submit_guide_lead_offer($1, $2, 'btp', 'ar', 'pack-btp', 'meta', 'paid', 'pack_btp_v1', 'ar_pack', true, 2, 'pack-btp')`,
        ['nadia@btp-rif.ma', 'نادية'],
      ),
    );
    expect(p2).toMatchObject({ outcome: 'new', claimed: false, cap_hit: true });
  });

  it('guide_lead_claim_batch_offers only claims waiting rows for configured offers', async () => {
    await asAuth((q) =>
      q(
        `SELECT * FROM auth.submit_guide_lead_offer('a@atlas.ma', 'Ali', 'btp', 'fr', 'guide-2027', 'meta', 'paid', 'g27', NULL, false, 100, 'guide-2027')`,
      ),
    );
    await asAuth((q) =>
      q(
        `SELECT * FROM auth.submit_guide_lead_offer('b@atlas.ma', 'Badr', 'marches', 'fr', 'pack-btp', 'meta', 'paid', 'pack_btp_v1', NULL, false, 100, 'pack-btp')`,
      ),
    );

    const onlyPack = await asAuth((q) =>
      q<{ offer: string; email: string }>(
        `SELECT offer, email FROM auth.guide_lead_claim_batch_offers(10, 100, ARRAY['pack-btp']::text[])`,
      ),
    );
    expect(onlyPack).toEqual([{ offer: 'pack-btp', email: 'b@atlas.ma' }]);

    await expect(
      asAuth((q) => q(`SELECT * FROM auth.guide_lead_claim_batch_offers(10, 100, ARRAY['unknown']::text[])`)),
    ).rejects.toThrow(/invalid_input/);
  });
});

describe('1619 auth.self_signups attribution and funnel summary', () => {
  it('persists source and UTM tags on submit_self_signup_attributed and aggregates zero-PII counts', async () => {
    await asAuth((q) =>
      q(
        `SELECT * FROM auth.submit_guide_lead_offer('lead@btp-maroc.ma', 'Youssef', 'marches', 'fr', 'pack-btp', 'meta', 'paid', 'pack_btp_v1', 'fr_bpde', true, 100, 'pack-btp')`,
      ),
    );

    const [signup] = await asAuth((q) =>
      q<{ outcome: string; signup_id: string | null }>(
        `SELECT outcome, signup_id::text
           FROM auth.submit_self_signup_attributed(
             'Atlas Travaux SARL', NULL, 'btp', 'Casablanca', 'Youssef', 'lead@btp-maroc.ma', '+212611223344',
             'fr', true, $1, 'https://mosaid.ma/inscription/#v=tok', 20, 200,
             NULL, NULL, NULL, NULL, 'marches',
             'pack-btp', 'meta', 'paid', 'pack_btp_v1', 'fr_bpde'
           )`,
        [sha('tok-pack-btp-1')],
      ),
    );
    expect(signup?.outcome).toBe('pending');
    expect(signup?.signup_id).toBeTruthy();

    const stored = await t.asAdmin((q) =>
      q<{ plan_tier: string; source: string | null; utm_source: string | null; utm_medium: string | null; utm_campaign: string | null; utm_content: string | null }>(
        `SELECT plan_tier, source, utm_source, utm_medium, utm_campaign, utm_content FROM auth.self_signups WHERE id = $1::uuid`,
        [signup!.signup_id],
      ),
    );
    expect(stored).toEqual([
      {
        plan_tier: 'marches',
        source: 'pack-btp',
        utm_source: 'meta',
        utm_medium: 'paid',
        utm_campaign: 'pack_btp_v1',
        utm_content: 'fr_bpde',
      },
    ]);

    const summary = await asAuth((q) =>
      q<{ kind: string; offer_or_plan: string; language: string; source: string; utm_source: string; utm_campaign: string; total: number }>(
        `SELECT kind, offer_or_plan, language, source, utm_source, utm_campaign, total FROM auth.funnel_attribution_summary(30)`,
      ),
    );
    expect(summary).toEqual([
      { kind: 'lead', offer_or_plan: 'pack-btp', language: 'fr', source: 'pack-btp', utm_source: 'meta', utm_campaign: 'pack_btp_v1', total: 1 },
      { kind: 'signup', offer_or_plan: 'marches', language: 'fr', source: 'pack-btp', utm_source: 'meta', utm_campaign: 'pack_btp_v1', total: 1 },
    ]);

    await expect(asAuth((q) => q(`SELECT * FROM auth.funnel_attribution_summary(0)`))).rejects.toThrow(/invalid_input/);
    await expect(asAuth((q) => q(`SELECT * FROM auth.funnel_attribution_summary(400)`))).rejects.toThrow(/invalid_input/);

    // Security check: SECURITY DEFINER, fixed search_path, app_auth execute only (never app_user or PUBLIC).
    const privs = await t.asAdmin((q) =>
      q<{ name: string; secdef: boolean; has_sp: boolean; auth: boolean; usr: boolean; pub: boolean }>(`
        SELECT p.proname AS name,
               p.prosecdef AS secdef,
               exists(SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) c WHERE c LIKE 'search_path=%') AS has_sp,
               has_function_privilege('app_auth', p.oid, 'EXECUTE') AS auth,
               has_function_privilege('app_user', p.oid, 'EXECUTE') AS usr,
               has_function_privilege('public', p.oid, 'EXECUTE') AS pub
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'auth'
           AND p.proname IN ('submit_guide_lead_offer', 'guide_lead_claim_batch', 'guide_lead_claim_batch_offers', 'submit_self_signup_attributed', 'funnel_attribution_summary')
         ORDER BY 1`),
    );
    expect(privs).toEqual([
      { name: 'funnel_attribution_summary', secdef: true, has_sp: true, auth: true, usr: false, pub: false },
      { name: 'guide_lead_claim_batch', secdef: true, has_sp: true, auth: true, usr: false, pub: false },
      { name: 'guide_lead_claim_batch_offers', secdef: true, has_sp: true, auth: true, usr: false, pub: false },
      { name: 'submit_guide_lead_offer', secdef: true, has_sp: true, auth: true, usr: false, pub: false },
      { name: 'submit_self_signup_attributed', secdef: true, has_sp: true, auth: true, usr: false, pub: false },
    ]);
  });
});
