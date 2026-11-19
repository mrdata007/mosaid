// 0155: face login on the shared (shop) device, at the database. The API suite (api/test/face-login.test.ts)
// walks the routes; here the session check and the counting order:
//   - a shared session is valid only for a person (not the shop account) on a shop device, PIN not locked;
//   - shared = true on a personal device's session counts for nothing;
//   - begin_face_login counts before any comparison, and only for a person on the device;
//   - finish_face_login never opens a session without a counted attempt or for a locked person.
// Placeholder faces only (a files row, no bytes).
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const rnd = () => randomBytes(32).toString('hex');
const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(text, params));
const asAuth = <T>(fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return fn(q);
  });

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
});
afterAll(async () => {
  await t.db.close();
});

/** A shop account with a shared device (secret returned). */
async function sharedDevice(co: SeededCompany): Promise<{ secret: string; deviceId: string; shopUserId: string }> {
  const u = await sql<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Tablette', true) RETURNING id::text AS id`);
  const shopUserId = u[0]!.id;
  await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [co.companyId, shopUserId, co.roleIds.worker]);
  const code = rnd();
  await sql(`INSERT INTO auth.enrolments (company_id, code_hash, for_user_id, is_shop, device_label, created_by, expires_at)
             VALUES ($1, $2, $3, true, 'tablette', $4, now() + interval '10 minutes')`, [co.companyId, sha(code), shopUserId, co.userIds.owner]);
  const secret = rnd();
  const r = await asAuth((q) => q<{ device_id: string }>('SELECT device_id::text AS device_id FROM auth.redeem_web_enrolment($1, $2)', [sha(code), sha(secret)]));
  return { secret, deviceId: r[0]!.device_id, shopUserId };
}

/** A person of the company with a face of kind face and a PIN hash (placeholder). */
async function person(co: SeededCompany, o: { face?: boolean; pin?: boolean } = {}): Promise<string> {
  const u = await sql<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Personne') RETURNING id::text AS id`);
  const id = u[0]!.id;
  await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [co.companyId, id, co.roleIds.worker]);
  if (o.face !== false) {
    const f = randomUUID();
    await sql(`INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by) VALUES ($1, $2, 'face', 'image/jpeg', 10, $3, $4)`, [
      f,
      co.companyId,
      'a'.repeat(64),
      co.userIds.owner,
    ]);
    await sql('UPDATE users SET face_photo_path = $2 WHERE id = $1', [id, `file:${f}`]);
  }
  if (o.pin !== false) await sql(`INSERT INTO auth.credentials (user_id, pin_hash, pin_salt, pin_set_at) VALUES ($1, 'scrypt$h', 's', now())`, [id]);
  return id;
}

const begin = (secret: string, user: string) =>
  asAuth((q) => q<{ locked: boolean }>('SELECT locked FROM auth.begin_face_login($1, $2)', [sha(secret), user]));
const finish = async (secret: string, user: string, ok: boolean, token = rnd()) =>
  (await asAuth((q) => q<{ id: string | null }>('SELECT auth.finish_face_login($1, $2, $3, $4)::text AS id', [sha(secret), user, ok, sha(token)])))[0]!.id;
const ctx = (token: string) => asAuth((q) => q<{ user_id: string; is_shop: boolean }>('SELECT user_id::text, is_shop FROM auth.session_context($1)', [sha(token)]));
const failed = async (user: string) => (await sql<{ n: number }>('SELECT failed_count AS n FROM auth.credentials WHERE user_id = $1', [user]))[0]!.n;

describe('0155 face login at the database', () => {
  it('tiles: only people with a face and a PIN, of this company; any other secret -> none', async () => {
    const d = await sharedDevice(A);
    const yes = await person(A);
    const noPin = await person(A, { pin: false });
    const noFace = await person(A, { face: false });
    const other = await person(B);
    const tiles = await asAuth((q) => q<{ user_id: string }>('SELECT user_id::text FROM auth.face_tiles($1)', [sha(d.secret)]));
    const ids = tiles.map((r) => r.user_id);
    expect(ids).toContain(yes);
    for (const x of [noPin, noFace, other, d.shopUserId]) expect(ids).not.toContain(x);
    expect(await asAuth((q) => q('SELECT * FROM auth.face_tiles($1)', [sha(rnd())]))).toEqual([]);
  });

  it('counts first; success opens a shared session as the person (is_shop false); a locked person gets none', async () => {
    const d = await sharedDevice(A);
    const p = await person(A);
    // A finish without a counted attempt opens nothing.
    expect(await finish(d.secret, p, true)).toBeNull();
    expect(await begin(d.secret, p)).toEqual([{ locked: false }]);
    expect(await failed(p)).toBe(1);
    const token = rnd();
    expect(await finish(d.secret, p, true, token)).not.toBeNull();
    expect(await ctx(token)).toEqual([{ user_id: p, is_shop: false }]);
    expect(await failed(p)).toBe(0);
    // Locked -> the live shared session stops at once; a new one is refused.
    await sql('UPDATE auth.credentials SET locked_at = now() WHERE user_id = $1', [p]);
    expect(await ctx(token)).toEqual([]);
    expect(await begin(d.secret, p)).toEqual([{ locked: true }]);
    expect(await finish(d.secret, p, true)).toBeNull();
  });

  it('a person not on the device (no face / other company) -> nothing counted, nothing opened', async () => {
    const d = await sharedDevice(A);
    const noFace = await person(A, { face: false });
    const other = await person(B);
    for (const u of [noFace, other]) {
      expect(await begin(d.secret, u)).toEqual([]);
      expect(await finish(d.secret, u, true)).toBeNull();
      expect(await failed(u)).toBe(0);
    }
  });

  it('session_context: shared=true is worthless on a personal device or for the shop account', async () => {
    const d = await sharedDevice(A);
    const p = await person(A);
    const t1 = rnd();
    // the shop account on its shop device with shared = true: refused
    await sql(`INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at, shared) VALUES ($1, $2, $3, $4, now() + interval '1 hour', true)`, [
      sha(t1),
      d.shopUserId,
      A.companyId,
      d.deviceId,
    ]);
    expect(await ctx(t1)).toEqual([]);
    // a person's session marked shared on a personal device (the seed's owner phone has no secret row: make one)
    const pd = await sql<{ id: string }>(`INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by) VALUES ($1, 'perso', $2, $2) RETURNING id::text AS id`, [
      A.companyId,
      p,
    ]);
    await sql(`INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop) VALUES ($1, $2, false)`, [pd[0]!.id, sha(rnd())]);
    const t2 = rnd();
    await sql(`INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at, shared) VALUES ($1, $2, $3, $4, now() + interval '1 hour', true)`, [
      sha(t2),
      p,
      A.companyId,
      pd[0]!.id,
    ]);
    expect(await ctx(t2)).toEqual([]);
    // the shop account's own session (shared = false) is still the shop session
    const t3 = rnd();
    await sql(`INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at) VALUES ($1, $2, $3, $4, now() + interval '1 hour')`, [
      sha(t3),
      d.shopUserId,
      A.companyId,
      d.deviceId,
    ]);
    expect(await ctx(t3)).toEqual([{ user_id: d.shopUserId, is_shop: true }]);
  });

  it('app_user cannot call the face login functions', async () => {
    const asUser = (text: string, params: unknown[]) => t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) => q(text, params));
    await expect(asUser('SELECT * FROM auth.face_tiles($1)', [sha(rnd())])).rejects.toThrow(/permission denied/);
    await expect(asUser('SELECT * FROM auth.begin_face_login($1, $2)', [sha(rnd()), randomUUID()])).rejects.toThrow(/permission denied/);
    await expect(asUser('SELECT * FROM auth.shared_device($1)', [sha(rnd())])).rejects.toThrow(/permission denied/);
  });
});
