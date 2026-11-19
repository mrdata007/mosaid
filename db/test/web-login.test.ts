// 0043: browser login helpers.
//   auth.web_state: no_device / needs_pin / signed_out / signed_in, told only to the holder of the
//   secret (and token); another device's session never counts as signed_in.
//   auth.redeem_web_enrolment: personal codes; from 0155 also a shop code (the browser becomes the
//   company's shared device, kind 'shop'; web_state answers 'shared').
//   Both: app_auth only.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const rnd = () => randomBytes(32).toString('hex');
let phoneSeq = 40_000_000;
const newPhone = () => `+2126${String(phoneSeq++).padStart(8, '0')}`;

const ctx = (c: SeededCompany, role: Role): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId });
const as = <T = Record<string, unknown>>(c: UserCtx, sql: string, params: unknown[] = []) => t.asUser(c, (q) => q<T>(sql, params));
const asAuth = <T>(fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return fn(q);
  });
const admin = () => ctx(A, 'admin');

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
});
afterAll(async () => {
  await t.db.close();
});

async function member(name: string): Promise<string> {
  const r = await as<{ id: string }>(admin(), 'SELECT app.create_member($1, $2, $3, $4)::text AS id', [
    name,
    newPhone(),
    A.roleIds.worker,
    `file:${randomUUID()}`,
  ]);
  return r[0]!.id;
}

async function shopAccount(): Promise<string> {
  return (await as<{ id: string }>(admin(), `SELECT app.create_shop_account('Comptoir', $1)::text AS id`, [A.roleIds.worker]))[0]!.id;
}

async function code(userId: string, isShop = false): Promise<string> {
  const c = rnd();
  await as(admin(), `SELECT app.create_enrolment($1, $2, 'browser', $3)`, [userId, isShop, sha(c)]);
  return c;
}

const redeemWeb = (c: string, secret: string) =>
  asAuth((q) => q<{ device_id: string; needs_pin: boolean }>('SELECT device_id::text, needs_pin FROM auth.redeem_web_enrolment($1, $2)', [sha(c), sha(secret)]));
const state = async (secret: string | null, token: string | null) =>
  asAuth((q) => q<{ state: string; display_name: string }>('SELECT * FROM auth.web_state($1, $2)', [secret === null ? null : sha(secret), token === null ? null : sha(token)]));

async function login(secret: string): Promise<string> {
  await asAuth((q) => q('SELECT * FROM auth.begin_login($1)', [sha(secret)]));
  const token = rnd();
  const r = await asAuth((q) => q<{ id: string | null }>('SELECT auth.finish_login($1, true, $2)::text AS id', [sha(secret), sha(token)]));
  expect(r[0]!.id).not.toBeNull();
  return token;
}

describe('0043 auth.redeem_web_enrolment', () => {
  it('a personal code -> device, needs_pin; the same code again -> nothing', async () => {
    const id = await member('Web One');
    const c = await code(id);
    const r = await redeemWeb(c, rnd());
    expect(r).toHaveLength(1);
    expect(r[0]!.needs_pin).toBe(true);
    expect(await redeemWeb(c, rnd())).toEqual([]);
  });

  it('0155: a shop code -> the shared device (kind shop, no PIN), single use', async () => {
    const c = await code(await shopAccount(), true);
    const r = await redeemWeb(c, rnd());
    expect(r).toEqual([{ device_id: expect.any(String), needs_pin: false }]);
    const kind = await t.asAdmin((q) => q<{ kind: string }>('SELECT kind FROM enrolled_devices WHERE id = $1', [r[0]!.device_id]));
    expect(kind[0]!.kind).toBe('shop');
    expect(await asAuth((q) => q('SELECT * FROM auth.redeem_enrolment($1, $2)', [sha(c), sha(rnd())]))).toEqual([]);
  });

  it('an unknown code -> nothing', async () => {
    expect(await redeemWeb(rnd(), rnd())).toEqual([]);
  });
});

describe('0043 auth.web_state', () => {
  it('walks no_device -> needs_pin -> signed_out -> signed_in -> signed_out (logout) -> no_device (revoked)', async () => {
    const id = await member('Web Two');
    const secret = rnd();
    expect(await state(secret, null)).toEqual([]);
    const r = await redeemWeb(await code(id), secret);
    const device = r[0]!.device_id;
    expect(await state(secret, null)).toEqual([{ state: 'needs_pin', display_name: 'Web Two' }]);
    await asAuth((q) => q(`SELECT auth.set_pin($1, 'scrypt$h', 's')`, [sha(secret)]));
    expect((await state(secret, null))[0]!.state).toBe('signed_out');
    const token = await login(secret);
    expect((await state(secret, token))[0]!.state).toBe('signed_in');
    await asAuth((q) => q('SELECT auth.revoke_session($1)', [sha(token)]));
    expect((await state(secret, token))[0]!.state).toBe('signed_out');
    const token2 = await login(secret);
    await as(admin(), 'SELECT app.revoke_device($1)', [device]);
    expect(await state(secret, token2)).toEqual([]);
  });

  it("another device's live session never makes this browser signed_in", async () => {
    const id = await member('Web Three');
    const s1 = rnd();
    const s2 = rnd();
    await redeemWeb(await code(id), s1);
    await redeemWeb(await code(id), s2);
    // Setting the PIN on the first closes the second's right (0041): it is a plain signed-out browser.
    await asAuth((q) => q(`SELECT auth.set_pin($1, 'scrypt$h', 's')`, [sha(s1)]));
    const token1 = await login(s1);
    expect((await state(s2, token1))[0]!.state).toBe('signed_out');
    expect((await state(s1, token1))[0]!.state).toBe('signed_in');
  });

  it('expired session -> signed_out; locked person -> signed_out (same as any signed-out browser)', async () => {
    const id = await member('Web Four');
    const secret = rnd();
    await redeemWeb(await code(id), secret);
    await asAuth((q) => q(`SELECT auth.set_pin($1, 'scrypt$h', 's')`, [sha(secret)]));
    const token = await login(secret);
    await t.asAdmin((q) => q(`UPDATE auth.sessions SET expires_at = now() - interval '1 second' WHERE token_hash = $1`, [sha(token)]));
    expect((await state(secret, token))[0]!.state).toBe('signed_out');
    const token2 = await login(secret);
    await t.asAdmin((q) => q('UPDATE auth.credentials SET locked_at = now() WHERE user_id = $1', [id]));
    expect((await state(secret, token2))[0]!.state).toBe('signed_out');
  });

  it("0155: a shop device secret -> 'shared' with the shop account's name", async () => {
    const secret = rnd();
    const c = await code(await shopAccount(), true);
    await asAuth((q) => q('SELECT * FROM auth.redeem_enrolment($1, $2)', [sha(c), sha(secret)]));
    expect(await state(secret, null)).toEqual([{ state: 'shared', display_name: 'Comptoir' }]);
  });

  it('app_user cannot call either function', async () => {
    await expect(as(admin(), 'SELECT * FROM auth.web_state($1, $2)', [sha(rnd()), null])).rejects.toThrow(/permission denied/);
    await expect(as(admin(), 'SELECT * FROM auth.redeem_web_enrolment($1, $2)', [sha(rnd()), sha(rnd())])).rejects.toThrow(/permission denied/);
    await expect(as(admin(), 'SELECT auth.revoke_web_device($1)', [sha(rnd())])).rejects.toThrow(/permission denied/);
  });
});

describe('0044 auth.revoke_web_device', () => {
  it('revokes the device with that secret and its sessions, records device_revoked; unknown / already revoked -> false; 0155: a shop device too', async () => {
    const id = await member('Web Five');
    const secret = rnd();
    const device = (await redeemWeb(await code(id), secret))[0]!.device_id;
    await asAuth((q) => q(`SELECT auth.set_pin($1, 'scrypt$h', 's')`, [sha(secret)]));
    const token = await login(secret);
    const revoke = async (s: string) => (await asAuth((q) => q<{ ok: boolean }>('SELECT auth.revoke_web_device($1) AS ok', [sha(s)])))[0]!.ok;
    expect(await revoke(secret)).toBe(true);
    expect(await state(secret, token)).toEqual([]);
    const s = await asAuth((q) => q('SELECT * FROM auth.session_context($1)', [sha(token)]));
    expect(s).toEqual([]);
    const ev = await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM auth.events WHERE device_id = $1 AND kind = 'device_revoked'`, [device]));
    expect(ev[0]!.n).toBe(1);
    expect(await revoke(secret)).toBe(false);
    expect(await revoke(rnd())).toBe(false);
    const shopSecret = rnd();
    const shopCode = await code(await shopAccount(), true);
    expect(await asAuth((q) => q('SELECT * FROM auth.redeem_enrolment($1, $2)', [sha(shopCode), sha(shopSecret)]))).toHaveLength(1);
    expect(await revoke(shopSecret)).toBe(true);
    expect(await revoke(shopSecret)).toBe(false);
  });
});
