// Calculateur de devis, phase 2d (migration 1421): « Calculer » on a CRM card, the card's calculations and their quote,
// and the Accueil tiles (calc.stats). Through the HTTP API:
//   prefill        the card's customer and title go into the new calculation; replay-safe; a lost, unknown or invisible
//                  card is refused; the client can send neither a customer nor a title
//   status         the status of a card's calculation follows its quote (never typed twice); won / lost stays the CRM's
//                  own action; a new version keeps the card; the quote of the calculation belongs to the card
//   tiles          calc.stats numbers (open, waiting, won / lost, win rate by count and by amount), one count per job
//   rights         calc.use sees counts and no money; money with calc.price; no CRM right, no card; the AI channel and
//                  other companies get nothing
//   plan           the bridge follows the CRM prefix (Pro); the stats are core (every plan)
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CalcEstimate } from '@erp/contract';
import { seedCompany, seedPartners, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { makeCalcClient, type CalcClient } from './calc-helpers.js';
import { mirrorSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let A: SeededCompany;
let B: SeededCompany;
let S: SeededCompany;
let customer = '';
let customerS = '';
let c: CalcClient;
const errorLogs: string[] = [];

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const s = contexts.get(token);
  return s ? { ...s, pinVerifiedAt: new Date() } : null;
};
const tok = (co: SeededCompany, role: Role) => {
  const k = `${co.companyId}.${role}`;
  contexts.set(k, { userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId, isShop: false });
  return k;
};
const owner = () => tok(A, 'owner');
/** Salesperson: the ventes template holds crm.view + crm.manage; calc.use is ticked (no calc.price). */
const seller = () => tok(A, 'ventes');
/** Calc.use without any CRM right. */
const nocrm = () => tok(A, 'achats');

type Calc = { id: string; version: number; title: string; customerId: string | null; status: string; quoteId: string | null; quoteNumber: string | null; priceCentimes: number | null; frozen: boolean; templateKey: string | null };
type Stats = { total: number; openCount: number; waitingCount: number; wonCount: number; lostCount: number; decidedCount: number; windowMonths: number; winRateBp: number | null;
  waitingCentimes: number | null; wonCentimes: number | null; decidedCentimes: number | null; winRateAmountBp: number | null };

const card = async (token: string, name: string, extra: object = {}) => (await c.data<{ id: string }>('opportunities.create', token, { clientEventId: randomUUID(), name, ...extra })).id;
const calcsOf = (token: string, opportunityId: string) => c.data<Calc[]>('opportunities.calcs', token, { opportunityId });
const calculer = (token: string, opportunityId: string, extra: object = {}) =>
  c.op('opportunities.create_calc', token, { clientEventId: randomUUID(), opportunityId, ...extra });
const htOf = async (quoteId: string) => Number((await t.asAdmin((q) => q<{ ht_centimes: string }>('SELECT ht_centimes FROM quotes WHERE id = $1', [quoteId])))[0]!.ht_centimes);

/** A priced calculation (cost = k + 20000, margin 20 %) for a company's owner; optionally started from a card. */
async function priced(co: SeededCompany, k: number, opts: { cust?: string; opp?: string; title?: string } = {}): Promise<CalcEstimate> {
  const token = tok(co, 'owner');
  let id: string;
  if (opts.opp) {
    const r = await calculer(token, opts.opp);
    expect(r.status).toBe(200);
    id = (r.body.data as { id: string }).id;
  } else id = await c.create(token, { templateKey: 'libre', title: opts.title ?? `Calcul ${k}`, customerId: opts.cust });
  let e = await c.get(token, id);
  await c.costs(token, e, [{ lineId: e.lines[0]!.id, unitCostCentimes: k }, { lineId: e.lines[1]!.id, unitCostCentimes: 20000 }]);
  e = await c.get(token, id);
  await c.price(token, e, { rateBp: 2000 });
  return c.get(token, id);
}
const toQuote = async (co: SeededCompany, e: CalcEstimate) =>
  (await c.data<{ quoteId: string }>('calc.to_quote', tok(co, 'owner'), { clientEventId: randomUUID(), id: e.id, revision: e.revision })).quoteId;

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t);
  app = buildServer({ db: pool, sessions: mirrorSessions(sessions), config: testConfig({ logLevel: 'error' }) });
  A = await seedCompany(t, 'Calcul CRM A');
  B = await seedCompany(t, 'Calcul CRM B');
  S = await seedCompany(t, 'Calcul Stats');
  ({ customer } = await seedPartners(t, A));
  ({ customer: customerS } = await seedPartners(t, S));
  await t.asAdmin(async (q) => {
    for (const co of [A, B, S]) {
      await q('UPDATE companies SET prices_include_vat = false WHERE id = $1', [co.companyId]);
      await q(`INSERT INTO units (company_id, code) VALUES ($1, 'kg'), ($1, 'm²') ON CONFLICT (company_id, code) DO NOTHING`, [co.companyId]);
    }
    // calc.use for the salesperson and for a role with no CRM right
    await q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'calc.use'), ($1, $3, 'calc.use')`, [A.companyId, A.roleIds.ventes, A.roleIds.achats]);
    await q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'calc.use')`, [S.companyId, S.roleIds.ventes]);
  });
  c = makeCalcClient(app, errorLogs);
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('« Calculer » on a card: customer and title prefilled', () => {
  it('the new calculation takes the card customer and name; the card lists it; replay gives the same calculation', async () => {
    const opp = await card(seller(), 'Cuisine Riad', { customerId: customer });
    const event = randomUUID();
    const body = { clientEventId: event, opportunityId: opp, templateKey: 'libre', lang: 'fr' };
    const first = await c.op('opportunities.create_calc', seller(), body);
    expect(first.status).toBe(200);
    const id = (first.body.data as { id: string }).id;
    const again = await c.op('opportunities.create_calc', seller(), body);
    expect((again.body.data as { id: string }).id).toBe(id);
    const e = await c.get(seller(), id);
    expect(e).toMatchObject({ title: 'Cuisine Riad', customerId: customer, origin: 'calculateur', templateKey: 'libre', frozen: false, status: 'draft' });
    const list = await calcsOf(seller(), opp);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id, title: 'Cuisine Riad', customerId: customer, status: 'draft', quoteId: null, quoteNumber: null, version: 1 });
    // the link is the only difference with a plain calculation
    expect(Number((await t.asAdmin((q) => q<{ n: string }>('SELECT count(*) AS n FROM calc_estimates WHERE opportunity_id = $1', [opp])))[0]!.n)).toBe(1);
  });

  it('a card without a customer gives a calculation without a customer; a long card name is cut to the title limit', async () => {
    const opp = await card(seller(), 'N'.repeat(200));
    const r = await calculer(seller(), opp);
    expect(r.status).toBe(200);
    const e = await c.get(seller(), (r.body.data as { id: string }).id);
    expect(e.customerId).toBeNull();
    expect(e.title).toBe('N'.repeat(160));
  });

  it('the client sends neither a customer nor a title: the card decides', async () => {
    const opp = await card(seller(), 'Porte garage', { customerId: customer });
    expect((await calculer(seller(), opp, { customerId: randomUUID() })).status).toBe(400);
    expect((await calculer(seller(), opp, { title: 'Autre' })).status).toBe(400);
    expect((await calculer(seller(), opp, { templateKey: 'Pas un nom' })).status).toBe(400);
    expect((await calcsOf(seller(), opp))).toHaveLength(0);
  });

  it('a lost card is refused (invalid_transition), an unknown card is not found, another company cannot reach it', async () => {
    const opp = await card(seller(), 'Perdu');
    const reason = (await c.data<{ id: string }[]>('crm_lost_reasons.list', seller(), {}))[0]!.id;
    expect((await c.op('opportunities.mark_lost', seller(), { opportunityId: opp, lostReasonId: reason, note: '' })).status).toBe(200);
    const lost = await calculer(seller(), opp);
    expect([lost.status, lost.body.code]).toEqual([409, 'invalid_transition']);
    expect((await calculer(seller(), randomUUID())).body.code).toBe('not_found');
    const other = await card(owner(), 'Carte de A', { customerId: customer });
    expect((await calculer(tok(B, 'owner'), other)).body.code).toBe('not_found');
    expect(await calcsOf(tok(B, 'owner'), other)).toEqual([]);
    expect(await t.asAdmin((q) => q('SELECT 1 FROM calc_estimates WHERE opportunity_id = $1', [other]))).toHaveLength(0);
  });

  it('a salesperson cannot start a calculation on a card he cannot see (row rule); the owner can', async () => {
    const opp = await card(owner(), 'Carte du patron');
    expect((await calculer(seller(), opp)).body.code).toBe('not_found');
    expect(await calcsOf(seller(), opp)).toEqual([]);
    expect((await calculer(owner(), opp)).status).toBe(200);
    expect(await calcsOf(seller(), opp)).toEqual([]);
    expect(await calcsOf(owner(), opp)).toHaveLength(1);
  });
});

describe('the status follows the quote; won / lost stays the CRM\'s own action', () => {
  it('draft -> quoted -> sent -> won, never stored; the card stays open; the quote belongs to the card', async () => {
    const opp = await card(owner(), 'Terrasse', { customerId: customer });
    const e = await priced(A, 100000, { opp });
    expect((await calcsOf(owner(), opp))[0]).toMatchObject({ status: 'draft', quoteId: null });
    const q = await toQuote(A, e);
    expect((await calcsOf(owner(), opp))[0]).toMatchObject({ status: 'quoted', quoteId: q, frozen: false });
    // the quote is on the card (« Devis » tab), made by the calculation, not by the CRM
    const got = await c.data<{ quotes: { id: string; status: string }[]; state: string }>('opportunities.get', owner(), { opportunityId: opp });
    expect(got.quotes.map((x) => [x.id, x.status])).toEqual([[q, 'draft']]);
    expect((await c.op('quotes.send', owner(), { quoteId: q })).status).toBe(200);
    const sent = (await calcsOf(owner(), opp))[0]!;
    expect(sent).toMatchObject({ status: 'sent', frozen: true });
    expect(sent.quoteNumber).toMatch(/\d/);
    expect((await c.op('quotes.confirm', owner(), { quoteId: q })).status).toBe(200);
    expect((await calcsOf(owner(), opp))[0]).toMatchObject({ status: 'won', priceCentimes: await htOf(q) });
    // the card did not move by itself
    expect((await c.data<{ state: string }>('opportunities.get', owner(), { opportunityId: opp })).state).toBe('open');
    // the stored state of the calculation is still just « draft »: the status is computed
    expect(await t.asAdmin((x) => x<{ state: string }>('SELECT state FROM calc_estimates WHERE id = $1', [e.id]))).toEqual([{ state: 'draft' }]);
    // CRM's own action: « Gagné » moves the card, the calculation's status is unchanged
    expect((await c.op('opportunities.mark_won', owner(), { opportunityId: opp })).status).toBe(200);
    expect((await calcsOf(owner(), opp))[0]!.status).toBe('won');
  });

  it('a refused quote is « lost » on the calculation and the card stays open; a cancelled sent quote is « cancelled »; a cancelled draft frees the calculation', async () => {
    const opp = await card(owner(), 'Fenêtres', { customerId: customer });
    const e1 = await priced(A, 50000, { opp });
    const q1 = await toQuote(A, e1);
    await c.op('quotes.send', owner(), { quoteId: q1 });
    expect((await c.op('quotes.refuse', owner(), { quoteId: q1 })).status).toBe(200);
    const e2 = await priced(A, 60000, { opp });
    const q2 = await toQuote(A, e2);
    await c.op('quotes.send', owner(), { quoteId: q2 });
    expect((await c.op('quotes.cancel', owner(), { quoteId: q2 })).status).toBe(200);
    // a cancelled DRAFT quote releases its calculation (back to « brouillon »; 1403)
    const e3 = await priced(A, 65000, { opp });
    const q3 = await toQuote(A, e3);
    expect((await c.op('quotes.cancel', owner(), { quoteId: q3 })).status).toBe(200);
    const byId = Object.fromEntries((await calcsOf(owner(), opp)).map((x) => [x.id, x.status]));
    expect(byId).toEqual({ [e1.id]: 'lost', [e2.id]: 'cancelled', [e3.id]: 'draft' });
    expect((await c.data<{ state: string }>('opportunities.get', owner(), { opportunityId: opp })).state).toBe('open');
  });

  it('a new version keeps the card and its quote is on the card too; every version is listed, newest first', async () => {
    const opp = await card(owner(), 'Escalier', { customerId: customer });
    const e = await priced(A, 80000, { opp });
    const q1 = await toQuote(A, e);
    await c.op('quotes.send', owner(), { quoteId: q1 });
    const v2 = (await c.data<{ id: string }>('calc.revise', owner(), { clientEventId: randomUUID(), id: e.id })).id;
    let g = await c.get(owner(), v2);
    await c.price(owner(), g, { rateBp: 2500 });
    g = await c.get(owner(), v2);
    const q2 = (await c.data<{ quoteId: string }>('calc.to_quote', owner(), { clientEventId: randomUUID(), id: v2, revision: g.revision, replaceQuoteId: q1 })).quoteId;
    const list = await calcsOf(owner(), opp);
    expect(list.map((x) => [x.version, x.id, x.status])).toEqual([[2, v2, 'quoted'], [1, e.id, 'cancelled']]);
    const got = await c.data<{ quotes: { id: string }[] }>('opportunities.get', owner(), { opportunityId: opp });
    expect(got.quotes.map((x) => x.id).sort()).toEqual([q1, q2].sort());
  });

  it('a calculation not started from a card never touches the CRM: its quote has no card', async () => {
    const e = await priced(A, 70000, { cust: customer, title: 'Sans carte' });
    const q = await toQuote(A, e);
    expect(await t.asAdmin((x) => x<{ opportunity_id: string | null }>('SELECT opportunity_id FROM quotes WHERE id = $1', [q]))).toEqual([{ opportunity_id: null }]);
  });
});

describe('rights', () => {
  it('calc.use sees the status and the quote number but no price; calc.price sees the quote HT', async () => {
    const opp = await card(seller(), 'Cloison', { customerId: customer });
    const e = await priced(A, 40000, { opp });
    const q = await toQuote(A, e);
    await c.op('quotes.send', owner(), { quoteId: q });
    const asSeller = (await calcsOf(seller(), opp))[0]!;
    expect(asSeller).toMatchObject({ status: 'sent', quoteId: q, priceCentimes: null });
    const asOwner = (await calcsOf(owner(), opp))[0]!;
    expect(asOwner.priceCentimes).toBe(await htOf(q));
    expect(asOwner.priceCentimes).toBeGreaterThan(0);
    expect(JSON.stringify(asSeller)).not.toMatch(/cost|margin|rate/i);
  });

  it('calc.use without a CRM right gets no card; a CRM right without calc.use gets no calculation; the shop session and the AI channel get nothing', async () => {
    const opp = await card(seller(), 'Droit');
    expect((await c.op('opportunities.calcs', nocrm(), { opportunityId: opp })).status).toBe(403);
    expect((await calculer(nocrm(), opp)).status).toBe(403);
    // the ventes role without its calc.use tick
    await t.asAdmin((q) => q(`DELETE FROM role_permissions WHERE company_id = $1 AND role_id = $2 AND permission_code = 'calc.use'`, [A.companyId, A.roleIds.ventes]));
    try {
      expect((await c.op('opportunities.calcs', seller(), { opportunityId: opp })).status).toBe(403);
      expect((await calculer(seller(), opp)).status).toBe(403);
      expect((await c.op('calc.stats', seller(), {})).status).toBe(403);
    } finally {
      await t.asAdmin((q) => q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'calc.use') ON CONFLICT DO NOTHING`, [A.companyId, A.roleIds.ventes]));
    }
    const ctx = { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId };
    for (const sql of [`SELECT app.opportunity_calcs($1::uuid)`, `SELECT app.opportunity_calc_seed($1::uuid)`, `SELECT app.calc_stats()`]) {
      const err = await t
        .asUser(ctx, async (q) => {
          await q(`SELECT set_config('app.ai_channel', '1', true)`);
          return q(sql, sql.includes('$1') ? [opp] : []);
        })
        .then(() => null, (x: Error) => x.message);
      expect([sql, err]).toEqual([sql, 'forbidden_role']);
    }
  });

  it('the new functions are callable by app_user only through their ops and hold no table privilege', async () => {
    const rows = await t.asAdmin((q) => q<{ has: boolean }>(`SELECT has_table_privilege('app_user', 'public.calc_estimates', 'SELECT') AS has`));
    expect(rows[0]!.has).toBe(false);
    for (const fn of ['app.tg_calc_opportunity_inherit()', 'app.tg_calc_link_opportunity()']) {
      expect((await t.asAdmin((q) => q<{ ok: boolean }>(`SELECT has_function_privilege('app_user', '${fn}', 'EXECUTE') AS ok`)))[0]!.ok).toBe(false);
    }
  });
});

describe('plan gating', () => {
  it('« Calculer » follows the CRM prefix (Pro and Marchés); the card list and the stats stay readable on Atelier', async () => {
    const opp = await card(owner(), 'Plan');
    const setTier = (tier: string) => t.asAdmin((q) => q('UPDATE companies SET plan_tier = $2 WHERE id = $1', [A.companyId, tier]));
    try {
      await setTier('atelier');
      const locked = await calculer(owner(), opp);
      expect([locked.status, locked.body.code]).toEqual([403, 'plan_module_locked']);
      expect((await c.op('opportunities.calcs', owner(), { opportunityId: opp })).status).toBe(200);
      expect((await c.op('calc.stats', owner(), {})).status).toBe(200);
      expect(await t.asAdmin((q) => q('SELECT 1 FROM calc_estimates WHERE opportunity_id = $1', [opp]))).toHaveLength(0);
      await setTier('pro');
      expect((await calculer(owner(), opp)).status).toBe(200);
      await setTier('marches');
      expect((await calculer(owner(), opp)).status).toBe(200);
    } finally {
      await setTier('marches');
    }
  });
});

describe('calc.stats: the Accueil tiles', () => {
  const stats = (token: string) => c.data<Stats>('calc.stats', token, {});
  // the audit log refuses updates (immutable_row): the test moves the day of the answer with the triggers off
  const backdate = (quoteId: string, ago: string) =>
    t.asAdmin(async (q) => {
      await q(`SET LOCAL session_replication_role = replica`);
      await q(`UPDATE audit_log SET at = now() - $2::interval WHERE table_name = 'quotes' AND row_id = $1 AND action = 'update' AND new_row ->> 'status' = 'accepted'`, [quoteId, ago]);
    });
  const sOwner = () => tok(S, 'owner');
  const sSeller = () => tok(S, 'ventes');
  const hts: Record<string, number> = {};

  it('an empty company answers zeros and no rate', async () => {
    expect(await stats(sOwner())).toEqual({ total: 0, openCount: 0, waitingCount: 0, wonCount: 0, lostCount: 0, decidedCount: 0, windowMonths: 12, winRateBp: null,
      waitingCentimes: 0, wonCentimes: 0, decidedCentimes: 0, winRateAmountBp: null });
  });

  it('counts the latest version of every job once: open, waiting, won, lost, abandoned; win rate by count and by amount', async () => {
    // 2 open: a draft and a calculation whose quote is still a draft
    await priced(S, 11000, { cust: customerS, title: 'Brouillon' });
    const quotedCalc = await priced(S, 12000, { cust: customerS, title: 'Devis fait' });
    await toQuote(S, quotedCalc);
    // 1 waiting
    const waitingCalc = await priced(S, 13000, { cust: customerS, title: 'Envoyé' });
    const qw = await toQuote(S, waitingCalc);
    await c.op('quotes.send', sOwner(), { quoteId: qw });
    hts.waiting = await htOf(qw);
    // 2 won, 1 lost
    for (const [k, name, outcome] of [[100000, 'Gagné 1', 'won'], [300000, 'Gagné 2', 'won'], [500000, 'Perdu 1', 'lost']] as const) {
      const e = await priced(S, k, { cust: customerS, title: name });
      const q = await toQuote(S, e);
      await c.op('quotes.send', sOwner(), { quoteId: q });
      expect((await c.op(outcome === 'won' ? 'quotes.confirm' : 'quotes.refuse', sOwner(), { quoteId: q })).status).toBe(200);
      hts[name] = await htOf(q);
    }
    // an abandoned calculation counts nowhere; a cancelled quote is not an answer
    const abandoned = await priced(S, 14000, { cust: customerS, title: 'Abandonné' });
    expect((await c.op('calc.abandon', sOwner(), { id: abandoned.id, revision: abandoned.revision })).status).toBe(200);
    const cancelled = await priced(S, 15000, { cust: customerS, title: 'Annulé' });
    const qc = await toQuote(S, cancelled);
    await c.op('quotes.send', sOwner(), { quoteId: qc });
    expect((await c.op('quotes.cancel', sOwner(), { quoteId: qc })).status).toBe(200);
    const won = hts['Gagné 1']! + hts['Gagné 2']!;
    const lost = hts['Perdu 1']!;
    const s = await stats(sOwner());
    expect(s).toMatchObject({ total: 8, openCount: 2, waitingCount: 1, wonCount: 2, lostCount: 1, decidedCount: 3, winRateBp: 6667,
      waitingCentimes: hts.waiting, wonCentimes: won, decidedCentimes: won + lost, winRateAmountBp: Math.round((10000 * won) / (won + lost)) });
    // by amount the rate differs from the count rate (the lost job is the biggest one)
    expect(s.winRateAmountBp).toBeLessThan(6667);
    expect(s.winRateAmountBp).toBe(Math.round((10000 * won) / (won + lost)));
  });

  it('a job counts once, by its latest version: v1 lost then v2 won = one won; v1 lost then v2 still open = open, not decided', async () => {
    const before = await stats(sOwner());
    const v1 = await priced(S, 21000, { cust: customerS, title: 'Deux versions' });
    const q1 = await toQuote(S, v1);
    await c.op('quotes.send', sOwner(), { quoteId: q1 });
    await c.op('quotes.refuse', sOwner(), { quoteId: q1 });
    expect(await stats(sOwner())).toMatchObject({ total: before.total + 1, lostCount: before.lostCount + 1, wonCount: before.wonCount });
    const v2 = (await c.data<{ id: string }>('calc.revise', sOwner(), { clientEventId: randomUUID(), id: v1.id })).id;
    // v2 not decided yet: the job is open again (not lost)
    expect(await stats(sOwner())).toMatchObject({ total: before.total + 1, lostCount: before.lostCount, openCount: before.openCount + 1, decidedCount: before.decidedCount });
    const g = await c.get(sOwner(), v2);
    const q2 = (await c.data<{ quoteId: string }>('calc.to_quote', sOwner(), { clientEventId: randomUUID(), id: v2, revision: g.revision })).quoteId;
    await c.op('quotes.confirm', sOwner(), { quoteId: q2 });
    expect(await stats(sOwner())).toMatchObject({ total: before.total + 1, wonCount: before.wonCount + 1, lostCount: before.lostCount, openCount: before.openCount, decidedCount: before.decidedCount + 1 });
  });

  it('only the answers of the last 12 months count in the win rate: an older answer drops out, open and waiting are not windowed', async () => {
    const before = await stats(sOwner());
    const old = await priced(S, 31000, { cust: customerS, title: 'Ancien gagné' });
    const qo = await toQuote(S, old);
    await c.op('quotes.confirm', sOwner(), { quoteId: qo });
    expect(await stats(sOwner())).toMatchObject({ wonCount: before.wonCount + 1, decidedCount: before.decidedCount + 1, windowMonths: 12 });
    // the answer was given 13 months ago (the quote's status change in the audit log is the day of the answer)
    await backdate(qo, '13 months');
    expect(await stats(sOwner())).toMatchObject({ wonCount: before.wonCount, decidedCount: before.decidedCount, winRateBp: before.winRateBp, total: before.total + 1 });
    // 11 months ago: still in
    await backdate(qo, '11 months');
    expect(await stats(sOwner())).toMatchObject({ wonCount: before.wonCount + 1, decidedCount: before.decidedCount + 1 });
  });

  it('calc.use sees the same counts and no amount; another company sees none of this', async () => {
    const full = await stats(sOwner());
    const seen = await stats(sSeller());
    expect(seen).toEqual({ ...full, waitingCentimes: null, wonCentimes: null, decidedCentimes: null, winRateAmountBp: null });
    expect(full.waitingCentimes).not.toBeNull();
    expect(await stats(tok(B, 'owner'))).toMatchObject({ total: 0, wonCount: 0, winRateBp: null });
    expect(JSON.stringify(seen)).not.toMatch(/cost|margin/i);
  });

  it('no « à chiffrer » figure: the field does not exist, so the answer has no such key', async () => {
    expect(Object.keys(await stats(sOwner())).filter((k) => /chiffr|toPrice|to_price/i.test(k))).toEqual([]);
  });
});
