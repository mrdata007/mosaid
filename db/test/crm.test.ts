// 0145 (CR1): CRM — seeded stages and lost reasons, the own-cards rule vs crm.view_all, fields and
// their checks, the drag (server positions), won / lost / reopen, archive, the quote link (created with
// the card's customer, refused without one, never changed later), tags, activities, chatter, the wall.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type Role, type SeededCompany, type SeededPartners } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let pA: SeededPartners;
let pB: SeededPartners;

const as = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}
async function fails(c: UserCtx, sql: string, params: unknown[] = []): Promise<string> {
  try {
    await t.asUser(c, (q) => q(sql, params));
  } catch (e) {
    return (e as Error).message;
  }
  return 'ok';
}
const create = (c: UserCtx, name: string, stage: string | null = null, fields: object = {}, ev: string = crypto.randomUUID()) =>
  val<string>(c, 'SELECT app.opportunity_create_once($1, $2, $3, $4::jsonb)::text AS v', [ev, name, stage, JSON.stringify(fields)]);
const stagesOf = (co: SeededCompany) =>
  t.asAdmin((q) =>
    q<{ id: string; name: string; position: number; is_won: boolean }>(
      'SELECT id::text, name, position, is_won FROM crm_stages WHERE company_id = $1 ORDER BY position',
      [co.companyId],
    ),
  );
const card = async (id: string) =>
  (
    await t.asAdmin((q) =>
      q<Record<string, unknown>>(
        `SELECT o.state, s.name AS stage, o.position, o.won_at IS NOT NULL AS won, o.lost_at IS NOT NULL AS lost,
                o.lost_reason_id::text AS reason, o.lost_note, o.probability_bp, o.archived
           FROM opportunities o JOIN crm_stages s ON s.id = o.stage_id WHERE o.id = $1`,
        [id],
      ),
    )
  )[0]!;
const board = async (co: SeededCompany): Promise<Record<string, string[]>> => {
  const rows = await t.asAdmin((q) =>
    q<{ s: string; name: string; position: number }>(
      `SELECT s.name AS s, o.name, o.position FROM opportunities o JOIN crm_stages s ON s.id = o.stage_id
        WHERE o.company_id = $1 AND NOT o.archived ORDER BY s.position, o.position, o.id`,
      [co.companyId],
    ),
  );
  const out: Record<string, string[]> = {};
  for (const r of rows) (out[r.s] ??= []).push(`${r.position}:${r.name}`);
  return out;
};
const visibleNames = async (c: UserCtx) =>
  (await t.asUser(c, (q) => q<{ name: string }>('SELECT name FROM opportunities ORDER BY name'))).map((r) => r.name);

let S: Record<string, string> = {};
let reasons: string[] = [];

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  pA = await seedPartners(t, A);
  pB = await seedPartners(t, B);
  S = Object.fromEntries((await stagesOf(A)).map((s) => [s.name, s.id]));
  reasons = (
    await t.asUser(as(A, 'ventes'), (q) => q<{ id: string }>('SELECT id::text FROM crm_lost_reasons ORDER BY name'))
  ).map((r) => r.id);
});

afterAll(async () => {
  await t.db.close();
});

describe('seeds and rights', () => {
  it('every company gets Nouveau · Qualifié · Proposition · Gagné and three lost reasons', async () => {
    for (const co of [A, B]) {
      expect((await stagesOf(co)).map((s) => [s.name, s.position, s.is_won])).toEqual([
        ['Nouveau', 1, false],
        ['Qualifié', 2, false],
        ['Proposition', 3, false],
        ['Gagné', 4, true],
      ]);
    }
    const names = await t.asUser(as(A, 'admin'), (q) => q<{ name: string }>('SELECT name FROM crm_lost_reasons ORDER BY name'));
    expect(names.map((r) => r.name)).toEqual(['Nous ne disposons pas de personnes/compétences', 'Pas assez de stock', 'Trop cher']);
  });

  it('templates: admin all three, ventes and rep view + manage, worker / achats nothing', async () => {
    const has = (role: Role, code: string) => val<boolean>(as(A, role), 'SELECT app.has_permission($1) AS v', [code]);
    expect([await has('admin', 'crm.view'), await has('admin', 'crm.view_all'), await has('admin', 'crm.manage')]).toEqual([true, true, true]);
    expect([await has('ventes', 'crm.view'), await has('ventes', 'crm.view_all'), await has('ventes', 'crm.manage')]).toEqual([true, false, true]);
    expect([await has('rep', 'crm.view'), await has('rep', 'crm.view_all'), await has('rep', 'crm.manage')]).toEqual([true, false, true]);
    for (const r of ['worker', 'achats', 'finance', 'magasin'] as const) expect([r, await has(r, 'crm.view')]).toEqual([r, false]);
  });

  it('without crm.view: no stage, no reason, no card; without crm.manage: no write', async () => {
    await create(as(A, 'owner'), 'Visible to the owner');
    for (const tbl of ['crm_stages', 'crm_lost_reasons', 'crm_tags', 'opportunities']) {
      expect([tbl, await val<number>(as(A, 'worker'), `SELECT count(*)::int AS v FROM ${tbl}`)]).toEqual([tbl, 0]);
    }
    expect(await fails(as(A, 'worker'), `SELECT app.opportunity_create_once(gen_random_uuid(), 'X', NULL, '{}'::jsonb)`)).toContain('forbidden_role');
    expect(await fails(as(A, 'finance'), `SELECT app.crm_stage_save(NULL, 'X', false, false)`)).toContain('forbidden_role');
    expect(await fails(as(A, 'worker'), 'SELECT * FROM app.crm_activities()')).toContain('forbidden_role');
  });
});

describe('own cards vs crm.view_all', () => {
  it('a rep sees the cards he created or where he is the salesperson; admin (view_all) sees all', async () => {
    const rep = as(A, 'rep');
    const ventes = as(A, 'ventes');
    const mine = await create(rep, 'Rep card');
    expect(await val<string>(rep, 'SELECT salesperson_user_id::text AS v FROM opportunities WHERE id = $1', [mine])).toBe(A.userIds.rep);
    const theirs = await create(ventes, 'Ventes card');
    const given = await create(ventes, 'Given to rep', null, { salesperson_user_id: A.userIds.rep });
    expect(await visibleNames(rep)).toEqual(['Given to rep', 'Rep card']);
    expect(await visibleNames(ventes)).toEqual(['Given to rep', 'Ventes card']);
    expect(await visibleNames(as(A, 'admin'))).toEqual(expect.arrayContaining(['Given to rep', 'Rep card', 'Ventes card', 'Visible to the owner']));
    // Writes follow the same rule: another rep's card is not_found (no hint it exists).
    expect(await fails(rep, `SELECT app.opportunity_update($1, '{"name": "x"}'::jsonb)`, [theirs])).toContain('not_found');
    expect(await fails(rep, 'SELECT app.opportunity_mark_won($1)', [theirs])).toContain('not_found');
    expect(await fails(rep, 'SELECT app.opportunity_set_stage($1, $2, NULL)', [theirs, S['Qualifié']])).toContain('not_found');
    // The salesperson of a visible card may be changed; the author keeps seeing it.
    await t.asUser(rep, (q) => q(`SELECT app.opportunity_update($1, jsonb_build_object('salesperson_user_id', $2::text))`, [mine, A.userIds.ventes]));
    expect(await visibleNames(rep)).toContain('Rep card');
    expect(await visibleNames(ventes)).toContain('Rep card');
    // The activities helper answers only for visible cards.
    const call = await val<string>(rep, `SELECT id::text AS v FROM app.list_activity_types() WHERE key = 'call'`);
    for (const id of [mine, given]) {
      await t.asUser(rep, (q) => q(`SELECT app.plan_activity('opportunity', $1, $2, 'x', NULL, app.today(), $3, gen_random_uuid())`, [id, call, A.userIds.rep]));
    }
    await t.asUser(ventes, (q) => q(`SELECT app.plan_activity('opportunity', $1, $2, 'y', NULL, app.today(), $3, gen_random_uuid())`, [theirs, call, A.userIds.ventes]));
    const ids = await val<string[]>(rep, 'SELECT array_agg(opportunity_id::text) AS v FROM app.crm_activities()');
    expect(ids.sort()).toEqual([given, mine].sort());
    expect((await val<string[]>(as(A, 'admin'), 'SELECT array_agg(opportunity_id::text) AS v FROM app.crm_activities()')).sort()).toEqual([given, mine, theirs].sort());
  });

  it('a salesperson must be a member of the company', async () => {
    const id = await create(as(A, 'admin'), 'Bad salesperson');
    expect(await fails(as(A, 'admin'), `SELECT app.opportunity_update($1, jsonb_build_object('salesperson_user_id', $2::text))`, [id, B.userIds.ventes])).toContain(
      'not_found',
    );
  });
});

describe('fields', () => {
  it('create + update: contact as text, revenue, probability, stars, close date, source, tags; same event -> same id', async () => {
    const admin = as(A, 'admin');
    const tag = await val<string>(admin, `SELECT app.crm_tag_save(NULL, 'Cuisine', 2)::text AS v`);
    expect(await fails(admin, `SELECT app.crm_tag_save(NULL, 'cuisine', 1)`)).toContain('code_taken');
    const ev = crypto.randomUUID();
    const fields = {
      contact_name: 'Karim Benali',
      partner_name: 'Riad Atlas',
      phone: '+212 600 000 001',
      email: 'Karim@Example.ma',
      city: 'Marrakech',
      expected_revenue_centimes: 4_500_000,
      probability_bp: 3000,
      priority: 2,
      expected_close: '2026-12-15',
      source: 'whatsapp',
      description: 'Cuisine en L',
      tag_ids: [tag, tag],
    };
    const id = await create(admin, 'Cuisine Riad', S['Qualifié'], fields, ev);
    expect(await create(admin, 'Cuisine Riad', S['Qualifié'], fields, ev)).toBe(id);
    expect(await fails(admin, `SELECT app.opportunity_create_once($1, 'Other', NULL, '{}'::jsonb)`, [ev])).toContain('invalid_event');
    const row = (
      await t.asUser(admin, (q) =>
        q<Record<string, unknown>>(
          `SELECT contact_name, partner_name, phone, email, city, expected_revenue_centimes::text AS rev, probability_bp, priority,
                  expected_close::text AS close, source, description, state,
                  (SELECT array_agg(tag_id::text) FROM opportunity_tags WHERE opportunity_id = o.id) AS tags
             FROM opportunities o WHERE id = $1`,
          [id],
        ),
      )
    )[0];
    expect(row).toEqual({
      contact_name: 'Karim Benali',
      partner_name: 'Riad Atlas',
      phone: '+212 600 000 001',
      email: 'karim@example.ma',
      city: 'Marrakech',
      rev: '4500000',
      probability_bp: 3000,
      priority: 2,
      close: '2026-12-15',
      source: 'whatsapp',
      description: 'Cuisine en L',
      state: 'open',
      tags: [tag],
    });
    const bad = [
      '{"priority": 4}',
      '{"probability_bp": 10001}',
      '{"email": "not-an-email"}',
      '{"source": "fax"}',
      '{"unknown_key": 1}',
      '{"name": " "}',
      `{"phone": "${'1'.repeat(41)}"}`,
    ];
    for (const f of bad) expect([f, await fails(admin, 'SELECT app.opportunity_update($1, $2::jsonb)', [id, f])]).toEqual([f, expect.stringContaining('invalid_event')]);
    expect(await fails(admin, `SELECT app.opportunity_update($1, '{"expected_revenue_centimes": -1}'::jsonb)`, [id])).toContain('invalid_amount');
    expect(await fails(admin, `SELECT app.opportunity_update($1, jsonb_build_object('tag_ids', jsonb_build_array(gen_random_uuid())))`, [id])).toContain('not_found');
    await t.asUser(admin, (q) => q(`SELECT app.opportunity_update($1, '{"tag_ids": [], "email": null, "source": null}'::jsonb)`, [id]));
    expect(await val<number>(admin, 'SELECT count(*)::int AS v FROM opportunity_tags WHERE opportunity_id = $1', [id])).toBe(0);
  });

  it('linking a customer needs partners.view and a customer of the company', async () => {
    const id = await create(as(A, 'rep'), 'Rep wants a customer');
    // rep has no partners.view.
    expect(await fails(as(A, 'rep'), `SELECT app.opportunity_update($1, jsonb_build_object('customer_id', $2::text))`, [id, pA.customer])).toContain('forbidden_role');
    const v = await create(as(A, 'ventes'), 'Ventes links');
    expect(await fails(as(A, 'ventes'), `SELECT app.opportunity_update($1, jsonb_build_object('customer_id', $2::text))`, [v, pB.customer])).toContain('not_found');
    await t.asUser(as(A, 'ventes'), (q) => q(`SELECT app.opportunity_update($1, jsonb_build_object('customer_id', $2::text))`, [v, pA.customer]));
    expect(await val<string>(as(A, 'ventes'), 'SELECT customer_id::text AS v FROM opportunities WHERE id = $1', [v])).toBe(pA.customer);
  });
});

describe('the drag and the states', () => {
  it('positions are given by the server; dropping on Gagné wins, dragging out reopens; a lost card does not move', async () => {
    const co = await seedCompany(t, 'Atelier Drag');
    const st = Object.fromEntries((await stagesOf(co)).map((s) => [s.name, s.id]));
    const adm = as(co, 'admin');
    const a = await create(adm, 'a');
    const b = await create(adm, 'b');
    const c = await create(adm, 'c');
    expect(await board(co)).toEqual({ Nouveau: ['1:a', '2:b', '3:c'] });
    await t.asUser(adm, (q) => q('SELECT app.opportunity_set_stage($1, $2, NULL)', [c, st['Nouveau']]));
    expect(await board(co)).toEqual({ Nouveau: ['1:c', '2:a', '3:b'] });
    await t.asUser(adm, (q) => q('SELECT app.opportunity_set_stage($1, $2, NULL)', [a, st['Qualifié']]));
    await t.asUser(adm, (q) => q('SELECT app.opportunity_set_stage($1, $2, $3)', [b, st['Qualifié'], a]));
    expect(await board(co)).toEqual({ Nouveau: ['1:c'], Qualifié: ['1:a', '2:b'] });
    expect(await fails(adm, 'SELECT app.opportunity_set_stage($1, $2, $1)', [a, st['Qualifié']])).toContain('invalid_event');
    expect(await fails(adm, 'SELECT app.opportunity_set_stage($1, $2, $3)', [a, st['Nouveau'], b])).toContain('not_found');
    expect(await fails(adm, 'SELECT app.opportunity_set_stage($1, $2, NULL)', [a, S['Nouveau']])).toContain('not_found');

    await t.asUser(adm, (q) => q('SELECT app.opportunity_set_stage($1, $2, NULL)', [a, st['Gagné']]));
    expect(await card(a)).toMatchObject({ state: 'won', stage: 'Gagné', won: true, probability_bp: 10000 });
    await t.asUser(adm, (q) => q('SELECT app.opportunity_set_stage($1, $2, NULL)', [a, st['Proposition']]));
    expect(await card(a)).toMatchObject({ state: 'open', stage: 'Proposition', won: false });

    const reason = await val<string>(adm, 'SELECT id::text AS v FROM crm_lost_reasons ORDER BY name LIMIT 1');
    await t.asUser(adm, (q) => q(`SELECT app.opportunity_mark_lost($1, $2, 'Budget coupé')`, [b, reason]));
    expect(await fails(adm, 'SELECT app.opportunity_set_stage($1, $2, NULL)', [b, st['Nouveau']])).toContain('invalid_transition');
  });

  it('won / lost / reopen: reason required, already_decided, reopen clears and leaves the won stage', async () => {
    const adm = as(A, 'admin');
    const x = await create(adm, 'State card', S['Proposition']);
    expect(await fails(adm, `SELECT app.opportunity_mark_lost($1, NULL, '')`, [x])).toContain('invalid_event');
    expect(await fails(adm, `SELECT app.opportunity_mark_lost($1, gen_random_uuid(), '')`, [x])).toContain('not_found');
    await t.asUser(adm, (q) => q(`SELECT app.opportunity_mark_lost($1, $2, '  Trop loin  ')`, [x, reasons[0]]));
    expect(await card(x)).toMatchObject({ state: 'lost', lost: true, reason: reasons[0], lost_note: 'Trop loin', probability_bp: 0 });
    expect(await fails(adm, 'SELECT app.opportunity_mark_won($1)', [x])).toContain('already_decided');
    expect(await fails(adm, `SELECT app.opportunity_mark_lost($1, $2, '')`, [x, reasons[0]])).toContain('already_decided');
    await t.asUser(adm, (q) => q('SELECT app.opportunity_reopen($1)', [x]));
    expect(await card(x)).toMatchObject({ state: 'open', lost: false, reason: null, lost_note: '', stage: 'Proposition' });
    expect(await fails(adm, 'SELECT app.opportunity_reopen($1)', [x])).toContain('invalid_transition');

    await t.asUser(adm, (q) => q('SELECT app.opportunity_mark_won($1)', [x]));
    expect(await card(x)).toMatchObject({ state: 'won', stage: 'Gagné', won: true });
    await t.asUser(adm, (q) => q('SELECT app.opportunity_reopen($1)', [x]));
    expect(await card(x)).toMatchObject({ state: 'open', stage: 'Proposition', won: false });

    // An inactive reason is refused.
    const r = await val<string>(adm, `SELECT app.crm_lost_reason_save(NULL, 'Délai', false)::text AS v`);
    expect(await fails(adm, `SELECT app.opportunity_mark_lost($1, $2, '')`, [x, r])).toContain('not_found');
    expect(await fails(adm, `SELECT app.crm_lost_reason_save(NULL, 'trop cher', true)`)).toContain('code_taken');
  });

  it('archive hides nothing by itself (the list filters); only crm.manage + row rule', async () => {
    const id = await create(as(A, 'ventes'), 'Archived card');
    await t.asUser(as(A, 'ventes'), (q) => q('SELECT app.opportunity_archive($1, true)', [id]));
    expect(await card(id)).toMatchObject({ archived: true });
    expect(await fails(as(A, 'rep'), 'SELECT app.opportunity_archive($1, false)', [id])).toContain('not_found');
    await t.asUser(as(A, 'ventes'), (q) => q('SELECT app.opportunity_archive($1, false)', [id]));
    expect(await card(id)).toMatchObject({ archived: false });
  });

  it('stages: add at the end (max 30), rename, reorder needs every stage once', async () => {
    const co = await seedCompany(t, 'Atelier Stages');
    const adm = as(co, 'admin');
    const ids = (await stagesOf(co)).map((s) => s.id);
    const n = await val<string>(adm, `SELECT app.crm_stage_save(NULL, 'Négociation', false, false)::text AS v`);
    expect((await stagesOf(co)).map((s) => [s.name, s.position])).toContainEqual(['Négociation', 5]);
    expect(await fails(adm, 'SELECT app.crm_stages_reorder($1::uuid[])', [ids])).toContain('invalid_event');
    await t.asUser(adm, (q) => q('SELECT app.crm_stages_reorder($1::uuid[])', [[ids[0], ids[1], ids[2], n, ids[3]]]));
    expect((await stagesOf(co)).map((s) => s.name)).toEqual(['Nouveau', 'Qualifié', 'Proposition', 'Négociation', 'Gagné']);
    expect(await fails(adm, `SELECT app.crm_stage_save($1, 'X', false, false)`, [S['Nouveau']])).toContain('not_found');
    // QA M1: stages and lost reasons are company-wide: crm.configure (admin), not a rep / ventes.
    for (const r of ['ventes', 'rep'] as const) {
      expect(await fails(as(co, r), 'SELECT app.crm_stages_reorder($1::uuid[])', [ids])).toContain('forbidden_role');
      expect(await fails(as(co, r), `SELECT app.crm_stage_save($1, 'X', false, true)`, [ids[0]])).toContain('forbidden_role');
      expect(await fails(as(co, r), `SELECT app.crm_lost_reason_save(NULL, 'X', true)`)).toContain('forbidden_role');
    }
    await t.asUser(as(co, 'ventes'), (q) => q(`SELECT app.crm_tag_save(NULL, 'Rep tag', 1)`));
  });
});

describe('the quote link', () => {
  it('needs a customer, is refused on a lost card, links the draft quote, replays, and never changes', async () => {
    const ventes = as(A, 'ventes');
    const id = await create(ventes, 'Quote card');
    expect(await fails(ventes, 'SELECT app.opportunity_create_quote_once(gen_random_uuid(), $1)', [id])).toContain('customer_required');
    await t.asUser(ventes, (q) => q(`SELECT app.opportunity_update($1, jsonb_build_object('customer_id', $2::text))`, [id, pA.customer]));
    const ev = crypto.randomUUID();
    const quote = await val<string>(ventes, 'SELECT app.opportunity_create_quote_once($1, $2)::text AS v', [ev, id]);
    expect(await val<string>(ventes, 'SELECT app.opportunity_create_quote_once($1, $2)::text AS v', [ev, id])).toBe(quote);
    const other = await create(ventes, 'Other card');
    expect(await fails(ventes, 'SELECT app.opportunity_create_quote_once($1, $2)', [ev, other])).toContain('invalid_event');
    const q = (
      await t.asUser(ventes, (x) =>
        x<Record<string, unknown>>('SELECT opportunity_id::text AS o, customer_id::text AS c, status::text AS s FROM quotes WHERE id = $1', [quote]),
      )
    )[0];
    expect(q).toEqual({ o: id, c: pA.customer, s: 'draft' });
    // The link never changes, for any role (app_owner included).
    await expect(t.asAdmin((x) => x('UPDATE quotes SET opportunity_id = NULL WHERE id = $1', [quote]))).rejects.toThrow(/immutable_row/);
    await expect(t.asAdmin((x) => x('UPDATE quotes SET opportunity_id = $2 WHERE id = $1', [quote, other]))).rejects.toThrow(/immutable_row/);
    const plain = await val<string>(ventes, `SELECT app.create_quote($1, '[]'::jsonb)::text AS v`, [pA.customer]);
    await expect(t.asAdmin((x) => x('UPDATE quotes SET opportunity_id = $2 WHERE id = $1', [plain, other]))).rejects.toThrow(/immutable_row/);
    // A lost card makes no quote; a rep without sales.manage makes none.
    await t.asUser(ventes, (x) => x('SELECT app.opportunity_mark_lost($1, $2, NULL)', [id, reasons[1]]));
    expect(await fails(ventes, 'SELECT app.opportunity_create_quote_once(gen_random_uuid(), $1)', [id])).toContain('invalid_transition');
    const repCard = await create(as(A, 'rep'), 'Rep quote');
    expect(await fails(as(A, 'rep'), 'SELECT app.opportunity_create_quote_once(gen_random_uuid(), $1)', [repCard])).toContain('forbidden_role');
  });
});

describe('chatter and activities', () => {
  it('opportunity threads follow the card rule; other types still work', async () => {
    const mine = await create(as(A, 'rep'), 'Chatter card');
    await t.asUser(as(A, 'rep'), (q) => q(`SELECT app.chatter_require('opportunity', $1, true)`, [mine]));
    // A hidden card answers as an unknown one (QA L1); without crm.view: forbidden_role.
    expect(await fails(as(A, 'ventes'), `SELECT app.chatter_require('opportunity', $1, false)`, [mine])).toContain('not_found');
    expect(await fails(as(A, 'worker'), `SELECT app.chatter_require('opportunity', $1, false)`, [mine])).toContain('forbidden_role');
    await t.asUser(as(A, 'admin'), (q) => q(`SELECT app.chatter_require('opportunity', $1, false)`, [mine]));
    expect(await fails(as(B, 'owner'), `SELECT app.chatter_require('opportunity', $1, false)`, [mine])).toContain('not_found');
    // A quote still goes through the previous body.
    expect(await fails(as(A, 'worker'), `SELECT app.chatter_require('customer', $1, false)`, [pA.customer])).toContain('forbidden_role');
    await t.asUser(as(A, 'ventes'), (q) => q(`SELECT app.chatter_require('customer', $1, false)`, [pA.customer]));
    expect(await val<string>(as(A, 'admin'), `SELECT app._chatter_table('opportunity') AS v`).catch(() => 'denied')).toBe('denied');
    expect(await t.asAdmin((q) => q<{ v: string }>(`SELECT app._chatter_table('opportunity') AS v, app._chatter_table('quote') AS w`))).toEqual([
      { v: 'opportunities', w: 'quotes' },
    ]);
  });

  it('activity states: worst planned, next one, mine', async () => {
    const rep = as(A, 'rep');
    const id = await create(rep, 'Activity card');
    const type = await val<string>(rep, `SELECT id::text AS v FROM app.list_activity_types() WHERE key = 'call'`);
    const before = await t.asUser(rep, (q) => q<Record<string, unknown>>('SELECT activity_state FROM app.crm_activities() WHERE opportunity_id = $1', [id]));
    expect(before).toEqual([]);
    await t.asUser(rep, (q) =>
      q(`SELECT app.plan_activity('opportunity', $1, $2, 'Rappeler', NULL, (app.today() - 1), $3, gen_random_uuid())`, [id, type, A.userIds.rep]),
    );
    const after = await t.asUser(rep, (q) =>
      q<Record<string, unknown>>('SELECT activity_state, next_summary, mine FROM app.crm_activities() WHERE opportunity_id = $1', [id]),
    );
    expect(after).toEqual([{ activity_state: 'overdue', next_summary: 'Rappeler', mine: true }]);
  });
});

describe('the company wall', () => {
  it('B sees nothing of A and writes nothing on A', async () => {
    const a = await create(as(A, 'admin'), 'Wall card');
    expect(await visibleNames(as(B, 'owner'))).not.toContain('Wall card');
    expect(await fails(as(B, 'owner'), `SELECT app.opportunity_update($1, '{"name": "x"}'::jsonb)`, [a])).toContain('not_found');
    expect(await fails(as(B, 'owner'), 'SELECT app.opportunity_set_stage($1, $2, NULL)', [a, S['Qualifié']])).toContain('not_found');
    expect(await fails(as(B, 'owner'), 'SELECT app.opportunity_create_quote_once(gen_random_uuid(), $1)', [a])).toContain('not_found');
    expect(await fails(as(B, 'owner'), 'SELECT app.opportunity_create_once(gen_random_uuid(), $1, $2, $3::jsonb)', ['x', S['Nouveau'], '{}'])).toContain(
      'not_found',
    );
    expect(await val<number>(as(B, 'owner'), 'SELECT count(*)::int AS v FROM crm_stages WHERE company_id = $1', [A.companyId])).toBe(0);
  });
});

describe('QA fixes', () => {
  it('H1: the customer name in the card thread needs partners.view', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ p: string | null }>(`SELECT needs_permission AS p FROM chatter_tracked_fields WHERE record_type = 'opportunity' AND column_name = 'customer_id'`),
    );
    expect(rows).toEqual([{ p: 'partners.view' }]);
  });

  it('L1: dropping "after" a hidden card is not_found (no existence oracle)', async () => {
    const hidden = await create(as(A, 'ventes'), 'Hidden after');
    const mine = await create(as(A, 'rep'), 'Rep mover');
    expect(await fails(as(A, 'rep'), 'SELECT app.opportunity_set_stage($1, $2, $3)', [mine, S['Nouveau'], hidden])).toContain('not_found');
  });

  it('L2: a replayed event answers only someone who may see the card', async () => {
    const ev = crypto.randomUUID();
    await create(as(A, 'ventes'), 'Replay card', null, {}, ev);
    expect(await fails(as(A, 'rep'), `SELECT app.opportunity_create_once($1, 'Replay card', NULL, '{}'::jsonb)`, [ev])).toContain('invalid_event');
  });

  it('L4 / L5: an unchanged customer needs no partners.view; a new salesperson must be an active, non-shop member', async () => {
    const id = await create(as(A, 'ventes'), 'Keep customer', null, { customer_id: pA.customer, salesperson_user_id: A.userIds.rep });
    // The rep (no partners.view) re-sends the form with the same customer: accepted.
    await t.asUser(as(A, 'rep'), (q) => q(`SELECT app.opportunity_update($1, jsonb_build_object('customer_id', $2::text, 'city', 'Rabat'))`, [id, pA.customer]));
    const shop = (
      await t.asAdmin((q) => q<{ id: string }>(`SELECT m.user_id::text AS id FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.company_id = $1 AND u.is_shop_account LIMIT 1`, [A.companyId]))
    )[0]?.id;
    if (shop) {
      expect(await fails(as(A, 'admin'), `SELECT app.opportunity_update($1, jsonb_build_object('salesperson_user_id', $2::text))`, [id, shop])).toContain('not_found');
    }
  });
});
