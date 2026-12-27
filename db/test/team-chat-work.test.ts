// 1631 chat on the work: who is told of a note, that naming somebody opens nothing to them, what each one is shown, the
// switch, the Marché folder as a record, the phones alerted.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { seedCompany, seedPartners, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let quote = '';
let customer = '';
let folder = '';

const ctx = (c: SeededCompany, role: Role): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId });
const a = (role: Role) => ctx(A, role);
const as = <T = Record<string, unknown>>(c: UserCtx, sql: string, params: unknown[] = []) => t.asUser(c, (q: Db['query']) => q<T>(sql, params));
const admin = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
type Ref = [string, string];
const note = async (c: UserCtx, [type, id]: Ref, body: string, named: Role[] = [], ev = randomUUID()) =>
  (await as<{ v: string }>(c, 'SELECT app.post_note($1, $2, $3, $4, $5::uuid[])::text AS v', [type, id, body, ev, named.map((r) => A.userIds[r])]))[0]!.v;
interface Row { record_type: string; record_id: string; label: string | null; author_name: string; body: string; unread: string; named: boolean }
const work = (c: UserCtx) => as<Row>(c, 'SELECT * FROM app.team_chat_work()');
const state = async (c: UserCtx) => (await as<{ work_unread: string; work_mark: string }>(c, 'SELECT * FROM app.team_chat_work_state()'))[0]!;
const unread = async (c: UserCtx) => Number((await state(c)).work_unread);
const read = (c: UserCtx, [type, id]: Ref) => as(c, 'SELECT app.team_chat_work_read($1, $2)', [type, id]);
const people = async (c: UserCtx, [type, id]: Ref) => (await as<{ user_id: string }>(c, 'SELECT * FROM app.team_chat_work_people($1, $2)', [type, id])).map((r) => r.user_id);
const follows = async (role: Role, [type, id]: Ref) =>
  (await admin('SELECT 1 FROM record_followers WHERE record_type::text = $1 AND record_id = $2 AND user_id = $3', [type, id, A.userIds[role]])).length === 1;
const setSwitch = (c: UserCtx, on: boolean) => as(c, 'SELECT app.set_company_team_chat($1)', [on]);
const strip = (role: Role, code: string) => admin('DELETE FROM role_permissions WHERE role_id = $1 AND permission_code = $2', [A.roleIds[role], code]);
const give = (role: Role, code: string) => admin('INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [A.companyId, A.roleIds[role], code]);
const Q = (): Ref => ['quote', quote];
const C = (): Ref => ['customer', customer];
const F = (): Ref => ['marche_folder', folder];

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  await setSwitch(a('owner'), true);
  await setSwitch(ctx(B, 'owner'), true);
  customer = (await seedPartners(t, A)).customer;
  quote = (await admin<{ id: string }>(`INSERT INTO quotes (company_id, customer_id, prices_include_vat, created_by) VALUES ($1, $2, true, $3) RETURNING id::text AS id`, [A.companyId, customer, A.userIds.owner]))[0]!.id;
  folder = (await as<{ v: string }>(a('owner'), `SELECT app.marche_folder_save_once($1, NULL, $2::jsonb)::text AS v`, [randomUUID(), JSON.stringify({ code: 'D-7', title: 'Lycée Fès', customer_id: customer })]))[0]!.v;
  for (const code of ['sales.view', 'partners.view', 'chatter.post', 'team_chat.use']) for (const role of ['ventes', 'finance'] as const) await give(role, code);
  for (const code of ['chatter.post', 'team_chat.use']) await give('rh', code);
  for (const code of ['sales.view', 'contracts.view']) await strip('rh', code);
  for (const role of ['ventes', 'finance'] as const) await strip(role, 'contracts.view');
});
afterAll(async () => {
  await t.db.close();
});

describe('who is told', () => {
  it('the person named; the author and the person named follow from then on, so the answer comes back', async () => {
    await note(a('ventes'), Q(), '@Finance le prix est bon ?', ['finance']);
    expect(await work(a('finance'))).toMatchObject([{ record_type: 'quote', record_id: quote, label: 'Client 1', body: '@Finance le prix est bon ?', named: true }]);
    expect(await unread(a('finance'))).toBe(1);
    expect(await unread(a('ventes'))).toBe(0); // one's own note
    expect([await follows('ventes', Q()), await follows('finance', Q()), await follows('owner', Q())]).toEqual([true, true, false]);
    await note(a('finance'), Q(), 'Oui');
    expect(await work(a('ventes'))).toMatchObject([{ body: 'Oui', named: false }]);
    expect(await unread(a('owner'))).toBe(0);
  });

  it('naming somebody who may not open the record tells them nothing and opens nothing; they are not offered', async () => {
    const offered = await people(a('ventes'), Q());
    expect(offered).toContain(A.userIds.finance);
    for (const no of ['ventes', 'rh', 'worker', 'driver'] as const) expect(offered, no).not.toContain(A.userIds[no]);
    await note(a('ventes'), Q(), '@RH regarde', ['rh', 'worker']);
    expect(await unread(a('rh'))).toBe(0);
    expect(await work(a('rh'))).toEqual([]);
    expect([await follows('rh', Q()), await follows('worker', Q())]).toEqual([false, false]);
    expect(await admin('SELECT 1 FROM record_note_tells WHERE user_id = ANY ($1::uuid[])', [[A.userIds.rh, A.userIds.worker]])).toEqual([]);
  });

  it('asking what a colleague may open leaves the session as it was, a refusal included', async () => {
    const rows = await t.asUser(a('ventes'), async (q) => {
      const read = async () => (await q<{ u: string; d: string }>(`SELECT app.current_user_id()::text AS u, app.current_device_id()::text AS d`))[0];
      const before = await read();
      await q('SELECT app.post_note($1, $2, $3, $4, $5::uuid[])', ['quote', quote, 'x', randomUUID(), [A.userIds.rh, A.userIds.finance]]);
      return [before, await read()];
    });
    expect(rows[1]).toEqual(rows[0]);
    expect(rows[1]).toMatchObject({ u: A.userIds.ventes });
  });

  it('the same note sent twice is one note, told once; more than 20 names are refused', async () => {
    await read(a('finance'), Q());
    const ev = randomUUID();
    expect(await note(a('ventes'), Q(), 'deux fois', ['finance'], ev)).toBe(await note(a('ventes'), Q(), 'deux fois', ['finance'], ev));
    expect(await unread(a('finance'))).toBe(1);
    await expect(as(a('ventes'), 'SELECT app.post_note($1, $2, $3, $4, $5::uuid[])', ['quote', quote, 'x', randomUUID(), Array.from({ length: 21 }, () => randomUUID())])).rejects.toThrow('invalid_event');
  });
});

describe('what one is shown', () => {
  it('read: the count goes; a new note: it comes back and the mark moves; a deleted one is not counted', async () => {
    await read(a('finance'), Q());
    const before = await state(a('finance'));
    expect(Number(before.work_unread)).toBe(0);
    const id = await note(a('ventes'), Q(), 'encore');
    const after = await state(a('finance'));
    expect(Number(after.work_unread)).toBe(1);
    expect(after.work_mark).not.toBe(before.work_mark);
    await as(a('ventes'), 'SELECT app.delete_note($1)', [id]);
    expect(await unread(a('finance'))).toBe(0);
    expect((await work(a('finance')))[0]!.body).not.toBe('encore');
  });

  it('somebody who loses the right to the record no longer sees the line nor its count', async () => {
    await note(a('ventes'), Q(), 'confidentiel', ['finance']);
    await note(a('ventes'), C(), 'client', ['finance']);
    expect(await unread(a('finance'))).toBe(2);
    await strip('finance', 'sales.view');
    expect((await work(a('finance'))).map((r) => r.record_type)).toEqual(['customer']);
    expect(await unread(a('finance'))).toBe(1);
    await give('finance', 'sales.view');
    expect(await unread(a('finance'))).toBe(2);
  });

  it('another company sees nothing and cannot write there', async () => {
    const b = ctx(B, 'owner');
    expect(await work(b)).toEqual([]);
    await expect(people(b, Q())).rejects.toThrow('not_found');
    await expect(as(b, 'SELECT app.post_note($1, $2, $3, $4, $5::uuid[])', ['quote', quote, 'x', randomUUID(), [A.userIds.ventes]])).rejects.toThrow('not_found');
  });

  it('switch off: notes work as before, tell nobody and make nobody follow; on again: what was told is still there', async () => {
    const had = await unread(a('finance'));
    await setSwitch(a('owner'), false);
    await note(a('owner'), Q(), 'sans messages', ['finance']);
    expect(await follows('owner', Q())).toBe(false);
    expect(await unread(a('finance'))).toBe(0);
    await expect(work(a('finance'))).rejects.toThrow('team_chat_off');
    await setSwitch(a('owner'), true);
    expect(await unread(a('finance'))).toBe(had);
  });
});

describe('a Marché folder', () => {
  it('contracts.view opens its notes, nobody else is offered or told; its name is in the list', async () => {
    await expect(as(a('ventes'), `SELECT app.chatter_require('marche_folder', $1, false)`, [folder])).rejects.toThrow('forbidden_role');
    expect(await people(a('owner'), F())).not.toContain(A.userIds.ventes);
    await give('finance', 'contracts.view');
    await note(a('owner'), F(), 'Attention au délai', ['ventes', 'finance']);
    expect((await work(a('ventes'))).map((r) => r.record_type)).not.toContain('marche_folder');
    const mine = (await work(a('finance'))).find((r) => r.record_type === 'marche_folder');
    expect(mine).toMatchObject({ record_id: folder, label: 'D-7 - Lycée Fès', named: true });
  });

  it('a project that is no folder is refused; so is every folder while the construction pack is off', async () => {
    const plain = (await admin<{ id: string }>(`INSERT INTO projects (company_id, number, year, name, photo_path, created_by) VALUES ($1, 9001, 2026, 'Simple projet', 'test/p.jpg', $2) RETURNING id::text AS id`, [A.companyId, A.userIds.owner]))[0]!.id;
    await expect(as(a('owner'), `SELECT app.chatter_require('marche_folder', $1, false)`, [plain])).rejects.toThrow('not_found');
    const before = await unread(a('finance'));
    await admin('UPDATE companies SET construction_pack = false WHERE id = $1', [A.companyId]);
    expect((await work(a('finance'))).map((r) => r.record_type)).not.toContain('marche_folder');
    expect(await unread(a('finance'))).toBe(before - 1);
    await expect(as(a('owner'), `SELECT app.chatter_require('marche_folder', $1, false)`, [folder])).rejects.toThrow('not_found');
    await admin('UPDATE companies SET construction_pack = true WHERE id = $1', [A.companyId]);
  });
});

describe('the phone', () => {
  const rings = (c: UserCtx, id: string) => as<{ named: boolean; record_id: string; author_name: string }>(c, 'SELECT * FROM app.team_chat_work_alerts($1)', [id]);
  it('rings the people told who have not read, once a minute at most for a record; only the author may ask', async () => {
    await as(a('finance'), 'SELECT app.team_chat_push_on($1, $2, $3, $4)', ['https://fcm.googleapis.com/fcm/send/finance-0123456789', 'B'.repeat(87), 'a'.repeat(22), 'fr']);
    await read(a('finance'), Q());
    const n1 = await note(a('ventes'), Q(), 'secret 4821', ['finance']);
    await expect(rings(a('owner'), n1)).rejects.toThrow('not_found');
    await expect(rings(ctx(B, 'owner'), n1)).rejects.toThrow('not_found');
    const got = await rings(a('ventes'), n1);
    expect(got).toMatchObject([{ named: true, record_id: quote }]);
    expect(JSON.stringify(got)).not.toContain('4821');
    expect(await rings(a('ventes'), n1)).toEqual([]);
    expect(await rings(a('ventes'), await note(a('ventes'), Q(), 'deux'))).toEqual([]);
    await admin(`UPDATE record_note_tells SET alerted_at = alerted_at - interval '2 minutes'`);
    expect(await rings(a('ventes'), await note(a('ventes'), Q(), 'trois'))).toMatchObject([{ named: false }]);
    const n4 = await note(a('ventes'), Q(), 'quatre');
    await read(a('finance'), Q());
    expect(await rings(a('ventes'), n4)).toEqual([]);
  });
});
