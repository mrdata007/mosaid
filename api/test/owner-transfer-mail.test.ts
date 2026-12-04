// 1086 (lead 2026-12-03): the owner who gives up the company gets one security e-mail when the transfer is
// requested and one when it is accepted; French and Arabic, no code, no link; never without a verified address.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { authCodeSubject, authCodeText } from '../src/auth/recovery-http.js';
import type { RecoveryMessage, RecoverySender } from '../src/auth/recovery.js';
import { ownerTransferMailEvent, ownerTransferMailId } from '../src/auth/owner-transfer-mail.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

const ARABIC_RE = /[؀-ۿ]/;

describe('owner transfer e-mail texts', () => {
  it('carry French and Arabic, the primary language first, no link and no code placeholder', () => {
    for (const purpose of ['owner_transfer_requested', 'owner_transferred'] as const) {
      for (const lang of ['fr', 'ar'] as const) {
        const text = authCodeText('', purpose, lang);
        const subject = authCodeSubject(purpose, lang);
        expect(text).toMatch(ARABIC_RE);
        expect(text).toMatch(/propriété/);
        expect(subject).toMatch(ARABIC_RE);
        expect(subject).toMatch(/propriété/);
        expect(subject).not.toMatch(/[\r\n]/);
        expect(text).not.toMatch(/https?:|www\.|\{\{/);
        expect(ARABIC_RE.test(text.charAt(9))).toBe(lang === 'ar');
      }
    }
    expect(authCodeText('', 'owner_transfer_requested')).not.toBe(authCodeText('', 'owner_transferred'));
  });

  it('maps only the request and confirm ops, with the right transfer id', () => {
    expect(ownerTransferMailEvent('company.owner_transfer_request')).toBe('requested');
    expect(ownerTransferMailEvent('company.owner_transfer_confirm')).toBe('transferred');
    expect(ownerTransferMailEvent('company.owner_transfer_cancel')).toBeNull();
    expect(ownerTransferMailEvent('people.set_role')).toBeNull();
    expect(ownerTransferMailId('requested', {}, { id: 'a' })).toBe('a');
    expect(ownerTransferMailId('transferred', { transferId: 'b' }, { ok: true })).toBe('b');
    expect(ownerTransferMailId('requested', {}, null)).toBeNull();
  });
});

describe('API: security e-mails to the giving owner', () => {
  let t: TestDb;
  let A: SeededCompany;
  let pool: DbPool;
  let app: ReturnType<typeof buildServer>;
  let quiet: ReturnType<typeof buildServer>;
  const sent: RecoveryMessage[] = [];
  const sender: RecoverySender = {
    channels: new Set(['email'] as const),
    send: async (m) => {
      sent.push(m);
    },
  };
  const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
  const sessions: SessionResolver = async (_c, token) => {
    const c = contexts.get(token);
    return c ? { ...c, pinVerifiedAt: new Date() } : null;
  };
  const tok = (role: Role): string => {
    const k = `${A.companyId}.${role}`;
    contexts.set(k, { userId: A.userIds[role], companyId: A.companyId, deviceId: A.deviceId, isShop: false });
    return k;
  };
  const call = async (server: ReturnType<typeof buildServer>, name: string, role: Role, payload: object, lang = 'fr') => {
    const res = await server.inject({
      method: 'POST',
      url: `/v1/op/${name}`,
      headers: { ...bearer(tok(role)), 'accept-language': lang },
      payload,
    });
    return { status: res.statusCode, body: res.json() as { data?: { id?: string }; code?: string } };
  };
  const settle = () => new Promise((r) => setTimeout(r, 20));

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedCompany(t, 'API Owner Mail Co');
    await t.asAdmin(async (q) => {
      for (const [idx, uid] of [A.userIds.owner, A.userIds.office, A.userIds.admin].entries()) {
        await q(
          `INSERT INTO auth.credentials (user_id, phone_e164, pin_hash, pin_salt, pin_set_at, email, email_verified_at)
           VALUES ($1, $2, 'scrypt$h', 's', now(), 'n-' || md5(random()::text) || '@example.test', now())
           ON CONFLICT (user_id) DO UPDATE SET email = coalesce(auth.credentials.email, EXCLUDED.email), email_verified_at = now(), pin_hash = 'scrypt$h', pin_salt = 's', pin_set_at = now()`,
          [uid, `+21269400000${idx + 1}`],
        );
      }
    });
    // The giving owner starts with no verified e-mail (the nominees have one: their recovery route).
    await t.asAdmin((q) => q('UPDATE auth.credentials SET email = NULL, email_verified_at = NULL WHERE user_id = $1', [A.userIds.owner]));
    pool = poolFor(t, 2);
    app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions), recoverySender: sender });
    quiet = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions), recoverySender: null });
    await app.ready();
    await quiet.ready();
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    await quiet?.close();
    await pool?.end();
    await t?.db.close();
  });

  it('no verified e-mail: the request works and nothing is sent', async () => {
    const r = await call(app, 'company.owner_transfer_request', 'owner', { toUserId: A.userIds.office, demoteRoleId: A.roleIds.admin });
    expect(r.status).toBe(200);
    await settle();
    expect(sent).toEqual([]);
    expect((await call(app, 'company.owner_transfer_cancel', 'owner', { transferId: r.body.data!.id })).status).toBe(200);
  });

  it('no sender configured: the ops still answer and nothing is sent', async () => {
    await t.asAdmin((q) =>
      q(`UPDATE auth.credentials SET email = 'owner.mail@example.test', email_verified_at = now() WHERE user_id = $1`, [A.userIds.owner]));
    const r = await call(quiet, 'company.owner_transfer_request', 'owner', { toUserId: A.userIds.office, demoteRoleId: A.roleIds.admin });
    expect(r.status).toBe(200);
    await settle();
    expect(sent).toEqual([]);
    expect((await call(quiet, 'company.owner_transfer_cancel', 'owner', { transferId: r.body.data!.id })).status).toBe(200);
  });

  it('request then accept: one e-mail each to the giving owner, none on cancel, the address never in the answer', async () => {
    const r = await call(app, 'company.owner_transfer_request', 'owner', { toUserId: A.userIds.office, demoteRoleId: A.roleIds.admin }, 'ar');
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toContain('owner.mail@');
    await settle();
    expect(sent).toEqual([{ channel: 'email', to: 'owner.mail@example.test', code: '', lang: 'ar', purpose: 'owner_transfer_requested' }]);

    const c = await call(app, 'company.owner_transfer_confirm', 'office', { transferId: r.body.data!.id });
    expect(c.status).toBe(200);
    expect(JSON.stringify(c.body)).not.toContain('owner.mail@');
    await settle();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({ channel: 'email', to: 'owner.mail@example.test', code: '', lang: 'fr', purpose: 'owner_transferred' });

    // A refused confirm (already decided) sends nothing more.
    const again = await call(app, 'company.owner_transfer_confirm', 'office', { transferId: r.body.data!.id });
    expect(again.status).toBe(409);
    await settle();
    expect(sent).toHaveLength(2);
  });
});
