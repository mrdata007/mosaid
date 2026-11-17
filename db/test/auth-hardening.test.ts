// 0041: security review fixes (Plan 4 Block A) at the database level.
//   1. the "may choose a new PIN" right expires after 24 h and closes on every phone once a PIN is set;
//   2. reset_pin / unlock_member open the right on ONE phone chosen by the admin (thief attack);
//   4. devices.manage is gone (catalogue, templates, roles, grants, policies);
//   7. per-company upload cap over 24 h (quota_exceeded);
//   9. photo columns of the people / set-up functions take only file:<uuid>.
// other_company (5) is in people-and-setup.test.ts.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { PERMISSION_CODES, TEMPLATE_ROLES } from '../src/permissions.js';
import { seedCatalog, seedCompany, type Role, type SeededCatalog, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let cat: SeededCatalog;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const rnd = () => randomBytes(32).toString('hex');
const fileRef = () => `file:${randomUUID()}`;
let phoneSeq = 30_000_000;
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
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  cat = await seedCatalog(t, A.companyId);
});

afterAll(async () => {
  await t.db.close();
});

const admin = () => ctx(A, 'admin');

async function member(name = 'Person'): Promise<string> {
  const r = await as<{ id: string }>(admin(), 'SELECT app.create_member($1, $2, $3, $4)::text AS id', [name, newPhone(), A.roleIds.worker, fileRef()]);
  return r[0]!.id;
}

/** A phone enrolled for the person (code by the admin, redeemed); PIN not set. Returns secret + device. */
async function enrolled(userId: string): Promise<{ secret: string; device: string }> {
  const code = rnd();
  const secret = rnd();
  await as(admin(), `SELECT app.create_enrolment($1, false, 'phone', $2)`, [userId, sha(code)]);
  const r = await asAuth((q) => q<{ device_id: string }>('SELECT device_id::text FROM auth.redeem_enrolment($1, $2)', [sha(code), sha(secret)]));
  expect(r).toHaveLength(1);
  return { secret, device: r[0]!.device_id };
}

const setPin = async (secret: string, hash = 'scrypt$h'): Promise<boolean> =>
  (await asAuth((q) => q<{ ok: boolean }>(`SELECT auth.set_pin($1, $2, 's') AS ok`, [sha(secret), hash])))[0]!.ok;
const mayChoose = async (secret: string): Promise<boolean> =>
  (await asAuth((q) => q('SELECT 1 FROM auth.pin_context($1)', [sha(secret)]))).length === 1;
const pinHash = async (userId: string): Promise<string | null> =>
  (await t.asAdmin((q) => q<{ h: string | null }>('SELECT pin_hash AS h FROM auth.credentials WHERE user_id = $1', [userId])))[0]!.h;

async function lock(secret: string): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await asAuth((q) => q('SELECT * FROM auth.begin_login($1)', [sha(secret)]));
    await asAuth((q) => q('SELECT auth.finish_login($1, false, $2)', [sha(secret), sha(rnd())]));
  }
}

async function canLogin(secret: string): Promise<boolean> {
  const r = await asAuth((q) => q('SELECT * FROM auth.begin_login($1)', [sha(secret)]));
  if (r.length === 0) return false;
  const id = await asAuth((q) => q<{ id: string | null }>('SELECT auth.finish_login($1, true, $2)::text AS id', [sha(secret), sha(rnd())]));
  return id[0]!.id !== null;
}

describe('0041 (1) the right to choose a PIN expires and closes on every phone', () => {
  it('a fresh enrolment opens it for 24 h', async () => {
    const p = await enrolled(await member());
    const r = await t.asAdmin((q) =>
      q<{ h: number }>(`SELECT round(extract(epoch FROM may_set_pin_until - now()) / 3600)::int AS h FROM auth.device_secrets WHERE device_id = $1`, [p.device]),
    );
    expect(r[0]!.h).toBe(24);
  });

  it('after 24 h: pin_context gives nothing and set_pin is refused', async () => {
    const id = await member();
    const p = await enrolled(id);
    await t.asAdmin((q) => q(`UPDATE auth.device_secrets SET may_set_pin_until = now() - interval '1 second' WHERE device_id = $1`, [p.device]));
    expect(await mayChoose(p.secret)).toBe(false);
    expect(await setPin(p.secret)).toBe(false);
    expect(await pinHash(id)).toBeNull();
  });

  it("a second phone's stale right cannot replace the PIN the first phone set", async () => {
    const id = await member();
    const p1 = await enrolled(id);
    const p2 = await enrolled(id);
    expect(await mayChoose(p2.secret)).toBe(true);
    expect(await setPin(p1.secret, 'scrypt$first')).toBe(true);
    expect(await mayChoose(p2.secret)).toBe(false);
    expect(await setPin(p2.secret, 'scrypt$second')).toBe(false);
    expect(await pinHash(id)).toBe('scrypt$first');
    // p2 logs in with the PIN chosen on p1.
    expect(await canLogin(p2.secret)).toBe(true);
  });

  it('no right is left open anywhere once the PIN is set', async () => {
    const id = await member();
    const phones = [await enrolled(id), await enrolled(id), await enrolled(id)];
    expect(await setPin(phones[1]!.secret)).toBe(true);
    const open = await t.asAdmin((q) =>
      q(`SELECT 1 FROM auth.device_secrets ds JOIN enrolled_devices d ON d.id = ds.device_id WHERE d.user_id = $1 AND (ds.may_set_pin OR ds.may_set_pin_until IS NOT NULL)`, [id]),
    );
    expect(open).toEqual([]);
  });
});

describe('0041 (2) reset_pin / unlock_member open the right on the one phone the admin chose', () => {
  it("attack: a thief locks the account with the person's phone; after the unlock (on her other phone) the thief's phone cannot set a PIN", async () => {
    const id = await member('Victim');
    const stolen = await enrolled(id);
    expect(await setPin(stolen.secret, 'scrypt$old')).toBe(true);
    const own = await enrolled(id); // her other phone, in front of the admin
    expect(await canLogin(own.secret)).toBe(true);

    await lock(stolen.secret);
    expect((await as<{ u: boolean }>(admin(), 'SELECT app.unlock_member($1, $2) AS u', [id, own.device]))[0]!.u).toBe(true);

    // The thief's phone: no right, no PIN to set, no login (old PIN forgotten).
    expect(await mayChoose(stolen.secret)).toBe(false);
    expect(await setPin(stolen.secret, 'scrypt$thief')).toBe(false);
    expect(await canLogin(stolen.secret)).toBe(false);
    expect(await pinHash(id)).toBeNull();

    // The chosen phone sets the new PIN; both phones then log in with it.
    expect(await setPin(own.secret, 'scrypt$new')).toBe(true);
    expect(await pinHash(id)).toBe('scrypt$new');
    expect(await canLogin(own.secret)).toBe(true);
  });

  it('reset_pin closes a stale right on another phone (never-used enrolment) and opens it on the chosen one only', async () => {
    const id = await member();
    const a = await enrolled(id);
    expect(await setPin(a.secret)).toBe(true);
    const stale = await enrolled(id); // a later code, never used to set a PIN: right open
    expect(await mayChoose(stale.secret)).toBe(true);
    await as(admin(), 'SELECT app.reset_pin($1, $2)', [id, a.device]);
    expect(await mayChoose(stale.secret)).toBe(false);
    expect(await setPin(stale.secret)).toBe(false);
    expect(await mayChoose(a.secret)).toBe(true);
    const r = await t.asAdmin((q) =>
      q<{ h: number }>(`SELECT round(extract(epoch FROM may_set_pin_until - now()) / 3600)::int AS h FROM auth.device_secrets WHERE device_id = $1`, [a.device]),
    );
    expect(r[0]!.h).toBe(24);
    const ev = await t.asAdmin((q) =>
      q<{ kind: string; device_id: string; by: string }>(
        `SELECT kind, device_id::text, by_user_id::text AS by FROM auth.events WHERE user_id = $1 AND kind = 'pin_reset'`,
        [id],
      ),
    );
    expect(ev).toEqual([{ kind: 'pin_reset', device_id: a.device, by: A.userIds.admin }]);
  });

  it("the chosen phone must be an active personal phone of that person in this company (else not_found, nothing changes)", async () => {
    const id = await member();
    const mine = await enrolled(id);
    expect(await setPin(mine.secret)).toBe(true);
    const other = await enrolled(await member('Other'));
    const revoked = await enrolled(id);
    await as(admin(), 'SELECT app.revoke_device($1)', [revoked.device]);
    for (const device of [other.device, revoked.device, A.deviceId, B.deviceId, randomUUID()]) {
      await expect(as(admin(), 'SELECT app.reset_pin($1, $2)', [id, device]), device).rejects.toThrow('not_found');
    }
    // A shop phone of the company.
    const shop = (await as<{ id: string }>(admin(), `SELECT app.create_shop_account('Atelier', $1)::text AS id`, [A.roleIds.worker]))[0]!.id;
    const code = rnd();
    await as(admin(), `SELECT app.create_enrolment($1, true, 'shop', $2)`, [shop, sha(code)]);
    const sd = await asAuth((q) => q<{ device_id: string }>('SELECT device_id::text FROM auth.redeem_enrolment($1, $2)', [sha(code), sha(rnd())]));
    await expect(as(admin(), 'SELECT app.reset_pin($1, $2)', [id, sd[0]!.device_id])).rejects.toThrow('not_found');
    // A shop account itself -> invalid_event.
    await expect(as(admin(), 'SELECT app.reset_pin($1, $2)', [shop, sd[0]!.device_id])).rejects.toThrow('invalid_event');
    // Unlock with a wrong phone: refused, still locked.
    await lock(mine.secret);
    await expect(as(admin(), 'SELECT app.unlock_member($1, $2)', [id, other.device])).rejects.toThrow('not_found');
    const c = await t.asAdmin((q) => q<{ l: boolean }>('SELECT locked_at IS NOT NULL AS l FROM auth.credentials WHERE user_id = $1', [id]));
    expect(c[0]!.l).toBe(true);
    expect(await pinHash(id)).toBe('scrypt$h');
  });

  it('the one-argument forms are gone', async () => {
    await expect(as(admin(), 'SELECT app.reset_pin($1::uuid)', [A.userIds.worker])).rejects.toThrow(/does not exist/);
    await expect(as(admin(), 'SELECT app.unlock_member($1::uuid)', [A.userIds.worker])).rejects.toThrow(/does not exist/);
  });
});

describe('0041 (4) devices.manage is gone', () => {
  it('not in the catalogue, the templates, any role, nor the TS lists', async () => {
    expect(PERMISSION_CODES).not.toContain('devices.manage');
    for (const [role, codes] of Object.entries(TEMPLATE_ROLES)) expect([role, codes.includes('devices.manage')]).toEqual([role, false]);
    const r = await t.asAdmin((q) =>
      q<{ n: number }>(`SELECT ((SELECT count(*) FROM permissions WHERE code = 'devices.manage')
                              + (SELECT count(*) FROM template_role_permissions WHERE permission_code = 'devices.manage')
                              + (SELECT count(*) FROM role_permissions WHERE permission_code = 'devices.manage'))::int AS n`),
    );
    expect(r[0]!.n).toBe(0);
    expect((await as<{ ok: boolean }>(ctx(A, 'owner'), `SELECT app.has_permission('devices.manage') AS ok`))[0]!.ok).toBe(false);
  });

  it('app_user has no INSERT / UPDATE / DELETE on enrolled_devices (table or column) and no write policy', async () => {
    const r = await t.asAdmin((q) =>
      q<{ ins: boolean; upd: boolean; del: boolean; sel: boolean }>(`
        SELECT has_any_column_privilege('app_user', 'public.enrolled_devices', 'INSERT') AS ins,
               has_any_column_privilege('app_user', 'public.enrolled_devices', 'UPDATE') AS upd,
               has_table_privilege('app_user', 'public.enrolled_devices', 'DELETE') AS del,
               has_table_privilege('app_user', 'public.enrolled_devices', 'SELECT') AS sel`),
    );
    expect(r[0]).toEqual({ ins: false, upd: false, del: false, sel: true });
    const pol = await t.asAdmin((q) =>
      q<{ name: string }>(`SELECT polname AS name FROM pg_policy WHERE polrelid = 'public.enrolled_devices'::regclass ORDER BY 1`),
    );
    expect(pol.map((p) => p.name)).toEqual(['enrolled_devices_select']);
  });

  it('phones are still managed through the users.manage functions', async () => {
    const p = await enrolled(await member());
    await as(admin(), 'SELECT app.revoke_device($1)', [p.device]);
    const d = await as<{ revoked: boolean }>(admin(), 'SELECT revoked_at IS NOT NULL AS revoked FROM app.list_devices() WHERE id = $1', [p.device]);
    expect(d).toEqual([{ revoked: true }]);
  });
});

describe('0041 (7) daily upload cap per company', () => {
  const register = (c: UserCtx, id: string, bytes = 10, sha256 = sha(id)) =>
    as<{ id: string }>(c, `SELECT app.register_file($1, 'catalog', 'image/png', $2, $3)::text AS id`, [id, bytes, sha256]);
  const fill = (companyId: string, by: string, n: number, bytes: number, age = '0 hours') =>
    t.asAdmin((q) =>
      q(
        `INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by, created_at)
         SELECT gen_random_uuid(), $1, 'catalog', 'image/png', $3, repeat('a', 64), $2, now() - $4::interval FROM generate_series(1, $5)`,
        [companyId, by, bytes, age, n],
      ),
    );

  it('500 files in 24 h -> quota_exceeded; a retry of a registered file still answers; older files do not count', async () => {
    const C = await seedCompany(t, 'Quota count');
    const o = ctx(C, 'owner');
    await fill(C.companyId, C.userIds.owner, 100, 10, '25 hours');
    await fill(C.companyId, C.userIds.worker, 498, 10);
    const kept = randomUUID();
    expect(await register(o, kept)).toEqual([{ id: kept }]); // 499th
    const last = randomUUID();
    expect(await register(o, last)).toEqual([{ id: last }]); // 500th
    await expect(register(o, randomUUID())).rejects.toThrow('quota_exceeded');
    // Retry of the same file: not a new file, answered.
    expect(await register(o, kept)).toEqual([{ id: kept }]);
    // Another company is not affected.
    const free = randomUUID();
    expect(await register(ctx(B, 'owner'), free)).toEqual([{ id: free }]);
  });

  it('1 GiB in 24 h -> quota_exceeded (exactly 1 GiB is allowed)', async () => {
    const D = await seedCompany(t, 'Quota bytes');
    const o = ctx(D, 'owner');
    await fill(D.companyId, D.userIds.worker, 204, 5242880); // 1 069 547 520 bytes
    const room = 1073741824 - 204 * 5242880; // 4 194 304
    await expect(register(o, randomUUID(), room + 1)).rejects.toThrow('quota_exceeded');
    const ok = randomUUID();
    expect(await register(o, ok, room)).toEqual([{ id: ok }]);
    await expect(register(o, randomUUID(), 1)).rejects.toThrow('quota_exceeded');
  });

  it('per person: 100 files or 200 MiB in 24 h -> quota_exceeded for him only; others and his retries still pass', async () => {
    const E = await seedCompany(t, 'Quota person');
    const shop = ctx(E, 'worker');
    await fill(E.companyId, E.userIds.worker, 99, 10);
    const kept = randomUUID();
    expect(await register(shop, kept)).toEqual([{ id: kept }]); // his 100th
    await expect(register(shop, randomUUID())).rejects.toThrow('quota_exceeded');
    expect(await register(shop, kept)).toEqual([{ id: kept }]); // retry answered
    const other = randomUUID();
    expect(await register(ctx(E, 'office'), other)).toEqual([{ id: other }]); // a colleague is not blocked

    // Bytes: exactly 200 MiB by the office user, then one byte more is refused for him only.
    await fill(E.companyId, E.userIds.office, 39, 5242880);
    const rest = 209715200 - 39 * 5242880 - 10; // his earlier 10-byte file counts too
    const last = randomUUID();
    expect(await register(ctx(E, 'office'), last, rest)).toEqual([{ id: last }]);
    await expect(register(ctx(E, 'office'), randomUUID(), 1)).rejects.toThrow('quota_exceeded');
    const ok = randomUUID();
    expect(await register(ctx(E, 'owner'), ok)).toEqual([{ id: ok }]);
  });
});

describe('0041 (9) photo columns take only file:<uuid>', () => {
  const office = () => ctx(A, 'office');
  const saveItem = (p: object) => as<{ id: string }>(office(), 'SELECT app.save_item($1::jsonb)::text AS id', [JSON.stringify(p)]);
  const bad = ['photos/wood.jpg', 'file:x', 'file:../../etc/passwd', `file:${randomUUID()}x`, ` http://evil/${randomUUID()}`, 'file:'];

  it('save_item / save_product / save_product_steps / save_employee / save_location / create_member refuse anything else', async () => {
    for (const v of bad) {
      await expect(saveItem({ base_unit_id: cat.piece, photo_path: v }), v).rejects.toThrow('invalid_event');
      await expect(saveItem({ id: cat.wood, photo_path: v }), v).rejects.toThrow('invalid_event');
      await expect(as(office(), 'SELECT app.save_product($1::jsonb)', [JSON.stringify({ name: 'T', photo_path: v })]), v).rejects.toThrow('invalid_event');
      await expect(as(office(), 'SELECT app.save_location($1::jsonb)', [JSON.stringify({ kind: 'vehicle', name: 'V', photo_path: v })]), v).rejects.toThrow(
        'invalid_event',
      );
      await expect(as(ctx(A, 'rh'), 'SELECT app.save_employee($1::jsonb)', [JSON.stringify({ display_name: 'E', face_photo_path: v })]), v).rejects.toThrow(
        'invalid_event',
      );
      await expect(as(admin(), 'SELECT app.create_member($1, $2, $3, $4)', ['P', newPhone(), A.roleIds.worker, v]), v).rejects.toThrow('invalid_event');
    }
    const p = (await as<{ id: string }>(office(), 'SELECT app.save_product($1::jsonb)::text AS id', [JSON.stringify({ name: 'T', photo_path: fileRef() })]))[0]!.id;
    await expect(
      as(office(), 'SELECT app.save_product_steps($1, $2::jsonb)', [p, JSON.stringify([{ name: 'S', photo_path: 'photos/s.jpg' }])]),
    ).rejects.toThrow('invalid_event');
  });

  it('file:<uuid> is accepted (stored lower-case); a location may still have no photo; old values stay readable', async () => {
    const u = randomUUID();
    const id = (await saveItem({ base_unit_id: cat.piece, photo_path: `file:${u.toUpperCase()}` }))[0]!.id;
    expect(await t.asAdmin((q) => q('SELECT photo_path FROM items WHERE id = $1', [id]))).toEqual([{ photo_path: `file:${u}` }]);
    const l = (await as<{ id: string }>(office(), 'SELECT app.save_location($1::jsonb)::text AS id', [JSON.stringify({ kind: 'vehicle', name: 'Camion 9' })]))[0]!.id;
    expect(l).toEqual(expect.any(String));
    // The seeded wood item keeps its older path; editing another field leaves it alone.
    await saveItem({ id: cat.wood, name: 'Bois 2' });
    const w = await t.asAdmin((q) => q<{ p: string }>('SELECT photo_path AS p FROM items WHERE id = $1', [cat.wood]));
    expect(w[0]!.p).not.toMatch(/^file:/);
  });
});
