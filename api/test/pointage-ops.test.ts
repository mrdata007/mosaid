// 0105 pointage follow-ups through the API:
//   - workers.propose idNumber: bad shape -> 400 invalid_input (contract) and invalid_event (database);
//     replay; read back in workers.proposals by the office (RH folder readers) only, never by the
//     chief or the site phone; workers.accept without idNumber takes it
//   - attendance.my_sites: the shop session (no sites.view) gets its site; the chief his; the office
//     every open site; another company nothing of ours; no attendance.draft -> 403
//   - plan gate: read-only -> my_sites / proposals read, propose refused (account_read_only);
//     blocked -> account_blocked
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
let phone = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: c.isShop ? null : new Date() } : null;
};
const tokFor = (c: InvoicingCo, userId: string, shop = false) => {
  const k = `${c.co.companyId}.${userId}.${shop}`;
  contexts.set(k, { userId, companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: shop });
  return k;
};
const tok = (c: InvoicingCo, role: Role) => tokFor(c, c.co.userIds[role]);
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
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('carte nationale')]);
const upload = async (token: string, kind = 'drive') => {
  const id = randomUUID();
  const res = await app.inject({
    method: 'POST',
    url: `/v1/files?id=${id}&kind=${kind}`,
    headers: { ...bearer(token), 'content-type': 'application/octet-stream', 'content-length': String(JPEG.length) },
    payload: JPEG,
  });
  if (res.statusCode !== 200) throw new Error(`upload ${res.statusCode} ${res.body}`);
  return id;
};
const chief = () => tok(C, 'chef_chantier');
const shop = () => tokFor(C, phone, true);
const proposeBody = async (idNumber: string | null) => ({
  clientEventId: randomUUID(),
  projectId: siteA,
  displayName: 'Youssef',
  trade: 'Manœuvre',
  facePhotoPath: `file:${await upload(chief(), 'catalog')}`,
  idFileId: await upload(chief()),
  idNumber,
});
type Prop = { id: string; idNumber: string | null; note: string };

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'BTP Errachidia');
  Z = await seedInvoicing(t, 'BTP Midelt');
  const owner = C.as('owner');
  const one = async (sql: string, params: unknown[] = []) => (await t.asUser(owner, (q) => q<{ v: string }>(sql, params)))[0]!.v;
  const phoneRole = await one(`SELECT app.create_role('Tél chantier')::text AS v`);
  await t.asUser(owner, (q) => q(`SELECT app.set_role_permissions($1, '{attendance.draft}')`, [phoneRole]));
  await t.asAdmin(async (q) => {
    await q('UPDATE company_roles SET draft_only = true WHERE id = $1', [phoneRole]);
    phone = (await q<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Tél A', true) RETURNING id::text AS id`))[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [C.co.companyId, phone, phoneRole]);
  });
  dir = mkdtempSync(join(tmpdir(), 'erp-pointage-ops-'));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir, filesMasterKey: parseMasterKey(randomBytes(32).toString('base64'), 't1')! }), sessions: mirrorSessions(sessions) });
  await app.ready();
  siteA = (await data<{ id: string }>('chantiers.create', tok(C, 'admin'), { clientEventId: randomUUID(), name: 'Villa Erfoud', lots: [] })).id;
  siteB = (await data<{ id: string }>('chantiers.create', tok(C, 'admin'), { clientEventId: randomUUID(), name: 'Dispensaire Rissani', lots: [] })).id;
  await data('chantiers.set_members', tok(C, 'admin'), {
    projectId: siteA,
    members: [
      { userId: C.co.userIds.chef_chantier, role: 'chef' },
      { userId: phone, role: 'lecture' },
    ],
  });
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('the CIN typed on the site', () => {
  let proposal = '';

  it('propose with idNumber; bad shape refused; replay; the site never reads it back', async () => {
    const body = await proposeBody('bk 123-456');
    expect(await call('workers.propose', chief(), { ...body, idNumber: '123456' })).toEqual(err(400, 'invalid_input'));
    expect(await call('workers.propose', chief(), { ...body, idNumber: 'ABC1234' })).toEqual(err(400, 'invalid_input'));
    proposal = (await data<{ id: string }>('workers.propose', chief(), body)).id;
    expect((await data<{ id: string }>('workers.propose', chief(), body)).id).toBe(proposal);
    expect(await call('workers.propose', chief(), { ...body, idNumber: 'BK123457' })).toEqual(err(400, 'invalid_event'));
    expect(await call('workers.propose', shop(), { ...body, clientEventId: randomUUID() })).toEqual(err(403, 'forbidden_role'));
    for (const k of [chief(), shop()]) {
      const rows = await data<Prop[]>('workers.proposals', k, {});
      expect(rows.find((r) => r.id === proposal)).toMatchObject({ idNumber: null, note: '' });
      expect(JSON.stringify(rows)).not.toContain('BK123456');
    }
    // Without idNumber (older web build): accepted, nothing stored.
    const plain = await proposeBody(null);
    const { idNumber: _drop, ...noCin } = plain;
    const p2 = (await data<{ id: string }>('workers.propose', chief(), noCin)).id;
    expect((await data<Prop[]>('workers.proposals', tok(C, 'admin'), {})).find((r) => r.id === p2)?.idNumber).toBeNull();
  });

  it('the office (RH folder readers) reads it; accept without idNumber takes it', async () => {
    const rows = await data<Prop[]>('workers.proposals', tok(C, 'admin'), { statuses: ['propose'] });
    expect(rows.find((r) => r.id === proposal)?.idNumber).toBe('BK123456');
    expect(await call('workers.proposals', tok(C, 'rh'), {})).toEqual(err(403, 'forbidden_role'));
    const emp = (await data<{ id: string }>('workers.accept', tok(C, 'admin'), { proposalId: proposal })).id;
    const wl = await data<{ id: string; idNumber: string | null }[]>('workers.list', tok(C, 'rh'), {});
    expect(wl.find((w) => w.id === emp)?.idNumber).toBe('BK123456');
  });

  it('company wall: the other company reads nothing of ours', async () => {
    expect(await data('workers.proposals', tok(Z, 'owner'), {})).toEqual([]);
  });
});

describe('refused worker: keep or delete the CIN', () => {
  const props = () => data<Prop[]>('workers.proposals', tok(C, 'admin'), {});
  it('keep by default; delete on refusal (replay); delete later; no rights; other company', async () => {
    const keep = (await data<{ id: string }>('workers.propose', chief(), await proposeBody('KE123456'))).id;
    expect(await call('workers.reject', tok(C, 'admin'), { proposalId: keep, note: 'Non' })).toEqual({ status: 200, body: { data: { ok: true } } });
    expect((await props()).find((r) => r.id === keep)?.idNumber).toBe('KE123456');
    const del = (await data<{ id: string }>('workers.propose', chief(), await proposeBody('DE123456'))).id;
    const body = { proposalId: del, note: 'Non', deleteIdNumber: true, clientEventId: randomUUID() };
    expect(await call('workers.reject', chief(), body)).toEqual(err(403, 'forbidden_role'));
    expect((await call('workers.reject', tok(C, 'admin'), body)).status).toBe(200);
    expect((await call('workers.reject', tok(C, 'admin'), body)).status).toBe(200);
    expect(await call('workers.reject', tok(C, 'admin'), { ...body, deleteIdNumber: false })).toEqual(err(400, 'invalid_event'));
    expect((await props()).find((r) => r.id === del)?.idNumber).toBeNull();
    // Later: the kept one.
    expect(await call('workers.delete_id_number', shop(), { proposalId: keep })).toEqual(err(403, 'forbidden_role'));
    expect(await call('workers.delete_id_number', chief(), { proposalId: keep })).toEqual(err(403, 'forbidden_role'));
    expect(await call('workers.delete_id_number', tok(Z, 'owner'), { proposalId: keep })).toEqual(err(404, 'not_found'));
    expect((await call('workers.delete_id_number', tok(C, 'admin'), { proposalId: keep })).status).toBe(200);
    expect((await props()).find((r) => r.id === keep)?.idNumber).toBeNull();
    // Not refused yet -> 409.
    const open = (await data<{ id: string }>('workers.propose', chief(), await proposeBody('OP123456'))).id;
    expect(await call('workers.delete_id_number', tok(C, 'admin'), { proposalId: open })).toEqual(err(409, 'invalid_transition'));
  });
});

describe('attendance.my_sites', () => {
  it('shop phone without sites.view: its site; chief: his; office: every open site; others nothing / 403', async () => {
    expect(await call('chantiers.list', shop(), {})).toEqual(err(403, 'forbidden_role'));
    expect(await data('attendance.my_sites', shop(), {})).toEqual([{ projectId: siteA, name: 'Villa Erfoud' }]);
    expect(await data('attendance.my_sites', chief(), {})).toEqual([{ projectId: siteA, name: 'Villa Erfoud' }]);
    const all = await data<{ projectId: string }[]>('attendance.my_sites', tok(C, 'admin'), {});
    expect(all.map((s) => s.projectId).sort()).toEqual([siteA, siteB].sort());
    expect(await data('attendance.my_sites', tok(Z, 'owner'), {})).toEqual([]);
    expect(await call('attendance.my_sites', tok(C, 'worker'), {})).toEqual(err(403, 'forbidden_role'));
  });
});

describe('plan gate', () => {
  const setEnd = (offsetDays: number) =>
    t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + $2::int WHERE id = $1`, [C.co.companyId, offsetDays]));
  const restore = () => t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'active', trial_ends_on = NULL WHERE id = $1`, [C.co.companyId]));

  it('read-only: my_sites and proposals read; propose refused', async () => {
    const body = await proposeBody('RO123456');
    await setEnd(-5);
    try {
      expect((await call('attendance.my_sites', shop(), {})).status).toBe(200);
      expect((await call('workers.proposals', tok(C, 'admin'), {})).status).toBe(200);
      expect(await call('workers.propose', chief(), body)).toEqual(err(403, 'account_read_only'));
    } finally {
      await restore();
    }
  });

  it('blocked: my_sites and propose refused', async () => {
    const body = await proposeBody('BL123456');
    await setEnd(-31);
    try {
      expect(await call('attendance.my_sites', shop(), {})).toEqual(err(403, 'account_blocked'));
      expect(await call('attendance.my_sites', chief(), {})).toEqual(err(403, 'account_blocked'));
      expect(await call('workers.propose', chief(), body)).toEqual(err(403, 'account_blocked'));
    } finally {
      await restore();
    }
  });
});
