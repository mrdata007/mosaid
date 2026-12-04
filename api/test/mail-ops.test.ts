// Automatic e-mails through the API (plan Tasks 5 and 6): the customer's mail fields, the company's
// switches, the member's own digests, the outbox log.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let customer = '';
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: SeededCompany, role: Role) => {
  const k = `${c.companyId}.${role}`;
  contexts.set(k, { userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId, isShop: false });
  return k;
};
async function call(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  customer = (await seedPartners(t, A)).customer;
  app = buildServer({ db: poolFor(t), config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await t.db.close();
});

describe('mail.settings_* / mail.prefs_* / mail.outbox_list', () => {
  it('the owner reads and changes the company switches; nobody else may', async () => {
    expect((await call('mail.settings_get', tok(A, 'owner'))).body.data).toMatchObject({ masterOn: false, dailyCap: 200 });
    expect((await call('mail.settings_set', tok(A, 'owner'), { fields: { c3On: true, dailyCap: 20 } })).status).toBe(200);
    expect((await call('mail.settings_get', tok(A, 'owner'))).body.data).toMatchObject({ c3On: true, dailyCap: 20 });
    expect((await call('mail.settings_set', tok(A, 'ventes'), { fields: { masterOn: true } })).body.code).toBe('forbidden_role');
    expect((await call('mail.settings_get', tok(A, 'ventes'))).body.code).toBe('forbidden_role');
    expect((await call('mail.settings_set', tok(A, 'owner'), { fields: { dailyCap: 0 } })).body.code).toBe('invalid_input');
  });
  it('a member reads and sets their own digests', async () => {
    expect((await call('mail.prefs_set', tok(A, 'ventes'), { fields: { marchesDigest: true } })).status).toBe(200);
    expect((await call('mail.prefs_get', tok(A, 'ventes'))).body.data).toEqual({ marchesDigest: true, ownerSummary: false, canMarches: true, isOwner: false });
    expect((await call('mail.prefs_set', tok(A, 'ventes'), { fields: { ownerSummary: true } })).body.code).toBe('forbidden_role');
  });
  it('construction_pack = false: mail.prefs_set(marchesDigest: true) answers 403 pack_off; non-Marchés prefs still work', async () => {
    expect((await call('company.set_construction_pack', tok(A, 'owner'), { on: false })).status).toBe(200);
    try {
      expect((await call('mail.prefs_get', tok(A, 'ventes'))).body.data).toEqual({ marchesDigest: false, ownerSummary: false, canMarches: false, isOwner: false });
      const blocked = await call('mail.prefs_set', tok(A, 'ventes'), { fields: { marchesDigest: true } });
      expect(blocked.status).toBe(403);
      expect(blocked.body.code).toBe('pack_off');
      expect((await call('mail.prefs_set', tok(A, 'owner'), { fields: { marchesDigest: false, ownerSummary: true } })).status).toBe(200);
    } finally {
      expect((await call('company.set_construction_pack', tok(A, 'owner'), { on: true })).status).toBe(200);
    }
    expect((await call('mail.prefs_get', tok(A, 'ventes'))).body.data).toEqual({ marchesDigest: true, ownerSummary: false, canMarches: true, isOwner: false });
  });
  it('the outbox log is the owner\'s', async () => {
    await t.asAdmin((q) =>
      q(`INSERT INTO mail_outbox (company_id, kind, recipient_kind, recipient_id, period_key, status, sent_at) VALUES ($1, 'c1_reminder', 'customer', $2, '2026-W47', 'sent', now())`, [A.companyId, customer]),
    );
    const r = await call('mail.outbox_list', tok(A, 'owner'), { limit: 10 });
    expect(r.status).toBe(200);
    const rows = r.body.data as Record<string, unknown>[];
    expect(rows[0]).toMatchObject({ kind: 'c1_reminder', status: 'sent', periodKey: '2026-W47' });
    expect(rows[0]!.createdLocal).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(rows[0]!.sentLocal).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect((await call('mail.outbox_list', tok(A, 'ventes'), { limit: 10 })).body.code).toBe('forbidden_role');
  });
});

describe('the unsubscribe page, end to end (server + auth.mail_unsubscribe)', () => {
  it('POST with a signed link opts the customer out; GET alone changes nothing', async () => {
    const secret = 's'.repeat(40);
    const { signToken } = await import('../src/mail/unsub.js');
    const { MAIL_UNSUB_ROUTE } = await import('../src/public/mail-unsubscribe.js');
    const srv = buildServer({ db: poolFor(t), config: testConfig({ mailUnsubscribeSecret: secret }), sessions: mirrorSessions(sessions) });
    await srv.ready();
    try {
      await t.asAdmin((q) => q(`UPDATE customers SET email = 'client@exemple.ma', email_optout_at = NULL WHERE id = $1`, [customer]));
      const tok = signToken({ kind: 'customer', company: A.companyId, id: customer }, secret);
      const opt = async () => (await t.asAdmin((q) => q<{ o: string | null }>('SELECT email_optout_at::text AS o FROM customers WHERE id = $1', [customer])))[0]!.o;
      expect((await srv.inject({ method: 'GET', url: `${MAIL_UNSUB_ROUTE}?t=${encodeURIComponent(tok)}` })).statusCode).toBe(200);
      expect(await opt()).toBeNull();
      const r = await srv.inject({ method: 'POST', url: MAIL_UNSUB_ROUTE, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: `t=${encodeURIComponent(tok)}` });
      expect(r.statusCode).toBe(200);
      expect(await opt()).not.toBeNull();
    } finally {
      await srv.close();
    }
  });
});

describe('customers.set_mail / customers.get_mail', () => {
  it('a seller sets and reads the e-mail, language and opt-out', async () => {
    const set = await call('customers.set_mail', tok(A, 'ventes'), { customerId: customer, email: 'client@exemple.ma', language: 'ar', optedOut: false });
    expect(set.status).toBe(200);
    const got = await call('customers.get_mail', tok(A, 'ventes'), { customerId: customer });
    expect(got.body.data).toEqual({ email: 'client@exemple.ma', language: 'ar', optedOut: false });
  });
  it('a bad address: invalid_input; no right: forbidden; another company: not_found', async () => {
    expect((await call('customers.set_mail', tok(A, 'owner'), { customerId: customer, email: 'nope', language: 'fr', optedOut: false })).body.code).toBe('invalid_input');
    expect((await call('customers.set_mail', tok(A, 'worker'), { customerId: customer, email: null, language: 'fr', optedOut: false })).body.code).toBe('forbidden_role');
    expect((await call('customers.get_mail', tok(B, 'owner'), { customerId: customer })).body.code).toBe('not_found');
  });
});
