// Migrations 0790–0792: PWA company switch, 12-digit short enrolment codes, and installed-app stamp.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const rnd = () => randomBytes(32).toString('hex');
let phoneSeq = 70_000_000;
const newPhone = () => `+2126${String(phoneSeq++).padStart(8, '0')}`;

const ctx = (c: SeededCompany, role: Role): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId });
const as = <T = Record<string, unknown>>(c: UserCtx, sql: string, params: unknown[] = []) => t.asUser(c, (q) => q<T>(sql, params));
const asAuth = <T>(fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return fn(q);
  });

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier PWA A');
  B = await seedCompany(t, 'Atelier PWA B');
});

afterAll(async () => {
  await t.db.close();
});

async function createMember(c: SeededCompany, name: string): Promise<string> {
  const r = await as<{ id: string }>(ctx(c, 'admin'), 'SELECT app.create_member($1, $2, $3, $4)::text AS id', [
    name,
    newPhone(),
    c.roleIds.worker,
    `file:${randomUUID()}`,
  ]);
  return r[0]!.id;
}

async function createShop(c: SeededCompany, label = 'Comptoir PWA'): Promise<string> {
  const r = await as<{ id: string }>(ctx(c, 'admin'), 'SELECT app.create_shop_account($1, $2)::text AS id', [label, c.roleIds.worker]);
  return r[0]!.id;
}

describe('0790 install_app switch', () => {
  it('defaults to false; owner can toggle; non-owners and NULL are refused; isolated per company', async () => {
    expect(await as(ctx(A, 'owner'), 'SELECT "on", is_owner FROM app.install_app_status()')).toEqual([{ on: false, is_owner: true }]);
    expect(await as(ctx(A, 'worker'), 'SELECT "on", is_owner FROM app.install_app_status()')).toEqual([{ on: false, is_owner: false }]);

    await expect(as(ctx(A, 'admin'), 'SELECT app.set_company_install_app(true)')).rejects.toThrow(/forbidden_role/);
    await expect(as(ctx(A, 'worker'), 'SELECT app.set_company_install_app(true)')).rejects.toThrow(/forbidden_role/);
    await expect(as(ctx(A, 'owner'), 'SELECT app.set_company_install_app(NULL)')).rejects.toThrow(/invalid_input/);

    // Owner toggles on (and repeat is idempotent)
    await as(ctx(A, 'owner'), 'SELECT app.set_company_install_app(true)');
    await as(ctx(A, 'owner'), 'SELECT app.set_company_install_app(true)');
    expect(await as(ctx(A, 'owner'), 'SELECT "on", is_owner FROM app.install_app_status()')).toEqual([{ on: true, is_owner: true }]);
    expect(await as(ctx(A, 'worker'), 'SELECT "on", is_owner FROM app.install_app_status()')).toEqual([{ on: true, is_owner: false }]);
    // Company B unaffected
    expect(await as(ctx(B, 'owner'), 'SELECT "on", is_owner FROM app.install_app_status()')).toEqual([{ on: false, is_owner: true }]);

    // Shop account can also read install_app_status
    const shopUser = await createShop(A, 'Tablette A');
    const shopSecret = rnd();
    const shopCode = rnd();
    await as(ctx(A, 'admin'), `SELECT app.create_enrolment($1, true, 'Tablette A', $2)`, [shopUser, sha(shopCode)]);
    const [shopDev] = await asAuth((q) =>
      q<{ device_id: string }>('SELECT device_id::text FROM auth.redeem_web_enrolment($1, $2)', [sha(shopCode), sha(shopSecret)]),
    );
    expect(
      await as({ userId: shopUser, companyId: A.companyId, deviceId: shopDev!.device_id }, 'SELECT "on", is_owner FROM app.install_app_status()'),
    ).toEqual([{ on: true, is_owner: false }]);

    // auth.device_install_app tracks company switch for both personal and shared devices, false when revoked/unknown
    const userA = await createMember(A, 'Nadia PWA');
    const personalCode = rnd();
    const personalSecret = rnd();
    await as(ctx(A, 'admin'), `SELECT app.create_enrolment($1, false, 'Phone A', $2)`, [userA, sha(personalCode)]);
    const [personalDev] = await asAuth((q) =>
      q<{ device_id: string }>('SELECT device_id::text FROM auth.redeem_web_enrolment($1, $2)', [sha(personalCode), sha(personalSecret)]),
    );

    const checkDev = (s: string) => asAuth((q) => q<{ ok: boolean }>('SELECT auth.device_install_app($1) AS ok', [sha(s)])).then((r) => r[0]!.ok);
    expect(await checkDev(personalSecret)).toBe(true);
    expect(await checkDev(shopSecret)).toBe(true);
    expect(await checkDev(rnd())).toBe(false);

    await as(ctx(A, 'owner'), 'SELECT app.set_company_install_app(false)');
    expect(await checkDev(personalSecret)).toBe(false);
    expect(await checkDev(shopSecret)).toBe(false);

    await as(ctx(A, 'owner'), 'SELECT app.set_company_install_app(true)');
    await as(ctx(A, 'admin'), 'SELECT app.revoke_device($1)', [personalDev!.device_id]);
    expect(await checkDev(personalSecret)).toBe(false);

    // app_user cannot invoke auth.* helpers
    await expect(as(ctx(A, 'owner'), 'SELECT auth.device_install_app($1)', [sha(shopSecret)])).rejects.toThrow(/permission denied/i);
  });
});

describe('0791 enrol_short_code', () => {
  it('stores short_code_hash only when install_app is on; validates hash; preserves 4-arg form', async () => {
    const userB = await createMember(B, 'Samir Short');
    await as(ctx(B, 'owner'), 'SELECT app.set_company_install_app(false)');

    // 4-arg signature still works
    const id4 = (await as<{ id: string }>(ctx(B, 'admin'), `SELECT app.create_enrolment($1, false, 'Old 4-arg', $2)::text AS id`, [userB, sha(rnd())]))[0]!.id;
    const row4 = await t.asAdmin((q) => q<{ short_code_hash: string | null }>('SELECT short_code_hash FROM auth.enrolments WHERE id = $1', [id4]));
    expect(row4[0]!.short_code_hash).toBeNull();

    // Invalid short code hash rejected
    await expect(
      as(ctx(B, 'admin'), `SELECT app.create_enrolment($1, false, 'Bad Hash', $2, 'not-a-hash')`, [userB, sha(rnd())]),
    ).rejects.toThrow(/invalid_event/);

    // Switch off -> short_code_hash stored as NULL even when provided
    const idOff = (
      await as<{ id: string }>(ctx(B, 'admin'), `SELECT app.create_enrolment($1, false, 'Switch Off', $2, $3)::text AS id`, [
        userB,
        sha(rnd()),
        sha('111122223333'),
      ])
    )[0]!.id;
    const rowOff = await t.asAdmin((q) => q<{ short_code_hash: string | null }>('SELECT short_code_hash FROM auth.enrolments WHERE id = $1', [idOff]));
    expect(rowOff[0]!.short_code_hash).toBeNull();

    // Switch on -> short_code_hash stored
    await as(ctx(B, 'owner'), 'SELECT app.set_company_install_app(true)');
    const shortHash = sha('222233334444');
    const idOn = (
      await as<{ id: string }>(ctx(B, 'admin'), `SELECT app.create_enrolment($1, false, 'Switch On', $2, $3)::text AS id`, [
        userB,
        sha(rnd()),
        shortHash,
      ])
    )[0]!.id;
    const rowOn = await t.asAdmin((q) => q<{ short_code_hash: string | null }>('SELECT short_code_hash FROM auth.enrolments WHERE id = $1', [idOn]));
    expect(rowOn[0]!.short_code_hash).toBe(shortHash);
  });

  it('redeem_web_enrolment_short: one-time (shared with QR), expired, cancelled, switch off, two live matches refused', async () => {
    await as(ctx(A, 'owner'), 'SELECT app.set_company_install_app(true)');
    const u = await createMember(A, 'Karim Short');

    // 1. Happy path + one-time (blocks replay by short AND by QR)
    const qr1 = rnd();
    const sc1 = '100020003001';
    await as(ctx(A, 'admin'), `SELECT app.create_enrolment($1, false, 'iPhone 1', $2, $3)`, [u, sha(qr1), sha(sc1)]);
    const r1 = await asAuth((q) =>
      q<{ device_id: string; needs_pin: boolean }>('SELECT device_id::text, needs_pin FROM auth.redeem_web_enrolment_short($1, $2)', [
        sha(sc1),
        sha(rnd()),
      ]),
    );
    expect(r1).toEqual([{ device_id: expect.any(String), needs_pin: true }]);
    // Replay via short code -> empty
    expect(
      await asAuth((q) => q('SELECT * FROM auth.redeem_web_enrolment_short($1, $2)', [sha(sc1), sha(rnd())])),
    ).toEqual([]);
    // Replay via QR -> empty
    expect(
      await asAuth((q) => q('SELECT * FROM auth.redeem_web_enrolment($1, $2)', [sha(qr1), sha(rnd())])),
    ).toEqual([]);

    // 2. QR redeemed first -> short code refused
    const qr2 = rnd();
    const sc2 = '100020003002';
    await as(ctx(A, 'admin'), `SELECT app.create_enrolment($1, false, 'iPhone 2', $2, $3)`, [u, sha(qr2), sha(sc2)]);
    expect(
      await asAuth((q) => q('SELECT * FROM auth.redeem_web_enrolment($1, $2)', [sha(qr2), sha(rnd())])),
    ).toHaveLength(1);
    expect(
      await asAuth((q) => q('SELECT * FROM auth.redeem_web_enrolment_short($1, $2)', [sha(sc2), sha(rnd())])),
    ).toEqual([]);

    // 3. Cancelled -> refused
    const sc3 = '100020003003';
    const eid3 = (await as<{ id: string }>(ctx(A, 'admin'), `SELECT app.create_enrolment($1, false, 'Cancel Me', $2, $3)::text AS id`, [u, sha(rnd()), sha(sc3)]))[0]!.id;
    await as(ctx(A, 'admin'), 'SELECT app.cancel_enrolment($1)', [eid3]);
    expect(
      await asAuth((q) => q('SELECT * FROM auth.redeem_web_enrolment_short($1, $2)', [sha(sc3), sha(rnd())])),
    ).toEqual([]);

    // 4. Expired -> refused
    const sc4 = '100020003004';
    const eid4 = (await as<{ id: string }>(ctx(A, 'admin'), `SELECT app.create_enrolment($1, false, 'Expire Me', $2, $3)::text AS id`, [u, sha(rnd()), sha(sc4)]))[0]!.id;
    await t.asAdmin((q) => q(`UPDATE auth.enrolments SET expires_at = now() - interval '1 second' WHERE id = $1`, [eid4]));
    expect(
      await asAuth((q) => q('SELECT * FROM auth.redeem_web_enrolment_short($1, $2)', [sha(sc4), sha(rnd())])),
    ).toEqual([]);

    // 5. Switch turned off -> refused without consuming; switch back on -> succeeds
    const sc5 = '100020003005';
    await as(ctx(A, 'admin'), `SELECT app.create_enrolment($1, false, 'Toggle Me', $2, $3)`, [u, sha(rnd()), sha(sc5)]);
    await as(ctx(A, 'owner'), 'SELECT app.set_company_install_app(false)');
    expect(
      await asAuth((q) => q('SELECT * FROM auth.redeem_web_enrolment_short($1, $2)', [sha(sc5), sha(rnd())])),
    ).toEqual([]);
    await as(ctx(A, 'owner'), 'SELECT app.set_company_install_app(true)');
    expect(
      await asAuth((q) => q('SELECT * FROM auth.redeem_web_enrolment_short($1, $2)', [sha(sc5), sha(rnd())])),
    ).toHaveLength(1);

    // 6. Two live matches with the same short_code_hash -> refused, neither consumed
    const dupSc = '100020003006';
    const dupId1 = (await as<{ id: string }>(ctx(A, 'admin'), `SELECT app.create_enrolment($1, false, 'Dup 1', $2, $3)::text AS id`, [u, sha(rnd()), sha(dupSc)]))[0]!.id;
    const dupId2 = (await as<{ id: string }>(ctx(A, 'admin'), `SELECT app.create_enrolment($1, false, 'Dup 2', $2, $3)::text AS id`, [u, sha(rnd()), sha(dupSc)]))[0]!.id;
    expect(
      await asAuth((q) => q('SELECT * FROM auth.redeem_web_enrolment_short($1, $2)', [sha(dupSc), sha(rnd())])),
    ).toEqual([]);
    const dupRows = await t.asAdmin((q) => q<{ used_at: string | null }>('SELECT used_at FROM auth.enrolments WHERE id IN ($1, $2)', [dupId1, dupId2]));
    expect(dupRows.every((r) => r.used_at === null)).toBe(true);

    // 7. Malformed / null hash -> empty
    expect(await asAuth((q) => q('SELECT * FROM auth.redeem_web_enrolment_short($1, $2)', [null, sha(rnd())]))).toEqual([]);
    expect(await asAuth((q) => q('SELECT * FROM auth.redeem_web_enrolment_short($1, $2)', ['short', sha(rnd())]))).toEqual([]);
  });
});

describe('0792 device_installed_app', () => {
  it('stamps app_seen_at for active personal & shared devices, refuses revoked/unknown, surfaces in list_devices()', async () => {
    const u = await createMember(A, 'Leila App');
    const c = rnd();
    const secret = rnd();
    await as(ctx(A, 'admin'), `SELECT app.create_enrolment($1, false, 'Leila PWA', $2)`, [u, sha(c)]);
    const [dev] = await asAuth((q) =>
      q<{ device_id: string }>('SELECT device_id::text FROM auth.redeem_web_enrolment($1, $2)', [sha(c), sha(secret)]),
    );

    const before = await as<{ id: string; app_seen_at: string | null }>(ctx(A, 'admin'), 'SELECT id::text, app_seen_at FROM app.list_devices()');
    expect(before.find((d) => d.id === dev!.device_id)?.app_seen_at).toBeNull();

    expect(
      (await asAuth((q) => q<{ ok: boolean }>('SELECT auth.mark_installed_app($1) AS ok', [sha(secret)])))[0]!.ok,
    ).toBe(true);

    const after = await as<{ id: string; app_seen_at: string | null }>(ctx(A, 'admin'), 'SELECT id::text, app_seen_at FROM app.list_devices()');
    expect(after.find((d) => d.id === dev!.device_id)?.app_seen_at).not.toBeNull();

    // Revoked or unknown device -> returns false
    await as(ctx(A, 'admin'), 'SELECT app.revoke_device($1)', [dev!.device_id]);
    expect(
      (await asAuth((q) => q<{ ok: boolean }>('SELECT auth.mark_installed_app($1) AS ok', [sha(secret)])))[0]!.ok,
    ).toBe(false);
    expect(
      (await asAuth((q) => q<{ ok: boolean }>('SELECT auth.mark_installed_app($1) AS ok', [sha(rnd())])))[0]!.ok,
    ).toBe(false);
    expect(
      (await asAuth((q) => q<{ ok: boolean }>('SELECT auth.mark_installed_app($1) AS ok', ['bad'])))[0]!.ok,
    ).toBe(false);

    // Shared (shop) device also gets stamped
    const shopUser = await createShop(A, 'Atelier App');
    const shopCode = rnd();
    const shopSecret = rnd();
    await as(ctx(A, 'admin'), `SELECT app.create_enrolment($1, true, 'Atelier App', $2)`, [shopUser, sha(shopCode)]);
    const [shopDev] = await asAuth((q) =>
      q<{ device_id: string }>('SELECT device_id::text FROM auth.redeem_web_enrolment($1, $2)', [sha(shopCode), sha(shopSecret)]),
    );
    expect(
      (await asAuth((q) => q<{ ok: boolean }>('SELECT auth.mark_installed_app($1) AS ok', [sha(shopSecret)])))[0]!.ok,
    ).toBe(true);
    const afterShop = await as<{ id: string; app_seen_at: string | null }>(ctx(A, 'admin'), 'SELECT id::text, app_seen_at FROM app.list_devices()');
    expect(afterShop.find((d) => d.id === shopDev!.device_id)?.app_seen_at).not.toBeNull();
  });
});
