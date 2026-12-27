// 0045 chatter (W12a): the wall (chatter_require), no app_user privilege on the tables, tracking
// without leaks, idempotent sends, activities, note deletion rules, keyset paging, templates.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { seedCatalog, seedCompany, seedPartners, seedProduction, type Role, type SeededCatalog, type SeededCompany, type SeededProduction } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let cat: SeededCatalog;
let prod: SeededProduction;
let customer = '';
let quote = '';

const ctx = (c: SeededCompany, role: Role): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId });
const as = <T = Record<string, unknown>>(c: UserCtx, sql: string, params: unknown[] = []) => t.asUser(c, (q: Db['query']) => q<T>(sql, params));
const one = async <T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await as<{ v: T }>(c, sql, params))[0]!.v;
const owner = () => ctx(A, 'owner');

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  cat = await seedCatalog(t, A.companyId);
  prod = await seedProduction(t, A.companyId);
  customer = (await seedPartners(t, A)).customer;
  quote = await one<string>(owner(), `SELECT app.create_quote($1, $2::jsonb)::text AS v`, [
    customer,
    JSON.stringify([{ description: 'Pose', qty: 1, unit_price_centimes: 1000, vat_rate_bp: 2000 }]),
  ]);
});
afterAll(async () => {
  await t.db.close();
});

const note = (c: UserCtx, type: string, id: string, body: string, ev = randomUUID()) =>
  one<string>(c, 'SELECT app.post_note($1, $2, $3, $4)::text AS v', [type, id, body, ev]);
const todo = async (c: SeededCompany) => (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM activity_types WHERE company_id = $1 AND key = 'todo'`, [c.companyId])))[0]!.id;
const thread = (c: UserCtx, type: string, id: string, limit = 50, before: [string, string] | null = null, q: string | null = null) =>
  as<{ item_id: string; kind: string; at: string; at_text: string; body: string | null; label_key: string | null; old_value: string | null; new_value: string | null }>(
    c,
    'SELECT * FROM app.record_thread($1, $2, $3, $4, $5, $6)',
    [type, id, before?.[0] ?? null, before?.[1] ?? null, limit, q],
  );

// Every app.* function taking a record type, with a call for a given (type, id). Enumerated from
// pg_proc in the test below so that a new chatter function cannot be forgotten.
const CALLS: Record<string, (type: string, id: string) => [string, unknown[]]> = {
  chatter_require: (ty, id) => ['SELECT app.chatter_require($1, $2, false)', [ty, id]],
  post_note: (ty, id) => ['SELECT app.post_note($1, $2, $3, $4)', [ty, id, 'x', randomUUID()]],
  plan_activity: (ty, id) => ['SELECT app.plan_activity($1, $2, $3, $4, $5, current_date, $6, $7)', [ty, id, randomUUID(), 's', '', A.userIds.owner, randomUUID()]],
  record_activities: (ty, id) => ['SELECT * FROM app.record_activities($1, $2)', [ty, id]],
  add_follower: (ty, id) => ['SELECT app.add_follower($1, $2, $3)', [ty, id, A.userIds.owner]],
  remove_follower: (ty, id) => ['SELECT app.remove_follower($1, $2, $3)', [ty, id, A.userIds.owner]],
  follow: (ty, id) => ['SELECT app.follow($1, $2)', [ty, id]],
  unfollow: (ty, id) => ['SELECT app.unfollow($1, $2)', [ty, id]],
  record_followers: (ty, id) => ['SELECT * FROM app.record_followers($1, $2)', [ty, id]],
  chatter_summary: (ty, id) => ['SELECT * FROM app.chatter_summary($1, $2)', [ty, id]],
  record_thread: (ty, id) => ['SELECT * FROM app.record_thread($1, $2, NULL, NULL, 10, NULL)', [ty, id]],
};
// record_activity_state returns no content (design §5): it only filters on the caller's company.
// _chatter_visible is the wall itself (chatter_require in an exception block, 0046).
// record_activity_states (0057): set-based list read, checks the See code once and returns no row for
// an unknown / other-company id instead of not_found (test/list-activity-states.test.ts).
// Drive (0064): the record type is a document's LINK, checked by app._drive_check_link (=
// chatter_require read side) and app.drive_doc_visible (= _chatter_visible); test/drive-rights.test.ts.
const NO_WALL = new Set([
  // 1631: internal (revoked from app_user), each one runs the wall itself (_chatter_visible); the next two hold the wall of
  // Messages too (company switch, office staff) and are tested with it in team-chat-work.test.ts.
  '_chatter_label', '_work_open', '_chatter_visible_to', 'team_chat_work_people', 'team_chat_work_read',
  'record_activity_state', 'record_activity_states', '_chatter_table', '_chatter_visible',
  '_drive_check_link', 'drive_create_document_once', 'drive_doc_visible', 'drive_link_document',
  // 0101: internal keep rule of the bin / purge (no grant to app_user, reads no chatter)
  '_drive_doc_keep',
  // 0107: the state word of a linked record, for the document reads (NULL for another company, no wall needed)
  'drive_linked_state',
  // 0107: whether a cancelled record's document may be deleted (false for another company, no wall needed)
  'drive_doc_deletable',
  // 0145: the previous bodies, renamed and wrapped by app.chatter_require / app._chatter_table (which
  // CALLS test); revoked from app_user, called only by the wrappers.
  '_chatter_require_before_crm', '_chatter_table_before_crm',
  // F2: private tier check called after authorization. It takes no record ID and reads no chatter.
  '_require_plan_record_write',
  // 1254: internal RH/identity Drive helper called by portal share wall & trigger; revoked from app_user, reads no chatter.
  '_drive_doc_is_rh_or_identity',
  // 1310: the AI filing proposal; the record type is the proposed LINK, checked by app._chatter_visible (the wall) after
  // the document's own visibility (unknown / other company -> not_found); api/test/mcp-draft-stock-tools.test.ts.
  'ai_draft_filing_propose',
]);
/** record_activity_state is no longer executable by app_user (0046): read it as the admin in a context. */
const actState = (c: UserCtx, id = quote) =>
  t.asAdmin(async (q) => {
    await q(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)`, [c.userId, c.companyId]);
    return (await q<{ v: string }>('SELECT app.record_activity_state($1, $2) AS v', ['quote', id]))[0]!.v;
  });
const READS = new Set(['chatter_require', 'record_activities', 'record_followers', 'chatter_summary', 'record_thread']);

describe('0045 the wall', () => {
  it('every app.* function taking a record type is in CALLS (or NO_WALL)', async () => {
    const fns = await t.asAdmin((q) =>
      q<{ name: string }>(`SELECT DISTINCT p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                            WHERE n.nspname = 'app' AND 'app.chatter_record_type'::regtype = ANY (p.proargtypes::regtype[]) ORDER BY 1`),
    );
    expect(fns.map((f) => f.name).filter((n) => !NO_WALL.has(n)).sort()).toEqual(Object.keys(CALLS).sort());
  });

  it("company B (or an unknown id) -> not_found on every function; B's quote never shows in A", async () => {
    for (const [name, call] of Object.entries(CALLS)) {
      for (const id of [quote, randomUUID()]) {
        const [sql, params] = call('quote', id);
        await expect(as(ctx(B, 'owner'), sql, params), `${name} ${id === quote ? 'B on A' : 'unknown'}`).rejects.toThrow('not_found');
      }
    }
  });

  it('without the See code (worker on a quote) -> forbidden_role on every function', async () => {
    for (const [name, call] of Object.entries(CALLS)) {
      const [sql, params] = call('quote', quote);
      await expect(as(ctx(A, 'worker'), sql, params), name).rejects.toThrow('forbidden_role');
    }
  });

  it('See without chatter.post (office): reads work, every write -> forbidden_role; worker (draft-only) cannot post on an item', async () => {
    for (const [name, call] of Object.entries(CALLS)) {
      const [sql, params] = call('quote', quote);
      if (READS.has(name)) await as(ctx(A, 'office'), sql, params);
      else await expect(as(ctx(A, 'office'), sql, params), name).rejects.toThrow('forbidden_role');
    }
    await expect(note(ctx(A, 'worker'), 'item', cat.wood, 'x')).rejects.toThrow('forbidden_role');
  });

  it('payment: an unknown id -> not_found before any permission check (direction rule is in chatter_require)', async () => {
    // achats holds supplier_payments.view-free purchase codes only; the record does not exist -> not_found first.
    await expect(as(ctx(A, 'achats'), 'SELECT app.chatter_require($1, $2, false)', ['payment', randomUUID()])).rejects.toThrow('not_found');
  });

  it('app_user has no privilege on the four tables (plain SELECT / INSERT refused)', async () => {
    for (const tb of ['record_notes', 'activity_types', 'record_activities', 'record_followers', 'chatter_tracked_fields']) {
      await expect(as(owner(), `SELECT 1 FROM public.${tb}`), tb).rejects.toThrow(/permission denied/);
    }
    await expect(
      as(owner(), `INSERT INTO public.record_notes (company_id, record_type, record_id, kind, author_user_id, body) VALUES ($1, 'quote', $2, 'note', $3, 'x')`, [
        A.companyId,
        quote,
        A.userIds.owner,
      ]),
    ).rejects.toThrow(/permission denied/);
  });
  it('F2: app_user cannot call the private record plan check', async () => {
    await expect(as(owner(), "SELECT app._require_plan_record_write('product')"))
      .rejects.toMatchObject({ code: '42501' });
  });
});

describe('0045 notes', () => {
  it('same client_event_id twice -> one note; empty or too long -> invalid_event; <script> comes back as the same text', async () => {
    const ev = randomUUID();
    const a = await note(ctx(A, 'ventes'), 'quote', quote, '  Rappeler le client  ', ev);
    const b = await note(ctx(A, 'ventes'), 'quote', quote, 'autre texte', ev);
    expect(b).toBe(a);
    await expect(note(ctx(A, 'ventes'), 'quote', quote, '   ')).rejects.toThrow('invalid_event');
    await expect(note(ctx(A, 'ventes'), 'quote', quote, 'x'.repeat(4001))).rejects.toThrow('invalid_event');
    expect(await note(ctx(A, 'ventes'), 'quote', quote, 'y'.repeat(4000))).toBeTruthy();
    const html = '<script>alert(1)</script><b>gras</b>';
    const id = await note(ctx(A, 'ventes'), 'quote', quote, html);
    const items = await thread(owner(), 'quote', quote);
    expect(items.find((i) => i.item_id === id)?.body).toBe(html);
    expect(items.find((i) => i.item_id === a)?.body).toBe('Rappeler le client');
  });

  it('delete: author within 24 h ok; another person refused; owner ok; author after 24 h refused; activity_done never', async () => {
    const mine = await note(ctx(A, 'ventes'), 'quote', quote, 'à effacer');
    await expect(as(ctx(A, 'finance'), 'SELECT app.delete_note($1)', [mine])).rejects.toThrow('forbidden_role');
    await as(ctx(A, 'ventes'), 'SELECT app.delete_note($1)', [mine]);
    expect((await thread(owner(), 'quote', quote)).some((i) => i.item_id === mine)).toBe(false);
    await expect(as(ctx(A, 'ventes'), 'SELECT app.delete_note($1)', [mine])).rejects.toThrow('not_found');
    const old = await note(ctx(A, 'ventes'), 'quote', quote, 'vieille note');
    await t.asAdmin((q) => q(`UPDATE record_notes SET created_at = now() - interval '25 hours' WHERE id = $1`, [old]));
    await expect(as(ctx(A, 'ventes'), 'SELECT app.delete_note($1)', [old])).rejects.toThrow('forbidden_role');
    await as(owner(), 'SELECT app.delete_note($1)', [old]);
    // B cannot touch A's note.
    const n = await note(ctx(A, 'ventes'), 'quote', quote, 'de A');
    await expect(as(ctx(B, 'owner'), 'SELECT app.delete_note($1)', [n])).rejects.toThrow('not_found');
  });

  it('search: plain substring, LIKE wildcards are text; tracking lines skipped while searching', async () => {
    await note(ctx(A, 'ventes'), 'quote', quote, 'remise 100% accordée');
    expect((await thread(owner(), 'quote', quote, 50, null, '100%')).map((i) => i.body)).toEqual(['remise 100% accordée']);
    expect(await thread(owner(), 'quote', quote, 50, null, '%')).toHaveLength(1);
    expect((await thread(owner(), 'quote', quote, 50, null, 'REMISE')).every((i) => i.kind === 'note')).toBe(true);
  });
});

describe('0045 activities', () => {
  it('plan (idempotent), state for lists, mine, complete once (trace note), second complete refused, cancel / reschedule only planned', async () => {
    const ty = await todo(A);
    const ev = randomUUID();
    const plan = (due: string) =>
      one<string>(ctx(A, 'ventes'), 'SELECT app.plan_activity($1, $2, $3, $4, $5, $6::date, $7, $8)::text AS v', [
        'quote', quote, ty, 'Relancer', 'note', due, A.userIds.ventes, randomUUID(),
      ]);
    const id = await one<string>(ctx(A, 'ventes'), 'SELECT app.plan_activity($1, $2, $3, $4, $5, current_date - 1, $6, $7)::text AS v', [
      'quote', quote, ty, 'Relancer', '', A.userIds.ventes, ev,
    ]);
    const again = await one<string>(ctx(A, 'ventes'), 'SELECT app.plan_activity($1, $2, $3, $4, $5, current_date - 1, $6, $7)::text AS v', [
      'quote', quote, ty, 'autre', '', A.userIds.ventes, ev,
    ]);
    expect(again).toBe(id);
    expect(await actState(ctx(A, 'ventes'))).toBe('overdue');
    expect(await actState(ctx(B, 'owner'))).toBe('none');
    const mine = await as<{ id: string; record_label: string | null; summary: string }>(ctx(A, 'ventes'), 'SELECT * FROM app.my_activities()');
    expect(mine.find((m) => m.id === id)?.summary).toBe('Relancer');
    expect(await as(ctx(A, 'finance'), 'SELECT * FROM app.my_activities()')).toEqual([]);
    // Assignee must be an active non-shop member of A; B's person -> not_found.
    await expect(
      as(ctx(A, 'ventes'), 'SELECT app.plan_activity($1, $2, $3, $4, $5, current_date, $6, $7)', ['quote', quote, ty, 's', '', B.userIds.owner, randomUUID()]),
    ).rejects.toThrow('not_found');
    await expect(plan('2099-01-01')).rejects.toThrow('invalid_event');

    await as(ctx(A, 'ventes'), 'SELECT app.complete_activity($1, $2)', [id, 'Client rappelé']);
    await expect(as(ctx(A, 'ventes'), 'SELECT app.complete_activity($1, $2)', [id, 'x'])).rejects.toThrow('already_decided');
    await expect(as(ctx(A, 'ventes'), 'SELECT app.cancel_activity($1)', [id])).rejects.toThrow('already_decided');
    const done = (await thread(owner(), 'quote', quote)).find((i) => i.kind === 'activity_done');
    expect(done?.body).toBe('À faire\nRelancer\nClient rappelé');
    await expect(as(owner(), 'SELECT app.delete_note($1)', [done!.item_id])).rejects.toThrow('immutable_row');

    const b = await plan('2030-01-01');
    await as(ctx(A, 'ventes'), 'SELECT app.reschedule_activity($1, current_date, NULL, NULL)', [b]);
    expect(await actState(ctx(A, 'ventes'))).toBe('today');
    await as(ctx(A, 'ventes'), 'SELECT app.cancel_activity($1)', [b]);
    expect(await actState(ctx(A, 'ventes'))).toBe('none');
    // B cannot complete A's activity.
    const c = await plan('2030-01-02');
    await expect(as(ctx(B, 'owner'), 'SELECT app.complete_activity($1, NULL)', [c])).rejects.toThrow('not_found');
  });

  it('every company has the 6 activity types (seeded at creation); save needs company.edit', async () => {
    const n = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM activity_types WHERE company_id = $1', [B.companyId]));
    expect(n[0]!.n).toBe(6);
    const list = await as<{ key: string }>(ctx(A, 'worker'), 'SELECT * FROM app.list_activity_types()');
    expect(list.map((x) => x.key)).toEqual(['todo', 'call', 'meeting', 'email', 'reminder', 'upload']);
    await expect(as(ctx(A, 'ventes'), `SELECT app.save_activity_type(NULL, 'visit', 'Visite', NULL, 2, 7, true)`)).rejects.toThrow('forbidden_role');
    await as(owner(), `SELECT app.save_activity_type(NULL, 'visit', 'Visite', NULL, 2, 7, true)`);
  });
});

describe('0045 followers', () => {
  it('follow / add / remove; summary counts; a shop account or B person cannot be added', async () => {
    await as(ctx(A, 'ventes'), 'SELECT app.follow($1, $2)', ['quote', quote]);
    await as(ctx(A, 'ventes'), 'SELECT app.add_follower($1, $2, $3)', ['quote', quote, A.userIds.finance]);
    await as(ctx(A, 'ventes'), 'SELECT app.add_follower($1, $2, $3)', ['quote', quote, A.userIds.finance]); // idempotent
    await expect(as(ctx(A, 'ventes'), 'SELECT app.add_follower($1, $2, $3)', ['quote', quote, B.userIds.owner])).rejects.toThrow('not_found');
    const s = await as<{ follower_count: number; i_follow: boolean; can_post: boolean }>(ctx(A, 'ventes'), 'SELECT * FROM app.chatter_summary($1, $2)', ['quote', quote]);
    expect(s[0]).toMatchObject({ follower_count: 2, i_follow: true, can_post: true });
    expect((await as<{ can_post: boolean }>(ctx(A, 'office'), 'SELECT * FROM app.chatter_summary($1, $2)', ['quote', quote]))[0]!.can_post).toBe(false);
    await as(ctx(A, 'ventes'), 'SELECT app.unfollow($1, $2)', ['quote', quote]);
    expect((await as(ctx(A, 'ventes'), 'SELECT * FROM app.record_followers($1, $2)', ['quote', quote])).length).toBe(1);
  });
});

describe('0045 tracking from the audit trail', () => {
  it('a status change gives one line with old / new; the insert gives a created line', async () => {
    const q = await one<string>(owner(), `SELECT app.create_quote($1, $2::jsonb)::text AS v`, [
      customer,
      JSON.stringify([{ description: 'Pose', qty: 1, unit_price_centimes: 1000, vat_rate_bp: 2000 }]),
    ]);
    await as(owner(), 'SELECT app.send_quote($1)', [q]);
    const items = await thread(ctx(A, 'ventes'), 'quote', q);
    expect(items.filter((i) => i.label_key === 'status')).toEqual([expect.objectContaining({ kind: 'tracking', old_value: 'draft', new_value: 'sent' })]);
    expect(items.some((i) => i.kind === 'created')).toBe(true);
  });

  it('omits masked wage changes and retains ordinary employee tracking', async () => {
    await as(owner(), 'SELECT app.set_employee_hourly_cost($1, 7000)', [prod.e1]);
    await t.asAdmin((q) => q("UPDATE public.employees SET display_name = 'Nom fictif modifié' WHERE id = $1", [prod.e1]));
    const checker = await thread(ctx(A, 'checker'), 'employee', prod.e1);
    expect(checker.some((i) => i.label_key === 'hourly_cost')).toBe(false);
    const rh = await thread(ctx(A, 'rh'), 'employee', prod.e1);
    expect(rh.some((i) => i.label_key === 'hourly_cost')).toBe(false);
    for (const items of [checker, rh]) {
      expect(items).toContainEqual(expect.objectContaining({ label_key: 'name', new_value: 'Nom fictif modifié' }));
    }
    // The thread never returns a whole row.
    expect(JSON.stringify(checker)).not.toContain('hourly_cost_centimes');
  });

  it('meta: every tracked column exists; one app_user may not SELECT directly has a needs_permission', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ record_type: string; column_name: string; tbl: string; exists: boolean; readable: boolean | null; needs: string | null }>(
        `SELECT f.record_type::text, f.column_name, app._chatter_table(f.record_type) AS tbl,
                EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = 'public'
                          AND c.table_name = app._chatter_table(f.record_type) AND c.column_name = f.column_name) AS exists,
                CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = 'public'
                                    AND c.table_name = app._chatter_table(f.record_type) AND c.column_name = f.column_name)
                     THEN has_column_privilege('app_user', 'public.' || app._chatter_table(f.record_type), f.column_name, 'SELECT') END AS readable,
                f.needs_permission AS needs
           FROM chatter_tracked_fields f`,
      ),
    );
    expect(rows.filter((r) => !r.exists).map((r) => `${r.tbl}.${r.column_name}`)).toEqual([]);
    expect(rows.filter((r) => r.readable === false && r.needs === null).map((r) => `${r.tbl}.${r.column_name}`)).toEqual([]);
    expect(rows.find((r) => r.column_name === 'hourly_cost_centimes')?.needs).toBe('wages.view');
  });
});

describe('0045 paging and templates', () => {
  it('120 mixed items: pages of 50 by keyset, no duplicate, no gap, newest first', async () => {
    const item = cat.screw;
    const made: string[] = [];
    for (let i = 0; i < 120; i++) made.push(await note(ctx(A, 'ventes'), 'item', item, `n${i}`));
    const seen: string[] = [];
    let before: [string, string] | null = null;
    for (;;) {
      const page = await thread(owner(), 'item', item, 50, before);
      seen.push(...page.map((p) => p.item_id));
      if (page.length < 50) break;
      const last = page[page.length - 1]!;
      before = [last.at_text, last.item_id];
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.sort()).toEqual([...made].sort());
  });

  it('chatter.post: in the office templates of new companies, not worker / driver / magasin (draft-only)', async () => {
    const holders = await t.asAdmin((q) =>
      q<{ k: string }>(`SELECT r.template_key AS k FROM company_roles r JOIN role_permissions p ON p.company_id = r.company_id AND p.role_id = r.id
                         WHERE r.company_id = $1 AND p.permission_code = 'chatter.post' ORDER BY 1`, [A.companyId]),
    );
    expect(holders.map((h) => h.k)).toEqual(['achats', 'admin', 'checker', 'finance', 'production', 'rep', 'rh', 'ventes']);
  });
});

describe('0046 review fixes', () => {
  it('F1: keyset with the exact at_text: a page boundary inside one multi-field change loses nothing', async () => {
    const q = await one<string>(owner(), `SELECT app.create_quote($1, $2::jsonb)::text AS v`, [
      customer,
      JSON.stringify([{ description: 'Pose', qty: 1, unit_price_centimes: 1000, vat_rate_bp: 2000 }]),
    ]);
    await as(owner(), 'SELECT app.send_quote($1)', [q]);
    const all = await thread(owner(), 'quote', q, 50);
    // send_quote changes several tracked fields in one audit row: several lines at one instant.
    const byAt = new Map<string, number>();
    for (const i of all) byAt.set(i.at_text, (byAt.get(i.at_text) ?? 0) + 1);
    expect(Math.max(...byAt.values())).toBeGreaterThanOrEqual(2);
    const seen: string[] = [];
    let before: [string, string] | null = null;
    for (;;) {
      const page = await thread(owner(), 'quote', q, 1, before);
      if (page.length === 0) break;
      seen.push(page[0]!.item_id);
      before = [page[0]!.at_text, page[0]!.item_id];
    }
    expect(seen).toEqual(all.map((i) => i.item_id));
  });

  it('F2: project chatter needs projects.manage (worker, ventes refused; owner ok)', async () => {
    const project = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM projects WHERE company_id = $1 LIMIT 1', [A.companyId])))[0]?.id
      ?? (await one<string>(owner(), `SELECT app.create_project($1, $2)::text AS v`, ['Chantier', `file:${randomUUID()}`]));
    if (!project) throw new Error('no project fixture');
    for (const r of ['worker', 'ventes'] as const) {
      await expect(as(ctx(A, r), 'SELECT * FROM app.chatter_summary($1, $2)', ['project', project]), r).rejects.toThrow('forbidden_role');
    }
    await as(owner(), 'SELECT * FROM app.chatter_summary($1, $2)', ['project', project]);
  });

  it('S1: my_activities hides the record label from an assignee without the See code', async () => {
    const ty = await todo(A);
    // A customer's label is its name; rh has no partners.view, ventes has.
    await as(owner(), `SELECT app.plan_activity('customer', $1, $2, 'Voir', '', current_date, $3, gen_random_uuid())`, [customer, ty, A.userIds.rh]);
    const rh = await as<{ record_id: string; record_label: string | null; summary: string }>(ctx(A, 'rh'), 'SELECT * FROM app.my_activities()');
    expect(rh.find((m) => m.record_id === customer)).toMatchObject({ record_label: null, summary: 'Voir' });
    await as(owner(), `SELECT app.plan_activity('customer', $1, $2, 'Voir', '', current_date, $3, gen_random_uuid())`, [customer, ty, A.userIds.ventes]);
    const ventes = await as<{ record_id: string; record_label: string | null }>(ctx(A, 'ventes'), 'SELECT * FROM app.my_activities()');
    expect(ventes.find((m) => m.record_id === customer)?.record_label).toBe('Client 1');
  });

  it('S2: app_user cannot call record_activity_state; S3: a bad icon -> invalid_event and the CHECK refuses it', async () => {
    await expect(as(ctx(A, 'ventes'), 'SELECT app.record_activity_state($1, $2)', ['quote', quote])).rejects.toThrow(/permission denied/);
    await expect(as(owner(), `SELECT app.save_activity_type(NULL, 'visit2', 'Visite', '<svg onload=x>', 0, 0, true)`)).rejects.toThrow('invalid_event');
    await expect(
      t.asAdmin((q) => q(`UPDATE activity_types SET icon = 'Bad Icon!' WHERE company_id = $1 AND key = 'todo'`, [A.companyId])),
    ).rejects.toThrow(/activity_types_icon_format/);
    await as(owner(), `SELECT app.save_activity_type(NULL, 'visite_b', 'Visite', 'map-pin', 0, 0, true)`);
    await expect(as(owner(), `SELECT app.save_activity_type(NULL, 'visite_b', 'Visite', NULL, 0, 0, true)`)).rejects.toThrow('code_taken');
  });
});
