// 0198: "photo à prendre" — the company's neutral silhouette for employees made without a face (Excel import).
//   - save_employee on create with face_photo_path 'placeholder:face' -> the company's silhouette file (a real
//     files row of kind 'face', PNG, the size / sha256 of api/src/files/silhouette.ts), made once per company;
//   - never put back on an update; a real face clears "photo à prendre" (workers_list photoMissing,
//     employees_missing_photo);
//   - never a login face: no tile, no face login, set_member_face and site proposals refuse it;
//   - company wall: another company sees none of it and gets its own silhouette.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const rnd = () => randomBytes(32).toString('hex');
const PH = 'placeholder:face';
const as = (co: SeededCompany, role: keyof SeededCompany['userIds']): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
const admin = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(text, params));
const val = async <T>(who: UserCtx, text: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(text, params)))[0]!.v;
const save = (who: UserCtx, p: Record<string, unknown>) => val<string>(who, 'SELECT app.save_employee($1::jsonb)::text AS v', [JSON.stringify(p)]);
const asAuth = <T>(fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return fn(q);
  });

interface Row {
  id: string;
  facePhotoPath: string;
  photoMissing: boolean;
}
const list = (who: UserCtx) => val<Row[]>(who, 'SELECT app.workers_list() AS v');
const missing = (who: UserCtx) => val<{ count: number; rows: { id: string; displayName: string }[] }>(who, 'SELECT app.employees_missing_photo() AS v');
const faceOf = async (id: string) => (await admin<{ p: string }>('SELECT face_photo_path AS p FROM employees WHERE id = $1', [id]))[0]!.p;

async function realFace(co: SeededCompany, by: string): Promise<string> {
  const f = randomUUID();
  await admin(`INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by) VALUES ($1, $2, 'face', 'image/jpeg', 10, $3, $4)`, [
    f,
    co.companyId,
    'b'.repeat(64),
    by,
  ]);
  return `file:${f}`;
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
});
afterAll(async () => {
  await t.db.close();
});

describe('0198 the silhouette', () => {
  let first: string;
  let placeholder: string;

  it('create with placeholder:face -> a real face file (PNG, kind face), one per company, "photo à prendre"', async () => {
    first = await save(as(A, 'rh'), { display_name: 'Importé Un', face_photo_path: PH, worker_kind: 'journalier' });
    placeholder = await faceOf(first);
    expect(placeholder).toMatch(/^file:[0-9a-f-]{36}$/);
    const f = await admin<{ kind: string; mime: string; bytes: number; sha256: string; enc: string; created_by: string }>(
      'SELECT kind, mime, bytes, sha256, enc, created_by::text FROM files WHERE id = $1',
      [placeholder.slice(5)],
    );
    expect(f[0]).toEqual({
      kind: 'face',
      mime: 'image/png',
      bytes: 253,
      sha256: '73e8e245bf1279d8b6a3e42e7289a1ef8265876df568a53d5942180d2abaf003',
      enc: 'none',
      created_by: A.userIds.rh,
    });
    // the second one shares the same file
    const second = await save(as(A, 'owner'), { display_name: 'Importé Deux', face_photo_path: PH });
    expect(await faceOf(second)).toBe(placeholder);
    expect((await admin<{ n: number }>('SELECT count(*)::int AS n FROM face_placeholders WHERE company_id = $1', [A.companyId]))[0]!.n).toBe(1);
    const rows = await list(as(A, 'rh'));
    expect(rows.find((r) => r.id === first)!.photoMissing).toBe(true);
    const m = await missing(as(A, 'rh'));
    expect(m.count).toBe(2);
    expect(m.rows.map((r) => r.id).sort()).toEqual([first, second].sort());
  });

  it('an employee with a real face is not "photo à prendre"', async () => {
    const real = await save(as(A, 'rh'), { display_name: 'Avec Visage', face_photo_path: await realFace(A, A.userIds.rh) });
    expect((await list(as(A, 'rh'))).find((r) => r.id === real)!.photoMissing).toBe(false);
    expect((await missing(as(A, 'rh'))).rows.map((r) => r.id)).not.toContain(real);
  });

  it('never put back on an update (the text or the file itself) -> invalid_event, nothing changed', async () => {
    const real = await save(as(A, 'rh'), { display_name: 'Garde Visage', face_photo_path: await realFace(A, A.userIds.rh) });
    const before = await faceOf(real);
    await expect(save(as(A, 'rh'), { id: real, face_photo_path: PH })).rejects.toThrow(/invalid_event/);
    await expect(save(as(A, 'rh'), { id: real, face_photo_path: placeholder })).rejects.toThrow(/invalid_event/);
    expect(await faceOf(real)).toBe(before);
    // any other text keeps the old rule
    await expect(save(as(A, 'rh'), { display_name: 'X', face_photo_path: 'placeholder:web' })).rejects.toThrow(/invalid_event/);
  });

  it('a real photo through the form clears "photo à prendre"', async () => {
    const id = await save(as(A, 'rh'), { display_name: 'Photo Plus Tard', face_photo_path: PH });
    const before = (await missing(as(A, 'rh'))).count;
    const face = await realFace(A, A.userIds.rh);
    await save(as(A, 'rh'), { id, face_photo_path: face });
    expect(await faceOf(id)).toBe(face);
    expect((await list(as(A, 'rh'))).find((r) => r.id === id)!.photoMissing).toBe(false);
    expect((await missing(as(A, 'rh'))).count).toBe(before - 1);
  });

  it('rights: without employees.edit the list and the silhouette are refused', async () => {
    await expect(missing(as(A, 'worker'))).rejects.toThrow(/forbidden_role/);
    await expect(missing(as(A, 'checker'))).rejects.toThrow(/forbidden_role/); // employees.view only
    await expect(save(as(A, 'worker'), { display_name: 'Non', face_photo_path: PH })).rejects.toThrow(/forbidden_role/);
    // an internal helper is not callable by app_user
    await expect(val(as(A, 'owner'), 'SELECT app._face_placeholder_file()::text AS v')).rejects.toThrow(/permission denied/);
  });

  it('company wall: B sees none of A, gets its own silhouette', async () => {
    expect(await missing(as(B, 'rh'))).toEqual({ count: 0, rows: [] });
    expect(await t.asUser(as(B, 'owner'), (q) => q('SELECT * FROM face_placeholders'))).toEqual([]);
    const own = await t.asUser(as(A, 'owner'), (q) => q<{ company_id: string }>('SELECT company_id::text FROM face_placeholders'));
    expect(own).toEqual([{ company_id: A.companyId }]);
    const b = await save(as(B, 'rh'), { display_name: 'Importé B', face_photo_path: PH });
    const bFace = await faceOf(b);
    expect(bFace).not.toBe(placeholder);
    expect((await missing(as(B, 'rh'))).rows.map((r) => r.id)).toEqual([b]);
    expect((await missing(as(A, 'rh'))).rows.map((r) => r.id)).not.toContain(b);
    // A's list never shows B's employee
    expect((await list(as(A, 'rh'))).map((r) => r.id)).not.toContain(b);
  });
});

describe('0198 the silhouette is never a login face', () => {
  /** A shop account with a shared device (secret returned), as db/test/face-login.test.ts. */
  async function sharedDevice(co: SeededCompany): Promise<string> {
    const u = await admin<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Tablette', true) RETURNING id::text AS id`);
    await admin('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [co.companyId, u[0]!.id, co.roleIds.worker]);
    const code = rnd();
    await admin(
      `INSERT INTO auth.enrolments (company_id, code_hash, for_user_id, is_shop, device_label, created_by, expires_at)
       VALUES ($1, $2, $3, true, 'tablette', $4, now() + interval '10 minutes')`,
      [co.companyId, sha(code), u[0]!.id, co.userIds.owner],
    );
    const secret = rnd();
    await asAuth((q) => q('SELECT device_id FROM auth.redeem_web_enrolment($1, $2)', [sha(code), sha(secret)]));
    return secret;
  }
  async function personWithPin(co: SeededCompany): Promise<string> {
    const u = await admin<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Ouvrier') RETURNING id::text AS id`);
    await admin('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [co.companyId, u[0]!.id, co.roleIds.worker]);
    await admin(`INSERT INTO auth.credentials (user_id, pin_hash, pin_salt, pin_set_at) VALUES ($1, 'scrypt$h', 's', now())`, [u[0]!.id]);
    return u[0]!.id;
  }
  const tiles = async (secret: string) =>
    (await asAuth((q) => q<{ user_id: string }>('SELECT user_id::text FROM auth.face_tiles($1)', [sha(secret)]))).map((r) => r.user_id);

  it('an employee on the silhouette linked to a login: no tile, no face login, face_on_device false', async () => {
    const secret = await sharedDevice(A);
    const p = await personWithPin(A);
    await save(as(A, 'rh'), { display_name: 'Lié Silhouette', face_photo_path: PH, user_id: p });
    const ph = (await admin<{ f: string }>('SELECT file_id::text AS f FROM face_placeholders WHERE company_id = $1', [A.companyId]))[0]!.f;
    // even the person's own face set to the silhouette behind the API's back
    await admin('UPDATE users SET face_photo_path = $2 WHERE id = $1', [p, `file:${ph}`]);
    expect(await tiles(secret)).not.toContain(p);
    expect(await asAuth((q) => q('SELECT * FROM auth.begin_face_login($1, $2)', [sha(secret), p]))).toEqual([]);
    expect((await asAuth((q) => q<{ id: string | null }>('SELECT auth.finish_face_login($1, $2, true, $3)::text AS id', [sha(secret), p, sha(rnd())])))[0]!.id).toBeNull();
    expect((await asAuth((q) => q<{ ok: boolean }>('SELECT auth.face_on_device($1, $2::uuid) AS ok', [sha(secret), ph])))[0]!.ok).toBe(false);
    expect((await admin<{ n: number }>('SELECT failed_count AS n FROM auth.credentials WHERE user_id = $1', [p]))[0]!.n).toBe(0);
    // a real face on the person's employee record puts him back on the tiles (the rule is only the silhouette)
    await admin('UPDATE users SET face_photo_path = NULL WHERE id = $1', [p]);
    const face = await realFace(A, A.userIds.rh);
    const emp = (await admin<{ id: string }>('SELECT id::text FROM employees WHERE user_id = $1', [p]))[0]!.id;
    await save(as(A, 'rh'), { id: emp, face_photo_path: face });
    expect(await tiles(secret)).toContain(p);
  });

  it('set_member_face refuses the silhouette; a site proposal refuses it', async () => {
    const p = await personWithPin(A);
    const ph = (await admin<{ f: string }>('SELECT file_id::text AS f FROM face_placeholders WHERE company_id = $1', [A.companyId]))[0]!.f;
    await expect(t.asUser(as(A, 'owner'), (q) => q('SELECT app.set_member_face($1, $2)', [p, `file:${ph}`]))).rejects.toThrow(/invalid_event/);
    // the face check of workers.propose (app._worker_face_ref), as the silhouette's own creator (rh)
    const ref = (path: string) =>
      t.asAdmin(async (q) => {
        await q(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [A.userIds.rh, A.companyId]);
        return q<{ v: string }>('SELECT app._worker_face_ref($1) AS v', [path]);
      });
    await expect(ref(`file:${ph}`)).rejects.toThrow(/invalid_event/);
    const own = await realFace(A, A.userIds.rh);
    expect((await ref(own))[0]!.v).toBe(own);
  });
});
