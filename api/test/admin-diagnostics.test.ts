// Support & diagnostics (migration 1493): activity radar (rule, tabs, sort, paging, counts only), searchable journal,
// infrastructure pulse (backup from its heartbeat), role floor and 401 without a session.
// The four routes are registered on a small Fastify here (server.ts is a shared file). The staff member is made by the real
// staff.create_staff function and holds a real staff.sessions row (the database checks it, as in production).
import cookie from '@fastify/cookie';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { createHash, randomBytes } from 'node:crypto';
import type { AdminConfig } from '../src/admin/config.js';
import { registerAdminDiagnosticsRoutes } from '../src/admin/diagnostics-routes.js';
import { mapStaffError } from '../src/admin/tx.js';
import type { DbPool } from '../src/db.js';
import { poolFor } from './helpers.js';

let t: TestDb;
let pool: DbPool;
let D: FastifyInstance;
let lect: { id: string; email: string };
let cookieStr = '';
let busy: SeededCompany;
let quiet: SeededCompany;
let risk: SeededCompany;
let dead: SeededCompany;
const CANARY = 'CANARY-DIAG-9Z';

const get = async (url: string, c: string | null = cookieStr) => {
  const res = await D.inject({ method: 'GET', url, headers: c ? { cookie: c } : {} });
  let body: Record<string, any> = {};
  try {
    body = res.json();
  } catch {
    body = {};
  }
  return { status: res.statusCode, body, raw: res.body };
};

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t);
  D = Fastify();
  await D.register(cookie);
  D.setErrorHandler(async (err, _req, reply) => {
    const m = mapStaffError(err);
    return reply.code(m ? m.status : 500).send({ code: m ? m.code : 'internal' });
  });
  registerAdminDiagnosticsRoutes(D, { pool, config: { ipMax: 10_000 } as AdminConfig });
  await D.ready();
  const made = await t.db.query<{ id: string }>(`SELECT staff.create_staff('diag-lect@mosaid.test', 'Staff diag', 'lecture', 'hash', 'salt')::text AS id`);
  lect = { id: made[0]!.id, email: 'diag-lect@mosaid.test' };
  await t.db.query('UPDATE staff.staff_users SET pw_temporary = false WHERE id = $1', [lect.id]);
  const token = randomBytes(32).toString('base64url');
  await t.db.query(`INSERT INTO staff.sessions (token_hash, staff_id, expires_at, ip) VALUES ($1, $2, now() + interval '1 day', '198.51.100.1')`, [
    createHash('sha256').update(token).digest('hex'),
    lect.id,
  ]);
  cookieStr = `__Host-mo_adm=${token}`;

  busy = await seedCompany(t, 'Atelier Actif');
  quiet = await seedCompany(t, 'Atelier Silencieux');
  risk = await seedCompany(t, 'Atelier Fragile');
  dead = await seedCompany(t, 'Atelier Dormant');
  await t.asAdmin(async (q) => {
    await q('SET LOCAL session_replication_role = replica');
    const session = (c: SeededCompany, daysAgo: number) =>
      q(
        `INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, created_at, expires_at)
         VALUES (encode(sha256(gen_random_uuid()::text::bytea), 'hex'), $2, $1, $3, now() - make_interval(days => $4), now() + interval '1 day')`,
        [c.companyId, c.userIds.owner, c.deviceId, daysAgo],
      );
    const invoice = (c: SeededCompany, daysAgo: number, note = 'x') =>
      q(
        `INSERT INTO public.invoices (company_id, kind, customer_id, prices_include_vat, payment_terms_text, created_by, created_at)
         VALUES ($1, 'invoice', gen_random_uuid(), true, $2, $3, now() - make_interval(days => $4))`,
        [c.companyId, note, c.userIds.owner, daysAgo],
      );
    // busy: login today, 5 invoices (one holding the canary in a free text), 3 stock movements -> active
    await session(busy, 0);
    for (let i = 0; i < 5; i++) await invoice(busy, 1, i === 0 ? `Paiement ${CANARY}` : 'x');
    for (let i = 0; i < 3; i++) {
      await q(
        `INSERT INTO public.stock_movements (company_id, item_id, location_id, movement_type, qty_base, value_centimes, source_type, created_by)
         VALUES ($1, gen_random_uuid(), gen_random_uuid(), 'receipt', 5, 100, 'test', $2)`,
        [busy.companyId, busy.userIds.owner],
      );
    }
    // quiet: login 2 days ago, nothing created -> score 40 -> at risk
    await session(quiet, 2);
    // risk: no login for 10 days, one invoice yesterday -> not dormant, login 10 days ago = 20 + 6 -> at risk
    await session(risk, 10);
    await invoice(risk, 1);
    // dead: login 30 days ago, an invoice 20 days ago (outside the window) -> dormant
    await session(dead, 30);
    await invoice(dead, 20);
  });
});

afterAll(async () => {
  await D.close();
  await pool.end();
  await t.db.close();
});

describe('role and session', () => {
  it('401 without a session on every diagnostics route', async () => {
    for (const u of ['/admin/v1/diagnostics/companies', '/admin/v1/diagnostics/audit', '/admin/v1/diagnostics/audit/facets', '/admin/v1/diagnostics/infra']) {
      const r = await get(u, null);
      expect(r.status, u).toBe(401);
    }
  });
  it('a forged cookie is refused by the database', async () => {
    const r = await get('/admin/v1/diagnostics/infra', '__Host-mo_adm=' + 'a'.repeat(43));
    expect(r.status).toBe(401);
  });
});

describe('activity radar', () => {
  it('flags and counts follow the one rule; counts only, never a document', async () => {
    const r = await get('/admin/v1/diagnostics/companies?sort=name&dir=asc');
    expect(r.status).toBe(200);
    expect(r.body.windowDays).toBe(7);
    const by = Object.fromEntries((r.body.rows as any[]).map((x) => [x.name, x]));
    expect(by['Atelier Actif']).toMatchObject({ invoices7d: 5, stock7d: 3, quotes7d: 0, flag: 'active' });
    expect(by['Atelier Actif'].score).toBe(40 + 30 + 0 + Math.round((3 / 10) * 15));
    expect(by['Atelier Silencieux']).toMatchObject({ invoices7d: 0, flag: 'at_risk', score: 40 });
    expect(by['Atelier Fragile']).toMatchObject({ invoices7d: 1, flag: 'at_risk', score: 26 });
    expect(by['Atelier Dormant']).toMatchObject({ invoices7d: 0, flag: 'dormant', score: 0 });
    expect(r.body.counts.all).toBe(r.body.rows.length);
    expect(r.body.counts.dormant).toBeGreaterThanOrEqual(1);
    expect(r.raw).not.toContain(CANARY);
    expect(Object.keys(by['Atelier Actif']).sort()).toEqual(['createdAt', 'flag', 'id', 'invoices7d', 'lastLoginAt', 'name', 'quotes7d', 'score', 'status', 'stock7d']);
  });
  it('tab filter, search, sort and paging', async () => {
    const dormant = await get('/admin/v1/diagnostics/companies?tab=dormant&search=atelier');
    expect((dormant.body.rows as any[]).map((x) => x.name)).toEqual(['Atelier Dormant']);
    expect(dormant.body.total).toBe(1);
    expect(dormant.body.counts).toMatchObject({ all: 4, active: 1, atRisk: 2, dormant: 1 });
    const byScore = await get('/admin/v1/diagnostics/companies?search=atelier&sort=score&dir=desc');
    expect((byScore.body.rows as any[]).map((x) => x.name)).toEqual(['Atelier Actif', 'Atelier Silencieux', 'Atelier Fragile', 'Atelier Dormant']);
    const past = await get('/admin/v1/diagnostics/companies?search=atelier&page=3');
    expect(past.body.rows).toEqual([]);
    expect(past.body.counts.all).toBe(4);
  });
  it('bad input is a clean 400', async () => {
    for (const q of ['tab=nope', 'sort=password', 'dir=up', 'page=0', 'extra=1']) {
      const r = await get('/admin/v1/diagnostics/companies?' + q);
      expect(r.status, q).toBe(400);
    }
  });
});

describe('journal search', () => {
  beforeAll(async () => {
    const ins = (action: string, company: string | null, reason: string, ip: string | null, before: object | null, after: object | null, daysAgo: number) =>
      t.db.query(
        `INSERT INTO staff.audit_log (at, actor, staff_id, action, company_id, target, reason, before, after, ip)
         VALUES (now() - make_interval(days => $7), 'staff', $1, $2, $3, 'cible', $4, $5, $6, $8)`,
        [lect.id, action, company, reason, before, after, daysAgo, ip],
      );
    await ins('company.plan_set', busy.companyId, 'passage en abonnement payant', '203.0.113.9', { planState: 'trial' }, { planState: 'active' }, 1);
    await ins('company.sectors_set', quiet.companyId, 'secteur corrigé à la demande', null, null, null, 40);
  });
  it('filters by text, action, company, staff and date; returns ip and before / after', async () => {
    const all = await get('/admin/v1/diagnostics/audit');
    expect(all.status).toBe(200);
    const plan = (all.body.rows as any[]).find((x) => x.action === 'company.plan_set');
    expect(plan).toMatchObject({ ip: '203.0.113.9', companyName: 'Atelier Actif', before: { planState: 'trial' }, after: { planState: 'active' }, staffEmail: lect.email });
    const byText = await get('/admin/v1/diagnostics/audit?q=abonnement');
    expect(byText.body.total).toBe(1);
    const byCompanyName = await get('/admin/v1/diagnostics/audit?q=silencieux');
    expect((byCompanyName.body.rows as any[]).map((x) => x.action)).toEqual(['company.sectors_set']);
    expect((await get('/admin/v1/diagnostics/audit?action=company.sectors_set')).body.total).toBe(1);
    expect((await get(`/admin/v1/diagnostics/audit?companyId=${busy.companyId}`)).body.total).toBe(1);
    expect((await get(`/admin/v1/diagnostics/audit?staffId=${lect.id}`)).body.total).toBeGreaterThanOrEqual(2);
    const since = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10);
    const recent = await get(`/admin/v1/diagnostics/audit?since=${since}&action=company.sectors_set`);
    expect(recent.body.total).toBe(0);
    const old = await get(`/admin/v1/diagnostics/audit?until=${since}&q=secteur`);
    expect(old.body.total).toBe(1);
    const noIp = (old.body.rows as any[])[0];
    expect(noIp.ip).toBeNull();
    expect(noIp.before).toBeNull();
  });
  it('facets list actions, staff and the companies named; bad input is 400', async () => {
    const f = await get('/admin/v1/diagnostics/audit/facets');
    expect(f.status).toBe(200);
    expect(f.body.actions).toEqual(expect.arrayContaining(['company.plan_set', 'company.sectors_set']));
    expect((f.body.staff as any[]).some((s) => s.email === lect.email)).toBe(true);
    expect((f.body.companies as any[]).map((c) => c.name)).toEqual(expect.arrayContaining(['Atelier Actif', 'Atelier Silencieux']));
    for (const q of ['companyId=not-a-uuid', 'since=2026-13-45x', 'action=DROP TABLE', 'page=0']) {
      expect((await get('/admin/v1/diagnostics/audit?' + q)).status, q).toBe(400);
    }
  });
});

describe('infrastructure pulse', () => {
  it('no beat yet: backup unknown, never green', async () => {
    const r = await get('/admin/v1/diagnostics/infra');
    expect(r.status).toBe(200);
    expect(r.body.backup.state).toBe('unknown');
    expect(r.body.databaseBytes).toBeGreaterThan(0);
    expect(r.body.jobs).toHaveLength(8);
  });
  it('a fresh good backup is ok with size and checksum; older than 26 h is stale; a failure is failed', async () => {
    const sha = 'ab'.repeat(32);
    const beat = (ok: boolean, detail: string, hoursAgo: number) =>
      t.db.query(
        `INSERT INTO staff.ops_heartbeats (job, at, ok, detail, last_ok_at) VALUES ('backup', now() - make_interval(hours => $3), $1, $2, now() - make_interval(hours => $3))
         ON CONFLICT (job) DO UPDATE SET at = EXCLUDED.at, ok = EXCLUDED.ok, detail = EXCLUDED.detail, last_ok_at = EXCLUDED.last_ok_at`,
        [ok, detail, hoursAgo],
      );
    await beat(true, `exit=0 size=12345 sha256=${sha}`, 3);
    let r = await get('/admin/v1/diagnostics/infra');
    expect(r.body.backup).toMatchObject({ state: 'ok', sizeBytes: 12345, checksum: sha });
    expect(r.body.backup.ageSeconds).toBeGreaterThan(3 * 3600 - 60);
    await beat(true, 'exit=0', 27);
    r = await get('/admin/v1/diagnostics/infra');
    expect(r.body.backup.state).toBe('stale');
    await beat(false, 'exit=1', 1);
    r = await get('/admin/v1/diagnostics/infra');
    expect(r.body.backup.state).toBe('failed');
  });
});
