// 0157: the owner picks SMS or e-mail for his recovery code. Only the chosen channel's contact starts a
// recovery; e-mail only once verified; a new / cleared e-mail puts the choice back on SMS; each change
// is a notice to the other owners and admins. Placeholder contacts only.
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const rnd = () => randomBytes(32).toString('hex');
const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(text, params));
const asAuth = <T>(fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return fn(q);
  });
const ctx = (role: Role): UserCtx => ({ userId: A.userIds[role], companyId: A.companyId, deviceId: A.deviceId });
const as = <T = Record<string, unknown>>(role: Role, text: string, params: unknown[] = []) => t.asUser(ctx(role), (q) => q<T>(text, params));
const start = (contact: string) =>
  asAuth((q) => q<{ channel: string; destination: string }>('SELECT channel, destination FROM auth.start_owner_recovery($1, $2, $3)', [contact, sha(rnd()), sha(rnd())]));

const PHONE = '+212600778899';
const MAIL = 'patron.canal@example.test';

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier Canal');
  await sql(`INSERT INTO auth.credentials (user_id, phone_e164) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET phone_e164 = $2`, [A.userIds.owner, PHONE]);
});
afterAll(async () => {
  await t.db.close();
});

describe('0157 recovery channel', () => {
  it('default SMS: the phone starts a recovery; the e-mail (even verified) does not', async () => {
    await as('owner', 'SELECT app.set_recovery_email($1)', [MAIL]);
    await sql('UPDATE auth.credentials SET email_verified_at = now() WHERE user_id = $1', [A.userIds.owner]);
    expect(await as<{ channel: string }>('owner', 'SELECT channel FROM app.my_recovery()')).toEqual([{ channel: 'sms' }]);
    expect(await start(PHONE)).toEqual([{ channel: 'sms', destination: PHONE }]);
    expect(await start(MAIL)).toEqual([]);
  });

  it('e-mail chosen: only the e-mail starts it; the phone no longer does; admins are told', async () => {
    await as('owner', `SELECT app.set_recovery_channel('email')`);
    expect(await as<{ channel: string }>('owner', 'SELECT channel FROM app.my_recovery()')).toEqual([{ channel: 'email' }]);
    expect(await start(MAIL)).toEqual([{ channel: 'email', destination: MAIL }]);
    expect(await start(PHONE)).toEqual([]);
    const n = await sql<{ user_id: string }>(`SELECT user_id::text AS user_id FROM auth.account_notices WHERE kind = 'recovery_channel_set' AND subject_user_id = $1`, [
      A.userIds.owner,
    ]);
    expect(n.map((x) => x.user_id)).toContain(A.userIds.admin);
    // The owner himself too.
    expect(n.map((x) => x.user_id)).toContain(A.userIds.owner);
    // Same choice again: nothing more.
    const count = async () => (await sql(`SELECT 1 FROM auth.account_notices WHERE kind = 'recovery_channel_set' AND user_id = $1`, [A.userIds.admin])).length;
    const before = await count();
    await as('owner', `SELECT app.set_recovery_channel('email')`);
    expect(await count()).toBe(before);
  });

  it('a new e-mail puts the choice back on SMS (never a dead route); e-mail needs a verified address', async () => {
    await as('owner', 'SELECT app.set_recovery_email($1)', ['autre.canal@example.test']);
    expect(await as<{ channel: string; email_verified: boolean }>('owner', 'SELECT channel, email_verified FROM app.my_recovery()')).toEqual([
      { channel: 'sms', email_verified: false },
    ]);
    await expect(as('owner', `SELECT app.set_recovery_channel('email')`)).rejects.toThrow('email_unverified');
    expect(await start(PHONE)).toHaveLength(1);
    // The table refuses e-mail without a verified address, whatever the path.
    await expect(sql(`UPDATE auth.credentials SET recovery_channel = 'email' WHERE user_id = $1`, [A.userIds.owner])).rejects.toThrow();
  });

  it('an owner with no phone: a verified e-mail becomes his route at once; a display-name address is refused', async () => {
    await expect(as('owner', 'SELECT app.set_recovery_email($1)', ['bob<v@y.co>'])).rejects.toThrow('invalid_event');
    await sql('UPDATE auth.credentials SET phone_e164 = NULL WHERE user_id = $1', [A.userIds.owner]);
    await as('owner', 'SELECT app.set_recovery_email($1)', ['seul.mail@example.test']);
    // His phone session, to verify the e-mail.
    const enrol = rnd();
    await sql(
      `INSERT INTO auth.enrolments (company_id, code_hash, for_user_id, is_shop, device_label, created_by, expires_at)
       VALUES ($1, $2, $3, false, 'tel', $3, now() + interval '10 minutes')`,
      [A.companyId, sha(enrol), A.userIds.owner],
    );
    const dev = await asAuth((q) => q<{ device_id: string }>('SELECT device_id::text AS device_id FROM auth.redeem_enrolment($1, $2)', [sha(enrol), sha(rnd())]));
    const tok = rnd();
    await sql(
      `INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at, pin_verified_at) VALUES ($1, $2, $3, $4, now() + interval '1 hour', now())`,
      [sha(tok), A.userIds.owner, A.companyId, dev[0]!.device_id],
    );
    await asAuth((q) => q('SELECT * FROM auth.start_email_check($1, $2)', [sha(tok), sha('c9')]));
    expect(await asAuth((q) => q<{ ok: boolean }>('SELECT auth.finish_email_check($1, $2) AS ok', [sha(tok), sha('c9')]))).toEqual([{ ok: true }]);
    expect(await as<{ channel: string }>('owner', 'SELECT channel FROM app.my_recovery()')).toEqual([{ channel: 'email' }]);
    await sql('DELETE FROM auth.recoveries WHERE user_id = $1', [A.userIds.owner]); // the hourly cap of the tests above
    expect(await start('seul.mail@example.test')).toHaveLength(1);
    await sql('UPDATE auth.credentials SET phone_e164 = $2 WHERE user_id = $1', [A.userIds.owner, PHONE]);
  });

  it('only the owner chooses; junk -> invalid_event', async () => {
    await expect(as('admin', `SELECT app.set_recovery_channel('sms')`)).rejects.toThrow('forbidden_role');
    await expect(as('owner', `SELECT app.set_recovery_channel('pigeon')`)).rejects.toThrow('invalid_event');
  });
});
