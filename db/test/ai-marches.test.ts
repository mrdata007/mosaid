// 0140 / 0141 (REVIEW STOP: AI path + company data): AI cost per company and the Marchés AI proposals.
//   - switches: marches_lecture / marches_avis off -> ai_disabled; model taken from the switch row
//   - begin: tenders.manage, open tender, documents = PDFs of the tender's own Drive folder only
//   - replay-safe begin and accept (client_events), busy while one runs, 15-minute timeout
//   - finish: only the person who began it, once; cost computed in the database from the tokens
//   - budget: worst case of the next call refused over the monthly limit; flags for all, amounts owner only
//   - accept: applied through the tender functions; prices refused; corrections kept; company wall
//   - go facts: the fixed list of fields, no cost / price / person
// Values are test values only (invented references).
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

const as = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const WRAPPED = `k1:${'A'.repeat(80)}`;

async function one<T>(ctx: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(ctx, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}
const admin = <R>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R & Record<string, unknown>>(sql, params));
const fails = async (p: Promise<unknown>, code: string) => {
  await expect(p).rejects.toThrow(code);
};

async function newDoc(ctx: UserCtx, folder: string, mime = 'application/pdf'): Promise<string> {
  const file = randomUUID();
  const key = await one<string>(ctx, 'SELECT key_id::text AS v FROM app.drive_upload_key(gen_random_uuid(), $1)', [WRAPPED]);
  await one(ctx, `SELECT app.register_file($1, 'drive', $2, 1000, $3, 'aesgcm-v1', $4)::text AS v`, [file, mime, sha(file), key]);
  return one<string>(ctx, 'SELECT app.drive_create_document_once($1, $2, $3, $4, NULL, NULL, NULL, NULL, NULL)::text AS v', [
    randomUUID(),
    folder,
    `Dossier ${file.slice(0, 6)}.pdf`,
    file,
  ]);
}
const createTender = (ctx: UserCtx, reference: string) =>
  one<string>(ctx, 'SELECT app.tender_create_once($1, $2::jsonb)::text AS v', [
    randomUUID(),
    JSON.stringify({ reference, buyer_name: 'Commune test', object: 'Travaux test', nature: 'travaux', submission_deadline: '2030-01-01T10:00' }),
  ]);
const folderOf = async (tender: string) =>
  (await admin<{ f: string }>(
    `SELECT f.id::text AS f FROM tenders t JOIN drive_folders f ON f.parent_id = t.drive_folder_id AND f.name = '1 Dossier d''appel d''offres' WHERE t.id = $1`,
    [tender],
  ))[0]!.f;
const rootFolderOf = async (tender: string) =>
  (await admin<{ f: string }>('SELECT drive_folder_id::text AS f FROM tenders WHERE id = $1', [tender]))[0]!.f;
const societe = async (co: SeededCompany) =>
  (await admin<{ id: string }>(`SELECT id::text FROM drive_folders WHERE company_id = $1 AND system_key = 'societe'`, [co.companyId]))[0]!.id;
const setSwitch = (co: SeededCompany, docType: string, on: boolean, model = 'claude-sonnet-5-5') =>
  admin(`SELECT app.set_ai_doc_switch($1, $2, $3, $4, 'commun@1.0.0+btp@1.0.0', 'btp')`, [co.companyId, docType, on, model]);
const beginRead = (ctx: UserCtx, tender: string, docs: string[], ev: string = randomUUID()) =>
  one<Record<string, unknown>>(ctx, 'SELECT app.ai_tender_read_begin_once($1, $2, $3::uuid[]) AS v', [ev, tender, docs]);
const beginGo = (ctx: UserCtx, tender: string, ev: string = randomUUID()) =>
  one<Record<string, unknown>>(ctx, 'SELECT app.ai_tender_go_begin_once($1, $2) AS v', [ev, tender]);
const finish = (ctx: UserCtx, id: string, ok: boolean, payload: object | null, tokens = [1000, 500, 0, 0], flags: string[] = [], err: string | null = null) =>
  one<string>(ctx, 'SELECT app.ai_proposal_finish($1, $2, $3::jsonb, $4::text[], $5, NULL, $6, $7, $8, $9) AS v', [
    id,
    ok,
    payload === null ? null : JSON.stringify(payload),
    flags,
    err,
    ...tokens,
  ]);
const accept = (ctx: UserCtx, id: string, sel: object, ev: string = randomUUID()) =>
  one<string>(ctx, 'SELECT app.ai_tender_accept_once($1, $2, $3::jsonb)::text AS v', [ev, id, JSON.stringify(sel)]);

const PAYLOAD = {
  header: { reference: 'AO 12/2030', buyer_name: 'Commune test', estimate_centimes: 120000000, caution_centimes: 1200000, place: 'Salle A' },
  lots: [{ lot_no: 1, object: 'Gros oeuvre' }, { lot_no: 2, object: 'Electricite' }],
  papers: [{ envelope: 'administratif', label: 'Attestation de visite des lieux signée', asked_from: 'tous' }],
  lines: [
    { lot_no: 1, kind: 'section', designation: 'Terrassement' },
    { lot_no: 1, kind: 'prix', price_no: '1.1', designation: 'Fouilles', unit: 'm3', quantity: 12.5 },
    { lot_no: 2, kind: 'prix', price_no: '2.1', designation: 'Cablage', unit: 'ml', quantity: 100 },
  ],
  terms: { penalty_per_mille: '1' },
  risks: [{ text: 'Délai court' }],
};

let T: string;
let doc: string;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'IA Marches A');
  B = await seedCompany(t, 'IA Marches B');
  T = await createTender(as(A, 'ventes'), 'AO 12/2030');
  doc = await newDoc(as(A, 'ventes'), await folderOf(T));
});
afterAll(async () => {
  await t.db.close();
});

describe('begin', () => {
  it('switch off -> ai_disabled (no row, then a row turned off)', async () => {
    await fails(beginRead(as(A, 'ventes'), T, [doc]), 'ai_disabled');
    await setSwitch(A, 'marches_lecture', false);
    await fails(beginRead(as(A, 'ventes'), T, [doc]), 'ai_disabled');
  });

  it('needs tenders.manage', async () => {
    await setSwitch(A, 'marches_lecture', true);
    await fails(beginRead(as(A, 'checker'), T, [doc]), 'forbidden_role');
    await fails(beginRead(as(A, 'magasin'), T, [doc]), 'forbidden_role');
  });

  it('documents must be PDFs of the tender folder: another folder, another company, a non-PDF -> not_found', async () => {
    const outside = await newDoc(as(A, 'owner'), await societe(A));
    await fails(beginRead(as(A, 'ventes'), T, [outside]), 'not_found');
    const TB = await createTender(as(B, 'ventes'), 'AO B');
    const docB = await newDoc(as(B, 'ventes'), await folderOf(TB));
    await fails(beginRead(as(A, 'ventes'), T, [docB]), 'not_found');
    const png = await newDoc(as(A, 'ventes'), await folderOf(T), 'image/png');
    // Our own priced offer ("2 Soumission") or the tender root: never sent.
    const soumission = (await admin<{ f: string }>(`SELECT id::text AS f FROM drive_folders WHERE parent_id = $1 AND name = '2 Soumission'`, [await rootFolderOf(T)]))[0]!.f;
    await fails(beginRead(as(A, 'ventes'), T, [await newDoc(as(A, 'ventes'), soumission)]), 'not_found');
    await fails(beginRead(as(A, 'ventes'), T, [await newDoc(as(A, 'ventes'), await rootFolderOf(T))]), 'not_found');
    await fails(beginRead(as(A, 'ventes'), T, [png]), 'not_found');
    await fails(beginRead(as(A, 'ventes'), T, []), 'invalid_input');
  });

  it('begins once: model from the switch, replay = same proposal, a second run while one runs -> ai_busy', async () => {
    const ev = randomUUID();
    const r = await beginRead(as(A, 'ventes'), T, [doc], ev);
    expect(r).toMatchObject({ replay: false, status: 'en_cours', model: 'claude-sonnet-5-5', packVersion: 'commun@1.0.0+btp@1.0.0', examples: [] });
    expect((r.documents as { id: string }[]).map((d) => d.id)).toEqual([doc]);
    const again = await beginRead(as(A, 'ventes'), T, [doc], ev);
    expect(again).toMatchObject({ proposalId: r.proposalId, replay: true });
    await fails(beginRead(as(A, 'ventes'), T, [doc]), 'ai_busy');
    // Same event, other documents -> invalid_event.
    await fails(beginRead(as(A, 'ventes'), T, [doc, randomUUID()], ev), 'invalid_event');
    // Clean up: fail it (no tokens: no cost row).
    expect(await finish(as(A, 'ventes'), r.proposalId as string, false, null, [0, 0, 0, 0], [], 'model_error')).toBe('echec');
    expect((await admin<{ n: number }>('SELECT count(*)::int AS n FROM ai_usage WHERE proposal_id = $1', [r.proposalId]))[0]!.n).toBe(0);
  });

  it('a run older than 15 minutes is marked failed (timeout) and no longer blocks', async () => {
    const r = await beginRead(as(A, 'ventes'), T, [doc]);
    await admin(`UPDATE tender_ai_proposals SET created_at = now() - interval '16 minutes' WHERE id = $1`, [r.proposalId]);
    const r2 = await beginRead(as(A, 'ventes'), T, [doc]);
    const old = await admin<{ status: string; error_code: string }>('SELECT status, error_code FROM tender_ai_proposals WHERE id = $1', [r.proposalId]);
    expect(old[0]).toEqual({ status: 'echec', error_code: 'timeout' });
    // Worst case recorded (Sonnet: 400 000 x 2 + 16 000 x 10), then replaced by a late finish's real tokens.
    const cost = async () => (await admin<{ c: string }>('SELECT cost_micro_usd::text AS c FROM ai_usage WHERE proposal_id = $1', [r.proposalId])).map((x) => x.c);
    expect(await cost()).toEqual(['960000']);
    expect(await finish(as(A, 'ventes'), r.proposalId as string, true, PAYLOAD, [100, 10, 0, 0])).toBe('echec');
    expect(await cost()).toEqual(['300']);
    await finish(as(A, 'ventes'), r2.proposalId as string, false, null, [0, 0, 0, 0], [], 'model_error');
    await admin('DELETE FROM ai_usage WHERE proposal_id = $1', [r.proposalId]);
  });
});

describe('finish and cost', () => {
  it('only the person who began it, once; cost computed from the tokens (Sonnet 2 / 10 USD per M tokens)', async () => {
    const r = await beginRead(as(A, 'ventes'), T, [doc]);
    const id = r.proposalId as string;
    await fails(finish(as(A, 'admin'), id, true, PAYLOAD), 'not_found');
    await fails(finish(as(B, 'ventes'), id, true, PAYLOAD), 'not_found');
    await fails(finish(as(A, 'ventes'), id, true, PAYLOAD, [1000, 500, 0, 0], ['Bad flag']), 'invalid_input');
    expect(await finish(as(A, 'ventes'), id, true, PAYLOAD, [1000, 500, 2000, 4000], ['consigne_suspecte'])).toBe('propose');
    await fails(finish(as(A, 'ventes'), id, true, PAYLOAD), 'already_decided');
    const u = await admin<{ cost: string; outcome: string; task: string; user_id: string }>(
      'SELECT cost_micro_usd::text AS cost, outcome, task, user_id::text FROM ai_usage WHERE proposal_id = $1',
      [id],
    );
    // 1000 x 2 + 500 x 10 + 2000 x 2.5 + 4000 x 0.10 = 2000 + 5000 + 5000 + 400
    expect(u).toEqual([{ cost: '12400', outcome: 'ok', task: 'tender_read', user_id: A.userIds.ventes }]);
    // Haiku over 100 000 input tokens: whole call at 0.50 / 2.50.
    const h = await admin<{ v: string }>(`SELECT app._ai_cost_micro('claude-haiku-5-5', 100001, 1000, 0, 0)::text AS v`);
    expect(h[0]!.v).toBe('52501');
    const h2 = await admin<{ v: string }>(`SELECT app._ai_cost_micro('claude-haiku-5-5', 100000, 1000, 0, 0)::text AS v`);
    expect(h2[0]!.v).toBe('10500');
    await fails(admin(`SELECT app._ai_cost_micro('gpt-x', 1, 1, 0, 0)`), 'invalid_input');
  });

  it('0189 Gemini 4 Neon: 3 / 15 / cache read 0.15 at any size; worst case counts output 3 x the cap; Claude unchanged', async () => {
    // 200 000 x 3 + 1000 x 15 + 8000 x 0.15 = 600 000 + 15 000 + 1 200
    const g = await admin<{ v: string }>(`SELECT app._ai_cost_micro('gemini-4-neon', 200000, 1000, 0, 8000)::text AS v`);
    expect(g[0]!.v).toBe('616200');
    const w = await admin<{ r: string; g: string; hr: string; hg: string }>(
      `SELECT app._ai_worst_case('tender_read', 'gemini-4-neon')::text AS r, app._ai_worst_case('tender_go', 'gemini-4-neon')::text AS g,
              app._ai_worst_case('tender_read', 'claude-haiku-5-5')::text AS hr, app._ai_worst_case('tender_go', 'claude-haiku-5-5')::text AS hg`,
    );
    // read: 400 000 x 3 + 48 000 x 15 = 1 920 000; advice: 20 000 x 3 + 12 000 x 15 = 240 000.
    // Haiku as before: 400 000 x 0.50 + 16 000 x 2.50 = 240 000; 20 000 x 0.10 + 4 000 x 0.50 = 4 000.
    expect(w[0]).toEqual({ r: '1920000', g: '240000', hr: '240000', hg: '4000' });
    await fails(admin(`SELECT app._ai_cost_micro('gemini-4-carbon', 1, 1, 0, 0)`), 'invalid_input');
  });

  it('budget: flags for everyone, amounts for the owner only; worst case over the limit -> ai_budget_exceeded', async () => {
    const st = (ctx: UserCtx) =>
      t.asUser(ctx, (q) =>
        q<Record<string, unknown>>('SELECT limit_micro_usd::text AS l, spent_micro_usd::text AS s, warn, blocked, can_read, can_advise FROM app.ai_budget_state()'),
      );
    expect((await st(as(A, 'owner')))[0]).toEqual({ l: '10000000', s: '12400', warn: false, blocked: false, can_read: true, can_advise: false });
    expect((await st(as(A, 'ventes')))[0]).toEqual({ l: null, s: null, warn: false, blocked: false, can_read: true, can_advise: false });
    // Sonnet worst case of a reading: 400 000 x 2 + 16 000 x 10 = 960 000. Limit 0.97 USD: 12 400 + 960 000 > 970 000.
    await admin('SELECT app.admin_set_ai_budget($1, 970000)', [A.companyId]);
    await fails(beginRead(as(A, 'ventes'), T, [doc]), 'ai_budget_exceeded');
    expect((await st(as(A, 'owner')))[0]).toMatchObject({ warn: false, blocked: false });
    // A run in flight counts at its worst case: limit 2 USD, one reading running (0.96) -> a second (0.96) still fits, a third not.
    await admin('SELECT app.admin_set_ai_budget($1, 2000000)', [A.companyId]);
    const T2 = await createTender(as(A, 'ventes'), 'AO budget 2');
    const T3 = await createTender(as(A, 'ventes'), 'AO budget 3');
    const run1 = await beginRead(as(A, 'ventes'), T2, [await newDoc(as(A, 'ventes'), await folderOf(T2))]);
    expect((await st(as(A, 'ventes')))[0]).toMatchObject({ can_read: true });
    const run2 = await beginRead(as(A, 'ventes'), T3, [await newDoc(as(A, 'ventes'), await folderOf(T3))]);
    expect((await st(as(A, 'ventes')))[0]).toMatchObject({ can_read: false, can_advise: false });
    await fails(beginRead(as(A, 'ventes'), T, [doc]), 'ai_budget_exceeded');
    for (const r of [run1, run2]) await finish(as(A, 'ventes'), r.proposalId as string, false, null, [0, 0, 0, 0], [], 'model_error');
    await admin('SELECT app.admin_set_ai_budget($1, 12400)', [A.companyId]);
    expect((await st(as(A, 'ventes')))[0]).toEqual({ l: null, s: null, warn: true, blocked: true, can_read: false, can_advise: false });
    await admin('SELECT app.admin_set_ai_budget($1, NULL)', [A.companyId]);
    expect((await st(as(A, 'owner')))[0]).toMatchObject({ l: '10000000' });
  });

  it('the budget and the summary are not reachable by app_user directly; summary is owner only', async () => {
    await fails(t.asUser(as(A, 'owner'), (q) => q('SELECT * FROM ai_usage')), 'permission denied');
    await fails(t.asUser(as(A, 'owner'), (q) => q('SELECT app.admin_set_ai_budget($1, 1)', [A.companyId])), 'permission denied');
    await fails(t.asUser(as(A, 'owner'), (q) => q(`SELECT app._ai_budget_reserve('tender_read', 'claude-sonnet-5-5')`)), 'permission denied');
    await fails(one(as(A, 'ventes'), 'SELECT app.ai_usage_summary() AS v'), 'forbidden_role');
    const s = await one<{ spentMicroUsd: number; months: { task: string; calls: number; costMicroUsd: number }[]; recent: unknown[] }>(
      as(A, 'owner'),
      'SELECT app.ai_usage_summary() AS v',
    );
    expect(s.spentMicroUsd).toBe(12400);
    expect(s.months).toEqual([expect.objectContaining({ task: 'tender_read', model: 'claude-sonnet-5-5', calls: 1, costMicroUsd: 12400 })]);
    expect(s.recent).toHaveLength(1);
    const sb = await one<{ spentMicroUsd: number; recent: unknown[] }>(as(B, 'owner'), 'SELECT app.ai_usage_summary() AS v');
    expect(sb).toMatchObject({ spentMicroUsd: 0, recent: [] });
  });
});

describe('accept / reject', () => {
  const proposalOf = async () =>
    (await admin<{ id: string }>(`SELECT id::text FROM tender_ai_proposals WHERE tender_id = $1 AND status = 'propose' ORDER BY created_at DESC LIMIT 1`, [T]))[0]!.id;

  it('company wall and tenders.view on the proposals', async () => {
    const id = await proposalOf();
    const sees = async (ctx: UserCtx) => (await t.asUser(ctx, (q) => q('SELECT 1 FROM tender_ai_proposals WHERE id = $1', [id]))).length;
    expect(await sees(as(A, 'checker'))).toBe(1);
    expect(await sees(as(A, 'magasin'))).toBe(0);
    expect(await sees(as(B, 'owner'))).toBe(0);
    await fails(accept(as(B, 'ventes'), id, { header: {} }), 'not_found');
    await fails(accept(as(A, 'checker'), id, { header: {} }), 'forbidden_role');
  });

  it('a price, a cost or an item on a line -> invalid_event (the AI never prices)', async () => {
    const id = await proposalOf();
    await fails(accept(as(A, 'ventes'), id, { lines: [{ kind: 'prix', designation: 'X', quantity: 1, unit_price_centimes: 100 }] }), 'invalid_event');
    await fails(accept(as(A, 'ventes'), id, { lines: [{ kind: 'prix', designation: 'X', estimated_cost_centimes: 1 }] }), 'invalid_event');
    await fails(accept(as(A, 'ventes'), id, { other: 1 }), 'invalid_event');
    await fails(accept(as(A, 'ventes'), id, { lines: [{ kind: 'prix', designation: 'X', quantity: 1, vat_rate_bp: 2000 }] }), 'invalid_event');
    await fails(accept(as(A, 'ventes'), id, { header: { portal_url: 'https://evil.example' } }), 'invalid_event');
  });

  it('applies what the person kept through the tender functions; corrections kept; replay-safe', async () => {
    const id = await proposalOf();
    // A paper already on the tender (template) is not added twice.
    const existing = (await admin<{ label: string }>('SELECT label FROM tender_requirements WHERE tender_id = $1 LIMIT 1', [T]))[0]?.label;
    const sel = {
      header: { reference: 'AO 12/2030 bis', estimate_centimes: 120000000, place: 'Salle A' },
      lots: PAYLOAD.lots,
      papers: [...PAYLOAD.papers, ...(existing ? [{ envelope: 'administratif', label: existing.toUpperCase(), asked_from: 'tous' }] : [])],
      lines: PAYLOAD.lines,
    };
    const ev = randomUUID();
    expect(await accept(as(A, 'ventes'), id, sel, ev)).toBe(id);
    const tr = await admin<Record<string, unknown>>('SELECT reference, estimate_centimes::text AS e, place FROM tenders WHERE id = $1', [T]);
    expect(tr[0]).toEqual({ reference: 'AO 12/2030 bis', e: '120000000', place: 'Salle A' });
    const lots = await admin<{ lot_no: number; object: string }>('SELECT lot_no, object FROM tender_lots WHERE tender_id = $1 ORDER BY lot_no', [T]);
    expect(lots).toEqual([{ lot_no: 1, object: 'Gros oeuvre' }, { lot_no: 2, object: 'Electricite' }]);
    const lines = await admin<Record<string, unknown>>(
      `SELECT l.lot_no, p.kind, p.price_no, p.designation, p.unit, p.quantity::text AS q, p.unit_price_centimes AS price
         FROM tender_price_lines p JOIN tender_lots l ON l.id = p.lot_id WHERE p.tender_id = $1 ORDER BY l.lot_no, p.position`,
      [T],
    );
    expect(lines).toEqual([
      { lot_no: 1, kind: 'section', price_no: null, designation: 'Terrassement', unit: null, q: null, price: null },
      { lot_no: 1, kind: 'prix', price_no: '1.1', designation: 'Fouilles', unit: 'm3', q: '12.500', price: null },
      { lot_no: 2, kind: 'prix', price_no: '2.1', designation: 'Cablage', unit: 'ml', q: '100.000', price: null },
    ]);
    const p = await admin<{ status: string; applied: Record<string, number>; decided_by: string }>(
      'SELECT status, applied, decided_by::text FROM tender_ai_proposals WHERE id = $1',
      [id],
    );
    expect(p[0]).toEqual({ status: 'accepte', applied: { header: 3, lots: 2, papers: 1, lines: 3, corrections: 1 }, decided_by: A.userIds.ventes });
    const cor = await admin<Record<string, unknown>>(
      `SELECT doc_type, source_ref, field_key, read_value, fixed_value, pack_version FROM ai_corrections WHERE company_id = $1 AND doc_type = 'marches_lecture'`,
      [A.companyId],
    );
    expect(cor).toEqual([
      {
        doc_type: 'marches_lecture',
        source_ref: `ai_proposal:${id}`,
        field_key: 'reference',
        read_value: 'AO 12/2030',
        fixed_value: 'AO 12/2030 bis',
        pack_version: 'commun@1.0.0+btp@1.0.0',
      },
    ]);
    // Replay: same id, nothing applied twice; other content on the same event -> invalid_event; a new event -> already_decided.
    expect(await accept(as(A, 'ventes'), id, sel, ev)).toBe(id);
    expect((await admin<{ n: number }>('SELECT count(*)::int AS n FROM tender_lots WHERE tender_id = $1', [T]))[0]!.n).toBe(2);
    await fails(accept(as(A, 'ventes'), id, { header: {} }, ev), 'invalid_event');
    await fails(accept(as(A, 'ventes'), id, sel), 'already_decided');
    // The next reading of this company gets its correction as an example; company B none.
    const r = await beginRead(as(A, 'ventes'), T, [doc]);
    expect(r.examples).toEqual([{ fieldKey: 'reference', readValue: 'AO 12/2030', fixedValue: 'AO 12/2030 bis' }]);
    await finish(as(A, 'ventes'), r.proposalId as string, true, { header: {} }, [10, 10, 0, 0]);
    // The tender has a bordereau now: lines from another reading are refused (never doubled).
    await fails(accept(as(A, 'ventes'), r.proposalId as string, { lines: [{ kind: 'prix', designation: 'Y', quantity: 1 }] }), 'duplicate_document');
  });

  it('reject: propose -> rejete, again -> nothing, an accepted one -> already_decided', async () => {
    const id = await proposalOf();
    await fails(one(as(A, 'checker'), 'SELECT app.ai_proposal_reject($1, NULL)::text AS v', [id]), 'forbidden_role');
    await one(as(A, 'ventes'), `SELECT app.ai_proposal_reject($1, 'Mauvais fichier')::text AS v`, [id]);
    await one(as(A, 'ventes'), 'SELECT app.ai_proposal_reject($1, NULL)::text AS v', [id]);
    const st = await admin<{ status: string; reject_reason: string }>('SELECT status, reject_reason FROM tender_ai_proposals WHERE id = $1', [id]);
    expect(st[0]).toEqual({ status: 'rejete', reject_reason: 'Mauvais fichier' });
    const acc = (await admin<{ id: string }>(`SELECT id::text FROM tender_ai_proposals WHERE status = 'accepte' LIMIT 1`))[0]!.id;
    await fails(one(as(A, 'ventes'), 'SELECT app.ai_proposal_reject($1, NULL)::text AS v', [acc]), 'already_decided');
  });
});

describe('go / no-go facts', () => {
  it('needs the marches_avis switch; facts are the fixed list (no cost, no price line, no person)', async () => {
    await fails(beginGo(as(A, 'ventes'), T), 'ai_disabled');
    await setSwitch(A, 'marches_avis', true, 'claude-haiku-5-5');
    await admin(
      `INSERT INTO company_qualifications (company_id, sector_code, qualification_code, class, expires_on, created_by)
       VALUES ($1, 'A', 'A.2', '3', '2029-06-01', $2)`,
      [A.companyId, A.userIds.owner],
    ).catch(async () => {
      // created_by may not exist on this table: plain insert.
      await admin(`INSERT INTO company_qualifications (company_id, sector_code, qualification_code, class, expires_on) VALUES ($1, 'A', 'A.2', '3', '2029-06-01')`, [
        A.companyId,
      ]);
    });
    const r = await beginGo(as(A, 'ventes'), T);
    expect(r).toMatchObject({ replay: false, status: 'en_cours', model: 'claude-haiku-5-5' });
    const facts = r.facts as Record<string, unknown>;
    const allowed = [
      'reference', 'object', 'nature', 'procedure', 'buyerType', 'place', 'estimateCentimes', 'cautionCentimes', 'daysLeft',
      'qualificationAsked', 'lots', 'papers', 'ourQualifications', 'bidPercentOfEstimate', 'contractTerms', 'risksRead',
    ];
    for (const k of Object.keys(facts)) expect(allowed).toContain(k);
    expect(facts).toMatchObject({ reference: 'AO 12/2030 bis', estimateCentimes: 120000000 });
    expect(facts.ourQualifications).toEqual([
      { sector: 'A', qualification: 'A.2', class: '3', validOnDeadline: false },
    ]);
    const text = JSON.stringify(facts);
    for (const bad of ['cost', 'margin', 'unit_price', 'responsible', 'display_name', 'phone', 'email', 'iban']) expect(text.toLowerCase()).not.toContain(bad);
    await finish(as(A, 'ventes'), r.proposalId as string, true, { recommendation: 'a_voir', reasons: [] }, [800, 200, 0, 0]);
    // tender_go cannot be accepted as a reading.
    await fails(accept(as(A, 'ventes'), r.proposalId as string, { header: {} }), 'not_found');
  });

  it('a closed tender refuses AI tasks', async () => {
    await one(as(A, 'ventes'), `SELECT app.tender_cancel($1, 'Annulé test')::text AS v`, [T]);
    await fails(beginGo(as(A, 'ventes'), T), 'already_decided');
  });
});
