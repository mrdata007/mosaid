// Admin company writes through HTTP (slice A5, 0207): T20 one journal row per write, T22 replay,
// T23 reason, T25 Marches AI priced model, roles (lecture refused and recorded; lock / unlock admin),
// no session, and the server CLIs set-plan / set-ai-switch writing their staff.audit_cli row.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PRICING_TERMS } from '@erp/contract';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { parseSetAiSwitchArgs, setAiSwitch } from '../src/cli/set-ai-switch.js';
import { parseSetPlanArgs, setPlan } from '../src/cli/set-plan.js';
import type { DbPool } from '../src/db.js';
import { mapStaffError } from '../src/admin/tx.js';
import { TRIAL_DAYS_DEFAULT } from '../src/admin/core/plan.js';
import { grantPin } from './admin-sec-helpers.js';
import { poolFor } from './helpers.js';
import { adminApp, call, login, newStaff, type AdminApp, type Staff } from './admin-helpers.js';

const REASON = 'le client a payé par virement';

let t: TestDb;
let pool: DbPool;
let A: AdminApp;
let adm: Staff;
let expl: Staff;
let lect: Staff;
let admCookie = '';
let explCookie = '';
let lectCookie = '';
let co: SeededCompany;

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t);
  A = await adminApp(pool);
  adm = await newStaff(t, 'writes_adm', 'admin', { temporary: false });
  expl = await newStaff(t, 'writes_expl', 'exploitation', { temporary: false });
  lect = await newStaff(t, 'writes_lect', 'lecture', { temporary: false });
  admCookie = await login(A.app, t, adm);
  explCookie = await login(A.app, t, expl);
  lectCookie = await login(A.app, t, lect);
  // suspending a company and the payment account ask the staff PIN (migration 1494): this admin typed his
  await grantPin(t, adm, admCookie);
  co = await seedCompany(t, 'Atelier Écritures');
});

afterAll(async () => {
  await A.app.close();
  await pool.end();
  await t.db.close();
});

/** One sample body per write route (without clientEventId / reason). */
const ROUTES: Record<string, Record<string, unknown>> = {
  plan: { state: 'trial', trialDays: 20 },
  pack: { on: true },
  sector: { sector: 'btp' },
  'ai-switch': { docType: 'facture', enabled: true, model: 'claude-haiku-5-5', packVersion: '1.0.0' },
  'ai-budget': { limitMicroUsd: 3_000_000 },
  'storage-quota': { quotaBytes: 5_000_000_000 },
};
const ACTION: Record<string, string> = {
  plan: 'company.set_plan',
  pack: 'company.set_construction_pack',
  sector: 'company.add_sector',
  'ai-switch': 'company.set_ai_switch',
  'ai-budget': 'company.set_ai_budget',
  'storage-quota': 'company.set_storage_quota',
};

const post = (route: string, cookie: string | undefined, body: Record<string, unknown>, id = co.companyId) =>
  call(A.app, 'POST', `/admin/v1/companies/${id}/${route}`, { body, ...(cookie ? { cookie } : {}) });
const body = (route: string, over: Record<string, unknown> = {}) => ({ ...ROUTES[route], clientEventId: randomUUID(), reason: REASON, ...over });
const journal = (event: string) =>
  t.db.query<{ actor: string; staff_id: string | null; action: string; reason: string; company_id: string; before: unknown; after: unknown }>(
    'SELECT actor, staff_id::text AS staff_id, action, reason, company_id::text AS company_id, before, after FROM staff.audit_log WHERE client_event_id = $1',
    [event],
  );
const planState = async (id: string) => (await t.db.query<{ s: string }>('SELECT plan_state::text AS s FROM public.companies WHERE id = $1', [id]))[0]!.s;

describe('platform payment account', () => {
  it('only platform admin sets it (RIB key checked); owners read it; the admin page sees the last 4 only; audit is masked and replay-safe', async () => {
    const rib = '011519000001205000534921'; // key 21: published Moroccan example (see contract/src/rib.ts)
    const input = { clientEventId: randomUUID(), reason: 'Compte bancaire de Mosaid', rib, holder: 'RISMA Technologies SASU', bank: 'Banque test' };
    const readAs = (company: SeededCompany, role: 'owner' | 'worker') => t.asUser(
      { companyId: company.companyId, userId: company.userIds[role] }, q => q('SELECT app.subscription_payment() AS p'));
    const put = (cookie: string | undefined, over: Record<string, unknown> = {}) =>
      call(A.app, 'POST', '/admin/v1/payment-account', { body: { ...input, ...over }, ...(cookie ? { cookie } : {}) });
    const other = await seedCompany(t, 'Autre société RIB');
    expect(await readAs(co, 'owner')).toEqual([{ p: null }]);
    for (const cookie of [explCookie, lectCookie]) expect((await put(cookie)).status).toBe(403);
    expect((await put(undefined)).status).toBe(401);
    expect((await put(admCookie, { rib: '123' })).status).toBe(400);
    expect((await put(admCookie, { rib: '011519000001205000534922' })).status).toBe(400); // wrong key
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await put(admCookie);
      expect([result.status, result.body]).toEqual([200, { data: { last4: '4921', holder: 'RISMA Technologies SASU', bank: 'Banque test' } }]);
    }
    const expected = [{ p: { rib, holder: 'RISMA Technologies SASU', bank: 'Banque test' } }];
    expect(await readAs(co, 'owner')).toEqual(expected);
    expect(await readAs(other, 'owner')).toEqual(expected); // the same account for every client
    expect(await readAs(co, 'worker')).toEqual([{ p: null }]);
    const page = await call(A.app, 'GET', '/admin/v1/payment-account', { cookie: admCookie });
    expect([page.status, page.body]).toEqual([200, { last4: '4921', holder: 'RISMA Technologies SASU', bank: 'Banque test' }]);
    expect(page.raw).not.toContain(rib);
    expect((await call(A.app, 'GET', '/admin/v1/payment-account', { cookie: explCookie })).status).toBe(403);
    const log = await journal(input.clientEventId);
    expect(log).toHaveLength(1);
    expect(log[0]?.after).toEqual({ last4: '4921', holder: 'RISMA Technologies SASU', bank: 'Banque test' });
    expect(JSON.stringify(log)).not.toContain(rib);
    expect((await put(admCookie, { clientEventId: randomUUID(), rib: null })).status).toBe(200);
    expect(await readAs(co, 'owner')).toEqual([{ p: null }]);
  });
});

describe('every write route', () => {
  it('exploitation: 200 { data }, one journal row with who / action / reason / before / after', async () => {
    for (const route of Object.keys(ROUTES)) {
      const b = body(route);
      const r = await post(route, explCookie, b);
      expect(r.status, `${route} ${r.raw}`).toBe(200);
      expect((r.body.data as { companyId: string }).companyId, route).toBe(co.companyId);
      const rows = await journal(b.clientEventId as string);
      expect(rows, route).toHaveLength(1);
      expect(rows[0], route).toMatchObject({ actor: 'staff', staff_id: expl.id, action: ACTION[route], reason: REASON, company_id: co.companyId });
      expect(rows[0]!.after, route).not.toBeNull();
    }
  });

  it('lecture: 403 forbidden_role, nothing written, the refusal recorded; no cookie / unknown cookie: 401 no_session', async () => {
    for (const route of Object.keys(ROUTES)) {
      const before = (await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM staff.auth_events WHERE staff_id = $1 AND kind = 'refused'`, [lect.id]))[0]!.n;
      const b = body(route);
      expect(await post(route, lectCookie, b), route).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
      expect(await journal(b.clientEventId as string)).toHaveLength(0);
      const after = (await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM staff.auth_events WHERE staff_id = $1 AND kind = 'refused'`, [lect.id]))[0]!.n;
      expect(after, route).toBe(before + 1);
      expect(await post(route, undefined, body(route)), route).toMatchObject({ status: 401, body: { code: 'no_session' } });
      expect(await post(route, `__Host-mo_adm=${'A'.repeat(43)}`, body(route)), route).toMatchObject({ status: 401, body: { code: 'no_session' } });
    }
  });

  it('T23: reason missing, short or too long -> 400 invalid_input; a bad id -> 404; unknown company -> 404', async () => {
    for (const route of Object.keys(ROUTES)) {
      const { reason: _r, ...noReason } = body(route);
      expect(await post(route, explCookie, noReason), route).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
      for (const reason of ['court', '    neuf     ', 'x'.repeat(501)]) {
        expect(await post(route, explCookie, body(route, { reason })), route).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
      }
      expect(await post(route, explCookie, body(route, { clientEventId: 'pas-un-uuid' })), route).toMatchObject({ status: 400 });
      expect(await post(route, explCookie, body(route), 'pas-un-uuid'), route).toMatchObject({ status: 404, body: { code: 'not_found' } });
      expect(await post(route, explCookie, body(route), randomUUID()), route).toMatchObject({ status: 404, body: { code: 'not_found' } });
    }
  });

  it('T22: same clientEventId + same body -> the same answer, one row; other body -> 400 invalid_event', async () => {
    const C = await seedCompany(t, 'Rejeu HTTP');
    const b = body('plan', { trialDays: 9 });
    const first = await post('plan', explCookie, b, C.companyId);
    expect(first.status).toBe(200);
    const again = await post('plan', explCookie, b, C.companyId);
    expect(again.body).toEqual(first.body);
    expect(await journal(b.clientEventId as string)).toHaveLength(1);
    const events = await t.db.query('SELECT 1 FROM public.company_plan_events WHERE company_id = $1', [C.companyId]);
    expect(events).toHaveLength(1);
    expect(await post('plan', explCookie, { ...b, trialDays: 10 }, C.companyId)).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
    expect(await post('plan', explCookie, b, co.companyId)).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
  });
});

describe('plan', () => {
  it('lock and unlock: admin only; exploitation 403 on a locked company', async () => {
    const C = await seedCompany(t, 'Verrou HTTP');
    expect(await post('plan', explCookie, body('plan', { state: 'locked', trialDays: null }), C.companyId)).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await planState(C.companyId)).toBe('trial');
    expect((await post('plan', admCookie, body('plan', { state: 'locked', trialDays: null }), C.companyId)).status).toBe(200);
    expect(await planState(C.companyId)).toBe('locked');
    expect(await post('plan', explCookie, body('plan', { state: 'active', trialDays: null }), C.companyId)).toMatchObject({ status: 403 });
    expect(await post('plan', explCookie, body('plan', { state: 'trial', trialDays: 30 }), C.companyId)).toMatchObject({ status: 403 });
    const lift = await post('plan', admCookie, body('plan', { state: 'active', trialDays: null }), C.companyId);
    expect(lift.body).toMatchObject({ data: { companyId: C.companyId, planState: 'active' } });
    expect(await planState(C.companyId)).toBe('active');
  });

  it('QA STOP 2 F2: leaving active (trial or locked) is admin only, recorded; 1392: so is trial -> active; exploitation keeps trial -> trial', async () => {
    const C = await seedCompany(t, 'Abonnée HTTP');
    expect((await post('plan', explCookie, body('plan', { trialDays: 15 }), C.companyId)).status).toBe(200);
    // 1392: trial -> active by hand ("free for ever") is admin only too
    expect(await post('plan', explCookie, body('plan', { state: 'active', trialDays: null }), C.companyId)).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect((await post('plan', admCookie, body('plan', { state: 'active', trialDays: null }), C.companyId)).status).toBe(200);
    for (const over of [{ state: 'trial', trialDays: 1 }, { state: 'locked', trialDays: null }]) {
      const b = body('plan', over);
      expect(await post('plan', explCookie, b, C.companyId), JSON.stringify(over)).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
      expect(await journal(b.clientEventId as string)).toHaveLength(0);
    }
    expect(await planState(C.companyId)).toBe('active');
    expect(await post('plan', admCookie, body('plan', { state: 'trial', trialDays: 7 }), C.companyId)).toMatchObject({ status: 200, body: { data: { planState: 'trial' } } });
  });

  it('trial days only with trial and 1..365; an unknown state -> 400', async () => {
    for (const over of [{ state: 'active', trialDays: 5 }, { state: 'trial', trialDays: 0 }, { state: 'trial', trialDays: 366 }, { state: 'suspended' }]) {
      expect(await post('plan', explCookie, body('plan', over)), JSON.stringify(over)).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    }
  });

  it('1577: trial without days (null or absent) -> today + 7; explicit 30 -> today + 30 (a pilot)', async () => {
    const C = await seedCompany(t, 'Essai défaut HTTP');
    const at = async (n: number) => (await t.db.query<{ e: string }>('SELECT (app._casablanca_day(now()) + $1::int)::text AS e', [n]))[0]!.e;
    const end = async () => (await t.db.query<{ e: string }>('SELECT trial_ends_on::text AS e FROM public.companies WHERE id = $1', [C.companyId]))[0]!.e;
    expect(TRIAL_DAYS_DEFAULT).toBe(7);
    expect(TRIAL_DAYS_DEFAULT).toBe(PRICING_TERMS.trialDays);
    const pilot = await post('plan', explCookie, body('plan', { state: 'trial', trialDays: 30 }), C.companyId);
    expect(pilot).toMatchObject({ status: 200, body: { data: { planState: 'trial', trialEndsOn: await at(30) } } });
    const noDays = await post('plan', explCookie, body('plan', { state: 'trial', trialDays: null }), C.companyId);
    expect(noDays).toMatchObject({ status: 200, body: { data: { planState: 'trial', trialEndsOn: await at(7) } } });
    expect(await end()).toBe(await at(7));
    const absent = { state: 'trial', clientEventId: randomUUID(), reason: REASON }; // no trialDays key at all
    expect(await post('plan', explCookie, absent, C.companyId)).toMatchObject({ status: 200, body: { data: { trialEndsOn: await at(7) } } });
  });
});

describe('T25: AI switch and pack', () => {
  it('a Marches doc type with an unpriced model -> 400 invalid_input, nothing written; a priced one -> 200', async () => {
    const C = await seedCompany(t, 'Marchés HTTP');
    const b = body('ai-switch', { docType: 'marches_lecture', model: 'test-model' });
    expect(await post('ai-switch', explCookie, b, C.companyId)).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    expect(await journal(b.clientEventId as string)).toHaveLength(0);
    expect(await t.db.query('SELECT 1 FROM public.ai_doc_switches WHERE company_id = $1', [C.companyId])).toHaveLength(0);
    const ok = await post('ai-switch', explCookie, body('ai-switch', { docType: 'marches_lecture', model: 'claude-sonnet-5-5' }), C.companyId);
    expect(ok.body).toMatchObject({ data: { docType: 'marches_lecture', enabled: true, model: 'claude-sonnet-5-5' } });
  });

  it('pack off by staff: the flag only (the API answers pack_off: api/test/construction-pack.test.ts)', async () => {
    const C = await seedCompany(t, 'Pack HTTP');
    const r = await post('pack', explCookie, body('pack', { on: false }), C.companyId);
    expect(r.body).toEqual({ data: { companyId: C.companyId, constructionPack: false } });
    const g = await call(A.app, 'GET', `/admin/v1/companies/${C.companyId}`, { cookie: lectCookie });
    expect(g.body.constructionPack).toBe(false);
  });

  it('budget null = back to the default; a negative quota -> 400', async () => {
    const r = await post('ai-budget', explCookie, body('ai-budget', { limitMicroUsd: null }));
    expect(r.body).toEqual({ data: { companyId: co.companyId, limitMicroUsd: 800_000 } });
    expect(await post('storage-quota', explCookie, body('storage-quota', { quotaBytes: -1 }))).toMatchObject({ status: 400 });
    // QA STOP 2 F4: 1 TB is the cap (form, API, database)
    expect(await post('storage-quota', explCookie, body('storage-quota', { quotaBytes: 1_099_511_627_777 }))).toMatchObject({ status: 400 });
    expect((await post('storage-quota', explCookie, body('storage-quota', { quotaBytes: 1_099_511_627_776 }))).status).toBe(200);
  });

  it('QA STOP 2 F1: a NUL byte in any free text is a clean 400 invalid_input, never a 500, nothing written', async () => {
    const cases: [string, Record<string, unknown>][] = [
      ['ai-budget', { reason: 'une raison\u0000 assez longue' }],
      ['ai-switch', { model: 'claude\u0000x' }],
      ['ai-switch', { packVersion: '1.0\u0000' }],
      ['plan', { reason: `\u0000${REASON}` }],
    ];
    for (const [route, over] of cases) {
      const b = body(route, over);
      expect(await post(route, explCookie, b), JSON.stringify(over)).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
      expect(await journal(b.clientEventId as string)).toHaveLength(0);
    }
    const q = await call(A.app, 'GET', `/admin/v1/companies?search=${encodeURIComponent('ab\u0000c')}`, { cookie: lectCookie });
    expect(q).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
  });

  it('QA STOP 2 F1: Postgres 22021 / 22P05 (a byte it cannot store) map to 400 invalid_input', () => {
    expect(mapStaffError({ code: '22021', message: 'invalid byte sequence for encoding "UTF8": 0x00' })).toEqual({ status: 400, code: 'invalid_input' });
    expect(mapStaffError({ code: '22P05', message: 'unsupported Unicode escape sequence' })).toEqual({ status: 400, code: 'invalid_input' });
  });

  it('QA STOP 2 F5: the reason is cleaned of tabs and zero-width marks at both ends, as the database does', async () => {
    for (const reason of ['​'.repeat(12), '﻿⁠‍'.repeat(4), `​ neuf car ​`]) {
      expect(await post('ai-budget', explCookie, body('ai-budget', { reason })), JSON.stringify(reason)).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    }
    const b = body('ai-budget', { reason: `​\t${REASON} ﻿` });
    expect((await post('ai-budget', explCookie, b)).status).toBe(200);
    expect((await journal(b.clientEventId as string))[0]!.reason).toBe(REASON);
  });

  it('the journal shows the writes (GET /audit, filter by company)', async () => {
    const r = await call(A.app, 'GET', `/admin/v1/audit?companyId=${co.companyId}`, { cookie: lectCookie });
    expect(r.status).toBe(200);
    const actions = new Set((r.body.rows as { action: string }[]).map((x) => x.action));
    for (const a of Object.values(ACTION)) expect(actions.has(a), a).toBe(true);
  });
});

describe('server CLIs write the staff journal too (actor cli)', () => {
  it('set-plan: one cli row with before / after, the note in the reason', async () => {
    const C = await seedCompany(t, 'CLI Journal');
    await setPlan(t.db, parseSetPlanArgs(['--company', C.companyId, '--state', 'active', '--note', 'payé']));
    const rows = await t.db.query<{ actor: string; staff_id: string | null; action: string; reason: string; before: { planState: string }; after: { planState: string } }>(
      `SELECT actor, staff_id, action, reason, before, after FROM staff.audit_log WHERE company_id = $1`,
      [C.companyId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor: 'cli', staff_id: null, action: 'company.set_plan', reason: 'commande serveur set-plan : payé', before: { planState: 'trial' }, after: { planState: 'active' } });
  });

  it('set-plan: an unknown company -> not_found and no journal row (one transaction)', async () => {
    const id = randomUUID();
    await expect(setPlan(t.db, parseSetPlanArgs(['--company', id, '--state', 'active']))).rejects.toThrow('not_found');
    expect(await t.db.query('SELECT 1 FROM staff.audit_log WHERE company_id = $1', [id])).toHaveLength(0);
  });

  it('set-ai-switch: one cli row per part (sector, budget, switch)', async () => {
    const C = await seedCompany(t, 'CLI IA Journal');
    await setAiSwitch(
      t.db,
      parseSetAiSwitchArgs(['--company', C.companyId, '--sector', 'negoce', '--budget-usd', '12.5', '--doc-type', 'facture', '--on', '--model', 'm1', '--pack-version', '1']),
    );
    const rows = await t.db.query<{ actor: string; action: string; target: string | null; reason: string; after: unknown }>(
      `SELECT actor, action, target, reason, after FROM staff.audit_log WHERE company_id = $1 ORDER BY id`,
      [C.companyId],
    );
    expect(rows.map((r) => [r.actor, r.action, r.target])).toEqual([
      ['cli', 'company.add_sector', 'negoce'],
      ['cli', 'company.set_ai_budget', null],
      ['cli', 'company.set_ai_switch', 'facture'],
    ]);
    expect(rows[1]!.after).toEqual({ limitMicroUsd: 12_500_000, default: false });
    expect(rows[2]!.after).toEqual({ enabled: true, model: 'm1', packVersion: '1', sector: null });
    expect(rows.every((r) => r.reason === 'commande serveur set-ai-switch')).toBe(true);
  });
});

describe('tender agent V1 (0697): marches_veille goes to test companies first, from BOTH doors', () => {
  const NOTE = 'premier client BTP réel après un run propre sur la société de test';
  it('admin dashboard: a real company without the flag -> forbidden_role, nothing written; with the flag + reason -> on; a test company without the flag -> on', async () => {
    const R = await seedCompany(t, 'BTP réel (dashboard)');
    const T = await seedCompany(t, 'BTP test (dashboard)');
    await t.db.query('INSERT INTO app.test_companies (company_id) VALUES ($1)', [T.companyId]);
    const veille = { docType: 'marches_veille', model: 'claude-haiku-5-5', packVersion: 'tags@1.0.0' };
    const refused = await post('ai-switch', explCookie, body('ai-switch', veille), R.companyId);
    expect(refused).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await t.db.query(`SELECT 1 FROM public.ai_doc_switches WHERE company_id = $1 AND doc_type = 'marches_veille'`, [R.companyId])).toHaveLength(0);
    const ok = await post('ai-switch', explCookie, body('ai-switch', { ...veille, realCompany: true, reason: NOTE }), R.companyId);
    expect(ok.body).toMatchObject({ data: { docType: 'marches_veille', enabled: true } });
    const testOk = await post('ai-switch', explCookie, body('ai-switch', veille), T.companyId);
    expect(testOk.body).toMatchObject({ data: { docType: 'marches_veille', enabled: true } });
  });

  it('server CLI: --real-company needs --note (and the reverse); a real company without them -> forbidden_role; with them -> on, the note in the journal', async () => {
    const R = await seedCompany(t, 'BTP réel (CLI)');
    const base = ['--company', R.companyId, '--doc-type', 'marches_veille', '--on', '--model', 'claude-haiku-5-5', '--pack-version', 'tags@1.0.0'];
    expect(() => parseSetAiSwitchArgs([...base, '--real-company'])).toThrow('invalid_input');
    expect(() => parseSetAiSwitchArgs([...base, '--note', NOTE])).toThrow('invalid_input');
    expect(() => parseSetAiSwitchArgs([...base, '--real-company', '--note', 'court'])).toThrow('invalid_input');
    await expect(setAiSwitch(t.db, parseSetAiSwitchArgs(base))).rejects.toThrow('forbidden_role');
    expect(await t.db.query(`SELECT 1 FROM public.ai_doc_switches WHERE company_id = $1 AND doc_type = 'marches_veille'`, [R.companyId])).toHaveLength(0);
    const state = await setAiSwitch(t.db, parseSetAiSwitchArgs([...base, '--real-company', '--note', NOTE]));
    expect(state).toMatchObject({ enabled: true });
    const rows = await t.db.query<{ reason: string; after: Record<string, unknown> }>(
      `SELECT reason, after FROM staff.audit_log WHERE company_id = $1 AND action = 'company.set_ai_switch' ORDER BY id`,
      [R.companyId],
    );
    expect(rows.at(-1)!.reason).toBe(`commande serveur set-ai-switch : ${NOTE}`);
    expect(rows.at(-1)!.after).toMatchObject({ enabled: true, realCompany: true });
  });
});
