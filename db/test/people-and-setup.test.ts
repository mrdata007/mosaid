// Plan 4 Task 4 (0039): people and setup functions, plus the delegated account admin (users.manage,
// DECISIONS 2026-11-17 "like Google Admin").
//   People (owner, or a users.manage holder within limits): create_member, create_shop_account,
//   set_member_active, reset_pin, unlock_member, set_member_role, create_enrolment, revoke_device,
//   list_members, list_assignable_roles, list_devices. Role editing stays owner-only.
//   Limits for a holder who is not an owner (all enforced here, in the database):
//     - never acts on an owner, never gives or removes the owner role;
//     - never gives a role holding a code he does not hold himself;
//     - never acts on a person whose role holds a code he does not hold (no account take-over);
//     - never edits role permissions (owner-only stays).
//   Every action writes auth.events with by_user_id.
//   Setup (catalog.edit / employees.edit): save_unit, save_item, save_location, save_product,
//   save_product_steps, save_employee; reads list_employees, open_runs, usages_to_confirm.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { PERMISSIONS, TEMPLATE_ROLES } from '../src/permissions.js';
import { seedCatalog, seedCompany, seedProduction, type Role, type SeededCatalog, type SeededCompany, type SeededProduction } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let cat: SeededCatalog;
let prod: SeededProduction;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const rnd = () => randomBytes(32).toString('hex');
let phoneSeq = 10_000_000;
const newPhone = () => `+2126${String(phoneSeq++).padStart(8, '0')}`;
/** A photo reference as POST /v1/files gives it (0041: the only form the functions accept). */
const fileRef = () => `file:${randomUUID()}`;
/** The phone (enrolled_devices id) behind a device secret. */
const deviceOf = async (secret: string): Promise<string> =>
  (await t.asAdmin((q) => q<{ id: string }>('SELECT device_id::text AS id FROM auth.device_secrets WHERE secret_hash = $1', [sha(secret)])))[0]!.id;

const ctx = (c: SeededCompany, role: Role): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId });
const as = <T = Record<string, unknown>>(c: UserCtx, sql: string, params: unknown[] = []) => t.asUser(c, (q) => q<T>(sql, params));
const one = async (c: UserCtx, sql: string, params: unknown[] = []): Promise<string> => {
  const rows = await as<{ id: string }>(c, sql, params);
  return rows[0]!.id;
};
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
  await seedCatalog(t, B.companyId);
  prod = await seedProduction(t, A.companyId);
});

afterAll(async () => {
  await t.db.close();
});

async function createMember(c: UserCtx, roleId: string, name = 'Fatima', phone = newPhone(), photo = fileRef()): Promise<string> {
  return one(c, 'SELECT app.create_member($1, $2, $3, $4)::text AS id', [name, phone, roleId, photo]);
}

async function events(userId: string) {
  return t.asAdmin((q) =>
    q<{ kind: string; by_user_id: string | null; role_id: string | null }>(
      'SELECT kind, by_user_id::text, role_id::text FROM auth.events WHERE user_id = $1 ORDER BY id',
      [userId],
    ),
  );
}

/** Enrolment by `by`, redeemed with a fresh secret, PIN set: returns the secret. */
async function phoneFor(by: UserCtx, userId: string): Promise<string> {
  const code = rnd();
  const secret = rnd();
  await as(by, 'SELECT app.create_enrolment($1, false, $2, $3)', [userId, 'phone', sha(code)]);
  const r = await asAuth((q) => q('SELECT * FROM auth.redeem_enrolment($1, $2)', [sha(code), sha(secret)]));
  expect(r).toHaveLength(1);
  const ok = await asAuth((q) => q<{ ok: boolean }>(`SELECT auth.set_pin($1, 'scrypt$h', 's') AS ok`, [sha(secret)]));
  expect(ok[0]!.ok).toBe(true);
  return secret;
}

async function loginSession(secret: string): Promise<string> {
  const token = rnd();
  await asAuth((q) => q('SELECT * FROM auth.begin_login($1)', [sha(secret)]));
  const id = await asAuth((q) => q<{ id: string | null }>('SELECT auth.finish_login($1, true, $2)::text AS id', [sha(secret), sha(token)]));
  expect(id[0]!.id).not.toBeNull();
  return token;
}

const sessionAlive = async (token: string) =>
  (await asAuth((q) => q('SELECT * FROM auth.session_context($1)', [sha(token)]))).length === 1;

// ---------------------------------------------------------------------------------------------

describe('0039 users.manage in the catalogue', () => {
  it('users.manage exists (no requires, not shop-safe), in the admin template only (owner implicit)', async () => {
    expect(PERMISSIONS.find((p) => p.code === 'users.manage')).toEqual({ code: 'users.manage', requires: [], shopSafe: false, connectorSafe: false });
    for (const [role, codes] of Object.entries(TEMPLATE_ROLES)) {
      if (role === 'owner' || role === 'admin') expect([role, codes.includes('users.manage')]).toEqual([role, true]);
      else expect([role, codes.includes('users.manage')]).toEqual([role, false]);
    }
    const rows = await t.asAdmin((q) =>
      q<{ k: string }>(`SELECT template_key AS k FROM template_role_permissions WHERE permission_code = 'users.manage'`),
    );
    expect(rows.map((r) => r.k)).toEqual(['admin']);
  });
});

describe('0039 create_member / create_shop_account', () => {
  it('owner creates Fatima on ventes: user, membership on that role, credential with phone and no PIN', async () => {
    const phone = newPhone();
    const face = fileRef();
    const id = await createMember(ctx(A, 'owner'), A.roleIds.ventes, 'Fatima', phone, face);
    const m = await t.asAdmin((q) =>
      q<{ role_id: string; active: boolean; name: string; face: string; shop: boolean }>(
        `SELECT m.role_id::text, m.active, u.display_name AS name, u.face_photo_path AS face, u.is_shop_account AS shop
           FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.company_id = $1 AND m.user_id = $2`,
        [A.companyId, id],
      ),
    );
    expect(m).toEqual([{ role_id: A.roleIds.ventes, active: true, name: 'Fatima', face, shop: false }]);
    const c = await t.asAdmin((q) =>
      q<{ phone: string; pin: string | null }>('SELECT phone_e164 AS phone, pin_hash AS pin FROM auth.credentials WHERE user_id = $1', [id]),
    );
    expect(c).toEqual([{ phone, pin: null }]);
    expect(await events(id)).toEqual([{ kind: 'member_created', by_user_id: A.userIds.owner, role_id: A.roleIds.ventes }]);

    // Same phone again (any company) -> phone_taken.
    await expect(createMember(ctx(A, 'owner'), A.roleIds.ventes, 'Autre', phone)).rejects.toThrow('phone_taken');
    await expect(createMember(ctx(B, 'owner'), B.roleIds.ventes, 'Autre', phone)).rejects.toThrow('phone_taken');
  });

  it('a role without users.manage (rh, ventes, worker) -> forbidden_role; bad input -> invalid_event; role of B -> not_found', async () => {
    for (const r of ['rh', 'ventes', 'worker', 'finance'] as const) {
      await expect(createMember(ctx(A, r), A.roleIds.worker), r).rejects.toThrow('forbidden_role');
    }
    const o = ctx(A, 'owner');
    await expect(createMember(o, A.roleIds.worker, ' ')).rejects.toThrow('invalid_event');
    await expect(createMember(o, A.roleIds.worker, 'X', '0612345678')).rejects.toThrow('invalid_event');
    await expect(createMember(o, A.roleIds.worker, 'X', newPhone(), '')).rejects.toThrow('invalid_event');
    await expect(createMember(o, B.roleIds.worker)).rejects.toThrow('not_found');
  });

  it('create_shop_account: on a non-draft role -> draft_only_role; on worker -> a shop user with that role', async () => {
    const o = ctx(A, 'owner');
    await expect(one(o, `SELECT app.create_shop_account('Atelier', $1)::text AS id`, [A.roleIds.ventes])).rejects.toThrow('draft_only_role');
    const id = await one(o, `SELECT app.create_shop_account('Atelier', $1)::text AS id`, [A.roleIds.worker]);
    const u = await t.asAdmin((q) => q<{ shop: boolean }>('SELECT is_shop_account AS shop FROM users WHERE id = $1', [id]));
    expect(u).toEqual([{ shop: true }]);
    expect((await events(id)).map((e) => e.kind)).toEqual(['shop_account_created']);
    await expect(one(ctx(A, 'rh'), `SELECT app.create_shop_account('x', $1)::text AS id`, [A.roleIds.worker])).rejects.toThrow(
      'forbidden_role',
    );
  });
});

describe('0039 delegated admin (users.manage): the full set of actions', () => {
  const admin = () => ctx(A, 'admin');

  it('admin adds a person, enrols her phone, resets her PIN, unlocks her, moves her, deactivates and reactivates her', async () => {
    const id = await createMember(admin(), A.roleIds.worker, 'Khadija');
    const secret = await phoneFor(admin(), id);
    const token = await loginSession(secret);
    expect(await sessionAlive(token)).toBe(true);

    const dev = await deviceOf(secret);
    // Reset PIN on the chosen phone: sessions end, login no longer works, that phone may choose a new PIN.
    await as(admin(), 'SELECT app.reset_pin($1, $2)', [id, dev]);
    expect(await sessionAlive(token)).toBe(false);
    expect(await asAuth((q) => q('SELECT * FROM auth.begin_login($1)', [sha(secret)]))).toEqual([]);
    expect(await asAuth((q) => q('SELECT user_id::text FROM auth.pin_context($1)', [sha(secret)]))).toEqual([{ user_id: id }]);
    const ok = await asAuth((q) => q<{ ok: boolean }>(`SELECT auth.set_pin($1, 'scrypt$new', 's2') AS ok`, [sha(secret)]));
    expect(ok[0]!.ok).toBe(true);
    await loginSession(secret);

    // Lock with 6 wrong tries, then unlock.
    for (let i = 0; i < 6; i++) {
      await asAuth((q) => q('SELECT * FROM auth.begin_login($1)', [sha(secret)]));
      await asAuth((q) => q(`SELECT auth.finish_login($1, false, $2)`, [sha(secret), sha(rnd())]));
    }
    const locked = await t.asAdmin((q) => q<{ l: boolean }>('SELECT locked_at IS NOT NULL AS l FROM auth.credentials WHERE user_id = $1', [id]));
    expect(locked[0]!.l).toBe(true);
    expect((await as<{ u: boolean }>(admin(), 'SELECT app.unlock_member($1, $2) AS u', [id, dev]))[0]!.u).toBe(true);
    expect((await as<{ u: boolean }>(admin(), 'SELECT app.unlock_member($1, $2) AS u', [id, dev]))[0]!.u).toBe(false);
    // Unlock forgets the old PIN: no login until the phone chooses a new one.
    expect(await asAuth((q) => q('SELECT * FROM auth.begin_login($1)', [sha(secret)]))).toEqual([]);
    const ok2 = await asAuth((q) => q<{ ok: boolean }>(`SELECT auth.set_pin($1, 'scrypt$new2', 's3') AS ok`, [sha(secret)]));
    expect(ok2[0]!.ok).toBe(true);
    await loginSession(secret);

    await as(admin(), 'SELECT app.set_member_role($1, $2)', [id, A.roleIds.rep]);
    await as(admin(), 'SELECT app.set_member_active($1, false)', [id]);
    expect(await asAuth((q) => q('SELECT * FROM auth.begin_login($1)', [sha(secret)]))).toEqual([]);
    await as(admin(), 'SELECT app.set_member_active($1, true)', [id]);

    const ev = await events(id);
    expect(ev.map((e) => e.kind)).toEqual([
      'member_created',
      'enrolment_created',
      'device_enrolled',
      'pin_set',
      'pin_reset',
      'pin_set',
      'locked',
      'unlocked',
      'pin_reset',
      'pin_set',
      'role_assigned',
      'member_deactivated',
      'member_reactivated',
    ]);
    // Every action taken by the admin carries his id.
    for (const e of ev.filter((x) => ['member_created', 'enrolment_created', 'pin_reset', 'unlocked', 'role_assigned', 'member_deactivated', 'member_reactivated'].includes(x.kind))) {
      expect([e.kind, e.by_user_id]).toEqual([e.kind, A.userIds.admin]);
    }
    expect(ev.find((e) => e.kind === 'role_assigned')!.role_id).toBe(A.roleIds.rep);
  });

  it('admin lists members (with manageable flag) and the roles he may give (not owner, not finance)', async () => {
    const members = await as<{ user_id: string; manageable: boolean; is_owner: boolean }>(
      admin(),
      'SELECT user_id::text, manageable, is_owner FROM app.list_members()',
    );
    const byId = new Map(members.map((m) => [m.user_id, m]));
    expect(byId.get(A.userIds.owner)).toMatchObject({ manageable: false, is_owner: true });
    expect(byId.get(A.userIds.finance)).toMatchObject({ manageable: false });
    expect(byId.get(A.userIds.worker)).toMatchObject({ manageable: true });
    expect(byId.has(B.userIds.owner)).toBe(false);
    const roles = await as<{ id: string }>(admin(), 'SELECT id::text FROM app.list_assignable_roles()');
    const ids = roles.map((r) => r.id);
    expect(ids).toContain(A.roleIds.worker);
    expect(ids).toContain(A.roleIds.admin);
    expect(ids).not.toContain(A.roleIds.owner);
    expect(ids).not.toContain(A.roleIds.finance);
    // The owner may give every role.
    const all = await as<{ id: string }>(ctx(A, 'owner'), 'SELECT id::text FROM app.list_assignable_roles()');
    expect(all.map((r) => r.id)).toContain(A.roleIds.owner);
    await expect(as(ctx(A, 'ventes'), 'SELECT * FROM app.list_members()')).rejects.toThrow('forbidden_role');
  });

  it('admin may list and revoke phones of people he manages', async () => {
    const id = await createMember(admin(), A.roleIds.worker, 'Said');
    const secret = await phoneFor(admin(), id);
    const token = await loginSession(secret);
    const dev = await as<{ id: string }>(admin(), 'SELECT id::text FROM app.list_devices() WHERE user_id = $1', [id]);
    expect(dev).toHaveLength(1);
    await as(admin(), 'SELECT app.revoke_device($1)', [dev[0]!.id]);
    expect(await sessionAlive(token)).toBe(false);
    expect((await events(id)).at(-1)).toMatchObject({ kind: 'device_revoked', by_user_id: A.userIds.admin });
  });
});

describe('0930 no op gives the owner role (even when the owner calls it)', () => {
  it('the owner calling create_member / create_shop_account / set_member_role with the owner role -> owner_role_not_assignable', async () => {
    const o = ctx(A, 'owner');
    const before = (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM memberships WHERE company_id = $1 AND role_id = $2', [A.companyId, A.roleIds.owner])))[0]!.n;
    await expect(createMember(o, A.roleIds.owner, 'Second Owner')).rejects.toThrow('owner_role_not_assignable');
    await expect(one(o, `SELECT app.create_shop_account('Atelier', $1)::text AS id`, [A.roleIds.owner])).rejects.toThrow('owner_role_not_assignable');
    await expect(as(o, 'SELECT app.set_member_role($1, $2)', [A.userIds.worker, A.roleIds.owner])).rejects.toThrow('owner_role_not_assignable');
    const after = (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM memberships WHERE company_id = $1 AND role_id = $2', [A.companyId, A.roleIds.owner])))[0]!.n;
    expect(after).toBe(before);
    // A role of another company is still not_found, not a leak.
    await expect(createMember(o, B.roleIds.owner)).rejects.toThrow('not_found');
  });

  it('normal roles still work for the owner (create, change role); the last owner stays', async () => {
    const o = ctx(A, 'owner');
    const id = await createMember(o, A.roleIds.ventes, 'Normale');
    await as(o, 'SELECT app.set_member_role($1, $2)', [id, A.roleIds.rep]);
    const role = await t.asAdmin((q) => q<{ role_id: string }>('SELECT role_id::text FROM memberships WHERE company_id = $1 AND user_id = $2', [A.companyId, id]));
    expect(role).toEqual([{ role_id: A.roleIds.rep }]);
    await expect(as(o, 'SELECT app.set_member_role($1, $2)', [A.userIds.owner, A.roleIds.office])).rejects.toThrow('last_owner');
  });
});

describe('0039 delegated admin: privilege-escalation attempts are refused by the database', () => {
  const admin = () => ctx(A, 'admin');
  let ownerDevice = '';
  let ownerSecret = '';

  beforeAll(async () => {
    ownerSecret = await phoneFor(ctx(A, 'owner'), A.userIds.owner);
    const d = await as<{ id: string }>(ctx(A, 'owner'), 'SELECT id::text FROM app.list_devices() WHERE user_id = $1', [A.userIds.owner]);
    ownerDevice = d[0]!.id;
  });

  it('cannot touch the owner: role, active, PIN reset, unlock, new phone code, revoke his phone', async () => {
    const o = A.userIds.owner;
    const attempts: [string, unknown[]][] = [
      ['SELECT app.set_member_role($1, $2)', [o, A.roleIds.worker]],
      ['SELECT app.set_member_active($1, false)', [o]],
      ['SELECT app.reset_pin($1, $2)', [o, ownerDevice]],
      ['SELECT app.unlock_member($1, $2)', [o, ownerDevice]],
      [`SELECT app.create_enrolment($1, false, 'x', $2)`, [o, sha(rnd())]],
      ['SELECT app.revoke_device($1)', [ownerDevice]],
    ];
    for (const [sql, params] of attempts) {
      await expect(as(admin(), sql, params), sql).rejects.toThrow('forbidden_role');
    }
    // Nothing changed: the owner still logs in.
    await loginSession(ownerSecret);
  });

  it('cannot give the owner role (to anyone, himself included), not even when creating a person', async () => {
    await expect(as(admin(), 'SELECT app.set_member_role($1, $2)', [A.userIds.worker, A.roleIds.owner])).rejects.toThrow('forbidden_role');
    await expect(as(admin(), 'SELECT app.set_member_role($1, $2)', [A.userIds.admin, A.roleIds.owner])).rejects.toThrow('forbidden_role');
    await expect(createMember(admin(), A.roleIds.owner)).rejects.toThrow('forbidden_role');
  });

  it('cannot give a role holding a code he lacks (finance holds costs.view) — to others, to himself, to a new person', async () => {
    await expect(as(admin(), 'SELECT app.set_member_role($1, $2)', [A.userIds.worker, A.roleIds.finance])).rejects.toThrow('forbidden_role');
    await expect(as(admin(), 'SELECT app.set_member_role($1, $2)', [A.userIds.admin, A.roleIds.finance])).rejects.toThrow('forbidden_role');
    await expect(createMember(admin(), A.roleIds.finance)).rejects.toThrow('forbidden_role');
  });

  it('cannot take over a stronger account (finance): no phone code, no PIN reset, no unlock, no role change', async () => {
    const f = A.userIds.finance;
    for (const [sql, params] of [
      [`SELECT app.create_enrolment($1, false, 'x', $2)`, [f, sha(rnd())]],
      ['SELECT app.reset_pin($1, $2)', [f, A.deviceId]],
      ['SELECT app.unlock_member($1, $2)', [f, A.deviceId]],
      ['SELECT app.set_member_role($1, $2)', [f, A.roleIds.worker]],
      ['SELECT app.set_member_active($1, false)', [f]],
    ] as [string, unknown[]][]) {
      await expect(as(admin(), sql, params), sql).rejects.toThrow('forbidden_role');
    }
  });

  it('cannot edit roles: create, rename, tick permissions (his own role included), activate, list_roles', async () => {
    for (const [sql, params] of [
      [`SELECT app.create_role('Hack')`, []],
      [`SELECT app.rename_role($1, 'Hack')`, [A.roleIds.worker]],
      [`SELECT app.set_role_permissions($1, '{costs.view}'::text[])`, [A.roleIds.admin]],
      [`SELECT app.set_role_permissions($1, '{costs.view}'::text[])`, [A.roleIds.worker]],
      [`SELECT app.set_role_active($1, false)`, [A.roleIds.driver]],
      [`SELECT * FROM app.list_roles()`, []],
    ] as [string, unknown[]][]) {
      await expect(as(admin(), sql, params), sql).rejects.toThrow('forbidden_role');
    }
  });

  it('a role with users.manage alone may give only roles inside it (an empty role), nothing else', async () => {
    const o = ctx(A, 'owner');
    const um = await one(o, `SELECT app.create_role('Comptes')::text AS id`);
    await as(o, `SELECT app.set_role_permissions($1, '{users.manage}'::text[])`, [um]);
    const empty = await one(o, `SELECT app.create_role('Vide')::text AS id`);
    const holder = await createMember(o, um, 'Holder');
    const h: UserCtx = { userId: holder, companyId: A.companyId };
    const target = await createMember(o, empty, 'Target');
    await expect(as(h, 'SELECT app.set_member_role($1, $2)', [target, A.roleIds.worker])).rejects.toThrow('forbidden_role');
    await expect(as(h, 'SELECT app.reset_pin($1, $2)', [A.userIds.worker, A.deviceId])).rejects.toThrow('forbidden_role');
    await as(h, 'SELECT app.set_member_role($1, $2)', [target, um]);
    const ids = (await as<{ id: string }>(h, 'SELECT id::text FROM app.list_assignable_roles()')).map((r) => r.id).sort();
    expect(ids).toEqual([um, empty].sort());
  });

  it('direct table writes are refused (1296): admin UPDATE memberships -> permission denied', async () => {
    await expect(as(admin(), 'UPDATE memberships SET role_id = $1 WHERE user_id = $2 RETURNING user_id', [A.roleIds.owner, A.userIds.admin]))
      .rejects.toThrow(/permission denied/);
  });

  it("another company's people -> not_found", async () => {
    await expect(as(admin(), 'SELECT app.reset_pin($1, $2)', [B.userIds.worker, B.deviceId])).rejects.toThrow('not_found');
    await expect(as(admin(), 'SELECT app.set_member_active($1, false)', [B.userIds.worker])).rejects.toThrow('not_found');
    await expect(as(admin(), 'SELECT app.set_member_role($1, $2)', [B.userIds.worker, A.roleIds.rep])).rejects.toThrow('not_found');
  });

  it('the owner keeps all of it: last_owner still holds', async () => {
    await expect(as(ctx(A, 'owner'), 'SELECT app.set_member_active($1, false)', [A.userIds.owner])).rejects.toThrow('last_owner');
    // Finance has no phone: a PIN reset needs one of his phones (0041) -> not_found.
    await expect(as(ctx(A, 'owner'), 'SELECT app.reset_pin($1, $2)', [A.userIds.finance, A.deviceId])).rejects.toThrow('not_found');
  });

  it('a person who is also a member of another company: PIN reset, unlock and phone code refused -> other_company (0041)', async () => {
    const id = await createMember(ctx(A, 'owner'), A.roleIds.worker, 'Double');
    const secret = await phoneFor(admin(), id);
    const dev = await deviceOf(secret);
    await t.asAdmin((q) => q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [B.companyId, id, B.roleIds.worker]));
    await t.asAdmin((q) => q('UPDATE auth.credentials SET locked_at = now() WHERE user_id = $1', [id]));
    for (const c of [admin(), ctx(A, 'owner'), ctx(B, 'owner')]) {
      await expect(as(c, 'SELECT app.reset_pin($1, $2)', [id, dev])).rejects.toThrow('other_company');
      await expect(as(c, 'SELECT app.unlock_member($1, $2)', [id, dev])).rejects.toThrow('other_company');
      await expect(as(c, `SELECT app.create_enrolment($1, false, 'x', $2)`, [id, sha(rnd())])).rejects.toThrow('other_company');
    }
    // Nothing changed: still locked, the PIN is still there.
    const c = await t.asAdmin((q) => q<{ l: boolean; pin: boolean }>('SELECT locked_at IS NOT NULL AS l, pin_hash IS NOT NULL AS pin FROM auth.credentials WHERE user_id = $1', [id]));
    expect(c).toEqual([{ l: true, pin: true }]);
  });
});

describe('0039 setup functions', () => {
  const office = () => ctx(A, 'office');

  // 0061: a create WITHOUT the photo key stores placeholder:web (test/item-sale-price.test.ts); a sent
  // photo that is empty or a placeholder text is still refused.
  it('save_item: empty / placeholder photo -> invalid_event; with photo -> row (code IT-0001, name = code); unknown key -> invalid_event', async () => {
    for (const photo_path of ['', null, 'placeholder:web', 'placeholder:odoo-import']) {
      await expect(one(office(), 'SELECT app.save_item($1::jsonb)::text AS id', [JSON.stringify({ base_unit_id: cat.piece, photo_path })])).rejects.toThrow(
        'invalid_event',
      );
    }
    await expect(
      one(office(), 'SELECT app.save_item($1::jsonb)::text AS id', [JSON.stringify({ base_unit_id: cat.piece, photo_path: fileRef(), price: 1 })]),
    ).rejects.toThrow('invalid_event');
    const id = await one(office(), 'SELECT app.save_item($1::jsonb)::text AS id', [JSON.stringify({ base_unit_id: cat.piece, photo_path: fileRef() })]);
    const id2 = await one(office(), 'SELECT app.save_item($1::jsonb)::text AS id', [JSON.stringify({ base_unit_id: cat.piece, photo_path: fileRef() })]);
    const rows = await t.asAdmin((q) =>
      q<{ id: string; code: string; name: string }>('SELECT id::text, code, name FROM items WHERE id = ANY($1::uuid[]) ORDER BY code', [[id, id2]]),
    );
    expect(rows).toEqual([
      { id, code: 'IT-0001', name: 'IT-0001' },
      { id: id2, code: 'IT-0002', name: 'IT-0002' },
    ]);
    // Edit: rename, threshold; the photo cannot be removed.
    await one(office(), 'SELECT app.save_item($1::jsonb)::text AS id', [JSON.stringify({ id, name: 'Vis 4x40', min_qty_base: 50 })]);
    const r = await t.asAdmin((q) => q<{ name: string; m: string }>('SELECT name, min_qty_base::text AS m FROM items WHERE id = $1', [id]));
    expect(r).toEqual([{ name: 'Vis 4x40', m: '50.000' }]);
    await expect(one(office(), 'SELECT app.save_item($1::jsonb)::text AS id', [JSON.stringify({ id, photo_path: null })])).rejects.toThrow(
      'invalid_event',
    );
    await expect(
      one(office(), 'SELECT app.save_item($1::jsonb)::text AS id', [JSON.stringify({ base_unit_id: cat.piece, photo_path: fileRef(), code: 'IT-0001' })]),
    ).rejects.toThrow('code_taken');
  });

  it('save_item: worker -> forbidden_role; B office on A item -> not_found; base unit change after stock moved -> invalid_event', async () => {
    await expect(one(ctx(A, 'worker'), 'SELECT app.save_item($1::jsonb)::text AS id', [JSON.stringify({ id: cat.wood, name: 'x' })])).rejects.toThrow(
      'forbidden_role',
    );
    await expect(one(ctx(B, 'office'), 'SELECT app.save_item($1::jsonb)::text AS id', [JSON.stringify({ id: cat.wood, name: 'x' })])).rejects.toThrow(
      'not_found',
    );
    await as(ctx(A, 'owner'), `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 5, 5000, 'test', NULL)`, [cat.wood, cat.warehouse]);
    await expect(one(office(), 'SELECT app.save_item($1::jsonb)::text AS id', [JSON.stringify({ id: cat.wood, base_unit_id: cat.box })])).rejects.toThrow(
      'invalid_event',
    );
  });

  it('save_unit / save_location / save_product: create and edit; photo required for products', async () => {
    const u = await one(office(), 'SELECT app.save_unit($1::jsonb)::text AS id', [JSON.stringify({ code: 'metre', icon: 'icons/m.svg' })]);
    await one(office(), 'SELECT app.save_unit($1::jsonb)::text AS id', [JSON.stringify({ id: u, code: 'mm' })]);
    expect(await t.asAdmin((q) => q('SELECT code FROM units WHERE id = $1', [u]))).toEqual([{ code: 'mm' }]);
    await expect(one(office(), 'SELECT app.save_unit($1::jsonb)::text AS id', [JSON.stringify({ code: 'piece' })])).rejects.toThrow('duplicate_unit');

    const l = await one(office(), 'SELECT app.save_location($1::jsonb)::text AS id', [JSON.stringify({ kind: 'vehicle', name: 'Camion 2' })]);
    expect(await t.asAdmin((q) => q('SELECT kind::text, name FROM locations WHERE id = $1', [l]))).toEqual([{ kind: 'vehicle', name: 'Camion 2' }]);
    await expect(one(office(), 'SELECT app.save_location($1::jsonb)::text AS id', [JSON.stringify({ kind: 'castle', name: 'x' })])).rejects.toThrow(
      'invalid_event',
    );

    await expect(one(office(), 'SELECT app.save_product($1::jsonb)::text AS id', [JSON.stringify({ name: 'Table' })])).rejects.toThrow('invalid_event');
    const p = await one(office(), 'SELECT app.save_product($1::jsonb)::text AS id', [JSON.stringify({ name: 'Table', photo_path: fileRef() })]);
    await one(office(), 'SELECT app.save_product($1::jsonb)::text AS id', [JSON.stringify({ id: p, active: false })]);
    expect(await t.asAdmin((q) => q('SELECT active FROM products WHERE id = $1', [p]))).toEqual([{ active: false }]);
    await expect(one(ctx(A, 'ventes'), 'SELECT app.save_product($1::jsonb)::text AS id', [JSON.stringify({ id: p, name: 'x' })])).rejects.toThrow(
      'forbidden_role',
    );
  });

  it('save_product_steps: reorders 3 steps and deactivates a removed one (never deleted, events kept)', async () => {
    const p = await one(office(), 'SELECT app.save_product($1::jsonb)::text AS id', [JSON.stringify({ name: 'Chaise', photo_path: fileRef() })]);
    const ids = (
      await as<{ ids: string[] }>(office(), 'SELECT app.save_product_steps($1, $2::jsonb)::text[] AS ids', [
        p,
        JSON.stringify([
          { name: 'Couper', photo_path: fileRef() },
          { name: 'Poncer', photo_path: fileRef() },
          { name: 'Peindre', photo_path: fileRef() },
          { name: 'Emballer', photo_path: fileRef() },
        ]),
      ])
    )[0]!.ids;
    expect(ids).toHaveLength(4);
    const [s1, s2, s3, s4] = ids as [string, string, string, string];
    // A run with an event on the step that will be removed.
    const run = await one(ctx(A, 'owner'), 'SELECT app.create_production_run($1, 1)::text AS id', [p]);
    await as(ctx(A, 'worker'), `SELECT app.record_step_event($1, $2, $3, $4, 'start', now())`, [crypto.randomUUID(), run, s4, prod.e1]);

    const again = (
      await as<{ ids: string[] }>(office(), 'SELECT app.save_product_steps($1, $2::jsonb)::text[] AS ids', [
        p,
        JSON.stringify([{ id: s3 }, { id: s1, name: 'Découper' }, { id: s2 }]),
      ])
    )[0]!.ids;
    expect(again).toEqual([s3, s1, s2]);
    const rows = await t.asAdmin((q) =>
      q<{ id: string; position: number; name: string; active: boolean }>(
        'SELECT id::text, position, name, active FROM product_steps WHERE product_id = $1 ORDER BY position',
        [p],
      ),
    );
    expect(rows).toEqual([
      { id: s3, position: 1, name: 'Peindre', active: true },
      { id: s1, position: 2, name: 'Découper', active: true },
      { id: s2, position: 3, name: 'Poncer', active: true },
      { id: s4, position: 4, name: 'Emballer', active: false },
    ]);
    expect(await t.asAdmin((q) => q('SELECT 1 FROM step_events WHERE step_id = $1', [s4]))).toHaveLength(1);
    // Another product's step id, or a duplicate -> refused.
    await expect(
      as(office(), 'SELECT app.save_product_steps($1, $2::jsonb)', [p, JSON.stringify([{ id: prod.s1 }])]),
    ).rejects.toThrow('not_found');
    await expect(
      as(office(), 'SELECT app.save_product_steps($1, $2::jsonb)', [p, JSON.stringify([{ id: s1 }, { id: s1 }])]),
    ).rejects.toThrow('invalid_event');
    // The open-runs read shows the active steps in order, and who is on a step now.
    const open = await as<{ run_id: string; steps: { step_id: string; running: string[] }[] }>(
      ctx(A, 'worker'),
      'SELECT run_id::text, steps FROM app.open_runs() WHERE run_id = $1',
      [run],
    );
    expect(open[0]!.steps.map((s) => s.step_id)).toEqual([s3, s1, s2]);
  });

  it('save_employee: no wage key; employees.edit only; list_employees needs employees.view', async () => {
    await expect(
      one(ctx(A, 'rh'), 'SELECT app.save_employee($1::jsonb)::text AS id', [JSON.stringify({ display_name: 'E9', face_photo_path: fileRef(), hourly_cost_centimes: 1 })]),
    ).rejects.toThrow('invalid_event');
    const e = await one(ctx(A, 'rh'), 'SELECT app.save_employee($1::jsonb)::text AS id', [JSON.stringify({ display_name: 'E9', face_photo_path: fileRef() })]);
    expect(await t.asAdmin((q) => q('SELECT hourly_cost_centimes::text AS c FROM employees WHERE id = $1', [e]))).toEqual([{ c: '0' }]);
    await expect(one(ctx(A, 'worker'), 'SELECT app.save_employee($1::jsonb)::text AS id', [JSON.stringify({ id: e, display_name: 'x' })])).rejects.toThrow(
      'forbidden_role',
    );
    const list = await as<{ id: string }>(ctx(A, 'rh'), 'SELECT id::text FROM app.list_employees()');
    expect(list.map((r) => r.id)).toContain(e);
    await expect(as(ctx(A, 'worker'), 'SELECT * FROM app.list_employees()')).rejects.toThrow('forbidden_role');
  });

  it('usages_to_confirm: production.confirm only; shows proposed lines', async () => {
    const run = await one(ctx(A, 'owner'), 'SELECT app.create_production_run($1, 1)::text AS id', [prod.product]);
    const u = await one(ctx(A, 'worker'), `SELECT app.propose_material_usage($1, $2, $3, $4, 2, 'used', 'tap_count', $5)::text AS id`, [
      crypto.randomUUID(),
      run,
      cat.screw,
      cat.piece,
      prod.e1,
    ]);
    const rows = await as<{ id: string; status: string }>(ctx(A, 'production'), 'SELECT id::text, status::text FROM app.usages_to_confirm()');
    expect(rows).toContainEqual({ id: u, status: 'proposed' });
    await expect(as(ctx(A, 'worker'), 'SELECT * FROM app.usages_to_confirm()')).rejects.toThrow('forbidden_role');
  });
});
