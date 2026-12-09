// /v1/public/ops-status (1481): protected read-only operational health endpoint for n8n workflow 16.
// Verifies fail-closed 404 when N8N_OPS_STATUS_KEY unset, 401 on missing/empty/wrong/query-param/other keys,
// 200 with Cache-Control: no-store, NO CORS, exact schema, zero tenant leakage, ok aggregation logic,
// 503 on DB failure, and per-IP rate limiting.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { loadConfig } from '../src/config.js';
import { singleConnectionPool, type DbPool } from '../src/db.js';
import { OPS_STATUS_ROUTE } from '../src/public/ops-status.js';
import { buildServer } from '../src/server.js';
import { lastMigrationName, testConfig } from './helpers.js';

const OPS_KEY = 'ops-status-secret-key-0123456789abcdef0123456789';
const SITE_KEY = 'site-posts-secret-key-0123456789abcdef0123456789';
const LIFECYCLE_KEY = 'lifecycle-secret-key-0123456789abcdef01234567890';

let t: TestDb;
let co: SeededCompany;
let pool: DbPool;
let app: FastifyInstance;
let appOff: FastifyInstance;
const logs: string[] = [];

beforeAll(async () => {
  t = await createTestDb();
  co = await seedCompany(t, 'Entreprise Confidentielle SARL');
  pool = singleConnectionPool(t.db);
  const logStream = new Writable({
    write(chunk, _enc, cb) {
      logs.push(String(chunk));
      cb();
    },
  });
  app = buildServer({
    db: pool,
    config: testConfig({
      logLevel: 'trace',
      opsStatusKey: OPS_KEY,
      siteWriteKey: SITE_KEY,
      publicSiteOrigins: ['https://mosaid.ma'],
    }),
    logStream,
  });
  appOff = buildServer({
    db: pool,
    config: testConfig({ siteWriteKey: SITE_KEY }),
  });
  await app.ready();
  await appOff.ready();
});

afterAll(async () => {
  await app.close();
  await appOff.close();
  await t.db.close();
});

beforeEach(async () => {
  await t.db.query('DELETE FROM staff.ops_heartbeats');
  await t.db.query('DELETE FROM staff.server_flags');
});

describe('config validation for N8N_OPS_STATUS_KEY', () => {
  const base = {
    DATABASE_URL: 'postgres://x/y',
    PIN_PEPPER: 'p'.repeat(40),
    FILES_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'),
  };

  it('absent or blank -> opsStatusKey undefined; valid 32+ char key -> accepted', () => {
    expect(loadConfig(base).opsStatusKey).toBeUndefined();
    expect(loadConfig({ ...base, N8N_OPS_STATUS_KEY: '   ' }).opsStatusKey).toBeUndefined();
    expect(loadConfig({ ...base, N8N_OPS_STATUS_KEY: OPS_KEY }).opsStatusKey).toBe(OPS_KEY);
  });

  it('rejects short key (< 32 chars) and rejects reusing N8N_SITE_POSTS_KEY without leaking the value', () => {
    const shortVal = 'too-short-secret';
    expect(() => loadConfig({ ...base, N8N_OPS_STATUS_KEY: shortVal })).toThrow(/N8N_OPS_STATUS_KEY/);
    try {
      loadConfig({ ...base, N8N_OPS_STATUS_KEY: shortVal });
    } catch (e) {
      expect(String((e as Error).message)).not.toContain(shortVal);
    }
    expect(() =>
      loadConfig({ ...base, N8N_SITE_POSTS_KEY: SITE_KEY, N8N_OPS_STATUS_KEY: SITE_KEY }),
    ).toThrow(/N8N_OPS_STATUS_KEY/);
  });
});

describe('GET /v1/public/ops-status: fail-closed auth & headers', () => {
  it('returns 404 when N8N_OPS_STATUS_KEY is unset, with Cache-Control: no-store and no CORS', async () => {
    const r = await appOff.inject({
      method: 'GET',
      url: OPS_STATUS_ROUTE,
      headers: { 'x-mosaid-key': OPS_KEY, origin: 'https://mosaid.ma' },
    });
    expect(r.statusCode).toBe(404);
    expect(r.json()).toEqual({ code: 'not_found' });
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
    expect(r.headers['set-cookie']).toBeUndefined();
  });

  it('returns 401 on missing, empty, wrong, site-posts, lifecycle, or query-param key', async () => {
    const cases: { url: string; headers: Record<string, string> }[] = [
      { url: OPS_STATUS_ROUTE, headers: {} },
      { url: OPS_STATUS_ROUTE, headers: { 'x-mosaid-key': '' } },
      { url: OPS_STATUS_ROUTE, headers: { 'x-mosaid-key': 'wrong' } },
      { url: OPS_STATUS_ROUTE, headers: { 'x-mosaid-key': `${OPS_KEY}x` } },
      { url: OPS_STATUS_ROUTE, headers: { 'x-mosaid-key': OPS_KEY.slice(1) } },
      { url: OPS_STATUS_ROUTE, headers: { 'x-mosaid-key': SITE_KEY } },
      { url: OPS_STATUS_ROUTE, headers: { 'x-mosaid-key': LIFECYCLE_KEY } },
      // Query-string key MUST NOT be accepted (case-insensitive)
      { url: `${OPS_STATUS_ROUTE}?key=${encodeURIComponent(OPS_KEY)}`, headers: {} },
      { url: `${OPS_STATUS_ROUTE}?KEY=${encodeURIComponent(OPS_KEY)}`, headers: {} },
      { url: `${OPS_STATUS_ROUTE}?Key=${encodeURIComponent(OPS_KEY)}`, headers: {} },
    ];
    for (const c of cases) {
      const r = await app.inject({ method: 'GET', url: c.url, headers: c.headers });
      expect(r.statusCode, JSON.stringify(c)).toBe(401);
      expect(r.json()).toEqual({ code: 'unauthorized' });
      expect(r.headers['cache-control']).toBe('no-store');
      expect(r.headers['access-control-allow-origin']).toBeUndefined();
    }
    // Neither header key nor ?key= query param may leak into API logs.
    expect(logs.join('\n')).not.toContain(OPS_KEY);
  });

  it('returns 200 on valid X-Mosaid-Key with Cache-Control: no-store, NO CORS, NO cookies, exact schema, and ZERO tenant data', async () => {
    const secretIce = '001122334455667';
    const secretEmail = 'dg@entreprise-confidentielle.ma';
    const secretPhone = '+212611223344';
    await t.asAdmin(async (q) => {
      await q(
        `INSERT INTO public.company_legal_details (company_id, legal_name, ice, phone, email)
         VALUES ($1, 'Entreprise Confidentielle Legal', $2, $3, $4)
         ON CONFLICT (company_id) DO UPDATE SET ice = EXCLUDED.ice, phone = EXCLUDED.phone, email = EXCLUDED.email`,
        [co.companyId, secretIce, secretPhone, secretEmail],
      );
      await q(
        `INSERT INTO auth.credentials (user_id, phone_e164, email, email_verified_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (user_id) DO UPDATE SET phone_e164 = EXCLUDED.phone_e164, email = EXCLUDED.email, email_verified_at = now()`,
        [co.userIds.owner, secretPhone, secretEmail],
      );
    });
    await t.db.query(`SELECT staff.record_heartbeat('backup', true, 'exit=0')`);
    await t.db.query(`SELECT staff.record_heartbeat('backup_check', true, 'exit=0')`);
    await t.db.query(`SELECT staff.record_heartbeat('health_beat', true, 'root_free=55% backup_free=70%')`);
    await t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_auth');
      await q(`SELECT auth.report_server_flags(false, true, false, 'off')`);
    });

    const r = await app.inject({
      method: 'GET',
      url: OPS_STATUS_ROUTE,
      headers: {
        'x-mosaid-key': OPS_KEY,
        // Even if an Origin or stray cookie is sent, no CORS header is emitted and cookies are ignored.
        origin: 'https://mosaid.ma',
        cookie: '__Host-mo_sess=forged-cookie-value',
      },
    });
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
    expect(r.headers['access-control-allow-credentials']).toBeUndefined();
    expect(r.headers['set-cookie']).toBeUndefined();

    const body = r.json() as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([
      'backup',
      'checkedAt',
      'errorCounts',
      'heartbeats',
      'issueRegister',
      'migrations',
      'ok',
      'serverFlags',
      'uptimeSeconds',
    ]);
    expect(body.ok).toBe(true);
    expect(body.migrations).toBe(lastMigrationName());
    expect(body.issueRegister).toBeNull();
    expect(typeof body.checkedAt).toBe('string');
    expect(Number.isNaN(Date.parse(String(body.checkedAt)))).toBe(false);
    expect(typeof body.uptimeSeconds).toBe('number');
    expect(body.uptimeSeconds).toBeGreaterThanOrEqual(0);
    expect(body.serverFlags).toEqual({ sms: 'no', email: 'yes', ai_client: 'no', inbox_reader: 'no' });
    expect(body.errorCounts).toEqual({
      lifecycleFailed: 0,
      lifecyclePending: 0,
      inboxFailed: 0,
      inboxStuck: 0,
    });

    const raw = r.body;
    for (const forbidden of [
      co.companyId,
      'Entreprise Confidentielle',
      co.userIds.owner,
      secretIce,
      secretEmail,
      secretPhone,
      OPS_KEY,
      SITE_KEY,
    ]) {
      expect(raw, `response must not contain ${forbidden}`).not.toContain(forbidden);
    }
  });
});

describe('GET /v1/public/ops-status: ok aggregation, issueRegister, DB outage, and rate limit', () => {
  const get = (srv = app) => srv.inject({ method: 'GET', url: OPS_STATUS_ROUTE, headers: { 'x-mosaid-key': OPS_KEY } });

  it('ok=false when any critical heartbeat (backup, backup_check, health_beat) is failed or stale; non-critical failure keeps ok=true', async () => {
    // Non-critical heartbeat failed/late -> ok stays true
    await t.db.query(`SELECT staff.record_heartbeat('backup', true, 'exit=0')`);
    await t.db.query(`SELECT staff.record_heartbeat('backup_check', true, 'exit=0')`);
    await t.db.query(`SELECT staff.record_heartbeat('health_beat', true, 'root_free=50% backup_free=50%')`);
    await t.db.query(`SELECT staff.record_heartbeat('purge_drive', false, 'exit=1')`);
    expect((await get()).json().ok).toBe(true);

    // backup failed -> ok=false
    await t.db.query(`SELECT staff.record_heartbeat('backup', false, 'exit=1')`);
    let body = (await get()).json();
    expect(body.ok).toBe(false);
    expect(body.backup.state).toBe('failed');

    // backup ok again, but stale (> 48 h) -> ok=false
    await t.db.query(`SELECT staff.record_heartbeat('backup', true, 'exit=0')`);
    await t.db.query(`UPDATE staff.ops_heartbeats SET at = now() - interval '49 hours' WHERE job = 'backup'`);
    body = (await get()).json();
    expect(body.ok).toBe(false);
    expect(body.backup.state).toBe('late');

    // backup fresh, backup_check failed -> ok=false
    await t.db.query(`SELECT staff.record_heartbeat('backup', true, 'exit=0')`);
    await t.db.query(`SELECT staff.record_heartbeat('backup_check', false, 'exit=1')`);
    body = (await get()).json();
    expect(body.ok).toBe(false);
    expect(body.backup.check.state).toBe('failed');

    // backup_check ok, health_beat stale (> 30 min) -> ok=false
    await t.db.query(`SELECT staff.record_heartbeat('backup_check', true, 'exit=0')`);
    await t.db.query(`UPDATE staff.ops_heartbeats SET at = now() - interval '35 minutes' WHERE job = 'health_beat'`);
    body = (await get()).json();
    expect(body.ok).toBe(false);

    // health_beat fresh & ok -> ok=true
    await t.db.query(`SELECT staff.record_heartbeat('health_beat', true, 'root_free=50% backup_free=50%')`);
    expect((await get()).json().ok).toBe(true);
  });

  it('includes issueRegister status when ISSUE_REGISTER_HEALTH_DIR is configured and reflects it in ok', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mosaid-ops-reg-'));
    const fixedNow = new Date('2026-12-07T10:00:00Z');
    const regApp = buildServer({
      db: pool,
      config: testConfig({ opsStatusKey: OPS_KEY, issueRegisterHealthDir: dir }),
      now: () => fixedNow,
    });
    await regApp.ready();
    try {
      // Missing files -> unverified -> ok=false
      let r = await get(regApp);
      expect(r.statusCode).toBe(200);
      expect(r.json().issueRegister).toEqual({ status: 'unverified' });
      expect(r.json().ok).toBe(false);

      // Healthy -> ok=true
      writeFileSync(join(dir, 'timer-state'), 'active\n');
      writeFileSync(join(dir, 'last-ok'), `${Math.floor(fixedNow.getTime() / 1000) - 60}\n`);
      r = await get(regApp);
      expect(r.json().issueRegister).toEqual({ status: 'healthy' });
      expect(r.json().ok).toBe(true);

      // Stale (> 15 min) -> ok=false
      writeFileSync(join(dir, 'last-ok'), `${Math.floor(fixedNow.getTime() / 1000) - 20 * 60}\n`);
      r = await get(regApp);
      expect(r.json().issueRegister).toEqual({ status: 'stale' });
      expect(r.json().ok).toBe(false);

      // Held -> ok=false
      writeFileSync(join(dir, 'held'), '1\n');
      r = await get(regApp);
      expect(r.json().issueRegister).toEqual({ status: 'held' });
      expect(r.json().ok).toBe(false);
    } finally {
      await regApp.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns 503 with ok=false and zero SQL leakage when DB is unreachable', async () => {
    const brokenPool: DbPool = {
      connect: async () => {
        throw new Error('ECONNREFUSED postgres://erp_api:secret@db:5432/erp');
      },
      end: async () => {},
    };
    const brokenApp = buildServer({
      db: brokenPool,
      config: testConfig({ opsStatusKey: OPS_KEY }),
    });
    await brokenApp.ready();
    try {
      const r = await get(brokenApp);
      expect(r.statusCode).toBe(503);
      expect(r.headers['cache-control']).toBe('no-store');
      expect(r.json()).toMatchObject({
        ok: false,
        migrations: null,
        backup: null,
        heartbeats: [],
        errorCounts: null,
        serverFlags: null,
      });
      expect(r.body).not.toContain('ECONNREFUSED');
      expect(r.body).not.toContain('postgres://');
    } finally {
      await brokenApp.close();
    }
  });

  it('enforces per-IP rate limit (60/min -> 61st returns 429)', async () => {
    const limited = buildServer({
      db: pool,
      config: testConfig({ opsStatusKey: OPS_KEY }),
    });
    await limited.ready();
    try {
      const codes: number[] = [];
      for (let i = 0; i < 61; i++) {
        const r = await limited.inject({
          method: 'GET',
          url: OPS_STATUS_ROUTE,
          headers: { 'x-mosaid-key': 'wrong' },
        });
        codes.push(r.statusCode);
        if (i === 60) expect(r.headers['cache-control']).toBe('no-store');
      }
      expect(codes.slice(0, 60).every((c) => c === 401)).toBe(true);
      expect(codes[60]).toBe(429);
    } finally {
      await limited.close();
    }
  });
});
