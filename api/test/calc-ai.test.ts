// Calculateur de devis, phase 4a, Mosaid IA through the API (1440-1442): POST /v1/ai/calc-run with a FAKE model client
// (no network, nothing paid) and the proposal ops. Architecture 2026-12-05 section 6, D14, D15, test 14.
//   - the switches (calc_lines, calc_prices) are OFF for a new company: ai_disabled, nothing written, nothing sent
//   - template suggestion, bordereau reading (200 lines max, the next 200 with `from`), supplier price list reading
//   - THE wall (D14): no AI path writes a cost / price column of any calculator table, and nothing hidden reaches the
//     model: sentinel amounts planted in tender lines, rate cards, library rows and price lists never appear in a request
//   - the answer is mapped onto what we sent (a made-up template, variable or line is dropped), numbers converted in code
//   - quota and budget (the existing caps), replay (the model is called once), failures recorded with their cost
//   - a person accepts line by line through the ordinary writers (calc.create / calc.save) and the supplier's printed prices
//     enter the price list only through calc_ai.accept_prices (calc.templates), never on an AI channel
// Invented values only.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bordereauPatch, suggestPatch, type CalcAiDraft } from '@erp/contract';
import { seedCatalog, seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { isAiChannel } from '../src/ai/channel.js';
import { parseSetAiSwitchArgs } from '../src/cli/set-ai-switch.js';
import { ModelCallError, type ModelAnswer, type ModelClient, type ModelRequest } from '../src/ai/client.js';
import type { DbPool } from '../src/db.js';
import { parseMasterKey } from '../src/files/crypto.js';
import { buildServer } from '../src/server.js';
import { makeCalcClient, type CalcClient } from './calc-helpers.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let pool: DbPool;
let dir: string;
let app: ReturnType<typeof buildServer>;
let noAi: ReturnType<typeof buildServer>;
let c: CalcClient;
let tender = '';
let tenderB = '';

const ROLES: Role[] = ['owner', 'ventes', 'production', 'checker'];
const key = (co: SeededCompany, r: Role) => `${co === A ? 'A' : 'B'}.${r}`;
const OWNER = () => key(A, 'owner');
const admin = <R>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R & Record<string, unknown>>(sql, params));

/** Amounts planted where a model must never see them. None of them may appear in any request. */
const SENTINELS = { tenderPrice: 4242424, tenderCost: 3131313, rate: 5656565, libraryCost: 6767676, listPrice: 7878787, cmup: 9191919 };

const seen: ModelRequest[] = [];
const answers: (ModelAnswer | ModelCallError)[] = [];
const fake: ModelClient = {
  async complete(req) {
    expect(isAiChannel()).toBe(true);
    seen.push(req);
    const a = answers.shift();
    if (!a) throw new Error('no fake answer queued');
    if (a instanceof ModelCallError) throw a;
    return a;
  },
};
const usage = (i: number, o: number) => ({ inputTokens: i, outputTokens: o, cacheWriteTokens: 0, cacheReadTokens: 0 });
const answer = (body: object | string, stopReason = 'end_turn', u = usage(2000, 800)): ModelAnswer => ({
  text: typeof body === 'string' ? body : '```json\n' + JSON.stringify(body) + '\n```',
  stopReason,
  model: 'claude-sonnet-5-5',
  usage: u,
});
const run = (token: string, body: object, server = app) => server.inject({ method: 'POST', url: '/v1/ai/calc-run', headers: bearer(token), payload: body });
type RunOut = { runId: string; status: string; draftId: string | null; errorCode: string | null; replay: boolean };
const runOk = async (token: string, body: object): Promise<RunOut> => {
  const r = await run(token, body);
  if (r.statusCode !== 200) throw new Error(`calc-run ${r.statusCode} ${r.body}`);
  return r.json() as RunOut;
};
const drafts = (token: string, status: string | null = 'proposed') => c.data<CalcAiDraft[]>('calc_ai.drafts', token, { status });
const switchOn = (co: SeededCompany, docType: 'calc_lines' | 'calc_prices') =>
  admin(`SELECT app.set_ai_doc_switch($1, $2, true, 'claude-sonnet-5-5', 'calc-ai-1', 'commun')`, [co.companyId, docType]);
const counts = async (task?: string) =>
  (await admin<{ n: number }>(`SELECT count(*)::int AS n FROM ai_usage WHERE company_id = $1 AND task LIKE 'calc_%'${task ? ` AND task = '${task}'` : ''}`, [A.companyId]))[0]!.n;

/** One digest of every money column of every calculator table + the supplier price lists: an AI run must leave it identical. */
async function moneyDigest(): Promise<string> {
  const parts = await Promise.all([
    admin<{ d: string }>(`SELECT coalesce(md5(string_agg(concat_ws('|', id, rate_bp, target_ht_centimes, cost_centimes, price_centimes, revision), ',' ORDER BY id)), '') AS d FROM calc_estimates`),
    admin<{ d: string }>(`SELECT coalesce(md5(string_agg(concat_ws('|', id, rate_bp, unit_cost_centimes, cost_centimes, unit_price_centimes, price_centimes), ',' ORDER BY id)), '') AS d FROM calc_sections`),
    admin<{ d: string }>(`SELECT coalesce(md5(string_agg(concat_ws('|', id, unit_cost_centimes, cost_basis, cost_source, percent_bp, rate_bp, cost_centimes, price_centimes), ',' ORDER BY id)), '') AS d FROM calc_lines`),
    admin<{ d: string }>(`SELECT coalesce(md5(string_agg(concat_ws('|', id, amount_centimes), ',' ORDER BY id)), '') AS d FROM calc_rates`),
    admin<{ d: string }>(`SELECT coalesce(md5(string_agg(concat_ws('|', id, unit_cost_centimes), ',' ORDER BY id)), '') AS d FROM calc_library_rows`),
    admin<{ d: string }>(`SELECT coalesce(md5(string_agg(concat_ws('|', id, unit_cost_centimes, version), ',' ORDER BY id)), '') AS d FROM calc_price_list_rows`),
    admin<{ d: string }>(`SELECT count(*)::text AS d FROM calc_price_lists`),
    admin<{ d: string }>(`SELECT coalesce(md5(string_agg(concat_ws('|', id, unit_price_centimes, estimated_unit_cost_centimes, ht_centimes), ',' ORDER BY id)), '') AS d FROM tender_price_lines`),
  ]);
  return parts.map((p) => p[0]!.d).join('/');
}

/** Every key of a JSON tree that names money (priceNo is the bordereau's price NUMBER, a label). */
function moneyKeys(x: unknown, out: string[] = []): string[] {
  if (Array.isArray(x)) x.forEach((v) => moneyKeys(v, out));
  else if (x && typeof x === 'object')
    for (const [k, v] of Object.entries(x)) {
      if (/cost|centime|margin|rate|amount|hint|vat|^price(?!No)/i.test(k)) out.push(k);
      moneyKeys(v, out);
    }
  return out;
}

const sectionMoney = async (est: string) => (await admin<{ d: string }>(`SELECT md5(string_agg(concat_ws('|', id, rate_bp, unit_cost_centimes, cost_centimes, unit_price_centimes, price_centimes), ',' ORDER BY id)) AS d FROM calc_sections WHERE estimate_id = $1`, [est]))[0]!.d;

const bytes = (...s: number[]) => Buffer.from(s);
const PNG = Buffer.concat([bytes(0x89), Buffer.from('PNG\r\n\x1a\n'), randomBytes(64)]);
async function upload(token: string, data: Buffer): Promise<string> {
  const id = randomUUID();
  const r = await app.inject({ method: 'POST', url: `/v1/files?id=${id}&kind=drive`, headers: { ...bearer(token), 'content-type': 'application/octet-stream' }, payload: data });
  if (r.statusCode !== 200) throw new Error(`upload ${r.statusCode} ${r.body}`);
  return id;
}
async function priceListDoc(name = 'Liste prix.png', data = PNG): Promise<string> {
  const fileId = await upload(OWNER(), data);
  const folder = (await admin<{ id: string }>(`SELECT id::text AS id FROM drive_folders WHERE company_id = $1 AND parent_id IS NULL ORDER BY name LIMIT 1`, [A.companyId]))[0]!.id;
  return (await c.data<{ id: string }>('drive_documents.create', OWNER(), { clientEventId: randomUUID(), folderId: folder, name, fileId })).id;
}

async function addTenderLines(tenderId: string, companyId: string, n: number, withPrices = true) {
  await admin(
    `INSERT INTO tender_price_lines (company_id, tender_id, position, kind, price_no, designation, unit, quantity, unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes, estimated_unit_cost_centimes)
     SELECT $1, $2, g, 'prix', '1.' || g, 'Poste ' || g || ' béton', 'm3', CASE WHEN g % 2 = 0 THEN NULL ELSE 10 END,
            CASE WHEN $4 AND g % 2 = 1 THEN $5::bigint END, CASE WHEN $4 AND g % 2 = 1 THEN 2000 END,
            CASE WHEN $4 AND g % 2 = 1 THEN $5::bigint * 10 END, CASE WHEN $4 AND g % 2 = 1 THEN $5::bigint * 2 END, CASE WHEN $4 AND g % 2 = 1 THEN $5::bigint * 12 END,
            CASE WHEN $4 AND g % 2 = 1 THEN $6::bigint END
       FROM generate_series(1, $3) g`,
    [companyId, tenderId, n, withPrices, SENTINELS.tenderPrice, SENTINELS.tenderCost],
  );
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Calcul IA A');
  B = await seedCompany(t, 'Calcul IA B');
  await admin(`UPDATE companies SET plan_state = 'active', plan_tier = 'marches', construction_pack = true WHERE id IN ($1, $2)`, [A.companyId, B.companyId]);
  // the production role holds calc.use only (the métreur): no calc.templates, no calc.price
  await admin(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'calc.use')`, [A.companyId, A.roleIds.production]);
  dir = mkdtempSync(join(tmpdir(), 'erp-calc-ai-'));
  const master = parseMasterKey(randomBytes(32).toString('base64'), 't1')!;
  pool = poolFor(t, 4);
  const map: Record<string, { userId: string; companyId: string; deviceId: string }> = {};
  for (const co of [A, B]) for (const r of ROLES) map[key(co, r)] = { userId: co.userIds[r], companyId: co.companyId, deviceId: co.deviceId };
  const config = testConfig({ filesDir: dir, filesMasterKey: master });
  app = buildServer({ db: pool, config, sessions: fakeSessions(map), aiClient: fake });
  noAi = buildServer({ db: pool, config, sessions: fakeSessions(map) });
  await app.ready();
  await noAi.ready();
  c = makeCalcClient(app);
  const mk = async (co: SeededCompany) =>
    (await c.data<{ id: string }>('tenders.create', key(co, 'owner'), {
      clientEventId: randomUUID(), reference: 'AO 9/2030', buyerName: 'Commune test', object: 'Travaux test', nature: 'travaux', submissionDeadline: '2031-01-15T10:00',
    })).id;
  tender = await mk(A);
  tenderB = await mk(B);
  await addTenderLines(tender, A.companyId, 250);
  // planted amounts: a rate card, a company library row, an old price list: none may ever reach a model
  await admin(`INSERT INTO calc_rates (company_id, key, kind, label_fr, label_ar, unit, amount_centimes, valid_from, origin, created_by)
               VALUES ($1, 'macon', 'labour', 'Maçon', 'بنّاء', 'h', $2, '2026-01-01', 'typed', $3)`, [A.companyId, SENTINELS.rate, A.userIds.owner]);
  // a company library row with its own price, an old supplier price list, and a stock item with a CMUP: none may reach a model
  await admin(`INSERT INTO calc_library_rows (company_id, library_id, code, label_fr, label_ar, "values", unit_cost_centimes)
               SELECT $1, id, 'SENT1', 'Ligne témoin', 'سطر', '{}'::jsonb, $2 FROM calc_libraries WHERE company_id IS NULL ORDER BY key LIMIT 1`, [A.companyId, SENTINELS.libraryCost]);
  const pl = (await admin<{ id: string }>(`INSERT INTO calc_price_lists (company_id, supplier, list_date, name, created_by) VALUES ($1, 'Fournisseur témoin', '2026-01-01', 'Liste témoin', $2) RETURNING id::text AS id`, [A.companyId, A.userIds.owner]))[0]!.id;
  await admin(`INSERT INTO calc_price_list_rows (company_id, list_id, ref_key, designation, unit_cost_centimes) VALUES ($1, $2, 'sent', 'Article témoin', $3)`, [A.companyId, pl, SENTINELS.listPrice]);
  const cat = await seedCatalog(t, A.companyId);
  await t.asUser({ userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId }, (q) =>
    q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 1, $3, 'test', NULL)::text AS id`, [cat.wood, cat.warehouse, SENTINELS.cmup]));
  // proof that the planted number IS the cost the calculator reads (value / quantity, 1402 / 1445): quantity 1, so CMUP = value
  const cost = (await admin<{ v: string; q: string }>(`SELECT total_value_centimes::text AS v, total_qty_base::text AS q FROM item_costs WHERE company_id = $1 AND item_id = $2`, [A.companyId, cat.wood]))[0]!;
  expect([cost.v, Number(cost.q)]).toEqual([String(SENTINELS.cmup), 1]);
  // a delegated pricer (the ventes role): calc.use + calc.price (+ what it requires) + calc.templates, and tenders.view / manage by template
  await admin(`INSERT INTO role_permissions (company_id, role_id, permission_code)
               SELECT $1, $2, x FROM unnest(ARRAY['calc.use', 'calc.price', 'purchase_prices.view', 'sale_prices.view', 'stock_value.view', 'calc.templates', 'costs.view']) x
               ON CONFLICT DO NOTHING`, [A.companyId, A.roleIds.ventes]);
}, 400_000);

afterAll(async () => {
  await app?.close();
  await noAi?.close();
  await t?.db.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const SUGGEST = { clientEventId: '', task: 'suggest', description: 'Hangar en charpente métallique de 20 m sur 40 m' };

describe('switches and walls', () => {
  it('both switches are OFF for a new company (no row): ai_disabled, nothing written, nothing sent', async () => {
    expect((await admin<{ n: number }>(`SELECT count(*)::int AS n FROM ai_doc_switches WHERE doc_type IN ('calc_lines', 'calc_prices')`))[0]!.n).toBe(0);
    for (const body of [
      { task: 'suggest', description: 'Un hangar' },
      { task: 'bordereau', tenderId: tender, from: 0 },
      { task: 'prices', documentId: randomUUID() },
    ]) {
      const r = await run(OWNER(), { clientEventId: randomUUID(), ...body });
      expect([body.task, r.statusCode, (r.json() as { code?: string }).code]).toEqual([body.task, 409, 'ai_disabled']);
    }
    expect(seen).toHaveLength(0);
    expect((await admin<{ n: number }>('SELECT count(*)::int AS n FROM calc_ai_runs'))[0]!.n).toBe(0);
    expect(await counts()).toBe(0);
  });

  it('the CLI turns a calculator switch on only with a model the database can price (and never by itself)', () => {
    const base = ['--company', randomUUID(), '--doc-type', 'calc_lines', '--on', '--pack-version', 'calc-ai-1'];
    expect(() => parseSetAiSwitchArgs([...base, '--model', 'some-unpriced-model'])).toThrow('invalid_input');
    expect(parseSetAiSwitchArgs([...base, '--model', 'claude-sonnet-5-5']).docSwitch).toMatchObject({ docType: 'calc_lines', enabled: true });
  });

  it('no model client on the server -> 503 ai_unavailable, nothing written', async () => {
    const r = await run(OWNER(), { ...SUGGEST, clientEventId: randomUUID() }, noAi);
    expect(r.statusCode).toBe(503);
    expect(r.json()).toEqual({ code: 'ai_unavailable' });
    expect((await admin<{ n: number }>('SELECT count(*)::int AS n FROM calc_ai_runs'))[0]!.n).toBe(0);
  });

  it('rights: no calc.use -> 403; calc.use alone cannot read a price list (calc.templates); a bad body -> 400', async () => {
    await switchOn(A, 'calc_lines');
    await switchOn(A, 'calc_prices');
    expect((await run(key(A, 'checker'), { ...SUGGEST, clientEventId: randomUUID() })).statusCode).toBe(403);
    const r = await run(key(A, 'production'), { clientEventId: randomUUID(), task: 'prices', documentId: randomUUID() });
    expect(r.statusCode).toBe(403);
    expect((await run(OWNER(), { clientEventId: randomUUID(), task: 'suggest', description: 'x' })).statusCode).toBe(400);
    expect((await run(OWNER(), { clientEventId: randomUUID(), task: 'suggest', description: 'Hangar', price: 5 })).statusCode).toBe(400);
    expect(seen).toHaveLength(0);
  });

  it('the AI helps are walled from the other company (a tender of B is not found for A)', async () => {
    const r = await run(OWNER(), { clientEventId: randomUUID(), task: 'bordereau', tenderId: tenderB, from: 0 });
    expect([r.statusCode, (r.json() as { code?: string }).code]).toEqual([404, 'not_found']);
    expect(seen).toHaveLength(0);
  });
});

describe('suggest', () => {
  it('picks a template and fills quantities: only template names and variables go out, labels come from the template, cost row written, replay calls once', async () => {
    const tpl = (await admin<{ body: { variables: { key: string; unit?: string }[] }; key: string }>(
      `SELECT key, body FROM calc_templates WHERE company_id IS NULL AND jsonb_array_length(body -> 'variables') >= 2 ORDER BY key LIMIT 1`,
    ))[0]!;
    const [v1, v2] = tpl.body.variables;
    answers.push(answer({ template_key: tpl.key, title: 'Hangar 20 x 40', answers: [{ key: v1!.key, value: '20' }, { key: v2!.key, value: '40,5' }, { key: 'inventee', value: '9' }, { key: v1!.key, value: '33' }] }));
    const ev = randomUUID();
    const out = await runOk(OWNER(), { ...SUGGEST, clientEventId: ev });
    expect(out).toMatchObject({ status: 'propose', replay: false, errorCode: null });
    const req = seen.at(-1)!;
    const sent = JSON.stringify(req);
    expect(sent).toContain('Hangar en charpente');
    expect(sent).toContain(tpl.key);
    expect(req.documents).toHaveLength(0);
    const list = await drafts(OWNER());
    const d = list.find((x) => x.id === out.draftId)!;
    expect(d.kind).toBe('calc_lines');
    expect(d.payload).toMatchObject({ task: 'suggest', templateKey: tpl.key, title: 'Hangar 20 x 40' });
    // the made-up variable is dropped, the repeated one counts once, the label is the template's, "40,5" became 40.5
    expect(d.payload.task === 'suggest' && d.payload.lines.map((l) => [l.key, l.qty])).toEqual([[v1!.key, '20'], [v2!.key, '40.5']]);
    // cost row from the tokens, in the database; one AI document of the plan's quota
    const u = (await admin<{ task: string; outcome: string; cost_micro_usd: string; calc_run_id: string }>(`SELECT task, outcome, cost_micro_usd::text, calc_run_id::text FROM ai_usage WHERE calc_run_id = $1`, [out.runId]))[0]!;
    expect([u.task, u.outcome, Number(u.cost_micro_usd) > 0]).toEqual(['calc_lines', 'ok', true]);
    // replay: the same run, the model is not called again, nothing is paid again
    const n = seen.length;
    const again = await runOk(OWNER(), { ...SUGGEST, clientEventId: ev });
    expect(again).toMatchObject({ runId: out.runId, status: 'propose', draftId: out.draftId, replay: true });
    expect(seen).toHaveLength(n);
    expect(await counts('calc_lines')).toBe(1);
    // same event, other request -> refused
    expect((await run(OWNER(), { ...SUGGEST, clientEventId: ev, description: 'Autre chose' })).statusCode).toBe(400);
  });

  it('a made-up template, or no usable answer -> bad_answer, recorded as a failed call with its cost, no proposal', async () => {
    const before = (await drafts(OWNER())).length;
    const docsBefore = (await admin<{ n: number }>(`SELECT app._plan_used_ai_docs($1)::int AS n`, [A.companyId]))[0]!.n;
    answers.push(answer({ template_key: 'inventee', title: 'x', answers: [{ key: 'a', value: '1' }] }, 'end_turn', usage(1000, 200)));
    const out = await runOk(OWNER(), { ...SUGGEST, clientEventId: randomUUID() });
    expect(out).toMatchObject({ status: 'echec', draftId: null, errorCode: 'bad_answer' });
    expect((await drafts(OWNER())).length).toBe(before);
    const u = (await admin<{ outcome: string; input_tokens: number }>(`SELECT outcome, input_tokens FROM ai_usage WHERE calc_run_id = $1`, [out.runId]))[0]!;
    expect([u.outcome, u.input_tokens]).toEqual(['echec', 1000]);
    // a failed call is not counted as an AI document of the quota
    answers.push(new ModelCallError('model_error', usage(0, 0)));
    expect(await runOk(OWNER(), { ...SUGGEST, clientEventId: randomUUID() })).toMatchObject({ status: 'echec', errorCode: 'model_error' });
    expect((await admin<{ n: number }>(`SELECT app._plan_used_ai_docs($1)::int AS n`, [A.companyId]))[0]!.n).toBe(docsBefore);
  });
});

let linked = '';
describe('bordereau', () => {
  it('no calculation linked to the tender yet -> not_found, nothing sent; the free base (no model) is made by tender_lines.to_calc, quantity-less lines included', async () => {
    const n0 = seen.length;
    const r = await run(OWNER(), { clientEventId: randomUUID(), task: 'bordereau', tenderId: tender, from: 0 });
    expect([r.statusCode, (r.json() as { code?: string }).code]).toEqual([404, 'not_found']);
    expect(seen).toHaveLength(n0);
    // 1443: half of the 250 lines printed no quantity: the bordereau is no longer refused (their sections start at 0)
    linked = (await c.data<{ id: string }>('tender_lines.to_calc', OWNER(), { tenderId: tender })).id;
    expect((await c.data<{ id: string }>('tender_lines.to_calc', OWNER(), { tenderId: tender })).id).toBe(linked); // reused
    const e = await c.get(OWNER(), linked);
    expect(e.sections).toHaveLength(250);
    expect(e.sections.filter((x) => Number(x.qty) === 0)).toHaveLength(125);
    expect(seen).toHaveLength(n0); // no model call for the base
    expect((await admin<{ n: number }>(`SELECT count(*)::int AS n FROM calc_tender_sections WHERE estimate_id = $1`, [linked]))[0]!.n).toBe(250);
  });

  it('proposes labels and groups on the linked calculation, never new lines; prices, costs and section ids never reach the model; the printed quantity wins', async () => {
    const before = await moneyDigest();
    answers.push(
      answer({
        groups: [{ title: 'Fondations' }, { title: 'Élévation' }],
        lines: [{ n: 1, group: 0, label: 'Béton de fondation', quantity: '999' }, { n: 2, group: 1, label: 'Poteaux', quantity: '5' }, { n: 3, group: 7, label: 'Dalle' }, { n: 9999, group: 0, label: 'Fantôme' }],
      }),
    );
    const out = await runOk(OWNER(), { clientEventId: randomUUID(), task: 'bordereau', tenderId: tender, from: 0 });
    expect(out.status).toBe('propose');
    const sent = JSON.stringify(seen.at(-1));
    for (const forbidden of ['unit_price', 'unitPrice', 'estimated', 'ht_centimes', 'vat_rate', 'ttc']) expect(sent).not.toContain(forbidden);
    expect(sent).toContain('Poste 1 béton');
    const sections = (await admin<{ id: string }>(`SELECT id::text FROM calc_sections WHERE estimate_id = $1`, [linked])).map((x) => x.id);
    for (const sid of sections) expect(sent).not.toContain(sid); // the section ids stay on our side
    expect(sent).not.toContain(linked);
    const d = (await drafts(OWNER())).find((x) => x.id === out.draftId)!;
    const p = d.payload;
    if (p.task !== 'bordereau') throw new Error('kind');
    expect(p.estimateId).toBe(linked);
    expect(p.lines).toHaveLength(200);
    expect(p.lines.every((l) => sections.includes(l.section))).toBe(true); // every line is an EXISTING section
    expect(new Set(p.lines.map((l) => l.section)).size).toBe(200);
    expect(p.groups).toEqual([{ title: 'Fondations' }, { title: 'Élévation' }]);
    // line 1 has a printed quantity (10): the model's 999 is ignored (no quantity proposed). Line 2 has none: the model's 5 is kept, marked.
    expect(p.lines[0]).toMatchObject({ group: 0, label: 'Béton de fondation', qty: null, qtyGuessed: false });
    expect(p.lines[1]).toMatchObject({ group: 1, label: 'Poteaux', qty: '5', qtyGuessed: true });
    expect(p.lines[2]).toMatchObject({ group: null, label: 'Dalle', qty: null, qtyGuessed: false });
    // a section the model skipped keeps its title (label null) and group; no money key, no unit, no price number in a line
    expect(p.lines[3]).toMatchObject({ label: null, group: null, qty: null });
    for (const l of p.lines) expect(Object.keys(l).sort()).toEqual(['group', 'label', 'qty', 'qtyGuessed', 'section', 'was']);
    expect(await moneyDigest()).toBe(before);
  });

  it('a long bordereau comes as several proposals: from = 200 gives the next 50; past the end -> invalid_input', async () => {
    answers.push(answer({ groups: [], lines: [] }));
    const out = await runOk(OWNER(), { clientEventId: randomUUID(), task: 'bordereau', tenderId: tender, from: 200 });
    const d = (await drafts(OWNER())).find((x) => x.id === out.draftId)!;
    if (d.payload.task !== 'bordereau') throw new Error('kind');
    expect(d.payload.lines).toHaveLength(50);
    expect(d.payload.from).toBe(200);
    const r = await run(OWNER(), { clientEventId: randomUUID(), task: 'bordereau', tenderId: tender, from: 250 });
    expect([r.statusCode, (r.json() as { code?: string }).code]).toEqual([400, 'invalid_input']);
  });

  it('plan and pack: a company off the Marchés plan, or with the construction pack off, is refused before any call', async () => {
    const n = seen.length;
    await admin(`UPDATE companies SET construction_pack = false WHERE id = $1`, [A.companyId]);
    let r = await run(OWNER(), { clientEventId: randomUUID(), task: 'bordereau', tenderId: tender, from: 0 });
    expect([r.statusCode, (r.json() as { code?: string }).code]).toEqual([403, 'pack_off']);
    await admin(`UPDATE companies SET construction_pack = true, plan_tier = 'atelier' WHERE id = $1`, [A.companyId]);
    r = await run(OWNER(), { clientEventId: randomUUID(), task: 'bordereau', tenderId: tender, from: 0 });
    expect(r.statusCode).toBe(403);
    await admin(`UPDATE companies SET plan_tier = 'marches' WHERE id = $1`, [A.companyId]);
    expect(seen).toHaveLength(n);
  });
});

describe('prices', () => {
  const READ = {
    supplier: 'Quincaillerie Test', list_date: '05/12/2026',
    rows: [
      { ref: 'CIM-35', designation: 'Ciment CPJ 35 sac 50 kg', unit: 'sac', price: '68,50 DH', vat: '20 %', page: 1, box: [60, 100, 940, 140] },
      { ref: null, designation: 'Fer à béton 8 mm', unit: 'barre', price: '1 234,5', vat: null, page: 2, box: [60, 300, 100, 250] },
      { ref: 'X', designation: 'Sans prix', unit: 'u', price: 'sur demande', vat: null, page: 1, box: null },
    ],
  };

  it('reads one document as the caller: only the file goes out; printed prices converted in code; nothing written on a price list', async () => {
    const doc = await priceListDoc();
    const before = await moneyDigest();
    answers.push(answer(READ));
    const out = await runOk(OWNER(), { clientEventId: randomUUID(), task: 'prices', documentId: doc });
    expect(out.status).toBe('propose');
    const req = seen.at(-1)!;
    expect(req.documents).toHaveLength(1);
    expect(req.documents[0]!.mime).toBe('image/png');
    expect(req.documents[0]!.data.equals(PNG)).toBe(true);
    expect(req.perCall).toBe('');
    const text = JSON.stringify({ ...req, documents: [] });
    expect(text).not.toContain('Calcul IA A');
    const d = (await drafts(OWNER())).find((x) => x.id === out.draftId)!;
    expect(d.kind).toBe('calc_prices');
    expect(d.documentName).toBe('Liste prix.png');
    if (d.payload.task !== 'prices') throw new Error('kind');
    expect(d.payload.supplier).toBe('Quincaillerie Test');
    expect(d.payload.listDate).toBe('2026-12-05');
    expect(d.payload.rows).toEqual([
      { ref: 'CIM-35', designation: 'Ciment CPJ 35 sac 50 kg', unit: 'sac', unitCostCentimes: 6850, vatRateBp: 2000, page: 1, box: [60, 100, 940, 140] },
      { ref: null, designation: 'Fer à béton 8 mm', unit: 'barre', unitCostCentimes: 123450, vatRateBp: null, page: 2, box: null },
    ]);
    // a proposal is not a price list: nothing was written anywhere
    expect(await moneyDigest()).toBe(before);
    expect((await drafts(key(A, 'production'))).length).toBeGreaterThanOrEqual(0);
  });

  it('the proposal of a price list is for calc.templates only: calc.use alone sees none', async () => {
    const lines = await drafts(key(A, 'production'));
    expect(lines.every((x) => x.kind === 'calc_lines')).toBe(true);
    const owners = await drafts(OWNER());
    expect(owners.some((x) => x.kind === 'calc_prices')).toBe(true);
  });

  it('a person accepts row by row into the supplier price list; old price -> printed price; again a day later updates in place', async () => {
    const d = (await drafts(OWNER())).find((x) => x.kind === 'calc_prices')!;
    if (d.payload.task !== 'prices') throw new Error('kind');
    const rows = d.payload.rows.map((r, idx) => ({ idx, ref: r.ref, designation: r.designation, unit: r.unit, unitCostCentimes: r.unitCostCentimes, vatRateBp: r.vatRateBp }));
    // no old price yet
    expect(await c.data('calc_ai.old_prices', OWNER(), { supplier: 'Quincaillerie Test', rows: rows.map((r) => ({ ref: r.ref, designation: r.designation })) })).toEqual([null, null]);
    // calc.use alone cannot decide a price list
    expect((await c.op('calc_ai.accept_prices', key(A, 'production'), { id: d.id, supplier: 'Quincaillerie Test', listDate: '2026-12-05', rows })).status).toBe(403);
    // only the first row is kept (the person corrects its price)
    const ok = await c.data<{ listId: string; created: number; updated: number; same: number }>('calc_ai.accept_prices', OWNER(), {
      id: d.id, supplier: 'Quincaillerie Test', listDate: '2026-12-05', rows: [{ ...rows[0]!, unitCostCentimes: 6900 }],
    });
    expect([ok.created, ok.updated, ok.same]).toEqual([1, 0, 0]);
    const stored = await admin<{ designation: string; unit_cost_centimes: string; ref_key: string; supplier: string }>(`SELECT designation, unit_cost_centimes::text, ref_key, supplier FROM calc_price_list_rows WHERE list_id = $1`, [ok.listId]);
    expect(stored).toEqual([{ designation: 'Ciment CPJ 35 sac 50 kg', unit_cost_centimes: '6900', ref_key: 'cim-35', supplier: 'Quincaillerie Test' }]);
    // decided: it leaves the waiting list, cannot be decided again
    expect((await drafts(OWNER())).some((x) => x.id === d.id)).toBe(false);
    expect((await c.op('calc_ai.accept_prices', OWNER(), { id: d.id, supplier: 'Quincaillerie Test', listDate: '2026-12-05', rows: [rows[0]!] })).status).toBe(409);
    // a second reading of the same supplier's new list: old price -> printed price, then updated in place on the same day
    expect(await c.data('calc_ai.old_prices', OWNER(), { supplier: 'quincaillerie test', rows: [{ ref: 'CIM-35', designation: 'Ciment' }, { ref: 'ZZ', designation: 'Autre' }] })).toEqual([{ costCentimes: 6900, listDate: '2026-12-05' }, null]);
    const doc2 = await priceListDoc('Liste 2.png');
    answers.push(answer({ ...READ, rows: [READ.rows[0]] }));
    const out2 = await runOk(OWNER(), { clientEventId: randomUUID(), task: 'prices', documentId: doc2 });
    const again = await c.data<{ listId: string; updated: number }>('calc_ai.accept_prices', OWNER(), {
      id: out2.draftId, supplier: 'Quincaillerie Test', listDate: '2026-12-05', rows: [{ idx: 0, ref: 'CIM-35', designation: 'Ciment CPJ 35 sac 50 kg', unit: 'sac', unitCostCentimes: 7100, vatRateBp: 2000 }],
    });
    expect([again.listId, again.updated]).toEqual([ok.listId, 1]);
    expect((await admin<{ version: number }>(`SELECT version FROM calc_price_list_rows WHERE list_id = $1`, [ok.listId]))[0]!.version).toBe(2);
  });

  it('an unreadable document (not found / not a picture) fails the run without a call, no document of another kind is sent', async () => {
    const n = seen.length;
    const txt = await priceListDoc('notes.png', Buffer.from('not a png at all, just text'));
    const out = await runOk(OWNER(), { clientEventId: randomUUID(), task: 'prices', documentId: txt });
    expect(out).toMatchObject({ status: 'echec', errorCode: 'document_unreadable' });
    expect(seen).toHaveLength(n);
    const r = await run(OWNER(), { clientEventId: randomUUID(), task: 'prices', documentId: randomUUID() });
    expect(r.statusCode).toBe(404);
  });
});

describe('quota and budget: the existing caps', () => {
  it('the plan quota (monthly AI documents) and the budget stop a run before any call; failed calls do not use the quota', async () => {
    const n = seen.length;
    const quota = (await admin<{ q: number }>(`SELECT (t.monthly_ai_docs + app._plan_extra_ai_packs(c.id) * t.extra_pack_docs)::int AS q FROM companies c JOIN plan_tiers t ON t.code = c.plan_tier WHERE c.id = $1`, [A.companyId]))[0]!.q;
    const used = (await admin<{ n: number }>(`SELECT app._plan_used_ai_docs($1)::int AS n`, [A.companyId]))[0]!.n;
    await admin(
      `INSERT INTO ai_usage (company_id, task, model, input_tokens, output_tokens, cost_micro_usd, outcome, user_id)
       SELECT $1, 'calc_lines', 'claude-sonnet-5-5', 1, 1, 0, 'ok', $2 FROM generate_series(1, $3)`,
      [A.companyId, A.userIds.owner, quota - used],
    );
    try {
      let r = await run(OWNER(), { ...SUGGEST, clientEventId: randomUUID() });
      expect([r.statusCode, (r.json() as { code?: string }).code]).toEqual([409, 'ai_budget_exceeded']);
      // a free slot again: the budget (0140) is the next cap
      await admin(`DELETE FROM ai_usage WHERE company_id = $1 AND cost_micro_usd = 0 AND task = 'calc_lines'`, [A.companyId]);
      await admin(`SELECT app.admin_set_ai_budget($1, 1)`, [A.companyId]);
      r = await run(OWNER(), { ...SUGGEST, clientEventId: randomUUID() });
      expect([r.statusCode, (r.json() as { code?: string }).code]).toEqual([402, 'AI_CREDITS_EXHAUSTED']);
    } finally {
      await admin(`DELETE FROM ai_usage WHERE company_id = $1 AND cost_micro_usd = 0 AND task = 'calc_lines'`, [A.companyId]);
      await admin(`SELECT app.admin_set_ai_budget($1, NULL)`, [A.companyId]);
    }
    expect(seen).toHaveLength(n);
  });

  it('a run in flight reserves its worst case in the budget and counts as one document', async () => {
    const before = (await admin<{ n: number; c: string }>(`SELECT app._plan_used_ai_docs($1)::int AS n, app._ai_committed($1)::text AS c`, [A.companyId]))[0]!;
    const run1 = (await admin<{ id: string }>(
      `INSERT INTO calc_ai_runs (company_id, client_event_id, request_hash, task, model, created_by) VALUES ($1, gen_random_uuid(), 'x', 'prices', 'claude-sonnet-5-5', $2) RETURNING id::text AS id`,
      [A.companyId, A.userIds.owner],
    ))[0]!.id;
    const after = (await admin<{ n: number; c: string }>(`SELECT app._plan_used_ai_docs($1)::int AS n, app._ai_committed($1)::text AS c`, [A.companyId]))[0]!;
    expect(after.n).toBe(before.n + 1);
    expect(BigInt(after.c) - BigInt(before.c)).toBe(BigInt((await admin<{ w: string }>(`SELECT app._ai_worst_case('calc_prices', 'claude-sonnet-5-5')::text AS w`))[0]!.w));
    await admin(`DELETE FROM calc_ai_runs WHERE id = $1`, [run1]);
  });
});

describe('D14: no price, cost, rate or margin on any AI path', () => {
  it('the only tables the begin / finish functions write are ai_drafts, calc_ai_runs and ai_usage; none carries money', () => {
    const read = (f: string) => readFileSync(fileURLToPath(new URL(`../../db/migrations/${f}`, import.meta.url)), 'utf8');
    const sql1441 = read('1441_calc_ai_run.sql');
    const sql1444 = read('1444_calc_ai_bordereau_on_calc.sql');
    const targets = [...(sql1441 + sql1444).matchAll(/(?:INSERT INTO|UPDATE|DELETE FROM)\s+public\.(\w+)/g)].map((m) => m[1]);
    expect([...new Set(targets)].sort()).toEqual(['ai_drafts', 'ai_usage', 'calc_ai_runs']);
    // the LATEST begin (1444: the bordereau reads the linked calculation) names its columns: never the money ones
    const begin = sql1444.slice(sql1444.indexOf('FUNCTION app.calc_ai_begin'));
    for (const col of ['unit_price_centimes', 'vat_rate_bp', 'ht_centimes', 'vat_centimes', 'ttc_centimes', 'estimated', 'amount_centimes', 'unit_cost_centimes', 'item_id', 'product_id', 'rate_bp', 'cost_centimes', 'price_centimes', 'cost_basis', 'percent_bp'])
      expect([col, begin.includes(col)]).toEqual([col, false]);
    const tenderBranch = begin.slice(begin.indexOf("ELSIF p_task = 'bordereau'"), begin.indexOf('IF p_document IS NULL'));
    expect(tenderBranch).not.toMatch(/SELECT\s+\*/i);
    expect(tenderBranch).not.toMatch(/(cs|pl|ts|lo)\.\*|row_to_json|to_jsonb\(/i);
    // the routes and parsers never name a money column of the calculator either
    const ts = ['../src/ai/calc-ai.ts', '../src/ai/calc-routes.ts'].map((f) => readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8')).join('\n');
    for (const bad of ['calc_rates', 'calc_sections', 'calc_estimates', 'calc_price_list_rows', 'calc.costs_set', 'calc.price_set']) expect([bad, ts.includes(bad)]).toEqual([bad, false]);
  });

  it('a calc_lines proposal cannot carry a money key (closed key lists, checked in the database)', async () => {
    const bad = (payload: object, task = 'suggest') => admin(`SELECT app._calc_ai_check_payload($1, $2::jsonb)`, [task, JSON.stringify(payload)]);
    const base = { task: 'suggest', templateKey: 'libre', title: null, flags: [], lines: [{ key: 'a', label: 'A', unit: null, qty: '1' }] };
    await expect(bad({ ...base, lines: [] })).resolves.toBeDefined(); // a template-only suggestion is allowed (M6)
    await expect(bad({ ...base, task: 'prices' }, 'prices')).rejects.toThrow();
    await expect(bad(base)).resolves.toBeDefined();
    await expect(bad({ ...base, lines: [{ key: 'a', label: 'A', unit: null, qty: '1', unitCostCentimes: 5 }] })).rejects.toThrow(/invalid_event/);
    await expect(bad({ ...base, price: 5 })).rejects.toThrow(/invalid_event/);
    const b = { task: 'bordereau', tenderId: randomUUID(), estimateId: randomUUID(), from: 0, groups: [], flags: [], lines: [{ section: randomUUID(), group: null, label: 'A', qty: '1', qtyGuessed: false, was: 'T' }] };
    await expect(bad(b, 'bordereau')).resolves.toBeDefined();
    await expect(bad({ ...b, lines: [{ ...b.lines[0], marginBp: 5 }] }, 'bordereau')).rejects.toThrow(/invalid_event/);
    await expect(bad({ ...b, lines: Array.from({ length: 201 }, () => b.lines[0]) }, 'bordereau')).rejects.toThrow(/invalid_input/);
    // the table itself refuses more than 200 lines too
    await expect(
      admin(`INSERT INTO ai_drafts (company_id, kind, payload, created_by) VALUES ($1, 'calc_lines', jsonb_build_object('lines', (SELECT jsonb_agg('{}'::jsonb) FROM generate_series(1, 201))), $2)`, [A.companyId, A.userIds.owner]),
    ).rejects.toThrow();
  });

  it('after every run above the money of the calculator tables is byte-identical (and no hint is stored)', async () => {
    const before = await moneyDigest();
    answers.push(answer({ template_key: 'libre', title: 'Un calcul', answers: [] }, 'end_turn'));
    await runOk(OWNER(), { ...SUGGEST, clientEventId: randomUUID() });
    expect(await moneyDigest()).toBe(before);
    // and no proposal of the calculator names money anywhere (the printed prices of a supplier list are the one stated exception)
    const all = (await drafts(OWNER(), null)).filter((x) => x.kind === 'calc_lines');
    expect(all.length).toBeGreaterThanOrEqual(2);
    for (const d of all) expect(moneyKeys(d.payload)).toEqual([]);
  });

  it('on an AI channel every reading and deciding function is refused (the calc wall)', async () => {
    const ctx = { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId };
    const asAi = (sql: string, params: unknown[] = []) =>
      t.asUser(ctx, async (q) => {
        await q(`SELECT set_config('app.ai_channel', '1', true)`);
        return q(sql, params);
      });
    await expect(asAi(`SELECT app.calc_ai_drafts_list(NULL)`)).rejects.toThrow(/forbidden_role/);
    await expect(asAi(`SELECT app.calc_ai_reject($1, NULL)`, [randomUUID()])).rejects.toThrow(/forbidden_role/);
    await expect(asAi(`SELECT app.calc_ai_old_prices('x', ARRAY['a'])`)).rejects.toThrow(/forbidden_role/);
    await expect(asAi(`SELECT app.calc_ai_accept_prices($1, 'x', current_date, 'ht', '[]'::jsonb)`, [randomUUID()])).rejects.toThrow(/forbidden_role/);
    await expect(asAi(`SELECT app.calc_ai_draft_decide($1, NULL, 0)`, [randomUUID()])).rejects.toThrow(/forbidden_role/);
  });

  it('the generic Mosaid IA list never shows a calculator proposal', async () => {
    expect((await c.data<unknown[]>('ai_drafts.list', OWNER(), { status: null })).some((x) => ['calc_lines', 'calc_prices'].includes((x as { kind: string }).kind))).toBe(false);
  });
});

describe('a person accepts line by line, through the ordinary writers', () => {
  it('suggest: calc.create from the template, then the kept answers as a calc.save (no money field), then the proposal is closed', async () => {
    const tpl = (await admin<{ key: string; body: { variables: { key: string }[] } }>(
      `SELECT key, body FROM calc_templates WHERE company_id IS NULL AND jsonb_array_length(body -> 'variables') >= 2 ORDER BY key LIMIT 1`,
    ))[0]!;
    const [v1, v2] = tpl.body.variables;
    answers.push(answer({ template_key: tpl.key, title: 'Mon hangar', answers: [{ key: v1!.key, value: '12' }, { key: v2!.key, value: '8' }] }));
    const out = await runOk(OWNER(), { ...SUGGEST, clientEventId: randomUUID() });
    const d = (await drafts(OWNER())).find((x) => x.id === out.draftId)!;
    if (d.payload.task !== 'suggest') throw new Error('kind');
    const id = await c.create(OWNER(), { templateKey: d.payload.templateKey, title: d.payload.title ?? undefined, customerId: null, lang: 'fr' });
    const e0 = await c.get(OWNER(), id);
    expect(e0.revision).toBe(1); // web ai-help CREATED_REVISION: a calculation is at revision 1 right after calc.create from a template
    // the person keeps only the first answer
    const patch = suggestPatch([d.payload.lines[0]!], d.payload.title);
    expect(moneyKeys(patch)).toEqual([]);
    await c.save(OWNER(), e0, patch);
    const e1 = await c.get(OWNER(), id);
    expect(e1.variables.find((v) => v.key === v1!.key)!.value).toBe('12');
    expect(e1.title).toBe('Mon hangar');
    expect(await c.data('calc_ai.decide', OWNER(), { id: d.id, resultId: id, accepted: 1 })).toEqual({ ok: true });
    const closed = (await drafts(OWNER(), 'accepted')).find((x) => x.id === d.id)!;
    expect([closed.status, closed.resultId]).toEqual(['accepted', id]);
    expect((await c.op('calc_ai.decide', OWNER(), { id: d.id, resultId: id, accepted: 1 })).status).toBe(409);
  });

  it('bordereau: the kept lines relabel the sections of the calculation linked to the tender (still linked, no new section), a blank quantity takes the guess; money untouched', async () => {
    answers.push(answer({ groups: [{ title: 'Fondations' }], lines: [{ n: 1, group: 0, label: 'Béton' }, { n: 2, group: 0, label: 'Semelles', quantity: '7' }, { n: 3, group: 0, label: 'Dalle' }] }));
    const out = await runOk(OWNER(), { clientEventId: randomUUID(), task: 'bordereau', tenderId: tender, from: 0 });
    const d = (await drafts(OWNER())).find((x) => x.id === out.draftId)!;
    if (d.payload.task !== 'bordereau') throw new Error('kind');
    const moneyBefore = await sectionMoney(d.payload.estimateId);
    const e0 = await c.get(OWNER(), d.payload.estimateId);
    const base = { groups: e0.groups, sections: e0.sections.map((s) => ({ id: s.id, groupId: s.groupId, position: s.position, title: s.title, mode: s.mode, priceNo: s.priceNo, unit: s.unit, qty: s.qty })) };
    const kept = d.payload.lines.slice(0, 3);
    const patch = bordereauPatch(base, d.payload.groups, kept, () => randomUUID());
    expect(moneyKeys(patch)).toEqual([]);
    expect(patch.sections!.upsert).toHaveLength(3);
    await c.save(OWNER(), e0, patch);
    const e1 = await c.get(OWNER(), d.payload.estimateId);
    expect(e1.sections).toHaveLength(250); // no new section
    const by = (id: string) => e1.sections.find((x) => x.id === id)!;
    expect([by(kept[0]!.section).title, by(kept[1]!.section).title, by(kept[2]!.section).title]).toEqual(['Béton', 'Semelles', 'Dalle']);
    expect(Number(by(kept[0]!.section).qty)).toBe(10); // printed, untouched
    expect(Number(by(kept[1]!.section).qty)).toBe(7); // blank (the tender line printed none): the guess, « à vérifier »
    expect(e1.groups.map((g) => g.title)).toEqual(['Fondations']);
    // still linked to the tender and to its lines
    expect((await admin<{ n: number }>(`SELECT count(*)::int AS n FROM calc_tender_sections WHERE estimate_id = $1`, [d.payload.estimateId]))[0]!.n).toBe(250);
    expect((await admin<{ e: string }>(`SELECT estimate_id::text AS e FROM calc_tender_links WHERE tender_id = $1`, [tender]))[0]!.e).toBe(d.payload.estimateId);
    // nothing was priced: every section money column is what it was before the save (the guessed quantity of a section without lines prices nothing)
    expect(await sectionMoney(d.payload.estimateId)).toBe(moneyBefore);
    expect(await c.data('calc_ai.decide', OWNER(), { id: d.id, resultId: d.payload.estimateId, accepted: 3 })).toEqual({ ok: true });
  });

  it('reject closes a proposal with a reason; again changes nothing', async () => {
    answers.push(answer({ template_key: 'libre', title: 'Rejeté', answers: [{ key: 'x', value: '1' }] }));
    // the 'libre' template has no variable: that answer is unusable, so use a real proposal
    const tpl = (await admin<{ key: string; body: { variables: { key: string }[] } }>(`SELECT key, body FROM calc_templates WHERE company_id IS NULL AND jsonb_array_length(body -> 'variables') >= 1 LIMIT 1`))[0]!;
    answers.length = 0;
    answers.push(answer({ template_key: tpl.key, title: 'Rejeté', answers: [{ key: tpl.body.variables[0]!.key, value: '3' }] }));
    const out = await runOk(OWNER(), { ...SUGGEST, clientEventId: randomUUID() });
    expect(await c.data('calc_ai.reject', OWNER(), { id: out.draftId, reason: 'Pas le bon modèle' })).toEqual({ ok: true });
    const r = (await drafts(OWNER(), 'rejected')).find((x) => x.id === out.draftId)!;
    expect([r.status, r.rejectReason]).toEqual(['rejected', 'Pas le bon modèle']);
    expect((await drafts(OWNER())).some((x) => x.id === out.draftId)).toBe(false);
  });

  it('a proposal of another company is not found', async () => {
    const mine = (await drafts(OWNER(), null))[0]!;
    expect((await c.op('calc_ai.reject', key(B, 'owner'), { id: mine.id, reason: null })).status).toBe(404);
  });
});


describe('Fable review fixes (M1-M7, S1, C)', () => {
  const grant = (code: string) => admin(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [A.companyId, A.roleIds.ventes, code]);
  const revoke = (code: string) => admin(`DELETE FROM role_permissions WHERE company_id = $1 AND role_id = $2 AND permission_code = $3`, [A.companyId, A.roleIds.ventes, code]);
  const PRICE_ANSWER = { supplier: 'Fournisseur TTC', list_date: '05/12/2026', rows: [{ ref: 'A1', designation: 'Article avec TVA', unit: 'u', price: '120,00', vat: '20 %', page: 1, box: null }, { ref: 'A2', designation: 'Article sans TVA lue', unit: 'u', price: '50,00', vat: null, page: 1, box: null }] };
  const priceDraft = async (answerBody: object = PRICE_ANSWER) => {
    answers.push(answer(answerBody));
    const doc = await priceListDoc(`liste-${randomUUID().slice(0, 4)}.png`);
    return (await runOk(OWNER(), { clientEventId: randomUUID(), task: 'prices', documentId: doc })).draftId!;
  };

  it('M6: a template with no variable is still a proposal (0 lines); the blank « libre » with nothing to fill is a failure that costs no quota', async () => {
    answers.push(answer({ template_key: 'charpente_metallique', title: 'Hangar 20 x 40', answers: [] }));
    const out = await runOk(OWNER(), { ...SUGGEST, clientEventId: randomUUID() });
    expect(out.status).toBe('propose');
    const d = (await drafts(OWNER())).find((x) => x.id === out.draftId)!;
    expect(d.payload).toMatchObject({ task: 'suggest', templateKey: 'charpente_metallique', lines: [] });
    // accepted empty: closes with 0
    expect(await c.data('calc_ai.decide', OWNER(), { id: d.id, resultId: null, accepted: 0 })).toEqual({ ok: true });
    const docs = (await admin<{ n: number }>(`SELECT app._plan_used_ai_docs($1)::int AS n`, [A.companyId]))[0]!.n;
    answers.push(answer({ template_key: 'libre', title: 'x', answers: [] }));
    expect(await runOk(OWNER(), { ...SUGGEST, clientEventId: randomUUID() })).toMatchObject({ status: 'echec', errorCode: 'bad_answer' });
    expect((await admin<{ n: number }>(`SELECT app._plan_used_ai_docs($1)::int AS n`, [A.companyId]))[0]!.n).toBe(docs);
  });

  it('M1: a site-scoped person (sites.view) holding calc.use + calc.price + calc.templates gets no supplier price on any path; suggest still works', async () => {
    const draftId = await priceDraft();
    await grant('sites.view');
    try {
      const V = key(A, 'ventes');
      const n = seen.length;
      expect((await run(V, { clientEventId: randomUUID(), task: 'prices', documentId: await priceListDoc('x.png') })).statusCode).toBe(403);
      expect((await c.op('calc_ai.old_prices', V, { supplier: 'S', rows: [{ ref: null, designation: 'A' }] })).status).toBe(403);
      expect((await c.op('calc_ai.accept_prices', V, { id: draftId, supplier: 'S', listDate: '2026-12-05', rows: [{ idx: 0, ref: 'A1', designation: 'A', unit: null, unitCostCentimes: 1, vatRateBp: null }] })).status).toBe(403);
      expect((await c.op('calc_ai.reject', V, { id: draftId, reason: null })).status).toBe(403);
      expect((await c.data<CalcAiDraft[]>('calc_ai.drafts', V, { status: null })).some((x) => x.kind === 'calc_prices')).toBe(false);
      expect(await c.data('calc_ai.state', V, {})).toMatchObject({ prices: false, suggest: true });
      expect(seen).toHaveLength(n);
      answers.push(answer({ template_key: 'charpente_metallique', title: 'Hangar', answers: [] }));
      expect((await run(V, { ...SUGGEST, clientEventId: randomUUID() })).statusCode).toBe(200);
    } finally {
      await revoke('sites.view');
    }
    // the same person, not site-scoped, is allowed
    expect(await c.data('calc_ai.state', key(A, 'ventes'), {})).toMatchObject({ prices: true });
    await c.data('calc_ai.reject', OWNER(), { id: draftId, reason: null });
  });

  it('M2: the audit log keeps who and when of a proposal, never its payload (no printed price in any audit row)', async () => {
    const id = await priceDraft();
    await c.data('calc_ai.accept_prices', OWNER(), { id, supplier: 'Fournisseur Audit', listDate: '2026-12-05', rows: [{ idx: 0, ref: 'A1', designation: 'Article avec TVA', unit: 'u', unitCostCentimes: 12000, vatRateBp: 2000 }] });
    const rows = await admin<{ action: string; new_row: unknown }>(`SELECT action, new_row FROM audit_log WHERE table_name = 'ai_drafts' ORDER BY id`);
    expect(rows.length).toBeGreaterThan(2);
    const text = JSON.stringify(rows);
    expect(text).not.toContain('unitCostCentimes');
    expect(text).not.toContain('Article avec TVA');
    expect(text).toContain('[masqué]');
    expect(rows.some((r) => r.action === 'update')).toBe(true);
  });

  it('B2: a bordereau proposal in the OLD shape (#410, no estimateId) is not listed and does not break the list', async () => {
    const old = { task: 'bordereau', tenderId: tender, from: 0, title: null, groups: [], flags: [], lines: [{ group: null, priceNo: null, label: 'Ancien', unit: null, qty: '1', qtyGuessed: false }] };
    const id = (await admin<{ id: string }>(`INSERT INTO ai_drafts (company_id, kind, payload, created_by) VALUES ($1, 'calc_lines', $2::jsonb, $3) RETURNING id::text AS id`, [A.companyId, JSON.stringify(old), A.userIds.owner]))[0]!.id;
    const list = await drafts(OWNER(), null);
    expect(list.length).toBeGreaterThan(0);
    expect(list.some((x) => x.id === id)).toBe(false);
    await admin(`DELETE FROM ai_drafts WHERE id = $1`, [id]);
  });

  it('M3: a bordereau proposal needs tenders.view + Marchés + pack to be read, decided or rejected (a métreur with calc.use only gets 404)', async () => {
    answers.push(answer({ groups: [], lines: [] }));
    const out = await runOk(OWNER(), { clientEventId: randomUUID(), task: 'bordereau', tenderId: tender, from: 0 });
    const P = key(A, 'production');
    expect((await c.data<CalcAiDraft[]>('calc_ai.drafts', P, { status: null })).some((x) => x.payload.task === 'bordereau')).toBe(false);
    expect((await c.op('calc_ai.decide', P, { id: out.draftId, resultId: null, accepted: 0 })).status).toBe(404);
    expect((await c.op('calc_ai.reject', P, { id: out.draftId, reason: null })).status).toBe(404);
    expect(await c.data('calc_ai.state', P, {})).toMatchObject({ bordereau: false });
    expect((await drafts(OWNER())).some((x) => x.id === out.draftId)).toBe(true);
    await c.data('calc_ai.reject', OWNER(), { id: out.draftId, reason: null });
  });

  it('C: prices printed TTC are brought to HT with each row\'s own VAT (rounded once); a kept row with no VAT read refuses the whole acceptance; HT is the default', async () => {
    const id = await priceDraft();
    const row = (idx: number, ref: string, cost: number, vat: number | null) => ({ idx, ref, designation: `Article ${ref}`, unit: 'u', unitCostCentimes: cost, vatRateBp: vat });
    const refused = await c.op('calc_ai.accept_prices', OWNER(), { id, supplier: 'Fournisseur TTC', listDate: '2026-12-05', basis: 'ttc', rows: [row(0, 'A1', 12000, 2000), row(1, 'A2', 5000, null)] });
    expect([refused.status, refused.body.code]).toEqual([400, 'vat_missing']);
    expect((await admin<{ n: number }>(`SELECT count(*)::int AS n FROM calc_price_lists WHERE supplier = 'Fournisseur TTC'`))[0]!.n).toBe(0);
    const ok = await c.data<{ listId: string; created: number }>('calc_ai.accept_prices', OWNER(), { id, supplier: 'Fournisseur TTC', listDate: '2026-12-05', basis: 'ttc', rows: [row(0, 'A1', 12000, 2000), row(1, 'A3', 6850, 0)] });
    expect(ok.created).toBe(2);
    const stored = await admin<{ ref: string; c: string }>(`SELECT ref, unit_cost_centimes::text AS c FROM calc_price_list_rows WHERE list_id = $1 ORDER BY ref`, [ok.listId]);
    expect(stored).toEqual([{ ref: 'A1', c: '10000' }, { ref: 'A3', c: '6850' }]);
  });

  it('a section title typed by the person never reaches the model (only the tender designation does); it comes back as `was` on our side', async () => {
    const MARK = 'MARQUEUR-TITRE-PERSONNEL-93817';
    let e = await c.get(OWNER(), linked);
    const s3 = e.sections[2]!;
    const rename = async (title: string) => {
      e = await c.get(OWNER(), linked);
      await c.save(OWNER(), e, { sections: { upsert: [{ id: s3.id, groupId: s3.groupId, position: s3.position, title, mode: 'per_unit', priceNo: s3.priceNo, unit: s3.unit, qty: s3.qty }], remove: [] } });
    };
    await rename(MARK);
    try {
      answers.push(answer({ groups: [], lines: [] }));
      const out = await runOk(OWNER(), { clientEventId: randomUUID(), task: 'bordereau', tenderId: tender, from: 0 });
      const sent = JSON.stringify(seen.at(-1));
      expect(sent).not.toContain(MARK);
      const d = (await drafts(OWNER())).find((x) => x.id === out.draftId)!;
      if (d.payload.task !== 'bordereau') throw new Error('kind');
      expect(d.payload.lines.find((l) => l.section === s3.id)!.was).toBe(MARK);
      await c.data('calc_ai.reject', OWNER(), { id: out.draftId, reason: null });
    } finally {
      await rename(s3.title);
    }
  });

  it('S1: calc_ai.state says which helps are on for this person (a company with every switch off: none)', async () => {
    expect(await c.data('calc_ai.state', OWNER(), {})).toEqual({ suggest: true, bordereau: true, prices: true });
    expect(await c.data('calc_ai.state', key(B, 'owner'), {})).toEqual({ suggest: false, bordereau: false, prices: false });
    expect(await c.data('calc_ai.state', key(A, 'production'), {})).toEqual({ suggest: true, bordereau: false, prices: false });
  });

  it('M7 (last): across EVERY request of this file, no planted amount (tender price / cost, rate, library cost, price list, CMUP) reaches a model, document titles included', () => {
    expect(seen.length).toBeGreaterThan(10);
    for (const req of seen) {
      const text = JSON.stringify({ ...req, documents: req.documents.map((d) => d.title) });
      for (const v of Object.values(SENTINELS)) expect([v, text.includes(String(v))]).toEqual([v, false]);
      expect(text).not.toMatch(/Fournisseur témoin|Article témoin|Ligne témoin|\.png/);
    }
  });
});
