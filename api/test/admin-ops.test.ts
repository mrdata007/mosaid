// 0106 through the API: company.legal_get / company.set_legal_details, people.rename / people.set_face,
// enrolments.list / enrolments.cancel, workers.list site fields, and face files on the file route
// (upload kind face, readable by staff-record roles only, no-store). Each op: happy, no permission,
// wrong company, plan gate (read-only / blocked), validation.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { parseMasterKey } from '../src/files/crypto.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let A: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let dir: string;

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('face bytes')]);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) } : null;
};
const tokFor = (c: InvoicingCo, userId: string, fresh = true) => {
  const k = `${c.co.companyId}.${userId}.${fresh}`;
  contexts.set(k, { ctx: { userId, companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false }, fresh });
  return k;
};
const tok = (c: InvoicingCo, role: Role, fresh = true) => {
  const k = `${c.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false }, fresh });
  return k;
};
type Res = { status: number; body: { data?: unknown; code?: string } };
async function op(name: string, token: string, payload: object = {}): Promise<Res> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Res['body'] };
}
const data = async <T>(name: string, token: string, payload: object = {}): Promise<T> => {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${r.body.code}`);
  return r.body.data as T;
};
const code = (r: Res) => [r.status, r.body.code];
const sql = <T>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T & Record<string, unknown>>(text, params));
let phoneSeq = 40_000_000;
const newMember = async (c: InvoicingCo, role: Role, name = 'Personne') =>
  (
    await t.asUser(c.as('owner'), (q) =>
      q<{ v: string }>('SELECT app.create_member($1, $2, $3, $4)::text AS v', [name, `+2126${phoneSeq++}`, c.co.roleIds[role], `file:${randomUUID()}`]),
    )
  )[0]!.v;
const upload = async (token: string, id: string, kind: string, body: Buffer = JPEG) => {
  const res = await app.inject({
    method: 'POST',
    url: `/v1/files?id=${id}&kind=${kind}`,
    headers: { ...bearer(token), 'content-type': 'application/octet-stream' },
    payload: body,
  });
  return res.statusCode;
};
const download = (token: string, id: string) => app.inject({ method: 'GET', url: `/v1/files/${id}`, headers: bearer(token) });
const readOnly = (c: InvoicingCo) =>
  sql(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) - 1 WHERE id = $1`, [c.co.companyId]);
const blocked = (c: InvoicingCo) => sql(`UPDATE companies SET plan_state = 'locked' WHERE id = $1`, [c.co.companyId]);
const active = (c: InvoicingCo) => sql(`UPDATE companies SET plan_state = 'active' WHERE id = $1`, [c.co.companyId]);

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'Admin ops A');
  B = await seedInvoicing(t, 'Admin ops B');
  dir = mkdtempSync(join(tmpdir(), 'erp-admin-ops-'));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir, filesMasterKey: parseMasterKey(randomBytes(32).toString('base64'), 't1')! }), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('company.legal_get / company.set_legal_details', () => {
  it('owner and admin: set the fields, read them back with the revision and the Checker state', async () => {
    const r = await data<{ legalRev: number }>('company.set_legal_details', tok(A, 'owner'), {
      legalForm: 'SARL',
      capitalCentimes: 10_000_000,
      ice: '001234567000089',
      taxId: '1234567',
      tradeRegister: '1234',
      tradeRegisterCity: 'Rabat',
      cnssNumber: '7654321',
      professionalTax: '12345678',
      bankAccount: '181 780 21211 12345678901 23',
    });
    const got = await data<Record<string, unknown>>('company.legal_get', tok(A, 'admin'));
    expect(got).toMatchObject({
      legalForm: 'SARL',
      capitalText: '100 000 DH',
      capitalCentimes: 10_000_000,
      ice: '001234567000089',
      tradeRegisterCity: 'Rabat',
      bankAccount: '181780212111234567890123',
      legalRev: r.legalRev,
      checkStatus: 'waiting',
    });
    // Same values again: same revision.
    expect((await data<{ legalRev: number }>('company.set_legal_details', tok(A, 'admin'), { capitalCentimes: 10_000_000 })).legalRev).toBe(r.legalRev);
  });

  it('a stale PIN -> 401 pin_required, nothing written (RIB / ICE are printed on every document)', async () => {
    const before = await data<{ legalRev: number }>('company.legal_get', tok(A, 'owner', false));
    expect(code(await op('company.set_legal_details', tok(A, 'owner', false), { bankAccount: '9'.repeat(24) }))).toEqual([401, 'pin_required']);
    expect((await data<{ legalRev: number; bankAccount: string }>('company.legal_get', tok(A, 'owner')))).toMatchObject({ legalRev: before.legalRev });
  });

  it('no permission (ventes, rh, worker) -> 403 forbidden_role', async () => {
    for (const role of ['ventes', 'rh', 'worker'] as const) {
      expect(code(await op('company.legal_get', tok(A, role)))).toEqual([403, 'forbidden_role']);
      expect(code(await op('company.set_legal_details', tok(A, role), { city: 'Fès' }))).toEqual([403, 'forbidden_role']);
    }
  });

  it("wrong company: B's owner never reads A's details", async () => {
    const a = await data<Record<string, unknown>>('company.legal_get', tok(A, 'owner'));
    const b = await data<Record<string, unknown>>('company.legal_get', tok(B, 'owner'));
    expect(a.ice).toBe('001234567000089');
    expect(b.ice).not.toBe('001234567000089');
  });

  it('validation: contract shapes (400 invalid_input), then the database (invalid_ice / invalid_event)', async () => {
    const o = tok(A, 'owner');
    for (const bad of [
      { ice: '12345678901234' },
      { taxId: 'IF12' },
      { legalForm: 'LLC' },
      { capitalCentimes: -5 },
      { capitalCentimes: 1.5 },
      { bankAccount: '123' },
      { email: 'non' },
      { phone: '12' },
      { other: 'x' },
    ]) {
      expect([bad, code(await op('company.set_legal_details', o, bad))]).toEqual([bad, [400, 'invalid_input']]);
    }
    // An RC without its city passes the contract, the database refuses it.
    expect(code(await op('company.set_legal_details', o, { tradeRegisterCity: null }))).toEqual([400, 'invalid_event']);
  });

  it('plan gate: read-only -> get 200, set 403 account_read_only (nothing written); blocked -> both 403 account_blocked', async () => {
    const before = await data<{ legalRev: number }>('company.legal_get', tok(A, 'owner'));
    await readOnly(A);
    try {
      expect((await op('company.legal_get', tok(A, 'owner'))).status).toBe(200);
      expect(code(await op('company.set_legal_details', tok(A, 'owner'), { city: 'Tanger' }))).toEqual([403, 'account_read_only']);
      await blocked(A);
      expect(code(await op('company.legal_get', tok(A, 'owner')))).toEqual([403, 'account_blocked']);
      expect(code(await op('company.set_legal_details', tok(A, 'owner'), { city: 'Tanger' }))).toEqual([403, 'account_blocked']);
    } finally {
      await active(A);
    }
    expect((await data<{ legalRev: number }>('company.legal_get', tok(A, 'owner'))).legalRev).toBe(before.legalRev);
  });
});

describe('people.rename / people.set_face', () => {
  it('rename: no PIN (2026-12-04), a stale PIN renames; set_face: happy with a fresh PIN', async () => {
    const u = await newMember(A, 'ventes', 'Hind');
    expect(await data('people.rename', tok(A, 'owner', false), { userId: u, displayName: 'Hind B' })).toEqual({ ok: true });
    expect(await data('people.rename', tok(A, 'admin'), { userId: u, displayName: 'Hind B' })).toEqual({ ok: true });
    const face = randomUUID();
    expect(await upload(tok(A, 'owner'), face, 'face')).toBe(200);
    expect(await data('people.set_face', tok(A, 'owner'), { userId: u, facePhotoPath: `file:${face}` })).toEqual({ ok: true });
    const list = await data<{ userId: string; displayName: string; facePhotoPath: string }[]>('people.list', tok(A, 'owner'));
    expect(list.find((p) => p.userId === u)).toMatchObject({ displayName: 'Hind B', facePhotoPath: `file:${face}` });
  });

  it('no permission -> 403; wrong company -> 404; validation -> 400; a catalog photo as face -> 400 invalid_event', async () => {
    const u = await newMember(A, 'ventes');
    expect(code(await op('people.rename', tok(A, 'ventes'), { userId: u, displayName: 'X' }))).toEqual([403, 'forbidden_role']);
    expect(code(await op('people.rename', tok(A, 'admin'), { userId: A.co.userIds.owner, displayName: 'X' }))).toEqual([403, 'forbidden_role']);
    expect(code(await op('people.rename', tok(B, 'owner'), { userId: u, displayName: 'X' }))).toEqual([404, 'not_found']);
    expect(code(await op('people.rename', tok(A, 'owner'), { userId: u, displayName: '' }))).toEqual([400, 'invalid_input']);
    expect(code(await op('people.rename', tok(A, 'owner'), { userId: u, displayName: 'x'.repeat(81) }))).toEqual([400, 'invalid_input']);
    expect(code(await op('people.set_face', tok(A, 'owner'), { userId: u, facePhotoPath: 'photo.jpg' }))).toEqual([400, 'invalid_input']);
    const cat = randomUUID();
    expect(await upload(tok(A, 'owner'), cat, 'catalog')).toBe(200);
    expect(code(await op('people.set_face', tok(A, 'owner'), { userId: u, facePhotoPath: `file:${cat}` }))).toEqual([400, 'invalid_event']);
    const bFace = randomUUID();
    expect(await upload(tok(B, 'owner'), bFace, 'face')).toBe(200);
    expect(code(await op('people.set_face', tok(A, 'owner'), { userId: u, facePhotoPath: `file:${bFace}` }))).toEqual([400, 'invalid_event']);
  });

  it('plan gate: read-only -> 403 account_read_only, the name unchanged', async () => {
    const u = await newMember(A, 'ventes', 'Avant');
    await readOnly(A);
    try {
      expect(code(await op('people.rename', tok(A, 'owner'), { userId: u, displayName: 'Après' }))).toEqual([403, 'account_read_only']);
      expect(code(await op('people.set_face', tok(A, 'owner'), { userId: u, facePhotoPath: `file:${randomUUID()}` }))).toEqual([403, 'account_read_only']);
      await blocked(A);
      expect(code(await op('people.rename', tok(A, 'owner'), { userId: u, displayName: 'Après' }))).toEqual([403, 'account_blocked']);
      expect(code(await op('people.set_face', tok(A, 'owner'), { userId: u, facePhotoPath: `file:${randomUUID()}` }))).toEqual([403, 'account_blocked']);
      expect(code(await op('enrolments.cancel', tok(A, 'owner'), { enrolmentId: randomUUID() }))).toEqual([403, 'account_blocked']);
    } finally {
      await active(A);
    }
    expect((await sql<{ n: string }>('SELECT display_name AS n FROM users WHERE id = $1', [u]))[0]!.n).toBe('Avant');
  });
});

describe('face files on the file route', () => {
  it('owner / rh / the person: 200 with no-store; a catalogue-only role (worker, magasin), ventes, another company: 404', async () => {
    const u = await newMember(A, 'ventes', 'Visage');
    const face = randomUUID();
    expect(await upload(tok(A, 'owner'), face, 'face')).toBe(200);
    await data('people.set_face', tok(A, 'owner'), { userId: u, facePhotoPath: `file:${face}` });
    for (const token of [tok(A, 'owner'), tok(A, 'rh'), tok(A, 'admin'), tokFor(A, u)]) {
      const res = await download(token, face);
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(res.rawPayload.equals(JPEG)).toBe(true);
    }
    for (const token of [tok(A, 'worker'), tok(A, 'magasin'), tok(A, 'ventes'), tok(B, 'owner')]) {
      expect((await download(token, face)).statusCode).toBe(404);
    }
    // A catalog photo is unchanged: every member, cached on phones.
    const cat = randomUUID();
    expect(await upload(tok(A, 'owner'), cat, 'catalog')).toBe(200);
    const c = await download(tok(A, 'worker'), cat);
    expect(c.statusCode).toBe(200);
    expect(c.headers['cache-control']).toBe('private, max-age=31536000, immutable');
  });

  it('shop / site phone: same company 200 (no-store), other company 404; catalogue-only member 404', async () => {
    const shopOf = async (c: InvoicingCo, label: string) => {
      const id = (
        await t.asUser(c.as('owner'), (q) => q<{ v: string }>('SELECT app.create_shop_account($1, $2)::text AS v', [label, c.co.roleIds.magasin]))
      )[0]!.v;
      const k = `${c.co.companyId}.shop.${id}`;
      contexts.set(k, { ctx: { userId: id, companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: true }, fresh: false });
      return k;
    };
    const face = randomUUID();
    expect(await upload(tok(A, 'owner'), face, 'face')).toBe(200);
    const same = await download(await shopOf(A, 'Téléphone chantier A'), face);
    expect(same.statusCode).toBe(200);
    expect(same.headers['cache-control']).toBe('private, no-store');
    expect((await download(await shopOf(B, 'Téléphone chantier B'), face)).statusCode).toBe(404);
    expect((await download(tok(A, 'magasin'), face)).statusCode).toBe(404);
    expect((await download(tok(A, 'worker'), face)).statusCode).toBe(404);
  });

  it('a PDF as face -> 400 invalid_file', async () => {
    expect(await upload(tok(A, 'owner'), randomUUID(), 'face', Buffer.from('%PDF-1.7\n1 0 obj\n'))).toBe(400);
  });
});

describe('enrolments.list / enrolments.cancel', () => {
  const create = async (c: InvoicingCo, user: string, codeText: string) =>
    (
      await t.asUser(c.as('owner'), (q) =>
        q<{ v: string }>(`SELECT app.create_enrolment($1, false, 'Téléphone', $2)::text AS v`, [user, sha(codeText)]),
      )
    )[0]!.v;

  it('lists open codes (never the code or its hash), cancel withdraws one; twice is fine', async () => {
    const u = await newMember(A, 'ventes', 'Enrôlé');
    const secret = randomBytes(32).toString('hex');
    const id = await create(A, u, secret);
    const res = await app.inject({ method: 'POST', url: '/v1/op/enrolments.list', headers: bearer(tok(A, 'admin')), payload: {} });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(sha(secret));
    expect(res.body).not.toContain(secret);
    const row = (res.json() as { data: Record<string, unknown>[] }).data.find((r) => r.id === id)!;
    expect(row).toMatchObject({ forUserId: u, forName: 'Enrôlé', isShop: false, label: 'Téléphone', manageable: true });
    expect(Object.keys(row).sort()).toEqual(['createdAt', 'createdBy', 'createdByName', 'expiresAt', 'forName', 'forUserId', 'id', 'isShop', 'label', 'manageable']);
    expect(await data('enrolments.cancel', tok(A, 'admin'), { enrolmentId: id })).toEqual({ ok: true });
    expect(await data('enrolments.cancel', tok(A, 'admin'), { enrolmentId: id })).toEqual({ ok: true });
    expect((await data<{ id: string }[]>('enrolments.list', tok(A, 'owner'))).some((r) => r.id === id)).toBe(false);
  });

  it('no permission -> 403; wrong company -> 404; validation -> 400; read-only -> 403 account_read_only (code still open)', async () => {
    const u = await newMember(A, 'ventes');
    const id = await create(A, u, randomBytes(32).toString('hex'));
    expect(code(await op('enrolments.list', tok(A, 'ventes')))).toEqual([403, 'forbidden_role']);
    expect(code(await op('enrolments.cancel', tok(A, 'rh'), { enrolmentId: id }))).toEqual([403, 'forbidden_role']);
    expect(code(await op('enrolments.cancel', tok(B, 'owner'), { enrolmentId: id }))).toEqual([404, 'not_found']);
    expect((await data<{ id: string }[]>('enrolments.list', tok(B, 'owner'))).some((r) => r.id === id)).toBe(false);
    expect(code(await op('enrolments.cancel', tok(A, 'owner'), { enrolmentId: 'x' }))).toEqual([400, 'invalid_input']);
    // PIN reduction 2026-12-04: withdrawing an unused code asks no PIN: a stale PIN cancels another open code.
    const id2 = await create(A, u, randomBytes(32).toString('hex'));
    expect(await data('enrolments.cancel', tok(A, 'owner', false), { enrolmentId: id2 })).toEqual({ ok: true });
    expect((await data<{ id: string }[]>('enrolments.list', tok(A, 'owner'))).some((r) => r.id === id2)).toBe(false);
    await readOnly(A);
    try {
      expect((await op('enrolments.list', tok(A, 'owner'))).status).toBe(200);
      expect(code(await op('enrolments.cancel', tok(A, 'owner'), { enrolmentId: id }))).toEqual([403, 'account_read_only']);
    } finally {
      await active(A);
    }
    expect((await data<{ id: string }[]>('enrolments.list', tok(A, 'owner'))).some((r) => r.id === id)).toBe(true);
  });
});

describe('workers.list site fields', () => {
  it('every row carries siteId / siteName / siteLastDay (null without a roll call); no permission -> 403', async () => {
    await t.asUser(A.as('owner'), (q) =>
      q('SELECT app.save_employee($1::jsonb)', [JSON.stringify({ display_name: 'Karim', face_photo_path: `file:${randomUUID()}` })]),
    );
    const rows = await data<Record<string, unknown>[]>('workers.list', tok(A, 'rh'));
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r).toMatchObject({ siteId: null, siteName: null, siteLastDay: null });
    expect(code(await op('workers.list', tok(A, 'ventes')))).toEqual([403, 'forbidden_role']);
  });
});

describe('company onboarding metadata (0532)', () => {
  const get = 'company.onboarding_get';
  const set = 'company.set_onboarding';

  it('uses validated file bytes and normal company, permission and plan gates without PIN renewal', async () => {
    const owner = tok(A, 'owner', false);
    const foreignOwner = tok(B, 'owner');
    const file = randomUUID();
    const foreign = randomUUID();
    const wrongKind = randomUUID();
    expect(await upload(owner, file, 'catalog')).toBe(200);
    expect(await upload(foreignOwner, foreign, 'catalog')).toBe(200);
    expect(await upload(owner, wrongKind, 'material')).toBe(200);
    expect(await upload(owner, randomUUID(), 'catalog', Buffer.from('pretend JPEG'))).toBe(400);

    for (const logoFileId of [foreign, wrongKind]) {
      expect(code(await op(set, owner, { logoFileId }))).toEqual([404, 'not_found']);
    }
    expect(await data(get, foreignOwner)).toEqual({ logoFileId: null, vatLabel: null });
    expect(await data(set, owner, { logoFileId: file, vatLabel: 'Libellé fictif' })).toEqual({ ok: true });
    expect((await download(owner, file)).statusCode).toBe(200);
    expect((await download(foreignOwner, file)).statusCode).toBe(404);
    const saved = { logoFileId: file, vatLabel: 'Libellé fictif' };
    expect(await data(get, owner)).toEqual(saved);
    expect(code(await op(get, 'no-session'))).toEqual([401, 'no_session']);
    const shopToken = 'onboarding-shop';
    contexts.set(shopToken, { ...contexts.get(owner)!, ctx: { ...contexts.get(owner)!.ctx, isShop: true } });
    expect(code(await op(get, shopToken))).toEqual([403, 'forbidden_role']);
    expect(code(await op(set, shopToken, { vatLabel: null }))).toEqual([403, 'forbidden_role']);
    expect(code(await op(set, tok(A, 'ventes'), { vatLabel: null }))).toEqual([403, 'forbidden_role']);
    expect(code(await op(get, tok(A, 'ventes')))).toEqual([403, 'forbidden_role']);

    try {
      await readOnly(A);
      expect(await data(get, owner)).toEqual(saved);
      expect(code(await op(set, owner, { logoFileId: null }))).toEqual([403, 'account_read_only']);
      expect(await upload(owner, randomUUID(), 'catalog')).toBe(403);
      await blocked(A);
      expect(code(await op(get, owner))).toEqual([403, 'account_blocked']);
      expect(code(await op(set, owner, { vatLabel: null }))).toEqual([403, 'account_blocked']);
    } finally {
      await active(A);
    }
    expect(await data(set, owner, { logoFileId: null })).toEqual({ ok: true });
    expect(await data(get, owner)).toEqual({ ...saved, logoFileId: null });
  });
});

describe('company industry (1370)', () => {
  const get = 'company.industry_get';
  const set = 'company.set_industry';
  const empty = { industries: [], primary: null, detail: null, suggested: null };

  it('lets any member read, only company.edit write, with company, plan and validation gates, and never touches sectors', async () => {
    const owner = tok(A, 'owner');
    const sectorsBefore = await sql<{ sector: string }>('SELECT sector FROM public.company_sectors WHERE company_id = $1 ORDER BY sector', [A.co.companyId]);
    expect(await data(get, owner)).toEqual(empty);
    expect(await data(set, owner, { industries: ['menuiserie', 'peinture', 'autre'], primary: 'peinture', detail: ' Marbrerie ' })).toEqual({ ok: true });
    const saved = { industries: ['peinture', 'autre', 'menuiserie'], primary: 'peinture', detail: 'Marbrerie', suggested: null };
    expect(await data(get, owner)).toEqual(saved);
    expect(await data(get, tok(A, 'ventes'))).toEqual(saved);
    expect(await data(get, tok(B, 'owner'))).toEqual(empty);
    expect(code(await op(get, 'no-session'))).toEqual([401, 'no_session']);
    expect(code(await op(set, tok(A, 'ventes'), { industries: ['services'] }))).toEqual([403, 'forbidden_role']);
    const shopToken = 'industry-shop';
    contexts.set(shopToken, { ...contexts.get(owner)!, ctx: { ...contexts.get(owner)!.ctx, isShop: true } });
    expect(code(await op(set, shopToken, { industries: ['services'] }))).toEqual([403, 'forbidden_role']);
    for (const input of [
      {}, { industries: ['forge'] }, { industries: ['menuiserie', 'peinture'] }, { industries: ['menuiserie'], detail: 'x' },
      { industries: ['services'], companyId: B.co.companyId }, { industries: ['services'], sector: 'btp' },
    ]) {
      expect(await op(set, owner, input), JSON.stringify(input)).toMatchObject({ status: 400 });
    }
    expect(await data(get, owner)).toEqual(saved);
    expect(await sql<{ sector: string }>('SELECT sector FROM public.company_sectors WHERE company_id = $1 ORDER BY sector', [A.co.companyId])).toEqual(sectorsBefore);

    try {
      await readOnly(A);
      expect(await data(get, owner)).toEqual(saved);
      expect(code(await op(set, owner, { industries: ['services'] }))).toEqual([403, 'account_read_only']);
      await blocked(A);
      expect(code(await op(get, owner))).toEqual([403, 'account_blocked']);
      expect(code(await op(set, owner, { industries: ['services'] }))).toEqual([403, 'account_blocked']);
    } finally {
      await active(A);
    }
    expect(await data(set, owner, { industries: [] })).toEqual({ ok: true });
    expect(await data(get, owner)).toEqual(empty);
  });

  it('shows the Premiers pas industry step first, skippable, and done once chosen', async () => {
    const owner = tok(B, 'owner');
    type Status = { steps: { key: string; state: string }[]; done: number; total: number };
    const first = await data<Status>('onboarding.status', owner);
    expect(first.steps[0]).toEqual(expect.objectContaining({ key: 'industry', state: 'open' }));
    await data('onboarding.set_later', owner, { key: 'industry', later: true });
    expect((await data<Status>('onboarding.status', owner)).steps[0]!.state).toBe('later');
    await data(set, owner, { industries: ['transport_logistique'] });
    const done = await data<Status>('onboarding.status', owner);
    expect(done.steps[0]!.state).toBe('done');
    expect(done.done).toBe(first.done + 1);
    expect(code(await op('onboarding.set_later', tok(B, 'ventes'), { key: 'industry', later: true }))[0]).toBe(403);
  });
});
