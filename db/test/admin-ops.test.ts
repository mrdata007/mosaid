// 0106: server ops of the admin screens.
//   company legal details (company.edit): get / set with the Moroccan shapes, revision + Checker check,
//     audit, company wall;
//   people: rename_member, set_member_face (owner / users.manage within the 0039 limits, other_company);
//   files kind 'face': readable only by the person and employees.view / users.manage (never a catalogue
//     viewer, never another company);
//   workers_list: the worker's current chantier (only a site the caller may see);
//   phone codes: list_enrolments (never the code hash), cancel_enrolment (redeem refused afterwards).
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let A: InvoicingCo;
let B: InvoicingCo;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const rnd = () => randomBytes(32).toString('hex');
let phoneSeq = 30_000_000;
const newPhone = () => `+2126${String(phoneSeq++).padStart(8, '0')}`;
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const rows = <R = Record<string, unknown>>(who: UserCtx, sql: string, params: unknown[] = []) => t.asUser(who, (q) => q<R & Record<string, unknown>>(sql, params));
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const fails = (p: Promise<unknown>, code: string) => expect(p).rejects.toThrow(new RegExp(`^${code}$`));
const asAuth = <T>(fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return fn(q);
  });

const legalGet = (who: UserCtx) => val<Record<string, unknown>>(who, 'SELECT app.company_legal_get() AS v');
const legalSet = (who: UserCtx, p: object) => val<number>(who, 'SELECT app.company_set_legal_details($1::jsonb) AS v', [JSON.stringify(p)]);
const member = (who: UserCtx, roleId: string, name = 'Fatima') =>
  val<string>(who, 'SELECT app.create_member($1, $2, $3, $4)::text AS v', [name, newPhone(), roleId, `file:${randomUUID()}`]);
const rename = (who: UserCtx, user: string, name: string) => t.asUser(who, (q) => q('SELECT app.rename_member($1, $2)', [user, name]));
const setFace = (who: UserCtx, user: string, path: string) => t.asUser(who, (q) => q('SELECT app.set_member_face($1, $2)', [user, path]));
/** A photo registered by `who` (POST /v1/files does the same call). */
const photo = async (who: UserCtx, kind = 'face', mime = 'image/jpeg') => {
  const id = randomUUID();
  await val(who, 'SELECT app.register_file($1, $2, $3, 1234, $4)::text AS v', [id, kind, mime, sha(id)]);
  return id;
};
const sees = async (who: UserCtx, file: string) => (await rows(who, 'SELECT 1 FROM files WHERE id = $1', [file])).length === 1;
const events = async (user: string) =>
  (await admin<{ kind: string }>('SELECT kind FROM auth.events WHERE user_id = $1 ORDER BY id', [user])).map((r) => r.kind);
const display = async (user: string) => (await admin<{ n: string; f: string | null }>('SELECT display_name AS n, face_photo_path AS f FROM users WHERE id = $1', [user]))[0]!;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'Atelier Admin A');
  B = await seedInvoicing(t, 'Atelier Admin B');
});
afterAll(async () => {
  await t.db.close();
});

describe('company legal details (company.edit)', () => {
  it('owner sets the Moroccan fields: spaces removed, capital printed as text and read back as centimes, revision + Checker check, audit', async () => {
    const before = await legalGet(A.as('owner'));
    const rev = await legalSet(A.as('owner'), {
      legal_name: 'Atelier Admin A SARL',
      legal_form: 'SARL AU',
      capital_centimes: 10_000_050,
      ice: '001 234 567 000 089',
      tax_id: '12345678',
      trade_register: '45678',
      trade_register_city: 'Casablanca',
      professional_tax: '34567890',
      cnss_number: '1234567',
      address: '12 rue des Artisans',
      city: 'Casablanca',
      phone: '+212 522-00-00-00',
      email: 'contact@atelier.ma',
      bank_name: 'Banque Populaire',
      bank_account: '181 780 21211 12345678901 23',
    });
    expect(rev).toBe(Number(before.legalRev) + 1);
    const got = await legalGet(A.as('owner'));
    expect(got).toMatchObject({
      legalName: 'Atelier Admin A SARL',
      legalForm: 'SARL AU',
      capitalText: '100 000,50 DH',
      capitalCentimes: 10_000_050,
      ice: '001234567000089',
      taxId: '12345678',
      tradeRegister: '45678',
      tradeRegisterCity: 'Casablanca',
      professionalTax: '34567890',
      cnssNumber: '1234567',
      phone: '+212522000000',
      bankAccount: '181780212111234567890123',
      legalRev: rev,
      checkStatus: 'waiting',
    });
    // The admin template holds company.edit too; the same values again change nothing (replay-safe).
    expect(await legalSet(A.as('admin'), { capital_centimes: 10_000_050, city: 'Casablanca' })).toBe(rev);
    expect(await legalSet(A.as('admin'), { capital_centimes: 20_000_000 })).toBe(rev + 1);
    expect(await legalGet(A.as('admin'))).toMatchObject({ capitalText: '200 000 DH', capitalCentimes: 20_000_000 });
    const audit = await admin<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'company_legal_details' AND company_id = $1`, [A.co.companyId]);
    expect(audit[0]!.n).toBeGreaterThanOrEqual(2);
    // The Checker sees the snapshot with the RC city.
    const snap = await admin<{ s: Record<string, unknown> }>(
      `SELECT snapshot AS s FROM text_checks WHERE company_id = $1 AND subject_type = 'company_legal' AND status = 'waiting'`,
      [A.co.companyId],
    );
    expect(snap[0]!.s).toMatchObject({ trade_register: '45678', trade_register_city: 'Casablanca', capital_text: '200 000 DH' });
  });

  it('null clears a field; a capital typed before 0106 reads back as text only', async () => {
    await admin(`UPDATE company_legal_details SET capital_text = 'Cent mille dirhams' WHERE company_id = $1`, [B.co.companyId]);
    expect(await legalGet(B.as('owner'))).toMatchObject({ capitalText: 'Cent mille dirhams', capitalCentimes: null });
    await legalSet(B.as('owner'), { email: 'x@y.ma' });
    await legalSet(B.as('owner'), { email: null });
    expect((await legalGet(B.as('owner'))).email).toBeNull();
  });

  it('without company.edit: get and set refused (ventes, rh, checker, worker)', async () => {
    for (const role of ['ventes', 'rh', 'checker', 'worker'] as const) {
      await fails(legalGet(A.as(role)), 'forbidden_role');
      await fails(legalSet(A.as(role), { city: 'Rabat' }), 'forbidden_role');
    }
  });

  it("company wall: B's owner reads and writes B's row only", async () => {
    await legalSet(B.as('owner'), { legal_name: 'Atelier B SA' });
    expect((await legalGet(A.as('owner'))).legalName).toBe('Atelier Admin A SARL');
    expect((await legalGet(B.as('owner'))).legalName).toBe('Atelier B SA');
  });

  it('validation: each wrong shape refused, nothing written', async () => {
    const o = A.as('owner');
    const rev = Number((await legalGet(o)).legalRev);
    await fails(legalSet(o, { ice: '12345678901234' }), 'invalid_ice');
    await fails(legalSet(o, { ice: '12345678901234A' }), 'invalid_ice');
    await fails(legalSet(o, { tax_id: 'IF-1234' }), 'invalid_event');
    await fails(legalSet(o, { tax_id: '12345' }), 'invalid_event');
    await fails(legalSet(o, { cnss_number: '123456' }), 'invalid_event');
    await fails(legalSet(o, { professional_tax: '1234' }), 'invalid_event');
    await fails(legalSet(o, { bank_account: '1'.repeat(23) }), 'invalid_event');
    await fails(legalSet(o, { legal_form: 'LLC' }), 'invalid_event');
    await fails(legalSet(o, { capital_centimes: -1 }), 'invalid_amount');
    await fails(legalSet(o, { capital_centimes: '100' }), 'invalid_event');
    await fails(legalSet(o, { email: 'pas un email' }), 'invalid_event');
    await fails(legalSet(o, { phone: '12' }), 'invalid_event');
    await fails(legalSet(o, { address: 'x'.repeat(301) }), 'invalid_event');
    await fails(legalSet(o, { unknown_key: 'x' }), 'invalid_event');
    // An RC is printed with its city: clearing the city, or a new RC on a row without a city.
    await fails(legalSet(o, { trade_register_city: null }), 'invalid_event');
    await fails(legalSet(B.as('owner'), { trade_register: '777' }), 'invalid_event');
    expect(Number((await legalGet(o)).legalRev)).toBe(rev);
    expect(await legalSet(B.as('owner'), { trade_register: '777', trade_register_city: 'Fès' })).toBeGreaterThan(0);
  });
});

describe('people.rename / people.set_face', () => {
  it('owner renames a person; the same name again writes nothing; event member_renamed', async () => {
    const u = await member(A.as('owner'), A.co.roleIds.ventes, 'Fatma');
    await rename(A.as('owner'), u, '  Fatima Zahra  ');
    await rename(A.as('owner'), u, 'Fatima Zahra');
    expect((await display(u)).n).toBe('Fatima Zahra');
    expect((await events(u)).filter((k) => k === 'member_renamed')).toHaveLength(1);
  });

  it('users.manage (admin) on a covered person: yes; on the owner: forbidden_role; without users.manage: forbidden_role', async () => {
    const u = await member(A.as('owner'), A.co.roleIds.ventes);
    await rename(A.as('admin'), u, 'Nadia');
    expect((await display(u)).n).toBe('Nadia');
    await fails(rename(A.as('admin'), A.co.userIds.owner, 'X'), 'forbidden_role');
    for (const role of ['ventes', 'rh', 'worker'] as const) await fails(rename(A.as(role), u, 'Y'), 'forbidden_role');
    const f = await photo(A.as('owner'));
    await fails(setFace(A.as('rh'), u, `file:${f}`), 'forbidden_role');
  });

  it("company wall: another company's person -> not_found; a person also in another company -> other_company", async () => {
    await fails(rename(A.as('owner'), B.co.userIds.ventes, 'X'), 'not_found');
    const u = await member(A.as('owner'), A.co.roleIds.ventes, 'Double');
    await admin('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [B.co.companyId, u, B.co.roleIds.ventes]);
    await fails(rename(A.as('owner'), u, 'Changé'), 'other_company');
    const f = await photo(A.as('owner'));
    await fails(setFace(A.as('owner'), u, `file:${f}`), 'other_company');
  });

  it('validation: blank or too long name, control characters; shop label limited to 60', async () => {
    const u = await member(A.as('owner'), A.co.roleIds.ventes);
    await fails(rename(A.as('owner'), u, '   '), 'invalid_event');
    await fails(rename(A.as('owner'), u, 'x'.repeat(81)), 'invalid_event');
    await fails(rename(A.as('owner'), u, 'a\u0007b'), 'invalid_event');
    await rename(A.as('owner'), u, 'x'.repeat(80));
    const shop = await val<string>(A.as('owner'), 'SELECT app.create_shop_account($1, $2)::text AS v', ['Atelier', A.co.roleIds.magasin]);
    await fails(rename(A.as('owner'), shop, 'x'.repeat(61)), 'invalid_event');
    await rename(A.as('owner'), shop, 'Téléphone atelier');
    expect((await display(shop)).n).toBe('Téléphone atelier');
  });

  it('set_face: a face file of the company only; catalog file, other company file, unknown file, shop account -> invalid_event', async () => {
    const u = await member(A.as('owner'), A.co.roleIds.ventes);
    const face = await photo(A.as('owner'));
    await setFace(A.as('owner'), u, `file:${face.toUpperCase()}`);
    await setFace(A.as('owner'), u, `file:${face}`);
    expect((await display(u)).f).toBe(`file:${face}`);
    expect((await events(u)).filter((k) => k === 'face_changed')).toHaveLength(1);
    await fails(setFace(A.as('owner'), u, `file:${await photo(A.as('owner'), 'catalog')}`), 'invalid_event');
    await fails(setFace(A.as('owner'), u, `file:${await photo(B.as('owner'))}`), 'invalid_event');
    await fails(setFace(A.as('owner'), u, `file:${randomUUID()}`), 'invalid_event');
    await fails(setFace(A.as('owner'), u, 'photos/x.jpg'), 'invalid_event');
    const shop = await val<string>(A.as('owner'), 'SELECT app.create_shop_account($1, $2)::text AS v', ['Atelier 2', A.co.roleIds.magasin]);
    await fails(setFace(A.as('owner'), shop, `file:${face}`), 'invalid_event');
  });
});

describe("files kind 'face'", () => {
  it('readable by the person, employees.view and users.manage; NOT by catalogue viewers, the uploader without those codes, or another company', async () => {
    const u = await member(A.as('owner'), A.co.roleIds.ventes, 'Visage');
    const face = await photo(A.as('worker'));
    await setFace(A.as('owner'), u, `file:${face}`);
    expect(await sees({ userId: u, companyId: A.co.companyId }, face)).toBe(true);
    for (const role of ['owner', 'admin', 'rh', 'checker', 'finance'] as const) expect([role, await sees(A.as(role), face)]).toEqual([role, true]);
    for (const role of ['worker', 'magasin', 'ventes', 'achats', 'production', 'rep'] as const) {
      expect([role, await sees(A.as(role), face)]).toEqual([role, false]);
    }
    expect(await sees(B.as('owner'), face)).toBe(false);
    // Control: a catalog photo is still every member's.
    const cat = await photo(A.as('owner'), 'catalog');
    expect(await sees(A.as('worker'), cat)).toBe(true);
  });

  it('the shop / site phone of the same company reads it (face picker); another company\'s shop phone does not', async () => {
    const face = await photo(A.as('owner'));
    const shopA = await val<string>(A.as('owner'), 'SELECT app.create_shop_account($1, $2)::text AS v', ['Téléphone chantier', A.co.roleIds.magasin]);
    const shopB = await val<string>(B.as('owner'), 'SELECT app.create_shop_account($1, $2)::text AS v', ['Téléphone B', B.co.roleIds.magasin]);
    expect(await sees({ userId: shopA, companyId: A.co.companyId }, face)).toBe(true);
    expect(await sees({ userId: shopB, companyId: B.co.companyId }, face)).toBe(false);
    // The same draft-only role held by a named member (catalogue rights only): no.
    expect(await sees(A.as('magasin'), face)).toBe(false);
    // A deactivated shop account: no.
    await t.asUser(A.as('owner'), (q) => q('SELECT app.set_member_active($1, false)', [shopA]));
    expect(await sees({ userId: shopA, companyId: A.co.companyId }, face)).toBe(false);
  });

  it("a worker linked to his login sees his own face (employees.face_photo_path)", async () => {
    const u = await member(A.as('owner'), A.co.roleIds.worker, 'Ouvrier');
    const face = await photo(A.as('owner'));
    await val(A.as('owner'), 'SELECT app.save_employee($1::jsonb)::text AS v', [
      JSON.stringify({ display_name: 'Ouvrier', face_photo_path: `file:${face}`, user_id: u }),
    ]);
    expect(await sees({ userId: u, companyId: A.co.companyId }, face)).toBe(true);
    expect(await sees(A.as('worker'), face)).toBe(false);
  });

  it('images only, never encrypted', async () => {
    await fails(photo(A.as('owner'), 'face', 'application/pdf'), 'invalid_event');
    await fails(
      val(A.as('owner'), `SELECT app.register_file($1, 'face', 'image/jpeg', 10, $2, 'aesgcm-v1', gen_random_uuid())::text AS v`, [randomUUID(), sha('x')]),
      'invalid_event',
    );
  });
});

describe('workers_list: current chantier', () => {
  it('the site of the latest roll call (present / half day); null without one; null when the caller may not see the site', async () => {
    const o = A.as('owner');
    const site = await val<string>(o, `SELECT app.create_chantier_once($1, NULL, $2, NULL, '{}'::jsonb, 'suivi', ARRAY['Gros œuvre'])::text AS v`, [
      randomUUID(),
      'Villa Admin',
    ]);
    await t.asUser(o, (q) => q('SELECT app.set_chantier_members($1, $2::jsonb)', [site, JSON.stringify([{ user_id: A.co.userIds.chef_chantier, role: 'chef' }])]));
    const save = (p: object) => val<string>(o, 'SELECT app.save_employee($1::jsonb)::text AS v', [JSON.stringify(p)]);
    const hassan = await save({ display_name: 'Hassan', face_photo_path: `file:${randomUUID()}`, worker_kind: 'journalier', trade: 'Maçon' });
    const omar = await save({ display_name: 'Omar', face_photo_path: `file:${randomUUID()}`, worker_kind: 'journalier', trade: 'Maçon' });
    const today = (await admin<{ d: string }>('SELECT app.today()::text AS d'))[0]!.d;
    await val(A.as('chef_chantier'), `SELECT app.attendance_sheet_save_once($1, $2, $3::date, now(), NULL, $4::jsonb)::text AS v`, [
      randomUUID(),
      site,
      today,
      JSON.stringify([
        { employee_id: hassan, state: 'present' },
        { employee_id: omar, state: 'absent' },
      ]),
    ]);
    type W = { id: string; siteId: string | null; siteName: string | null; siteLastDay: string | null };
    const list = async (who: UserCtx) => val<W[]>(who, 'SELECT app.workers_list() AS v');
    const byId = (l: W[], id: string) => l.find((w) => w.id === id)!;
    const own = await list(o);
    expect(byId(own, hassan)).toMatchObject({ siteId: site, siteName: 'Villa Admin', siteLastDay: today });
    expect(byId(own, omar)).toMatchObject({ siteId: null, siteName: null, siteLastDay: null });
    // rh: employees.view, not a member of the site, no sites.view_all.
    expect(byId(await list(A.as('rh')), hassan)).toMatchObject({ siteId: null, siteName: null, siteLastDay: null });
    // Company wall and permission: B sees none of A's workers; ventes has no employees.view.
    expect((await list(B.as('owner'))).some((w) => w.id === hassan)).toBe(false);
    await fails(list(A.as('ventes')), 'forbidden_role');
  });
});

describe('phone codes: list_enrolments / cancel_enrolment', () => {
  const create = (who: UserCtx, user: string, code: string) =>
    val<string>(who, `SELECT app.create_enrolment($1, false, 'Téléphone', $2)::text AS v`, [user, sha(code)]);
  const list = (who: UserCtx) => rows(who, 'SELECT * FROM app.list_enrolments()');
  const cancel = (who: UserCtx, id: string) => t.asUser(who, (q) => q('SELECT app.cancel_enrolment($1)', [id]));
  const redeem = (code: string) => asAuth((q) => q('SELECT * FROM auth.redeem_enrolment($1, $2)', [sha(code), sha(rnd())]));

  it('lists open codes without the code hash; cancel withdraws one (redeem refused), twice is fine; event enrolment_cancelled', async () => {
    const u = await member(A.as('owner'), A.co.roleIds.ventes, 'Code');
    const code = rnd();
    const id = await create(A.as('owner'), u, code);
    const l = await list(A.as('owner'));
    const row = l.find((r) => r.id === id)!;
    expect(row).toMatchObject({ for_user_id: u, for_name: 'Code', is_shop: false, label: 'Téléphone', manageable: true });
    expect(Object.keys(row).some((k) => /code|hash|secret/i.test(k))).toBe(false);
    expect(JSON.stringify(l)).not.toContain(sha(code));
    await cancel(A.as('admin'), id);
    await cancel(A.as('admin'), id);
    expect((await list(A.as('owner'))).some((r) => r.id === id)).toBe(false);
    expect(await redeem(code)).toEqual([]);
    expect((await events(u)).filter((k) => k === 'enrolment_cancelled')).toHaveLength(1);
  });

  it('a used code -> invalid_transition; another company -> not_found; no users.manage -> forbidden_role; the owner\'s code by admin -> forbidden_role', async () => {
    const u = await member(A.as('owner'), A.co.roleIds.ventes);
    const code = rnd();
    const id = await create(A.as('owner'), u, code);
    expect(await redeem(code)).toHaveLength(1);
    await fails(cancel(A.as('owner'), id), 'invalid_transition');
    const open = await create(A.as('owner'), u, rnd());
    await fails(cancel(B.as('owner'), open), 'not_found');
    for (const role of ['ventes', 'rh', 'worker'] as const) {
      await fails(cancel(A.as(role), open), 'forbidden_role');
      await fails(list(A.as(role)), 'forbidden_role');
    }
    expect((await list(B.as('owner'))).some((r) => r.id === open)).toBe(false);
    const ownerCode = await create(A.as('owner'), A.co.userIds.owner, rnd());
    expect((await list(A.as('admin'))).find((r) => r.id === ownerCode)).toMatchObject({ manageable: false });
    await fails(cancel(A.as('admin'), ownerCode), 'forbidden_role');
    await cancel(A.as('owner'), ownerCode);
  });
});

describe('company onboarding metadata (0532)', () => {
  const get = (who: UserCtx) => val(who, 'SELECT app.company_onboarding_get() AS v');
  const set = (who: UserCtx, input: object) => val(who, 'SELECT app.company_set_onboarding($1::jsonb) AS v', [JSON.stringify(input)]);
  const seller = (who: UserCtx) => t.asAdmin(async (query) => {
    await query("SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)", [who.companyId, who.userId]);
    return query('SELECT app._seller_legal() AS seller');
  });

  it('sets, replaces and clears each optional field without changing legal details or seller snapshots', async () => {
    const owner = A.as('owner');
    const before = await legalGet(owner);
    const sellerBefore = await seller(owner);
    expect(await get(owner)).toEqual({ logoFileId: null, vatLabel: null });
    const logo = await photo(owner, 'catalog');
    const next = await photo(owner, 'catalog', 'image/webp');

    await expect(set(owner, { logoFileId: logo, vatLabel: '  Libellé fictif  ' })).resolves.toBe(true);
    await set(A.as('admin'), { logoFileId: next });
    expect(await get(owner)).toEqual({ logoFileId: next, vatLabel: 'Libellé fictif' });
    await set(owner, { vatLabel: 'نظام الضريبة' });
    expect(await get(owner)).toEqual({ logoFileId: next, vatLabel: 'نظام الضريبة' });
    expect(await legalGet(owner)).toEqual(before);
    expect(await seller(owner)).toEqual(sellerBefore);
    await set(owner, { logoFileId: null });
    expect(await get(owner)).toEqual({ logoFileId: null, vatLabel: 'نظام الضريبة' });
    await set(owner, { vatLabel: null });
    expect(await get(owner)).toEqual({ logoFileId: null, vatLabel: null });
  });

  it('checks company.edit, the file company and kind, and strict partial input', async () => {
    const owner = A.as('owner');
    const other = B.as('owner');
    const foreign = await photo(other, 'catalog');
    const material = await photo(owner, 'material');
    await fails(get(A.as('ventes')), 'forbidden_role');
    await fails(set(A.as('ventes'), { vatLabel: 'Libellé fictif' }), 'forbidden_role');
    for (const logoFileId of [foreign, material, randomUUID()]) {
      await fails(set(owner, { logoFileId, vatLabel: 'Libellé fictif' }), 'not_found');
    }
    for (const input of [
      {}, { companyId: B.co.companyId, vatLabel: null }, { vatLabel: 20 }, { vatLabel: 'x'.repeat(121) },
      { vatLabel: ' \u00a0 ' }, { vatLabel: 'Un\nLibellé' }, { logoFileId: 'bad' },
    ]) {
      await fails(set(owner, input), 'invalid_event');
    }
    expect(await get(owner)).toEqual({ logoFileId: null, vatLabel: null });
    expect(await get(other)).toEqual({ logoFileId: null, vatLabel: null });
  });

  it('forces the tenant and right under app_owner and denies direct app_user access', async () => {
    const owner = A.as('owner');
    const other = B.as('owner');
    await set(owner, { vatLabel: 'Libellé A' });
    await set(other, { vatLabel: 'Libellé B' });
    await expect(rows(owner, 'SELECT * FROM public.company_onboarding_metadata')).rejects.toMatchObject({ code: '42501' });
    await expect(rows(owner, 'UPDATE public.company_onboarding_metadata SET vat_label = NULL')).rejects.toMatchObject({ code: '42501' });

    const asDefiner = <T>(who: UserCtx, fn: (q: Db['query']) => Promise<T>) => t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_owner');
      await q("SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)", [who.companyId, who.userId]);
      return fn(q);
    });
    const readAll = (who: UserCtx) => asDefiner(who, (q) => q('SELECT company_id::text, vat_label FROM public.company_onboarding_metadata'));
    expect(await readAll(owner)).toEqual([{ company_id: owner.companyId, vat_label: 'Libellé A' }]);
    expect(await readAll(A.as('ventes'))).toEqual([]);

    expect(await asDefiner(owner, (q) => q(
      'UPDATE public.company_onboarding_metadata SET vat_label = NULL WHERE company_id = $1 RETURNING company_id',
      [other.companyId],
    ))).toEqual([]);
    await expect(asDefiner(owner, (q) => q(
      'INSERT INTO public.company_onboarding_metadata (company_id) VALUES ($1) ON CONFLICT DO NOTHING',
      [other.companyId],
    ))).rejects.toMatchObject({ code: '42501' });
    expect(await get(other)).toEqual({ logoFileId: null, vatLabel: 'Libellé B' });
  });
});
