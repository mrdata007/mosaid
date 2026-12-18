// 0060 (plan 4b verdict, Brief T, REVIEW STOP) through the API, beside the whole-registry checks in
// setup-ops.test.ts:
//   - plan.status per role (dates for the owner only), shop phone included
//   - read-only: PDF made and downloaded, upload refused (account_read_only, no file row), a write
//     refused, reads fine
//   - blocked: PDF, download and upload refused (account_blocked); me.company / me.permissions /
//     plan.status still answer; a real login (enrol + PIN + login) still works, then only the
//     allow-list runs
//   - company wall: R expired, B untouched
//   - read-only: owner may deactivate a person (not re-activate) and revoke a phone; blocked: neither
//   - read-only PDF rows: an order PDF twice -> one row; a quote PDF -> one row per render (pinned)
//   - runOp's gate unit: the allow-list option never opens a blocked account
//   - CLI: create-company prints the read-only start date; set-plan trial -> active -> locked -> trial
//     with --trial-days, one event each; bad arguments refused
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { createCompany } from '../src/cli/create-company.js';
import { parseSetPlanArgs, setPlan } from '../src/cli/set-plan.js';
import type { DbPool } from '../src/db.js';
import { applyPlanGate, inTransaction, setUserContext, type Session, type SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { authApp, ownerPhone, type AuthApp } from './auth-helpers.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let R: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let dir: string;
let app: ReturnType<typeof buildServer>;
let quote = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: InvoicingCo, role: Role, isShop = false) => {
  const k = `${c.co.companyId}.${role}.${isShop}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop });
  return k;
};
async function call(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
const pdf = (token: string, kind: string, id: string) => app.inject({ method: 'POST', url: `/v1/documents/${kind}/${id}/pdf`, headers: bearer(token) });
const download = (token: string, id: string) => app.inject({ method: 'GET', url: `/v1/files/${id}`, headers: bearer(token) });
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('png body')]);
const upload = (token: string, id: string) =>
  app.inject({ method: 'POST', url: `/v1/files?id=${id}&kind=material`, headers: { ...bearer(token), 'content-type': 'application/octet-stream' }, payload: PNG });
const fileRows = async (id: string) => (await t.asAdmin((q) => q('SELECT 1 FROM files WHERE id = $1', [id]))).length;
const setEnd = (c: InvoicingCo, offsetDays: number) =>
  t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + $2::int WHERE id = $1`, [c.co.companyId, offsetDays]));
const ACCOUNT = (code: string) => ({ status: 403, code });
const res403 = (r: { statusCode: number; json: () => unknown }) => ({ status: r.statusCode, code: (r.json() as { code?: string }).code });

beforeAll(async () => {
  t = await createTestDb();
  R = await seedInvoicing(t, 'Essai R');
  B = await seedInvoicing(t, 'Essai B');
  quote = (
    await t.asUser(R.as('owner'), (q) =>
      q<{ id: string }>('SELECT app.create_quote($1, $2::jsonb)::text AS id', [
        R.p.customer,
        JSON.stringify([{ description: 'Pose', qty: 1, unit_price_centimes: 10000, vat_rate_bp: 2000 }]),
      ]),
    )
  )[0]!.id;
  pool = poolFor(t, 4);
  dir = mkdtempSync(join(tmpdir(), 'erp-plan-'));
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir }), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('plan.status', () => {
  it('trial day one: owner sees 7 days and the end date; admin / worker / shop phone see the access only', async () => {
    const owner = (await call('plan.status', tok(R, 'owner'))).body.data as { trialEndsOn: string };
    expect(owner).toMatchObject({ state: 'trial', access: 'full', daysLeft: 7, isOwner: true });
    expect(owner.trialEndsOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    for (const k of [tok(R, 'admin'), tok(R, 'worker'), tok(R, 'worker', true)]) {
      expect((await call('plan.status', k)).body.data).toMatchObject({ state: 'trial', access: 'full', daysLeft: null, trialEndsOn: null });
    }
  });
});

describe('read-only (trial ended yesterday)', () => {
  it('PDF made and downloaded; upload refused with no file row; a write refused; reads work; B untouched', async () => {
    await setEnd(R, -1);
    try {
      const k = tok(R, 'owner');
      expect((await call('plan.status', k)).body.data).toMatchObject({ access: 'read_only', daysLeft: -1 });
      const p = await pdf(k, 'quote', quote);
      expect(p.statusCode).toBe(200);
      const fileId = (p.json() as { fileId: string }).fileId;
      expect(await fileRows(fileId)).toBe(1);
      const d = await download(k, fileId);
      expect(d.statusCode).toBe(200);
      expect(d.rawPayload.subarray(0, 4).toString('latin1')).toBe('%PDF');
      const id = randomUUID();
      expect(res403(await upload(k, id))).toEqual(ACCOUNT('account_read_only'));
      expect(await fileRows(id)).toBe(0);
      expect(await call('quotes.create', k, { customerId: R.p.customer, lines: [{ description: 'X', qty: 1, unitPriceCentimes: 100, vatRateBp: 2000 }] })).toEqual({
        status: 403,
        body: { code: 'account_read_only' },
      });
      expect((await call('quotes.list', k)).status).toBe(200);
      expect((await call('quotes.get', k, { quoteId: quote })).status).toBe(200);
      // A shop phone session still reads its plan.
      expect((await call('plan.status', tok(R, 'worker', true))).status).toBe(200);
      // Company wall: B writes as usual.
      expect((await call('company.set_lock_confirmed_orders', tok(B, 'owner'), { on: false })).status).toBe(200);
      expect((await upload(tok(B, 'owner'), randomUUID())).statusCode).toBe(200);
    } finally {
      await setEnd(R, 30);
    }
  });
});

describe('read-only writes still allowed (PLAN_READ_ONLY_WRITE_ALLOW)', () => {
  const active = async (userId: string) =>
    (await t.asAdmin((q) => q<{ a: boolean }>('SELECT active AS a FROM memberships WHERE company_id = $1 AND user_id = $2', [R.co.companyId, userId])))[0]!.a;
  const revoked = async (id: string) => (await t.asAdmin((q) => q<{ r: boolean }>('SELECT revoked_at IS NOT NULL AS r FROM enrolled_devices WHERE id = $1', [id])))[0]!.r;
  const device = async () =>
    (
      await t.asAdmin((q) =>
        q<{ id: string }>(`INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by) VALUES ($1, 'p', $2, $2) RETURNING id::text AS id`, [
          R.co.companyId,
          R.co.userIds.owner,
        ]),
      )
    )[0]!.id;
  it('read-only: owner deactivates a person, cannot re-activate; worker still forbidden; devices.revoke works; blocked: none of them', async () => {
    const k = tok(R, 'owner');
    const person = R.co.userIds.achats;
    await setEnd(R, -2);
    try {
      expect(await call('people.set_active', tok(R, 'worker'), { userId: person, active: false })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
      expect(await active(person)).toBe(true);
      expect((await call('people.set_active', k, { userId: person, active: false })).status).toBe(200);
      expect(await active(person)).toBe(false);
      expect(await call('people.set_active', k, { userId: person, active: true })).toEqual({ status: 403, body: { code: 'account_read_only' } });
      expect(await active(person)).toBe(false);
      const d = await device();
      expect((await call('devices.revoke', k, { deviceId: d })).status).toBe(200);
      expect(await revoked(d)).toBe(true);
      await setEnd(R, -31);
      for (const on of [false, true]) {
        expect(await call('people.set_active', k, { userId: R.co.userIds.finance, active: on })).toEqual({ status: 403, body: { code: 'account_blocked' } });
      }
      expect(await active(R.co.userIds.finance)).toBe(true);
      const d2 = await device();
      expect(await call('devices.revoke', k, { deviceId: d2 })).toEqual({ status: 403, body: { code: 'account_blocked' } });
      expect(await revoked(d2)).toBe(false);
    } finally {
      await setEnd(R, 30);
    }
    expect((await call('people.set_active', k, { userId: person, active: true })).status).toBe(200);
  });
});

describe('read-only PDF rows (pdf/routes.ts comment)', () => {
  const docRows = async () => (await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM files WHERE company_id = $1 AND kind = 'document'`, [R.co.companyId])))[0]!.n;
  it('an order PDF rendered twice with the same content -> one file row (deduped by order + sha256); a quote PDF -> a new row per render (pinned)', async () => {
    const order = (
      await t.asUser(R.as('owner'), (q) =>
        q<{ v: string }>('SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
          R.p.customer,
          JSON.stringify([{ description: 'Pose', qty: 1, unit_price_centimes: 10000, vat_rate_bp: 2000 }]),
        ]),
      )
    )[0]!.v;
    await setEnd(R, -3);
    try {
      const k = tok(R, 'owner');
      const n0 = await docRows();
      const a = await pdf(k, 'order', order);
      const b = await pdf(k, 'order', order);
      expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
      expect((a.json() as { fileId: string }).fileId).toBe((b.json() as { fileId: string }).fileId);
      expect(await docRows()).toBe(n0 + 1);
      expect((await pdf(k, 'quote', quote)).statusCode).toBe(200);
      expect((await pdf(k, 'quote', quote)).statusCode).toBe(200);
      expect(await docRows()).toBe(n0 + 3);
    } finally {
      await setEnd(R, 30);
    }
  });
});

describe('blocked (trial ended 31 days ago, or locked)', () => {
  it('PDF, download and upload refused; me.company / me.permissions / plan.status answer; B untouched', async () => {
    const k = tok(R, 'owner');
    const fileId = (await pdf(k, 'quote', quote)).json() as { fileId: string };
    for (const set of [() => setEnd(R, -31), () => t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'locked' WHERE id = $1`, [R.co.companyId]))]) {
      await set();
      try {
        expect(res403(await pdf(k, 'quote', quote))).toEqual(ACCOUNT('account_blocked'));
        expect(res403(await download(k, fileId.fileId))).toEqual(ACCOUNT('account_blocked'));
        expect(res403(await upload(k, randomUUID()))).toEqual(ACCOUNT('account_blocked'));
        for (const name of ['me.company', 'me.permissions', 'plan.status']) expect([name, (await call(name, k)).status]).toEqual([name, 200]);
        expect((await call('plan.status', k)).body.data).toMatchObject({ access: 'blocked' });
        expect((await call('quotes.list', tok(B, 'owner'))).status).toBe(200);
      } finally {
        await setEnd(R, 30);
      }
    }
    expect((await download(k, fileId.fileId)).statusCode).toBe(200);
  });

  it('a real login still works on a blocked account (enrol, PIN, login), then only the allow-list runs', async () => {
    const h: AuthApp = await authApp(pool);
    try {
      await setEnd(R, -40);
      const phone = await ownerPhone(t, h.app, R.co.companyId, R.co.userIds.owner, '583920');
      expect(phone.token).toBeTruthy();
      const op = async (name: string) =>
        (await h.app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(phone.token!), payload: {} })).json() as { code?: string; data?: unknown };
      expect((await op('me.company')).data).toMatchObject({ id: R.co.companyId });
      expect((await op('plan.status')).data).toMatchObject({ access: 'blocked', isOwner: true });
      expect(await op('quotes.list')).toEqual({ code: 'account_blocked' });
      expect((await h.app.inject({ method: 'POST', url: '/v1/auth/logout', headers: bearer(phone.token!) })).statusCode).toBe(200);
    } finally {
      await setEnd(R, 30);
      await h.app.close();
    }
  });
});

describe('applyPlanGate (runOp)', () => {
  const gate = (name: string, allow: boolean) =>
    inTransaction(pool, async (conn) => {
      await setUserContext(conn, { userId: R.co.userIds.owner, companyId: R.co.companyId, deviceId: R.co.deviceId, pinVerifiedAt: null, isShop: false });
      const access = await applyPlanGate(conn, name, { allowWriteWhenReadOnly: allow });
      const ro = (await conn.query<{ ro: string }>(`SELECT current_setting('transaction_read_only') AS ro`))[0]!.ro;
      return `${access}:${ro}`;
    });
  it('full -> no change; read_only -> READ ONLY unless the PDF option; blocked -> account_blocked even with the option, allow-list read only', async () => {
    expect(await gate('quotes.create', false)).toBe('full:off');
    await setEnd(R, -2);
    try {
      expect(await gate('quotes.create', false)).toBe('read_only:on');
      expect(await gate('files.register', true)).toBe('read_only:off');
      await setEnd(R, -31);
      await expect(gate('files.register', true)).rejects.toMatchObject({ code: 'account_blocked' });
      await expect(gate('quotes.list', false)).rejects.toMatchObject({ code: 'account_blocked' });
      expect(await gate('me.company', false)).toBe('blocked:on');
    } finally {
      await setEnd(R, 30);
    }
  });
});

describe('admin CLI', () => {
  it('create-company: the new company is in trial, read-only from Casablanca-today + 7', async () => {
    const c = await createCompany(t.db, { name: 'Essai CLI', ownerName: 'Patron', ownerPhone: '+212600099001' });
    const want = (await t.asAdmin((q) => q<{ e: string }>('SELECT (app._casablanca_day(now()) + 7)::text AS e')))[0]!.e;
    expect(c.trialEndsOn).toBe(want);
    const s = await t.asAdmin((q) => q<{ s: string }>('SELECT plan_state::text AS s FROM companies WHERE id = $1', [c.companyId]));
    expect(s[0]!.s).toBe('trial');
  });

  it('set-plan: trial -> active -> locked -> trial --trial-days 7; one event each; the gate follows', async () => {
    const C = await seedInvoicing(t, 'Essai CLI 2');
    const id = C.co.companyId;
    const access = async () => ((await call('plan.status', tok(C, 'owner'))).body.data as { access: string }).access;
    expect(await setPlan(t.db, parseSetPlanArgs(['--company', id, '--state', 'active', '--note', 'payé']))).toMatch(/^\d{4}-/);
    expect(await access()).toBe('full');
    await setPlan(t.db, parseSetPlanArgs(['--company', id, '--state', 'locked']));
    expect(await access()).toBe('blocked');
    const end = await setPlan(t.db, parseSetPlanArgs(['--company', id, '--state', 'trial', '--trial-days', '7']));
    const want = (await t.asAdmin((q) => q<{ e: string }>('SELECT (app._casablanca_day(now()) + 7)::text AS e')))[0]!.e;
    expect(end).toBe(want);
    expect((await call('plan.status', tok(C, 'owner'))).body.data).toMatchObject({ access: 'full', daysLeft: 7, trialEndsOn: want });
    const ev = await t.asAdmin((q) =>
      q<{ f: string; t: string }>('SELECT from_state::text AS f, to_state::text AS t FROM company_plan_events WHERE company_id = $1 ORDER BY at, id', [id]),
    );
    expect(ev).toHaveLength(3);
  });

  it('1577: set-plan --state trial without --trial-days -> today + 7; --trial-days 30 -> today + 30 (a pilot)', async () => {
    const C = await seedInvoicing(t, 'Essai CLI défaut');
    const id = C.co.companyId;
    const at = async (n: number) => (await t.asAdmin((q) => q<{ e: string }>('SELECT (app._casablanca_day(now()) + $1::int)::text AS e', [n])))[0]!.e;
    expect(await setPlan(t.db, parseSetPlanArgs(['--company', id, '--state', 'trial', '--trial-days', '30']))).toBe(await at(30));
    expect(await setPlan(t.db, parseSetPlanArgs(['--company', id, '--state', 'trial']))).toBe(await at(7));
    const row = await t.asAdmin((q) => q<{ e: string }>('SELECT trial_ends_on::text AS e FROM companies WHERE id = $1', [id]));
    expect(row[0]!.e).toBe(await at(7));
  });

  it('bad arguments refused before the database', () => {
    const id = randomUUID();
    for (const argv of [
      ['--company', id, '--state', 'gold'],
      ['--company', 'not-a-uuid', '--state', 'active'],
      ['--state', 'active'],
      ['--company', id, '--state', 'active', '--trial-days', '5'],
      ['--company', id, '--state', 'trial', '--trial-days', '0'],
      ['--company', id, '--state', 'trial', '--trial-days', '400'],
      ['--company', id, '--state', 'trial', '--trial-days', '-3'],
    ]) {
      expect(() => parseSetPlanArgs(argv), argv.join(' ')).toThrow('invalid_input');
    }
    expect(parseSetPlanArgs(['--company', id, '--state', 'trial'])).toEqual({ companyId: id, state: 'trial', trialDays: null, note: null });
  });
});
