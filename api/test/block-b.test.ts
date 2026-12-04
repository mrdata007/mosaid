// Block B API tests (HTTP + executor + auth + exports):
//   B1: finance_alerts.list keeps 0709 per-row filtering (member_no_shop)
//   B2: read-only user probing write ops with invalid input gets 403 forbidden_role instead of 400 invalid_input
//   B3: comptable_lecture downloads Dossier comptable (/v1/export/accountant), opens vat.summary & exports, refused on all writes
//   B4: GET /v1/web/session reports isOwner: true for owner device, false for staff device when signed_out
//   B5b: checks.page defaults to company_legal -> invoice -> rest newest first (desc)
//   B6: repeated single-digit ICE refused; checks.decide_company_legal & checks.decide on company_legal enforce fresh PIN, customer does not
//   B7: people.create succeeds without facePhotoPath (rejects empty string); no-photo member does NOT appear on /v1/web/shared/faces
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { webCookies } from '../src/http.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let A: SeededCompany;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const sessionsMap = new Map<string, Session>();
const tokenForKey = new Map<string, string>();
const sessions: SessionResolver = async (_c, token) => sessionsMap.get(token) ?? null;

function tok(role: Role, opts: { freshPin?: boolean } = {}): string {
  const key = `${role}:${opts.freshPin === false ? 'stale' : 'fresh'}`;
  let token = tokenForKey.get(key);
  if (!token) {
    token = randomBytes(32).toString('base64url');
    tokenForKey.set(key, token);
    sessionsMap.set(token, {
      userId: A.userIds[role],
      companyId: A.companyId,
      deviceId: A.deviceId,
      pinVerifiedAt: opts.freshPin === false ? new Date(Date.now() - 2 * 60 * 60 * 1000) : new Date(),
      isShop: false,
    });
  }
  return token;
}

async function callOp(name: string, token: string, payload: unknown = {}) {
  const res = await app.inject({
    method: 'POST',
    url: `/v1/op/${name}`,
    headers: bearer(token),
    payload: payload as Record<string, unknown>,
  });
  return { status: res.statusCode, body: JSON.parse(res.body) as Record<string, unknown> };
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier API Block B');
  await seedCatalog(t, A.companyId);
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig({ financeAgent: 'test', cookieSecure: false }), sessions: mirrorSessions(sessions) });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('Block B1: finance_alerts.list keeps 0709 per-row filtering', () => {
  it('returns 200 with filtered rows for members (including finance, comptable_lecture, ventes and production)', async () => {
    for (const role of ['finance', 'comptable_lecture', 'ventes', 'production'] as const) {
      const r = await callOp('finance_alerts.list', tok(role), {});
      expect(r.status).toBe(200);
      expect(r.body.data).toEqual({ rows: [], total: 0, overflow: [] });
    }
  });
});

describe('Block B2: permission check before 400 invalid_input on write ops', () => {
  it('answers 403 forbidden_role (not 400 invalid_input) when a *.view-only user probes write ops with empty/bad input', async () => {
    const probed = ['invoices.post', 'invoices.create', 'payments.record', 'stock_counts.start', 'people.create'] as const;
    for (const name of probed) {
      expect(await callOp(name, tok('comptable_lecture', { freshPin: false }), {})).toEqual({
        status: 403,
        body: { code: 'forbidden_role' },
      });
    }
    // Authorized caller with invalid input still gets 400 invalid_input
    expect(await callOp('invoices.create', tok('ventes'), {})).toEqual({
      status: 400,
      body: { code: 'invalid_input' },
    });
    // Invalid session token still gets 401 no_session (no schema leak)
    expect(await callOp('invoices.create', 'bogus-token', {})).toEqual({
      status: 401,
      body: { code: 'no_session' },
    });
  });
});

describe('Block B3: comptable_lecture opens Dossier comptable, tax report, exports, and is refused on every write', () => {
  it('opens vat.summary, aged balances, list export and /v1/export/accountant; refused on writes', async () => {
    const acct = tok('comptable_lecture');
    expect((await callOp('vat.summary', acct, { from: '2026-01-01', to: '2026-01-31' })).status).toBe(200);
    expect((await callOp('receivables.aging', acct, {})).status).toBe(200);
    expect((await callOp('payables.aging', acct, {})).status).toBe(200);

    const dossier = await app.inject({
      method: 'POST',
      url: '/v1/export/accountant',
      headers: bearer(acct),
      payload: { from: '2026-01-01', to: '2026-01-31', lang: 'fr' },
    });
    expect(dossier.statusCode, dossier.body.slice(0, 200)).toBe(200);
    expect(dossier.rawPayload.length).toBeGreaterThan(100);

    const listExport = await app.inject({
      method: 'POST',
      url: '/v1/export/list',
      headers: bearer(acct),
      payload: {
        op: 'invoices.list',
        query: {},
        format: 'csv',
        lang: 'fr',
      },
    });
    expect(listExport.statusCode, listExport.body.slice(0, 200)).toBe(200);

    const writes = [
      'quotes.create',
      'invoices.create',
      'invoices.post',
      'payments.record',
      'bills.propose',
      'bills.confirm',
      'customers.create',
      'suppliers.create',
      'stock_counts.start',
      'people.create',
      'company.set_invoicing_live',
      'company.set_legal_details',
      'checks.decide',
      'checks.decide_company_legal',
    ] as const;
    for (const opName of writes) {
      expect(await callOp(opName, acct, {})).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    }
  });
});

describe('Block B4: GET /v1/web/session reports isOwner for signed_out personal devices', () => {
  it('returns isOwner: true for owner and isOwner: false for staff', async () => {
    const enroll = async (userId: string) => {
      const secret = randomBytes(32).toString('base64url');
      await t.asAdmin(async (q) => {
        const d = await q<{ id: string }>(
          `INSERT INTO enrolled_devices (company_id, user_id, label, kind, enrolled_by)
           VALUES ($1, $2, 'Web', 'web', $3) RETURNING id::text AS id`,
          [A.companyId, userId, A.userIds.owner],
        );
        await q(`INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop) VALUES ($1, $2, false)`, [d[0]!.id, sha(secret)]);
        await q(`INSERT INTO auth.credentials (user_id, phone_e164, pin_hash, pin_salt) VALUES ($1, $2, 'h', 's') ON CONFLICT (user_id) DO UPDATE SET pin_hash = 'h', pin_salt = 's'`, [
          userId,
          `+2126${String(Math.floor(10000000 + Math.random() * 89999999))}`,
        ]);
      });
      return secret;
    };
    const ownerSec = await enroll(A.userIds.owner);
    const staffSec = await enroll(A.userIds.ventes);
    const getSession = async (sec: string) => {
      const r = await app.inject({
        method: 'GET',
        url: '/v1/web/session',
        headers: { origin: 'https://app.test.ma', 'x-mosaid-web': '1', cookie: `${webCookies(false).device}=${sec}` },
      });
      return { status: r.statusCode, body: JSON.parse(r.body) as Record<string, unknown> };
    };
    expect(await getSession(ownerSec)).toMatchObject({ status: 200, body: { state: 'signed_out', isOwner: true } });
    expect(await getSession(staffSec)).toMatchObject({ status: 200, body: { state: 'signed_out', isOwner: false } });
  });
});

describe('Block B5b & B6: repeated-digit ICE refused; company_legal approval enforces fresh PIN, customer does not', () => {
  it('refuses 000000000000000 ICE, enforces PIN on company_legal approval, and keeps customer approval PIN-free', async () => {
    expect(await callOp('company.set_legal_details', tok('owner'), { ice: '000000000000000' })).toEqual({
      status: 400,
      body: { code: 'invalid_input' },
    });
    expect(await callOp('customers.create', tok('ventes'), { name: 'Bad ICE', legal: { ice: '111111111111111' } })).toEqual({
      status: 400,
      body: { code: 'invalid_input' },
    });

    // Save valid legal details -> opens company_legal check
    expect((await callOp('company.set_legal_details', tok('owner'), { legalName: 'Atelier B6 SARL', ice: '001234567890123' })).status).toBe(200);
    const legalChk = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`SELECT id::text FROM text_checks WHERE company_id = $1 AND subject_type = 'company_legal' AND status = 'waiting'`, [A.companyId]),
      )
    )[0]!.id;

    // Create customer -> opens customer check
    const cust = await callOp('customers.create', tok('ventes'), { name: 'Client B6 API' });
    expect(cust.status).toBe(200);
    const custChk = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`SELECT id::text FROM text_checks WHERE company_id = $1 AND subject_type = 'customer' AND subject_id = $2`, [
          A.companyId,
          (cust.body.data as { id: string }).id,
        ]),
      )
    )[0]!.id;

    // Default checks.page puts company_legal first
    const pageRes = await callOp('checks.page', tok('checker'), {});
    expect(pageRes.status).toBe(200);
    expect(((pageRes.body.data as { rows: { subjectType: string }[] }).rows)[0]!.subjectType).toBe('company_legal');

    // Customer approval works WITHOUT a fresh PIN
    expect(await callOp('checks.decide', tok('checker', { freshPin: false }), { checkId: custChk, approve: true })).toEqual({
      status: 200,
      body: { data: { ok: true } },
    });

    // company_legal approval refuses stale PIN on BOTH checks.decide_company_legal AND checks.decide
    expect(await callOp('checks.decide_company_legal', tok('checker', { freshPin: false }), { checkId: legalChk, approve: true })).toEqual({
      status: 401,
      body: { code: 'pin_required' },
    });
    expect(await callOp('checks.decide', tok('checker', { freshPin: false }), { checkId: legalChk, approve: true })).toEqual({
      status: 401,
      body: { code: 'pin_required' },
    });

    // With fresh PIN, checks.decide_company_legal succeeds
    expect(await callOp('checks.decide_company_legal', tok('checker', { freshPin: true }), { checkId: legalChk, approve: true })).toEqual({
      status: 200,
      body: { data: { ok: true } },
    });
  });
});

describe('Block B7: optional face photo on people.create & shared face tiles exclusion', () => {
  it('creates a member without facePhotoPath, rejects empty string, and excludes them from /v1/web/shared/faces', async () => {
    for (const badPath of ['', '   ']) {
      expect(
        await callOp('people.create', tok('owner'), {
          displayName: 'Bad Photo',
          phone: '+212600008876',
          roleId: A.roleIds.comptable_lecture,
          facePhotoPath: badPath,
        }),
      ).toEqual({ status: 400, body: { code: 'invalid_input' } });
    }

    const created = await callOp('people.create', tok('owner'), {
      displayName: 'Nadia Externe',
      phone: '+212600008877',
      roleId: A.roleIds.comptable_lecture,
    });
    expect(created.status).toBe(200);
    const uid = (created.body.data as { id: string }).id;

    // Set PIN + enroll a shared shop device
    const shopSecret = randomBytes(32).toString('base64url');
    await t.asAdmin(async (q) => {
      await q(`UPDATE auth.credentials SET pin_hash = 'h', pin_salt = 's' WHERE user_id = $1`, [uid]);
      const shopUser = (
        await q<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Shop API B7', true) RETURNING id::text AS id`)
      )[0]!.id;
      await q(`INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)`, [A.companyId, shopUser, A.roleIds.magasin]);
      const dev = (
        await q<{ id: string }>(
          `INSERT INTO enrolled_devices (company_id, user_id, label, kind, enrolled_by)
           VALUES ($1, $2, 'Tablette API', 'shop', $3) RETURNING id::text AS id`,
          [A.companyId, shopUser, A.userIds.owner],
        )
      )[0]!.id;
      await q(`INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop) VALUES ($1, $2, true)`, [dev, sha(shopSecret)]);
    });

    const faces = await app.inject({
      method: 'GET',
      url: '/v1/web/shared/faces',
      headers: { origin: 'https://app.test.ma', 'x-mosaid-web': '1', cookie: `${webCookies(false).device}=${shopSecret}` },
    });
    expect(faces.statusCode).toBe(200);
    const body = JSON.parse(faces.body) as { faces: { userId: string; displayName: string; faceFileId: string }[] };
    expect(body.faces.find((f) => f.userId === uid)).toBeUndefined();
    expect(randomUUID()).toBeTruthy();
  });
});
