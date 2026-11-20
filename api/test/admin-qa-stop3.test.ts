// QA STOP 3 (independent review) through HTTP: CSV edge cases, export headers / limits / logs, AI month parsing,
// the canary on the AI and demo answers.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { csvCell } from '../src/admin/core/csv.js';
import type { DbPool } from '../src/db.js';
import { poolFor } from './helpers.js';
import { adminApp, call, login, newStaff, type AdminApp } from './admin-helpers.js';

let t: TestDb;
let pool: DbPool;
let A: AdminApp;
let L: AdminApp; // limited export budget + logs
let adm = '';
let lect = '';
let co: SeededCompany;
const PROPOSAL = randomUUID();
const REASON = 'liste pour la campagne d’appels';

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t);
  A = await adminApp(pool);
  L = await adminApp(pool, { loginIpMax: 3 }, 'info');
  const a = await newStaff(t, 'q3_adm', 'admin', { temporary: false });
  const l = await newStaff(t, 'q3_lect', 'lecture', { temporary: false });
  adm = await login(A.app, t, a);
  lect = await login(A.app, t, l);
  co = await seedCompany(t, 'QA3 Gamma SARL');
  await t.db.query(
    `INSERT INTO public.demo_requests (first_name, last_name, email, company_size, company_name, ice, job_role, heard_from)
     VALUES ($1,'N','=cmd|x@exemple.test','1-10','Soc',$2,$3,$4)`,
    ['=SUM(1+1)', '000000000000201', '\n=1+1', '＝1+1'],
  );
  await t.asAdmin(async (q) => {
    await q('SET LOCAL session_replication_role = replica');
    await q(
      `INSERT INTO public.ai_usage (company_id, task, proposal_id, model, input_tokens, output_tokens, cost_micro_usd, outcome, user_id)
       VALUES ($1, 'tender_read', $2, 'claude-x', 10, 5, 100, 'ok', $3)`,
      [co.companyId, PROPOSAL, co.userIds.owner],
    );
  });
});
afterAll(async () => {
  await A.app.close();
  await L.app.close();
  await pool.end();
  await t.db.close();
});

const exp = (app: AdminApp, cookie: string, extra: Record<string, unknown> = {}) =>
  call(app.app, 'POST', '/admin/v1/demo-requests/export', { cookie, body: { clientEventId: randomUUID(), reason: REASON, ...extra } });

describe('QA3 CSV guard (unit)', () => {
  const cases: [string, string][] = [
    ['=1+1', `"'=1+1"`],
    ['+1', `"'+1"`],
    ['-1', `"'-1"`],
    ['@a', `"'@a"`],
    ['\t=1', `"'\t=1"`],
    ['\r=1', `"'\r=1"`],
    ['a=1', `"a=1"`],
    ['say "hi"', `"say ""hi"""`],
  ];
  for (const [i, o] of cases) it(`${JSON.stringify(i)}`, () => expect(csvCell(i)).toBe(o));
  // FLIPPED after the S3-3 fix: these OWASP cases were documented gaps (reported as Nice); now prefixed too.
  it('leading space / newline / fullwidth equals are prefixed (S3-3 fixed)', () => {
    expect(csvCell(' =1+1')).toBe(`"' =1+1"`);
    expect(csvCell('\n=1+1')).toBe(`"'\n=1+1"`);
    expect(csvCell('＝1+1')).toBe(`"'＝1+1"`);
    expect(csvCell(' +1')).toBe(`"' +1"`);
    expect(csvCell('Société a=1')).toBe(`"Société a=1"`);
    expect(csvCell('a\n=1')).toBe(`"a\n=1"`);
  });
});

describe('QA3 export over HTTP', () => {
  it('headers: attachment name is server-built, nosniff, no-store; body guards the dangerous cells', async () => {
    const r = await exp(A, adm);
    expect(r.status, r.raw).toBe(200);
    expect(r.headers['content-disposition']).toMatch(/^attachment; filename="demandes-demo-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.raw).toContain(`"'=cmd|x@exemple.test"`);
    expect(r.raw).toContain(`"'=SUM(1+1)"`);
  });
  it('GET on the export route and lecture are refused; odd bodies -> 400', async () => {
    expect((await call(A.app, 'GET', '/admin/v1/demo-requests/export', { cookie: adm })).status).toBe(404);
    expect((await exp(A, lect)).status).toBe(403);
    for (const extra of [{ since: '2026-02-31' }, { since: '20260101' }, { since: 5 }, { extra: 1 }, { reason: 'court' }, { clientEventId: 'x' }]) {
      const r = await exp(A, adm, extra);
      expect(r.status, JSON.stringify(extra)).toBe(400);
      expect(r.raw).not.toContain('exemple.test');
    }
    expect((await exp(A, adm, { reason: 'x\u0000yyyyyyyyy' })).status).toBe(400);
  });
  it('export rate limit uses the login budget (3 per minute here), then 429 json, no data', async () => {
    const a = await newStaff(t, 'q3_adm_b', 'admin', { temporary: false });
    const ck = await login(L.app, t, a);
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await exp(L, ck)).status);
    expect(codes.filter((c) => c === 200).length).toBeLessThanOrEqual(3);
    expect(codes).toContain(429);
  });
  it('logs carry no prospect data, no reason text, no cookie', async () => {
    const all = L.logs.join('');
    expect(all).not.toContain('exemple.test');
    expect(all).not.toContain('SUM(1+1)');
    expect(all).not.toContain(REASON);
    expect(all).not.toMatch(/__Host-mo_adm=/);
  });
});

describe('QA3 AI over HTTP', () => {
  it('month param: refused shapes -> 400; repeated param -> 400; no leak of ids', async () => {
    for (const q of ['2026-1', '2026-13', '2026-11%0A', '%202026-11', '2026-11-01', 'a&month=b', '2026-11&month=2026-12', '2026-11&x=1', '%EF%BC%92%EF%BC%90%EF%BC%92%EF%BC%96-11']) {
      const r = await call(A.app, 'GET', `/admin/v1/ai/usage?month=${q}`, { cookie: lect });
      expect(r.status, q).toBe(400);
    }
    for (const u of ['/admin/v1/ai/usage', `/admin/v1/ai/usage/${co.companyId}`, '/admin/v1/ai/usage?month=2999-12']) {
      const r = await call(A.app, 'GET', u, { cookie: lect });
      expect(r.status, u).toBe(200);
      expect(r.raw).not.toContain(PROPOSAL);
      expect(r.raw).not.toContain(co.userIds.owner);
      expect(r.raw).not.toMatch(/proposal|user_?id/i);
    }
    expect((await call(A.app, 'GET', '/admin/v1/ai/usage/not-a-uuid', { cookie: lect })).status).toBe(404);
    expect((await call(A.app, 'GET', `/admin/v1/ai/usage/${randomUUID()}`, { cookie: lect })).status).toBe(404);
    expect((await call(A.app, 'GET', '/admin/v1/ai/usage')).status).toBe(401);
  });
});
