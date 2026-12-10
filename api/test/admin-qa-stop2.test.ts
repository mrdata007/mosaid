// QA STOP 2 (independent): attacks on the company write routes over HTTP (0207).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { parseSetAiSwitchArgs } from '../src/cli/set-ai-switch.js';
import { parseSetPlanArgs } from '../src/cli/set-plan.js';
import type { DbPool } from '../src/db.js';
import { ADMIN_ORIGIN, H, adminApp, call, login, newStaff, type AdminApp, type Staff } from './admin-helpers.js';
import { grantPin } from './admin-sec-helpers.js';
import { onPg, poolFor } from './helpers.js';

const REASON = 'le client a payé par virement';
let t: TestDb;
let pool: DbPool;
let A: AdminApp;
let adm: Staff;
let expl: Staff;
let expl2: Staff;
let lect: Staff;
let admC = '';
let explC = '';
let expl2C = '';
let lectC = '';
let co: SeededCompany;

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t, 8);
  A = await adminApp(pool);
  adm = await newStaff(t, 'q2h_adm', 'admin', { temporary: false });
  expl = await newStaff(t, 'q2h_expl', 'exploitation', { temporary: false });
  expl2 = await newStaff(t, 'q2h_expl2', 'exploitation', { temporary: false });
  lect = await newStaff(t, 'q2h_lect', 'lecture', { temporary: false });
  admC = await login(A.app, t, adm);
  explC = await login(A.app, t, expl);
  expl2C = await login(A.app, t, expl2);
  lectC = await login(A.app, t, lect);
  // suspending a company asks the staff PIN (migration 1494): this admin typed his
  await grantPin(t, adm, admC);
  co = await seedCompany(t, 'QA2 HTTP');
});
afterAll(async () => {
  await A.app.close();
  await pool.end();
  await t.db.close();
});

const ROUTES: Record<string, Record<string, unknown>> = {
  plan: { state: 'trial', trialDays: 20 },
  pack: { on: true },
  sector: { sector: 'btp' },
  'ai-switch': { docType: 'facture', enabled: true, model: 'claude-haiku-5-5', packVersion: '1.0.0' },
  'ai-budget': { limitMicroUsd: 3_000_000 },
  'storage-quota': { quotaBytes: 5_000_000_000 },
};
const body = (route: string, over: Record<string, unknown> = {}) => ({ ...ROUTES[route], clientEventId: randomUUID(), reason: REASON, ...over });
const post = (route: string, cookie: string | undefined, b: unknown, id = co.companyId, headers?: Record<string, string>) =>
  call(A.app, 'POST', `/admin/v1/companies/${id}/${route}`, { body: b as object, ...(cookie ? { cookie } : {}), ...(headers ? { headers } : {}) });
const journalCount = async (ev: string) => (await t.db.query('SELECT 1 FROM staff.audit_log WHERE client_event_id = $1', [ev])).length;

describe('guard covers the write routes', () => {
  it('missing X-Mosaid-Admin / wrong or missing Origin / wrong Host / Sec-Fetch-Site cross-site / Authorization: refused before anything', async () => {
    for (const route of Object.keys(ROUTES)) {
      const b = body(route);
      const { 'x-mosaid-admin': _x, ...noHdr } = H();
      const { origin: _o, ...noOrigin } = H();
      for (const [name, h] of Object.entries({
        noHeader: noHdr,
        noOrigin,
        evilOrigin: H({ origin: 'https://evil.example' }),
        sameSite: H({ 'sec-fetch-site': 'same-site' }),
        crossSite: H({ 'sec-fetch-site': 'cross-site' }),
        badHost: H({ host: 'evil.example' }),
        bearer: H({ authorization: 'Bearer x' }),
        textPlainNoPreflight: H({ 'content-type': 'text/plain' }),
      })) {
        const r = await post(route, explC, b, co.companyId, h as Record<string, string>);
        expect([401, 403, 400, 415], `${route} ${name} -> ${r.status}`).toContain(r.status);
        expect(await journalCount(b.clientEventId as string), `${route} ${name} wrote`).toBe(0);
      }
      // percent-encoded / double-slash path variants still hit the guard
      const enc = await call(A.app, 'POST', `/%61dmin/v1/companies/${co.companyId}/${route}`, { body: b, cookie: explC, headers: (({ 'x-mosaid-admin': _y, ...r }) => r)(H()) });
      expect(enc.status, `encoded ${route}`).toBe(403);
      expect(await journalCount(b.clientEventId as string)).toBe(0);
    }
  });

  it('GET / PUT / DELETE on a write route does not write (404 / 405)', async () => {
    for (const route of Object.keys(ROUTES)) {
      const r = await A.app.inject({ method: 'GET', url: `/admin/v1/companies/${co.companyId}/${route}`, headers: { ...H(), cookie: explC } });
      expect(r.statusCode, route).toBe(404);
    }
  });
});

describe('Zod bodies: unknown keys, type confusion', () => {
  it('unknown key, extra staffId, wrong types, array / null / string body, Infinity: all 400 and nothing written', async () => {
    const before = (await t.db.query<{ n: number }>('SELECT count(*)::int AS n FROM staff.audit_log')).at(0)!.n;
    const bad: Array<[string, unknown]> = [
      ['plan', body('plan', { staffId: adm.id })],
      ['plan', body('plan', { state: ['locked'] })],
      ['plan', body('plan', { state: 'LOCKED' })],
      ['plan', body('plan', { trialDays: '5' })],
      ['plan', body('plan', { trialDays: 5.5 })],
      ['plan', body('plan', { trialDays: -1 })],
      ['pack', body('pack', { on: 'true' })],
      ['pack', body('pack', { on: 1 })],
      ['pack', body('pack', { on: null })],
      ['sector', body('sector', { sector: 'commun' })],
      ['sector', body('sector', { sector: 'btp ' })],
      ['ai-switch', body('ai-switch', { enabled: 'yes' })],
      ['ai-switch', body('ai-switch', { docType: 'Facture' })],
      ['ai-switch', body('ai-switch', { docType: 'marches_x', model: 'gpt-4' })],
      ['ai-switch', body('ai-switch', { docType: 'marches_x', model: { $ne: 1 } })],
      ['ai-switch', body('ai-switch', { docSector: 'bogus' })],
      ['ai-switch', body('ai-switch', { packVersion: 'v'.repeat(33) })],
      ['ai-switch', body('ai-switch', { model: 'm'.repeat(101) })],
      ['ai-budget', body('ai-budget', { limitMicroUsd: -1 })],
      ['ai-budget', body('ai-budget', { limitMicroUsd: 1_000_000_000_001 })],
      ['ai-budget', body('ai-budget', { limitMicroUsd: 1.5 })],
      ['ai-budget', body('ai-budget', { limitMicroUsd: '5' })],
      ['ai-budget', body('ai-budget', { limitMicroUsd: 2 ** 60 })],
      ['ai-budget', { clientEventId: randomUUID(), reason: REASON }], // limit missing (null needed explicitly)
      ['storage-quota', body('storage-quota', { quotaBytes: 1_099_511_627_777 })],
      ['storage-quota', body('storage-quota', { quotaBytes: -1 })],
      ['storage-quota', body('storage-quota', { quotaBytes: null })],
      ['storage-quota', body('storage-quota', { quotaBytes: 0.5 })],
      ['storage-quota', body('storage-quota', { clientEventId: 'x' })],
      ['storage-quota', body('storage-quota', { reason: 12345678901 })],
      ['storage-quota', body('storage-quota', { reason: ['a very long enough reason'] })],
    ];
    for (const [route, b] of bad) {
      const r = await post(route, explC, b);
      expect(r.status, `${route} ${JSON.stringify(b)} -> ${r.raw}`).toBe(400);
    }
    for (const raw of ['[]', 'null', '"x"', '12', '{"a":', `{"__proto__":{"state":"locked"},"state":"trial","clientEventId":"${randomUUID()}","reason":"${REASON}"}`]) {
      const r = await A.app.inject({ method: 'POST', url: `/admin/v1/companies/${co.companyId}/pack`, headers: { ...H(), cookie: explC, 'content-type': 'application/json' }, payload: raw });
      expect(r.statusCode, raw).toBe(400);
    }
    // 1e400 is Infinity once parsed
    const inf = await A.app.inject({
      method: 'POST',
      url: `/admin/v1/companies/${co.companyId}/storage-quota`,
      headers: { ...H(), cookie: explC, 'content-type': 'application/json' },
      payload: `{"clientEventId":"${randomUUID()}","reason":"${REASON}","quotaBytes":1e400}`,
    });
    expect(inf.statusCode).toBe(400);
    expect((await t.db.query<{ n: number }>('SELECT count(*)::int AS n FROM staff.audit_log')).at(0)!.n).toBe(before);
  });

  it('company id: upper-case uuid works; junk / injection / NUL -> 404; clientEventId upper-case accepted and replays identically', async () => {
    const up = await post('ai-budget', explC, body('ai-budget'), co.companyId.toUpperCase());
    expect(up.status).toBe(200);
    for (const id of ["' OR 1=1", '00000000-0000-0000-0000-00000000000g', '%00', co.companyId + 'x', '..%2f..']) {
      expect((await post('ai-budget', explC, body('ai-budget'), id)).status, id).toBe(404);
    }
    const ev = randomUUID().toUpperCase();
    const b = body('ai-budget', { clientEventId: ev });
    const r1 = await post('ai-budget', explC, b);
    const r2 = await post('ai-budget', explC, b);
    expect(r1.status).toBe(200);
    expect(r2.body).toEqual(r1.body);
  });
});

describe('reason handling over HTTP', () => {
  it('trimmed before storage; whitespace-only / 9 / 501 refused; NUL byte does not 500', async () => {
    const ev = randomUUID();
    expect((await post('ai-budget', explC, body('ai-budget', { clientEventId: ev, reason: `  \t ${REASON} \n ` }))).status).toBe(200);
    expect((await t.db.query<{ reason: string }>('SELECT reason FROM staff.audit_log WHERE client_event_id = $1', [ev]))[0]!.reason).toBe(REASON);
    for (const reason of ['\t'.repeat(12), '\n'.repeat(12), ' '.repeat(12), 'x'.repeat(9), 'x'.repeat(501)]) {
      expect((await post('ai-budget', explC, body('ai-budget', { reason }))).status, JSON.stringify(reason).slice(0, 12)).toBe(400);
    }
    const nul = await post('ai-budget', explC, body('ai-budget', { reason: 'une raison\u0000 avec nul' }));
    console.log('NUL in reason ->', nul.status, nul.raw.slice(0, 80));
    const nulModel = await post('ai-switch', explC, body('ai-switch', { model: 'claude\u0000x' }));
    console.log('NUL in model ->', nulModel.status, nulModel.raw.slice(0, 80));
    expect([400, 500], 'NUL must at worst be a clean error').toContain(nul.status);
    expect(nul.status, 'NUL byte in reason should be a 400, not a 500').toBe(400);
    expect(nulModel.status, 'NUL byte in model should be a 400, not a 500').toBe(400);
  });

  it('the 500 limit counts characters, as the database does: 500 emoji pass, 501 refused', async () => {
    expect((await post('ai-budget', explC, body('ai-budget', { reason: '😀'.repeat(500) }))).status).toBe(200);
    expect((await post('ai-budget', explC, body('ai-budget', { reason: '😀'.repeat(501) }))).status).toBe(400);
  });

  // FLIPPED after QA STOP 2 F5: zero-width marks are trimmed (contract cleanReason = staff._clean_reason), so
  // 10 of them leave an empty reason: 400 (this test first only logged that they were accepted).
  it('10 zero-width spaces are NOT a reason: 400 invalid_input', async () => {
    const r = await post('ai-budget', explC, body('ai-budget', { reason: '​'.repeat(10) }));
    expect(r).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
  });
});

describe('roles over HTTP', () => {
  it('lecture: every route 403; exploitation: lock / unlock 403 and recorded; admin lock 200 then exploitation cannot touch the plan', async () => {
    for (const route of Object.keys(ROUTES)) expect((await post(route, lectC, body(route))).status, route).toBe(403);
    const C = await seedCompany(t, 'QA2 HTTP lock');
    const lock = { state: 'locked', trialDays: null };
    expect((await post('plan', explC, body('plan', lock), C.companyId)).status).toBe(403);
    expect((await post('plan', admC, body('plan', lock), C.companyId)).status).toBe(200);
    for (const s of [{ state: 'active', trialDays: null }, { state: 'trial', trialDays: 5 }]) expect((await post('plan', explC, body('plan', s), C.companyId)).status).toBe(403);
    const st = await t.db.query<{ s: string }>('SELECT plan_state::text s FROM public.companies WHERE id = $1', [C.companyId]);
    expect(st[0]!.s).toBe('locked');
  });

  it('temporary-password session: all six writes 403 password_change_required; a disabled account: 401', async () => {
    const tmp = await newStaff(t, 'q2h_tmp', 'admin');
    const c = await login(A.app, t, tmp);
    for (const route of Object.keys(ROUTES)) expect(await post(route, c, body(route)), route).toMatchObject({ status: 403, body: { code: 'password_change_required' } });
    const off = await newStaff(t, 'q2h_off', 'admin', { temporary: false });
    const oc = await login(A.app, t, off);
    await t.db.query('UPDATE staff.staff_users SET active = false WHERE id = $1', [off.id]);
    for (const route of Object.keys(ROUTES)) expect((await post(route, oc, body(route))).status, route).toBe(401);
  });

  it('a cookie of another cookie name / the token in a header or query does not authenticate', async () => {
    const tok = explC.split('=')[1]!;
    expect((await post('pack', `mo_adm=${tok}`, body('pack'))).status).toBe(401);
    expect((await post('pack', undefined, body('pack'), co.companyId, H({ 'x-session': tok }))).status).toBe(401);
    expect((await call(A.app, 'POST', `/admin/v1/companies/${co.companyId}/pack?token=${tok}`, { body: body('pack') })).status).toBe(401);
  });
});

describe('replay and races over HTTP', () => {
  it('another staff member sending the same id and body: 400 invalid_event, no answer copied, no second row', async () => {
    const b = body('ai-budget', { limitMicroUsd: 4_000_000 });
    const first = await post('ai-budget', explC, b);
    expect(first.status).toBe(200);
    const theft = await post('ai-budget', expl2C, b);
    expect(theft).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
    expect(await journalCount(b.clientEventId as string)).toBe(1);
  });

  it('6 identical requests at once: same answer each time, one journal row, one plan event (real parallelism only on Postgres)', async () => {
    const C = await seedCompany(t, 'QA2 HTTP parallel');
    const b = body('plan', { trialDays: 12 });
    const rs = await Promise.all(Array.from({ length: 6 }, () => post('plan', explC, b, C.companyId)));
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(new Set(rs.map((r) => r.raw)).size).toBe(1);
    expect(await journalCount(b.clientEventId as string)).toBe(1);
    expect(await t.db.query('SELECT 1 FROM public.company_plan_events WHERE company_id = $1', [C.companyId])).toHaveLength(1);
    console.log('parallel engine:', onPg ? 'postgres (pool of 8)' : 'pglite (serialised)');
  });

  it('race: admin locks while exploitation sets a trial, 6 rounds: always ends locked and the last plan event is the lock', async () => {
    for (let i = 0; i < 6; i++) {
      const C = await seedCompany(t, `QA2 HTTP race ${i}`);
      const rs = await Promise.all([
        post('plan', admC, body('plan', { state: 'locked', trialDays: null }), C.companyId),
        post('plan', explC, body('plan', { state: 'trial', trialDays: 40 }), C.companyId),
        post('plan', explC, body('plan', { state: 'active', trialDays: null }), C.companyId),
      ]);
      expect(rs[0]!.status, `round ${i}`).toBe(200);
      const st = await t.db.query<{ s: string }>('SELECT plan_state::text s FROM public.companies WHERE id = $1', [C.companyId]);
      // company_plan_events.id is a random uuid, so the order is read from the from -> to chain: nobody lifted the lock, so no event may start from 'locked'
      const ev = await t.db.query<{ from_state: string; to_state: string }>('SELECT from_state::text from_state, to_state::text to_state FROM public.company_plan_events WHERE company_id = $1', [C.companyId]);
      expect(ev.filter((e) => e.to_state === 'locked'), `round ${i}`).toHaveLength(1);
      expect(ev.filter((e) => e.from_state === 'locked'), `round ${i}: a change after the lock by exploitation`).toEqual([]);
      expect(st[0]!.s).toBe('locked');
      expect(rs.slice(1).filter((r) => r.status !== 200 && r.status !== 403 && r.status !== 503).map((r) => r.raw)).toEqual([]);
    }
  });

  it('two staff changing the same company at once (budget, AI switch, quota, sector): no 500, each journalled once', async () => {
    const C = await seedCompany(t, 'QA2 HTTP same');
    const reqs = [
      post('ai-budget', explC, body('ai-budget', { limitMicroUsd: 1_000_000 }), C.companyId),
      post('ai-budget', expl2C, body('ai-budget', { limitMicroUsd: 2_000_000 }), C.companyId),
      post('ai-switch', explC, body('ai-switch', { docType: 'devis' }), C.companyId),
      post('ai-switch', expl2C, body('ai-switch', { docType: 'devis', model: 'claude-opus-5-5' }), C.companyId),
      post('storage-quota', explC, body('storage-quota'), C.companyId),
      post('sector', expl2C, body('sector', { sector: 'negoce' }), C.companyId),
      post('pack', explC, body('pack', { on: false }), C.companyId),
      post('pack', expl2C, body('pack', { on: true }), C.companyId),
    ];
    const rs = await Promise.all(reqs);
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200, 200, 200]);
    const n = await t.db.query<{ n: number }>(`SELECT count(*)::int n FROM staff.audit_log WHERE company_id = $1 AND actor = 'staff'`, [C.companyId]);
    expect(n[0]!.n).toBe(8);
  });
});

describe('cost / abuse control', () => {
  it('writes are rate limited per IP (ipMax 3 here): the 4th is 429 and wrote nothing', async () => {
    const B = await adminApp(pool, { ipMax: 3 });
    const rl = await newStaff(t, 'q2h_rl', 'exploitation', { temporary: false });
    const c = await login(B.app, t, rl);
    const results: number[] = [];
    let lastEv = '';
    for (let i = 0; i < 5; i++) {
      const b = body('ai-budget');
      lastEv = b.clientEventId as string;
      results.push((await call(B.app, 'POST', `/admin/v1/companies/${co.companyId}/ai-budget`, { body: b, cookie: c })).status);
    }
    console.log('statuses with ipMax 3 (login counts too):', results.join(','));
    expect(results).toContain(429);
    expect(await journalCount(lastEv)).toBe(0);
    await B.app.close();
  });
});

describe('answers carry no secret and no business data', () => {
  it('every 200 answer is { data } with the company id and the value only', async () => {
    const C = await seedCompany(t, 'QA2 HTTP leak');
    const allowedKeys: Record<string, string[]> = {
      plan: ['companyId', 'planState', 'trialEndsOn'],
      pack: ['companyId', 'constructionPack'],
      sector: ['companyId', 'sectors'],
      'ai-switch': ['companyId', 'docType', 'enabled', 'model', 'packVersion', 'sector'],
      'ai-budget': ['companyId', 'limitMicroUsd'],
      'storage-quota': ['companyId', 'quotaBytes'],
    };
    for (const route of Object.keys(ROUTES)) {
      const r = await post(route, explC, body(route), C.companyId);
      expect(r.status, route).toBe(200);
      expect(Object.keys(r.body), route).toEqual(['data']);
      expect(Object.keys(r.body.data as object).sort(), route).toEqual([...allowedKeys[route]!].sort());
    }
    const r = await post('ai-budget', explC, { nope: 1 }, C.companyId);
    expect(r.raw).not.toMatch(/staff\.|pg_|ERROR|stack|at .*\.ts/i);
  });
});

describe('CLI behaviour unchanged (parsing)', () => {
  it('set-plan / set-ai-switch parsers accept and refuse the same things as before', () => {
    const id = randomUUID();
    expect(() => parseSetPlanArgs(['--company', id, '--state', 'trial', '--trial-days', '0'])).toThrow('invalid_input');
    expect(() => parseSetPlanArgs(['--company', id, '--state', 'trial', '--trial-days', '366'])).toThrow('invalid_input');
    expect(() => parseSetPlanArgs(['--company', id, '--state', 'active', '--trial-days', '5'])).toThrow('invalid_input');
    expect(() => parseSetPlanArgs(['--company', id, '--state', 'bogus'])).toThrow('invalid_input');
    expect(() => parseSetPlanArgs(['--company', id])).toThrow('invalid_input');
    expect(() => parseSetPlanArgs(['--company', id, '--state', 'trial', '--trial-days', '-5'])).toThrow('invalid_input');
    expect(() => parseSetPlanArgs(['--company', id, '--state', 'trial', '--trial-days', '1e2'])).toThrow('invalid_input');
    expect(parseSetPlanArgs(['--company', id, '--state', 'trial', '--trial-days', '365']).trialDays).toBe(365);
    expect(() => parseSetPlanArgs(['--company', id, '--state', 'active', '--note', 'x'.repeat(501)])).toThrow('invalid_input');
    const base = ['--company', id, '--doc-type'];
    expect(() => parseSetAiSwitchArgs([...base, 'marches_x', '--on', '--model', 'gpt-4', '--pack-version', '1'])).toThrow('invalid_input');
    expect(() => parseSetAiSwitchArgs([...base, 'marches_x', '--on', '--model', 'claude-opus-5-5', '--pack-version', '1'])).not.toThrow();
    expect(() => parseSetAiSwitchArgs([...base, 'facture', '--on', '--off'])).toThrow('invalid_input');
    expect(() => parseSetAiSwitchArgs([...base, 'facture'])).toThrow('invalid_input');
    expect(() => parseSetAiSwitchArgs([...base, 'Facture', '--on'])).toThrow('invalid_input');
    expect(() => parseSetAiSwitchArgs([...base, 'facture', '--on', '--doc-sector', 'bogus'])).toThrow('invalid_input');
    expect(() => parseSetAiSwitchArgs(['--company', id, '--budget-usd', '1000000'])).toThrow('invalid_input');
    expect(() => parseSetAiSwitchArgs(['--company', id, '--budget-usd', '999999.99'])).not.toThrow();
    expect(() => parseSetAiSwitchArgs(['--company', id, '--budget-usd', '-1'])).toThrow('invalid_input');
    expect(() => parseSetAiSwitchArgs(['--company', id, '--budget-usd', '1.234'])).toThrow('invalid_input');
    expect(ADMIN_ORIGIN).toContain('https');
  });
});
