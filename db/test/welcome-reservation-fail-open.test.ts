import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
let company: SeededCompany;

const hash = () => randomBytes(32).toString('hex');
const asAuth = <T>(run: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return run(q);
  });

beforeAll(async () => {
  t = await createTestDb();
  company = await seedCompany(t, 'Synthetic welcome failure');
  await t.db.exec(`
    CREATE FUNCTION auth.test_fail_welcome_reservation() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      fault text := nullif(current_setting('mosaid_test.welcome_fault', true), '');
    BEGIN
      IF fault = 'timeout' THEN
        PERFORM pg_sleep(10);
      ELSIF fault IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE = fault, MESSAGE = 'Synthetic welcome reservation failure';
      END IF;
      RETURN NULL;
    END
    $$;

    CREATE TRIGGER test_fail_welcome_reservation AFTER INSERT ON auth.welcome_reservations
      FOR EACH ROW EXECUTE FUNCTION auth.test_fail_welcome_reservation();
  `);
});

afterAll(async () => {
  await t?.db.close();
});

async function addMember(isShop = false) {
  const [member] = await t.db.query<{ id: string }>(
    'INSERT INTO users (display_name, is_shop_account) VALUES ($1, $2) RETURNING id',
    [isShop ? 'Synthetic shop' : 'Synthetic person', isShop],
  );
  const id = member!.id;
  await t.db.query('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [company.companyId, id, company.roleIds.worker]);
  return id;
}

async function passwordDevice(userId: string, deviceHash: string) {
  const email = `${userId}@mosaid.test`;
  const pwHash = `argon2id$19456$2$1$${randomBytes(16).toString('hex')}$${hash()}`;
  await t.db.query(`INSERT INTO auth.credentials (user_id, email, pw_hash, pin_hash, pin_salt, pin_set_at)
                    VALUES ($1, $2, $3, 'scrypt$h', 's', now())`, [userId, email, pwHash]);
  const begun = await asAuth((q) => q('SELECT user_id, usable FROM auth.begin_password_login($1)', [email]));
  expect(begun).toEqual([{ user_id: userId, usable: true }]);
  const [device] = await asAuth((q) => q<{ next_step: string; device_id: string }>(
    'SELECT next_step, device_id FROM auth.finish_password_login($1, true, $2, $3)', [email, pwHash, deviceHash],
  ));
  expect(device?.next_step).toBe('pin');
  return device!.device_id;
}

async function sharedDevice(userId: string, deviceHash: string) {
  await t.db.query(`INSERT INTO auth.credentials (user_id, pin_hash, pin_salt, pin_set_at) VALUES ($1, 'scrypt$h', 's', now())`, [userId]);
  const fileId = randomUUID();
  await t.db.query(
    `INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by) VALUES ($1, $2, 'face', 'image/jpeg', 10, $3, $4)`,
    [fileId, company.companyId, hash(), company.userIds.owner],
  );
  await t.db.query('UPDATE users SET face_photo_path = $2 WHERE id = $1', [userId, `file:${fileId}`]);
  const shopId = await addMember(true);
  const codeHash = hash();
  await t.db.query(
    `INSERT INTO auth.enrolments (company_id, code_hash, for_user_id, is_shop, device_label, created_by, expires_at)
     VALUES ($1, $2, $3, true, 'Synthetic tablet', $4, now() + interval '10 minutes')`,
    [company.companyId, codeHash, shopId, company.userIds.owner],
  );
  const [device] = await asAuth((q) => q<{ device_id: string }>(
    'SELECT device_id FROM auth.redeem_web_enrolment($1, $2)', [codeHash, deviceHash],
  ));
  return device!.device_id;
}

describe.each(['password and PIN', 'face tile and PIN'] as const)('welcome reservation failure during %s login', (path) => {
  const shared = path === 'face tile and PIN';

  async function verifyLogin(fault: '23514' | '57014' | 'timeout') {
    const userId = await addMember();
    const deviceHash = hash();
    const deviceId = await (shared ? sharedDevice : passwordDevice)(userId, deviceHash);

    async function login(tokenHash: string, failure?: typeof fault) {
      const attempt = await asAuth((q) => shared
        ? q('SELECT user_id, locked FROM auth.begin_face_login($1, $2)', [deviceHash, userId])
        : q('SELECT user_id, locked FROM auth.begin_login($1)', [deviceHash]));
      expect(attempt).toEqual([{ user_id: userId, locked: false }]);

      const [session] = await asAuth(async (q) => {
        if (failure) await q("SELECT set_config('mosaid_test.welcome_fault', $1, true)", [failure]);
        if (failure === 'timeout') await q("SET LOCAL statement_timeout = '500ms'");
        return shared
          ? q<{ id: string | null }>('SELECT auth.finish_face_login($1, $2, true, $3) AS id', [deviceHash, userId, tokenHash])
          : q<{ id: string | null }>('SELECT auth.finish_login($1, true, $2) AS id', [deviceHash, tokenHash]);
      });
      expect(session?.id).toBeTruthy();
      expect(await t.db.query('SELECT id, shared FROM auth.sessions WHERE token_hash = $1', [tokenHash])).toEqual([{ id: session!.id, shared }]);
      expect(await asAuth((q) => q('SELECT user_id, company_id, device_id, is_shop FROM auth.session_context($1)', [tokenHash])))
        .toEqual([{ user_id: userId, company_id: company.companyId, device_id: deviceId, is_shop: false }]);
      expect(await asAuth((q) => q('SELECT auth.pending_welcome_role($1) AS role', [tokenHash]))).toEqual([{ role: null }]);
    }

    const firstTokenHash = hash();
    await login(firstTokenHash, fault);
    if (!shared) {
      expect(await t.db.query('SELECT confirm_until FROM auth.device_secrets WHERE device_id = $1', [deviceId]))
        .toEqual([{ confirm_until: null }]);
    }
    expect(await t.db.query('SELECT 1 FROM auth.welcome_reservations WHERE user_id = $1', [userId])).toEqual([]);

    await t.db.query("UPDATE auth.sessions SET expires_at = now() - interval '1 second' WHERE token_hash = $1", [firstTokenHash]);
    await login(hash());
    expect(await t.db.query('SELECT 1 FROM auth.welcome_reservations WHERE user_id = $1', [userId])).toEqual([]);
  }

  it.each(['23514', '57014'] as const)('keeps a committed session after SQLSTATE %s', verifyLogin);

  it.skipIf(!process.env.TEST_DATABASE_URL)('keeps a committed session when statement_timeout interrupts the reservation', async () => {
    await verifyLogin('timeout');
  });
});
