// 0080 pointage through the API (plan-construction §8 API lines for pointage; the every-op x
// every-template-role matrix, Chef de chantier included, is setup-ops):
//   - site day: the chief uploads the ID card photo as an ENCRYPTED drive file (POST /v1/files?kind=drive,
//     no drive.upload, Content-Length declared) -> workers.propose -> roll call -> sign with PIN
//   - office day: list to validate -> accept the worker (CIN) -> validate -> month -> red list -> CSV
//   - site phone (shop session, draft-only role + attendance.draft, member): sheet_get / save / list /
//     proposals work; sign, propose, validate -> 403 from the API; upload of a drive file refused
//   - step-up: sign and day_correct without a fresh PIN -> 401 pin_required
//   - replays: same clientEventId + same body -> same id; other body -> invalid_event (save, sign,
//     propose, day_correct)
//   - row rule: the chief of B gets null / nothing / 404 on A; another company's owner nothing
//   - wages: the chief never gets a rate, the month list has the gross only with wages.view
//   - read-only company (trial ended): reads work, save / sign refused (account_read_only)
import { randomBytes, randomUUID } from 'node:crypto';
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
let C: InvoicingCo;
let Z: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let dir = '';
let siteA = '';
let siteB = '';
let chiefB = '';
let phone = '';
let today = '';
let ahmed = '';
let brahim = '';

const contexts = new Map<string, { s: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  if (!c) return null;
  return { ...c.s, pinVerifiedAt: c.s.isShop ? null : new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) };
};
const tokFor = (c: InvoicingCo, userId: string, opts: { fresh?: boolean; shop?: boolean } = {}) => {
  const k = `${c.co.companyId}.${userId}.${opts.fresh ?? true}.${opts.shop ?? false}`;
  contexts.set(k, { s: { userId, companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: opts.shop ?? false }, fresh: opts.fresh ?? true });
  return k;
};
const tok = (c: InvoicingCo, role: Role, fresh = true) => tokFor(c, c.co.userIds[role], { fresh });
async function call(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await call(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const err = (status: number, code: string) => ({ status, body: { code } });
const OK = { status: 200, body: { data: { ok: true } } };
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('carte nationale recto')]);
const upload = async (token: string, kind = 'drive') => {
  const id = randomUUID();
  const res = await app.inject({
    method: 'POST',
    url: `/v1/files?id=${id}&kind=${kind}`,
    headers: { ...bearer(token), 'content-type': 'application/octet-stream', 'content-length': String(JPEG.length) },
    payload: JPEG,
  });
  return { status: res.statusCode, id, body: res.json() as Record<string, unknown> };
};
type SheetView = {
  sheet: { id: string; status: string; headCount: number | null } | null;
  days: { id: string; employeeId: string | null; proposalId: string | null; state: string; entry: string }[];
  roster: Record<string, unknown>[];
  proposals: { proposalId: string }[];
};
type MonthRow = { employeeId: string; fullDays: number; halfDays: number; grossCentimes: number | null; identityStatus: string };

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'BTP Souss');
  Z = await seedInvoicing(t, 'BTP Draa');
  today = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
  const owner = C.as('owner');
  const one = async (sql: string, params: unknown[] = []) => (await t.asUser(owner, (q) => q<{ v: string }>(sql, params)))[0]!.v;
  chiefB = await one(`SELECT app.create_member('Chef B', '+212600000961', $1, $2)::text AS v`, [C.co.roleIds.chef_chantier, `file:${randomUUID()}`]);
  const phoneRole = await one(`SELECT app.create_role('Tél pointage')::text AS v`);
  await t.asUser(owner, (q) => q(`SELECT app.set_role_permissions($1, '{attendance.draft}')`, [phoneRole]));
  await t.asAdmin(async (q) => {
    await q('UPDATE company_roles SET draft_only = true WHERE id = $1', [phoneRole]);
    phone = (await q<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Tél A', true) RETURNING id::text AS id`))[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [C.co.companyId, phone, phoneRole]);
  });
  ahmed = await one(`SELECT app.save_employee($1::jsonb)::text AS v`, [
    JSON.stringify({ display_name: 'Ahmed', face_photo_path: `file:${randomUUID()}`, worker_kind: 'journalier', pay_basis: 'jour', day_rate_centimes: 15000, id_number: 'AB123456', cnss_number: '1234567' }),
  ]);
  brahim = await one(`SELECT app.save_employee($1::jsonb)::text AS v`, [
    JSON.stringify({ display_name: 'Brahim', face_photo_path: `file:${randomUUID()}`, worker_kind: 'journalier', pay_basis: 'jour', day_rate_centimes: 12000 }),
  ]);
  dir = mkdtempSync(join(tmpdir(), 'erp-pointage-'));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir, filesMasterKey: parseMasterKey(randomBytes(32).toString('base64'), 't1')! }), sessions: mirrorSessions(sessions) });
  await app.ready();
  siteA = (await data<{ id: string }>('chantiers.create', tok(C, 'admin'), { clientEventId: randomUUID(), name: 'Villa Tiznit', lots: [] })).id;
  siteB = (await data<{ id: string }>('chantiers.create', tok(C, 'admin'), { clientEventId: randomUUID(), name: 'Immeuble Agadir', lots: [] })).id;
  await data('chantiers.set_members', tok(C, 'admin'), {
    projectId: siteA,
    members: [
      { userId: C.co.userIds.chef_chantier, role: 'chef' },
      { userId: phone, role: 'lecture' },
    ],
  });
  await data('chantiers.set_members', tok(C, 'admin'), { projectId: siteB, members: [{ userId: chiefB, role: 'chef' }] });
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
});

const chief = () => tok(C, 'chef_chantier');
const yesterday = () => new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const shop = () => tokFor(C, phone, { shop: true });
let proposal = '';
let sheet = '';

describe('site day', () => {
  it('the chief stores the ID photo encrypted (no drive.upload) and proposes; replay; the shop phone cannot', async () => {
    const up = await upload(chief());
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect((await t.asAdmin((q) => q<{ enc: string; kind: string }>('SELECT enc, kind FROM files WHERE id = $1', [up.id])))[0]).toEqual({ enc: 'aesgcm-v1', kind: 'drive' });
    // 0113: the face as kind 'face' (not readable by every member).
    const face = await upload(chief(), 'face');
    expect(face.status, JSON.stringify(face.body)).toBe(200);
    const body = { clientEventId: randomUUID(), projectId: siteA, displayName: 'Youssef', trade: 'Manœuvre', facePhotoPath: `file:${face.id}`, idFileId: up.id };
    proposal = (await data<{ id: string }>('workers.propose', chief(), body)).id;
    expect((await data<{ id: string }>('workers.propose', chief(), body)).id).toBe(proposal);
    expect(await call('workers.propose', chief(), { ...body, displayName: 'Autre' })).toEqual(err(400, 'invalid_event'));
    // The chief cannot download it back.
    expect((await app.inject({ method: 'GET', url: `/v1/files/${up.id}`, headers: bearer(chief()) })).statusCode).toBe(404);
    // The face: the chief (proposer, site member) and the site phone read it, no-store; a catalogue-only member does not.
    for (const who of [chief(), shop()]) {
      const r = await app.inject({ method: 'GET', url: `/v1/files/${face.id}`, headers: bearer(who) });
      expect(r.statusCode).toBe(200);
      expect(r.headers['cache-control']).toBe('private, no-store');
    }
    expect((await app.inject({ method: 'GET', url: `/v1/files/${face.id}`, headers: bearer(tok(C, 'worker')) })).statusCode).toBe(404);
    expect((await upload(shop())).status).toBe(403);
    expect(await call('workers.propose', shop(), { ...body, clientEventId: randomUUID() })).toEqual(err(403, 'forbidden_role'));
    expect((await upload(tok(C, 'worker'))).status).toBe(403);
  });

  it('roll call by the site phone (draft), sign by the chief with a fresh PIN; replays', async () => {
    const body = {
      clientEventId: randomUUID(),
      projectId: siteA,
      workDate: today,
      deviceAt: '2026-11-18T07:30:00+00:00',
      days: [
        { employeeId: ahmed, state: 'present', overtimeMinutes: 30 },
        { employeeId: brahim, state: 'demi' },
        { proposalId: proposal, state: 'present' },
      ],
    };
    sheet = (await data<{ id: string }>('attendance.sheet_save', shop(), body)).id;
    expect((await data<{ id: string }>('attendance.sheet_save', shop(), body)).id).toBe(sheet);
    expect(await call('attendance.sheet_save', shop(), { ...body, days: [] })).toEqual(err(400, 'invalid_event'));
    const v = await data<SheetView>('attendance.sheet_get', shop(), { projectId: siteA, workDate: today });
    expect(v.sheet).toMatchObject({ id: sheet, status: 'brouillon', headCount: null, revision: 1 });
    const edit = { ...body, expectedRevision: 1, clientEventId: randomUUID() };
    expect(await data('attendance.sheet_save', shop(), edit)).toMatchObject({ id: sheet });
    expect(await data('attendance.sheet_save', shop(), edit)).toMatchObject({ id: sheet });
    expect(await call('attendance.sheet_save', shop(), { ...edit, clientEventId: randomUUID(), days: [] })).toEqual(err(409, 'stale'));
    expect(await call('attendance.sheet_sign', chief(), { clientEventId: randomUUID(), sheetId: sheet, expectedRevision: 1 })).toEqual(err(409, 'stale'));
    expect(await data('attendance.sheet_get', shop(), { projectId: siteA, workDate: today })).toMatchObject({ sheet: { revision: 2 } });
    expect(v.days).toHaveLength(3);
    expect(v.proposals.map((p) => p.proposalId)).toEqual([proposal]);
    expect(JSON.stringify(v)).not.toMatch(/AB123456|1234567|rate|gross/i);
    expect(await call('attendance.sheet_sign', shop(), { clientEventId: randomUUID(), sheetId: sheet })).toEqual(err(403, 'forbidden_role'));
    // PIN reduction 2026-12-04: signing asks no PIN (pay is gated at payroll): a 61-minute-old PIN signs.
    const e = randomUUID();
    expect((await data<{ id: string }>('attendance.sheet_sign', tok(C, 'chef_chantier', false), { clientEventId: e, sheetId: sheet })).id).toBe(sheet);
    expect((await data<{ id: string }>('attendance.sheet_sign', chief(), { clientEventId: e, sheetId: sheet })).id).toBe(sheet);
    expect(await call('attendance.sheet_validate', shop(), { sheetId: sheet })).toEqual(err(403, 'forbidden_role'));
    expect(await call('attendance.sheet_validate', chief(), { sheetId: sheet })).toEqual(err(403, 'forbidden_role'));
  });

  it('row rule: the chief of B sees nothing of A; the other company nothing', async () => {
    const b = tokFor(C, chiefB);
    expect(await data('attendance.sheet_get', b, { projectId: siteA, workDate: today })).toBeNull();
    expect(await data('attendance.list', b, {})).toEqual([]);
    expect(await data('workers.proposals', b, {})).toEqual([]);
    expect(await call('attendance.sheet_save', b, { clientEventId: randomUUID(), projectId: siteA, workDate: today, days: [] })).toEqual(err(404, 'not_found'));
    expect(await data('attendance.sheet_get', tok(Z, 'owner'), { projectId: siteA, workDate: today })).toBeNull();
    expect(await data('attendance.list', tok(Z, 'owner'), {})).toEqual([]);
    // Two sites the same day: Ahmed is present on A.
    expect(
      await call('attendance.sheet_save', b, { clientEventId: randomUUID(), projectId: siteB, workDate: today, days: [{ employeeId: ahmed, state: 'demi' }] }),
    ).toEqual(err(409, 'worker_busy'));
  });

  it("faces (kind 'face', 0113): an active journalier for the chiefs, no-store; a permanent without a roll-call row, a deactivated worker, a deactivated chief: 404", async () => {
    const owner = C.as('owner');
    const one = async (sql: string, params: unknown[] = []) => (await t.asUser(owner, (q) => q<{ v: string }>(sql, params)))[0]!.v;
    const faceOf = async () => {
      const f = await upload(tok(C, 'owner'), 'face');
      expect(f.status, JSON.stringify(f.body)).toBe(200);
      return f.id;
    };
    const get = (id: string, token: string) => app.inject({ method: 'GET', url: `/v1/files/${id}`, headers: bearer(token) });
    const chiefC = await one(`SELECT app.create_member('Chef C', '+212600000962', $1, $2)::text AS v`, [C.co.roleIds.chef_chantier, `file:${randomUUID()}`]);
    await data('chantiers.set_members', tok(C, 'admin'), { projectId: siteB, members: [{ userId: chiefB, role: 'chef' }, { userId: chiefC, role: 'chef' }] });
    const jFace = await faceOf();
    const journalier = await one(`SELECT app.save_employee($1::jsonb)::text AS v`, [
      JSON.stringify({ display_name: 'Omar', face_photo_path: `file:${jFace}`, worker_kind: 'journalier', pay_basis: 'jour' }),
    ]);
    const pFace = await faceOf();
    await one(`SELECT app.save_employee($1::jsonb)::text AS v`, [JSON.stringify({ display_name: 'Karim', face_photo_path: `file:${pFace}` })]);
    for (const who of [chief(), tokFor(C, chiefB), tokFor(C, chiefC)]) {
      const r = await get(jFace, who);
      expect(r.statusCode).toBe(200);
      expect(r.headers['cache-control']).toBe('private, no-store');
      expect((await get(pFace, who)).statusCode).toBe(404);
    }
    expect((await get(jFace, tok(C, 'worker'))).statusCode).toBe(404);
    expect((await get(jFace, tok(Z, 'chef_chantier'))).statusCode).toBe(404);
    // A deactivated chief account: refused before any file lookup (403 not_member, the same answer as for an
    // unknown id: nothing is said about the face). The database rule itself hides it too (db worker-faces test).
    const c = tokFor(C, chiefC);
    await t.asAdmin((q) => q('UPDATE memberships SET active = false WHERE company_id = $1 AND user_id = $2', [C.co.companyId, chiefC]));
    for (const id of [jFace, randomUUID()]) {
      const r = await get(id, c);
      expect([r.statusCode, r.json()]).toEqual([403, { code: 'not_member' }]);
    }
    // A deactivated worker: gone for the chiefs, still there for the office.
    await one(`SELECT app.save_employee($1::jsonb)::text AS v`, [JSON.stringify({ id: journalier, active: false })]);
    expect((await get(jFace, chief())).statusCode).toBe(404);
    expect((await get(jFace, tok(C, 'rh'))).statusCode).toBe(200);
  });
});

describe('office day', () => {
  it('to validate: the sheet waits for the proposed worker; accept (CIN) -> validate', async () => {
    const list = await data<{ id: string; status: string; pendingProposals: number }[]>('attendance.list', tok(C, 'admin'), { statuses: ['signe'] });
    expect(list).toEqual([expect.objectContaining({ id: sheet, status: 'signe', pendingProposals: 1 })]);
    expect(await call('attendance.sheet_validate', tok(C, 'admin'), { sheetId: sheet })).toEqual(err(409, 'proposal_pending'));
    const props = await data<{ id: string; idDocumentId: string | null }[]>('workers.proposals', tok(C, 'admin'), { statuses: ['propose'] });
    expect(props[0]).toMatchObject({ id: proposal });
    expect(props[0]!.idDocumentId).not.toBeNull();
    expect((await data<{ idDocumentId: string | null }[]>('workers.proposals', chief(), {}))[0]!.idDocumentId).toBeNull();
    expect(await call('workers.accept', tok(C, 'admin'), { proposalId: proposal, idNumber: 'AB 123 456' })).toEqual(err(409, 'duplicate_id_number'));
    const emp = (await data<{ id: string }>('workers.accept', tok(C, 'admin'), { proposalId: proposal, idNumber: 'EE111222', dayRateCentimes: 10000 })).id;
    expect(await call('workers.accept', tok(C, 'admin'), { proposalId: proposal, idNumber: 'EE111223' })).toEqual(err(409, 'already_decided'));
    expect(await call('attendance.sheet_validate', tok(C, 'admin'), { sheetId: sheet })).toEqual(OK);
    // The Checker reads the identity check (no rate) and approves it.
    const waiting = await data<{ id: string; subjectType: string; subjectId: string }[]>('checks.waiting', tok(C, 'checker'), {});
    const check = waiting.find((c) => c.subjectType === 'worker_identity' && c.subjectId === emp)!;
    const got = await data<Record<string, unknown>>('workers.identity_check', tok(C, 'checker'), { checkId: check.id });
    expect(got).toMatchObject({ employeeId: emp, status: 'waiting', asked: { idNumber: 'EE111222' } });
    expect(await call('workers.identity_check', chief(), { checkId: check.id })).toEqual(err(403, 'forbidden_role'));
    // 0101: the Checker cannot open the RH file itself, only the photo of the waiting check.
    const idFile = (
      await t.asAdmin((q) =>
        q<{ f: string }>(`SELECT v.file_id::text AS f FROM employees e JOIN drive_document_versions v ON v.document_id = e.id_document_id WHERE e.id = $1`, [emp]),
      )
    )[0]!.f;
    const get = (url: string, token: string) => app.inject({ method: 'GET', url, headers: bearer(token) });
    expect((await get(`/v1/files/${idFile}`, tok(C, 'checker'))).statusCode).toBe(404);
    expect((await get(`/v1/files/${idFile}`, tok(C, 'finance'))).statusCode).toBe(404);
    expect((await get(`/v1/files/${idFile}`, tok(C, 'rh'))).statusCode).toBe(200);
    const idPhoto = await get(`/v1/check-photos/${check.id}/id`, tok(C, 'checker'));
    expect(idPhoto.statusCode).toBe(200);
    expect(idPhoto.rawPayload.equals(JPEG)).toBe(true);
    expect(idPhoto.headers['cache-control']).toBe('private, no-store');
    const facePhoto = await get(`/v1/check-photos/${check.id}/face`, tok(C, 'checker'));
    expect(facePhoto.statusCode).toBe(200);
    expect(facePhoto.rawPayload.equals(JPEG)).toBe(true);
    expect((await get(`/v1/check-photos/${check.id}/id`, tok(C, 'finance'))).statusCode).toBe(403);
    expect((await get(`/v1/check-photos/${check.id}/id`, chief())).statusCode).toBe(403);
    expect((await get(`/v1/check-photos/${check.id}/id`, tok(Z, 'checker'))).statusCode).toBe(404);
    expect((await get(`/v1/check-photos/${check.id}/passport`, tok(C, 'checker'))).statusCode).toBe(400);
    expect((await get(`/v1/check-photos/${randomUUID()}/id`, tok(C, 'checker'))).statusCode).toBe(404);
    expect(await call('checks.decide', tok(C, 'checker'), { checkId: check.id, approve: true })).toEqual(OK);
    expect((await get(`/v1/check-photos/${check.id}/id`, tok(C, 'checker'))).statusCode).toBe(404);
    expect((await get(`/v1/check-photos/${check.id}/face`, tok(C, 'checker'))).statusCode).toBe(404);
  });

  it('month: gross with wages.view only; red list; CSV; the chief gets 403', async () => {
    const y = Number(today.slice(0, 4));
    const m = Number(today.slice(5, 7));
    const rowsAdmin = await data<MonthRow[]>('attendance.month', tok(C, 'admin'), { year: y, month: m });
    expect(rowsAdmin.find((r) => r.employeeId === ahmed)).toMatchObject({ fullDays: 1, halfDays: 0, grossCentimes: 15000 });
    expect(rowsAdmin.find((r) => r.employeeId === brahim)).toMatchObject({ fullDays: 0, halfDays: 1, grossCentimes: 6000 });
    expect(rowsAdmin).toHaveLength(3);
    expect(await call('attendance.month', chief(), { year: y, month: m })).toEqual(err(403, 'forbidden_role'));
    const red = await data<{ employeeId: string }[]>('attendance.without_cnss', tok(C, 'admin'), { year: y, month: m });
    expect(red.map((r) => r.employeeId)).toContain(brahim);
    expect(red.map((r) => r.employeeId)).not.toContain(ahmed);
    const csv = await data<{ filename: string; csv: string }>('attendance.export', tok(C, 'admin'), { year: y, month: m });
    expect(csv.filename).toBe(`pointage-${y}-${String(m).padStart(2, '0')}.csv`);
    expect(csv.csv.split('\r\n')[0]).toMatch(/^Nom;CIN;N° CNSS/);
    expect(csv.csv).toContain('"Ahmed";"AB123456";"1234567"');
    // workers.list: the day rate with wages.view only.
    const wl = await data<{ id: string; dayRateCentimes: number | null }[]>('workers.list', tok(C, 'admin'), {});
    expect(wl.find((w) => w.id === ahmed)?.dayRateCentimes).toBe(15000);
    const wc = await data<{ id: string; dayRateCentimes: number | null; idNumber: string | null }[]>('workers.list', tok(C, 'checker'), {});
    expect(wc.find((w) => w.id === ahmed)).toMatchObject({ dayRateCentimes: null, idNumber: 'AB123456' });
    expect(await call('workers.list', chief(), {})).toEqual(err(403, 'forbidden_role'));
  });

  it('correct a validated day (PIN, replay), save on a validated sheet refused', async () => {
    const v = await data<SheetView>('attendance.sheet_get', tok(C, 'admin'), {
      projectId: siteA,
      workDate: today,
    });
    const day = v.days.find((d) => d.employeeId === ahmed && d.entry === 'roll_call')!;
    const body = { clientEventId: randomUUID(), dayId: day.id, state: 'demi', reason: 'Parti à midi' };
    // PIN reduction 2026-12-04: a correction asks no PIN (it leaves a reversal row; pay is gated at payroll).
    const id = (await data<{ id: string }>('attendance.day_correct', tok(C, 'admin', false), body)).id;
    expect((await data<{ id: string }>('attendance.day_correct', tok(C, 'admin'), body)).id).toBe(id);
    expect(await call('attendance.day_correct', tok(C, 'admin'), { ...body, clientEventId: randomUUID() })).toEqual(err(409, 'already_reversed'));
    expect(await call('attendance.sheet_save', chief(), { clientEventId: randomUUID(), projectId: siteA, workDate: today, days: [] })).toEqual(
      err(409, 'invalid_transition'),
    );
    const y = Number(today.slice(0, 4));
    const m = Number(today.slice(5, 7));
    const after = await data<MonthRow[]>('attendance.month', tok(C, 'admin'), { year: y, month: m });
    expect(after.find((r) => r.employeeId === ahmed)).toMatchObject({ fullDays: 0, halfDays: 1, grossCentimes: 7500 });
  });

  it('workers.save: CIN / CNSS through the API; the day rate needs wages.edit (checker / chief 403)', async () => {
    expect(await call('workers.save', tok(C, 'rh'), { id: brahim, cnssNumber: '7654321', dayRateCentimes: 12500 })).toEqual({
      status: 200,
      body: { data: { id: brahim } },
    });
    expect(await call('workers.save', tok(C, 'checker'), { id: brahim, trade: 'Maçon' })).toEqual(err(403, 'forbidden_role'));
    expect(await call('workers.save', chief(), { id: brahim, trade: 'Maçon' })).toEqual(err(403, 'forbidden_role'));
  });

  it('site privacy wall and CIN/CNSS masking across attendance.month, attendance.without_cnss, and attendance.export (#94)', async () => {
    const owner = C.as('owner');
    const one = async (sql: string, params: unknown[] = []) => (await t.asUser(owner, (q) => q<{ v: string }>(sql, params)))[0]!.v;
    const salim = await one(`SELECT app.save_employee($1::jsonb)::text AS v`, [
      JSON.stringify({
        display_name: 'Salim SiteB',
        face_photo_path: `file:${randomUUID()}`,
        worker_kind: 'journalier',
        pay_basis: 'jour',
        day_rate_centimes: 10000,
        id_number: 'ZZ998877',
      }),
    ]);
    const nabil = await one(`SELECT app.save_employee($1::jsonb)::text AS v`, [
      JSON.stringify({
        display_name: 'Nabil SiteB',
        face_photo_path: `file:${randomUUID()}`,
        worker_kind: 'journalier',
        pay_basis: 'jour',
        day_rate_centimes: 11000,
        id_number: 'NN112233',
        cnss_number: '7778889',
      }),
    ]);
    const chiefBToken = tokFor(C, chiefB);
    const sheetB = (
      await data<{ id: string }>('attendance.sheet_save', chiefBToken, {
        clientEventId: randomUUID(),
        projectId: siteB,
        workDate: today,
        days: [
          { employeeId: brahim, state: 'demi' },
          { employeeId: salim, state: 'present', overtimeMinutes: 45 },
          { employeeId: nabil, state: 'present' },
        ],
      })
    ).id;
    await data('attendance.sheet_sign', chiefBToken, { clientEventId: randomUUID(), sheetId: sheetB });
    await data('attendance.sheet_validate', tok(C, 'admin'), { sheetId: sheetB });

    const roleId = await one(`SELECT app.create_role('Approver SiteA')::text AS v`);
    // Grant exact permissions directly (bypassing set_role_permissions requires-closure) to test defense-in-depth gates.
    await t.asAdmin((q) =>
      q(
        `INSERT INTO role_permissions (company_id, role_id, permission_code)
         SELECT $1, $2, c FROM unnest($3::text[]) AS c`,
        [C.co.companyId, roleId, ['attendance.approve', 'wages.view']],
      ),
    );
    const scopedUser = await one(`SELECT app.create_member('Appr A', '+212600000975', $1, $2)::text AS v`, [roleId, `file:${randomUUID()}`]);
    await data('chantiers.set_members', tok(C, 'admin'), {
      projectId: siteA,
      members: [
        { userId: C.co.userIds.chef_chantier, role: 'chef' },
        { userId: phone, role: 'lecture' },
        { userId: scopedUser, role: 'lecture' },
      ],
    });
    const scopedTok = tokFor(C, scopedUser);
    const y = Number(today.slice(0, 4));
    const m = Number(today.slice(5, 7));

    type FullMonthRow = MonthRow & {
      displayName: string;
      idNumber: string | null;
      cnssNumber: string | null;
      sites: { projectId: string; name: string; fullDays: number; halfDays: number }[];
    };
    const scopedMonth = await data<FullMonthRow[]>('attendance.month', scopedTok, { year: y, month: m });
    expect(scopedMonth.map((r) => r.employeeId)).toContain(ahmed);
    expect(scopedMonth.map((r) => r.employeeId)).toContain(brahim);
    expect(scopedMonth.map((r) => r.employeeId)).not.toContain(salim);
    expect(scopedMonth.map((r) => r.employeeId)).not.toContain(nabil);
    expect(scopedMonth.every((r) => r.idNumber === null && r.cnssNumber === null)).toBe(true);
    // Brahim has 1 half-day on siteA (12500/2 = 6250) and 1 half-day on hidden siteB -> scoped caller only sees siteA.
    const brahimRow = scopedMonth.find((r) => r.employeeId === brahim)!;
    expect(brahimRow).toMatchObject({ fullDays: 0, halfDays: 1, grossCentimes: 6250 });
    expect(brahimRow.sites).toEqual([expect.objectContaining({ projectId: siteA, halfDays: 1 })]);
    expect(JSON.stringify(scopedMonth)).not.toMatch(/Immeuble Agadir|Salim SiteB|Nabil SiteB|AB123456|1234567|7654321|EE111222|ZZ998877|NN112233|7778889/);

    // Explicit hidden siteB -> empty array.
    expect(await data('attendance.month', scopedTok, { year: y, month: m, projectId: siteB })).toEqual([]);

    // attendance.without_cnss: Youssef (siteA, no CNSS) with idNumber null; NOT ahmed/brahim (have CNSS); NOT salim (hidden siteB).
    const scopedRed = await data<{ employeeId: string; displayName: string; idNumber: string | null; sites: { projectId: string }[] }[]>(
      'attendance.without_cnss',
      scopedTok,
      { year: y, month: m },
    );
    expect(scopedRed.map((r) => r.displayName)).toEqual(['Youssef']);
    expect(scopedRed[0]!.idNumber).toBeNull();
    expect(scopedRed[0]!.sites).toEqual([expect.objectContaining({ projectId: siteA })]);

    // attendance.export: only siteA, zero CIN/CNSS.
    const scopedCsv = await data<{ filename: string; csv: string }>('attendance.export', scopedTok, { year: y, month: m });
    expect(scopedCsv.csv).toContain('Villa Tiznit');
    expect(scopedCsv.csv).toContain('"Ahmed";"";"";');
    expect(scopedCsv.csv).not.toMatch(/Immeuble Agadir|Salim SiteB|Nabil SiteB|AB123456|1234567|7654321|EE111222|ZZ998877|NN112233|7778889/);

    // Authorized admin still sees both sites, salim/nabil, and real CIN/CNSS.
    const adminMonth = await data<FullMonthRow[]>('attendance.month', tok(C, 'admin'), { year: y, month: m });
    expect(adminMonth.find((r) => r.employeeId === ahmed)).toMatchObject({ idNumber: 'AB123456', cnssNumber: '1234567' });
    expect(adminMonth.find((r) => r.employeeId === salim)).toMatchObject({ idNumber: 'ZZ998877', cnssNumber: null, fullDays: 1 });
    expect(adminMonth.find((r) => r.employeeId === brahim)).toMatchObject({ halfDays: 2, grossCentimes: 12500 });
  });
});

it('lets a legacy site phone re-save an existing sheet without expectedRevision and keeps explicit zero strict', async () => {
  const key = { projectId: siteA, workDate: yesterday() };
  const first = { ...key, clientEventId: randomUUID(), days: [{ employeeId: ahmed, state: 'present' }] };
  const { id } = await data<{ id: string }>('attendance.sheet_save', shop(), first);
  const edit = { ...key, clientEventId: randomUUID(), days: [{ employeeId: ahmed, state: 'demi' }] };
  expect(await data('attendance.sheet_save', shop(), edit)).toEqual({ id });
  expect(await data('attendance.sheet_save', shop(), edit)).toEqual({ id });
  for (const expectedRevision of [0, 1]) {
    expect(await call('attendance.sheet_save', shop(), { ...first, clientEventId: randomUUID(), expectedRevision }))
      .toEqual(err(409, 'stale'));
  }
  expect(await data('attendance.sheet_get', shop(), key)).toMatchObject({
    sheet: { id, revision: 2, status: 'brouillon' },
    days: [{ employeeId: ahmed, state: 'demi' }],
  });
});

describe('read-only company (trial ended)', () => {
  it('reads work; save and sign are refused', async () => {
    await t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) - 5 WHERE id = $1`, [C.co.companyId]));
    try {
      expect((await call('attendance.sheet_get', chief(), { projectId: siteA, workDate: today })).status).toBe(200);
      expect((await call('attendance.list', shop(), {})).status).toBe(200);
      expect(
        await call('attendance.sheet_save', chief(), { clientEventId: randomUUID(), projectId: siteA, workDate: yesterday(), days: [] }),
      ).toEqual(err(403, 'account_read_only'));
      expect(await call('attendance.sheet_sign', chief(), { clientEventId: randomUUID(), sheetId: sheet })).toEqual(err(403, 'account_read_only'));
    } finally {
      await t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'active', trial_ends_on = NULL WHERE id = $1`, [C.co.companyId]));
    }
  });
});
