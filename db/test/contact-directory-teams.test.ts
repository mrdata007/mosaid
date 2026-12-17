import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let a: SeededCompany;
let b: SeededCompany;
const as = (co: SeededCompany, role: Role = 'owner'): UserCtx =>
  ({ companyId: co.companyId, userId: co.userIds[role], deviceId: co.deviceId });
const val = async <T>(ctx: UserCtx, sql: string, params: unknown[] = []) => {
  const rows = await t.asUser(ctx, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
};
beforeAll(async () => {
  t = await createTestDb();
  a = await seedCompany(t, 'TEST directory A');
  b = await seedCompany(t, 'TEST directory B');
});
afterAll(async () => { await t?.db.close(); });

type Entry = { id: string; revision: number; active: boolean; name: string; details: Record<string, unknown> };
type Target = { id: string; revision: number };
const list = (ctx: UserCtx) => val<Entry[]>(ctx, 'SELECT app.contact_directory_list() AS v');
const save = (ctx: UserCtx, name: string, details: object, target?: Target, event = randomUUID(), active = true) =>
  val<string>(ctx, 'SELECT app.contact_directory_save($1, $2, $3, $4::jsonb)::text AS v',
    [event, target?.id ?? null, target?.revision ?? null, JSON.stringify({ name, details, active })]);
const tag = { kind: 'tag', color: 3 };
const country = { kind: 'country', code: 'MA' };
const blank = { tagIds: [], titleId: null, industryId: null, countryId: null, regionId: null, bankId: null };
const classify = (ctx: UserCtx, kind: string, id: string, values: object, revision: number | null = null, event = randomUUID()) =>
  val(ctx, 'SELECT app.contact_classification_save($1, $2, $3, $4, $5::jsonb) AS v', [event, kind, id, revision, JSON.stringify(values)]);
const get = (ctx: UserCtx, kind: string, id: string) =>
  val(ctx, 'SELECT app.contact_classification_get($1, $2) AS v', [kind, id]);

describe('Company directory', () => {
  it('checks rights even on a replay and detects both stale and repeated changes', async () => {
    const owner = as(a);
    const event = randomUUID();
    const id = await save(owner, 'Fidèle', tag, undefined, event);
    expect(await save(owner, 'Fidèle', tag, undefined, event)).toBe(id);
    await expect(save(owner, 'Different', tag, undefined, event)).rejects.toThrow('invalid_event');
    await expect(save(as(a, 'worker'), 'Fidèle', tag, undefined, event)).rejects.toThrow('forbidden_role');
    await expect(list(as(a, 'worker'))).rejects.toThrow('forbidden_role');
    await expect(save(owner, 'fidèle', tag)).rejects.toThrow('code_taken');
    const old = { id, revision: 1 };
    expect(await save(owner, 'Fidèle', tag, old, randomUUID(), false)).toBe(id);
    await expect(save(owner, 'Renamed', tag, old)).rejects.toThrow('stale');
    expect((await list(owner)).filter((e) => e.id === id)).toEqual([
      { id, name: 'Fidèle', details: tag, active: false, revision: 2 },
    ]);
    expect((await list(as(b))).some((e) => e.id === id)).toBe(false);
    await expect(save(as(b), 'Foreign', tag, { id, revision: 2 })).rejects.toThrow('not_found');
    expect(await save(as(b), 'Fidèle', tag)).not.toBe(id);
  });

  it('validates details in SQL, rejecting foreign data, malformed codes and account fields', async () => {
    const foreign = await save(as(b), 'Pays TEST', country);
    for (const details of [
      { kind: 'region', countryId: foreign, code: 'AB' },
      { kind: 'country_group', countryIds: [foreign] },
      { kind: 'bank', bic: 'TESTMA00', countryId: foreign },
      { kind: 'tag', color: 12 },
      { kind: 'country', code: '1!' },
      { kind: 'bank', bic: null, countryId: foreign, rib: 'TEST' },
    ]) {
      await expect(save(as(a), 'Invalid TEST', details)).rejects.toThrow('invalid_input');
    }
  });

  it('associates all seven catalogues without changing approved identity or sharing rows between partners', async () => {
    const owner = as(a);
    const { customer, supplier } = await seedPartners(t, a);
    const countryId = await save(owner, 'Maroc', country);
    const other = await save(owner, 'Sénégal', { kind: 'country', code: 'SN' });
    const region = { kind: 'region', countryId, code: 'RAB' };
    const regionId = await save(owner, 'Rabat', region);
    const tagId = await save(owner, 'Salon', tag);
    const titleId = await save(owner, 'Docteur', { kind: 'title', abbreviation: 'Dr' });
    const industryId = await save(owner, 'Bois', { kind: 'industry', fullName: 'Industrie du bois' });
    const bankId = await save(owner, 'TEST Bank', { kind: 'bank', countryId, bic: 'TESTMA01' });
    const group = { kind: 'country_group', countryIds: [countryId] };
    const groupId = await save(owner, 'TEST local', group);
    const data = { countryId, regionId, tagIds: [tagId], titleId, industryId, bankId };
    const event = randomUUID();
    await classify(owner, 'customer', customer, data, null, event);
    await classify(owner, 'customer', customer, data, null, event);
    expect(await get(owner, 'customer', customer)).toEqual({ revision: 1, classification: data });
    expect(await get(owner, 'supplier', supplier)).toEqual({ revision: null, classification: blank });
    expect((await list(owner)).find((e) => e.id === groupId)?.details).toEqual(group);
    await expect(classify(owner, 'supplier', supplier, { ...data, countryId: other })).rejects.toThrow('invalid_input');
    await expect(classify(owner, 'supplier', supplier, { ...data, tagIds: [bankId] })).rejects.toThrow('invalid_input');
    await expect(classify(owner, 'supplier', supplier, { ...data, tagIds: [tagId, tagId] })).rejects.toThrow('invalid_input');
    await expect(classify(owner, 'customer', customer, blank)).rejects.toThrow('stale');
    await expect(classify(as(b), 'supplier', supplier, data)).rejects.toThrow('not_found');
    await expect(get(as(b), 'customer', customer)).rejects.toThrow('not_found');
    await expect(save(owner, 'Maroc', country, { id: countryId, revision: 1 }, randomUUID(), false)).rejects.toThrow('invalid_transition');
    await classify(owner, 'supplier', supplier, data);
    const sales = as(a, 'ventes');
    expect(await get(sales, 'customer', customer)).toEqual({ revision: 1, classification: data });
    await expect(get(sales, 'supplier', supplier)).rejects.toThrow('forbidden_role');
    await expect(classify(sales, 'supplier', supplier, blank, 1)).rejects.toThrow('forbidden_role');
    await classify(owner, 'customer', customer, blank, 1);
    expect(await get(owner, 'supplier', supplier)).toEqual({ revision: 1, classification: data });
    expect(await get(owner, 'customer', customer)).toEqual({ revision: 2, classification: blank });
    expect(await val(owner, "SELECT app.text_check_status('customer', $1) AS v", [customer])).toBe('approved');
  });
});

type Roster = {
  teams: { id: string; name: string; active: boolean; revision: number; openCount: number; memberIds: string[] }[];
  members: { userId: string; displayName: string; eligible: boolean }[];
};
const roster = (ctx: UserCtx) => val<Roster>(ctx, 'SELECT app.crm_teams_list() AS v');
const saveTeam = (ctx: UserCtx, team: object, target?: Target, event = randomUUID()) =>
  val<string>(ctx, 'SELECT app.crm_team_save($1, $2, $3, $4::jsonb)::text AS v',
    [event, target?.id ?? null, target?.revision ?? null, JSON.stringify(team)]);
const opportunity = (ctx: UserCtx, name: string) =>
  val<string>(ctx, "SELECT app.opportunity_create_once($1, $2, NULL, '{}'::jsonb)::text AS v", [randomUUID(), name]);
const visible = (ctx: UserCtx, id: string) =>
  val<boolean>(ctx, 'SELECT EXISTS(SELECT 1 FROM public.opportunities WHERE id = $1) AS v', [id]);

describe('Internal CRM teams', () => {
  it('counts open sales opportunities without widening visibility or changing the salesperson', async () => {
    const owner = as(a);
    const sales = as(a, 'ventes');
    const rep = as(a, 'rep');
    const one = await opportunity(sales, 'TEST sales');
    const two = await opportunity(rep, 'TEST rep');
    await opportunity(owner, 'TEST outside team');
    const team = { name: 'TEST North', active: true, leaderId: sales.userId, memberIds: [sales.userId, rep.userId] };
    const event = randomUUID();
    expect(await visible(rep, one)).toBe(false);
    const id = await saveTeam(owner, team, undefined, event);
    expect(await saveTeam(owner, team, undefined, event)).toBe(id);
    await expect(saveTeam(owner, { ...team, name: 'Changed' }, undefined, event)).rejects.toThrow('invalid_event');
    await expect(saveTeam(rep, team, undefined, event)).rejects.toThrow('forbidden_role');
    expect(await visible(rep, one)).toBe(false);
    expect(await visible(sales, two)).toBe(false);
    expect(await val(owner, 'SELECT salesperson_user_id::text AS v FROM public.opportunities WHERE id = $1', [one])).toBe(sales.userId);
    const readTeam = async () => (await roster(owner)).teams.find((row) => row.id === id);
    expect(await readTeam()).toMatchObject({ id, revision: 1, openCount: 2 });
    await t.asUser(sales, (q) => q('SELECT app.opportunity_archive($1, true)', [one]));
    expect((await readTeam())?.openCount).toBe(1);
    await t.asUser(rep, (q) => q('SELECT app.opportunity_mark_won($1)', [two]));
    expect((await readTeam())?.openCount).toBe(0);
    const initial = { id, revision: 1 };
    await saveTeam(owner, { ...team, active: false }, initial);
    expect(await readTeam()).toMatchObject({ active: false, revision: 2 });
    await expect(saveTeam(owner, team, initial)).rejects.toThrow('stale');
    expect((await roster(as(b))).teams.some((row) => row.id === id)).toBe(false);
    await expect(roster(sales)).rejects.toThrow('forbidden_role');
  });

  it('refuses foreign members, members without CRM, duplicate members and leaders outside the roster', async () => {
    const owner = as(a);
    const sales = a.userIds.ventes;
    const base = { name: 'TEST Invalid', active: true, leaderId: sales };
    for (const memberIds of [[sales, b.userIds.ventes], [sales, a.userIds.worker], [sales, sales], [a.userIds.rep], []]) {
      await expect(saveTeam(owner, { ...base, memberIds })).rejects.toThrow('invalid_input');
    }
    const { members } = await roster(owner);
    expect(members).toContainEqual(expect.objectContaining({ userId: sales, eligible: true }));
    expect(members.some((m) => m.userId === b.userIds.ventes || m.userId === a.userIds.worker)).toBe(false);
    expect(members.every((member) => Object.keys(member).sort().join(',') === 'displayName,eligible,userId')).toBe(true);
  });
});
