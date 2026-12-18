// 2026-12-18 (owner): the cash forecast is sold in Pro and Marchés only.
//   - Atelier (Basic): the four op groups (cash_forecast.get, money.cash_thirteen_weeks, cash_recurring.*,
//     company.set_cash_forecast) answer 403 plan_module_locked, reads included
//   - Pro, Marchés and a trial on its default tier run them
//   - stored recurring cash items survive a downgrade then an upgrade untouched
//   - Mosaid IA: the forecast tools are out of a Basic company's turn; the closed command gets the neutral
//     op_not_allowed (no forecast handoff, no link)
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { AgentMessage, claimTurn, replayTurn, runTurn, toolsForPlan } from '../src/agent/loop.js';
import { agentTools } from '../src/agent/routes.js';
import { aiChannel } from '../src/ai/channel.js';
import type { DbPool } from '../src/db.js';
import { runBatch, runOp, type Session, type SessionResolver } from '../src/executor.js';
import { REGISTRY, type RegistryEntry } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { fixture } from './agent-eval/fixture.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let A: SeededCompany;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const s = contexts.get(token);
  return s ? { ...s, pinVerifiedAt: new Date() } : null;
};
const owner = (co: SeededCompany) => {
  const k = `${co.companyId}.owner`;
  contexts.set(k, { userId: co.userIds.owner, companyId: co.companyId, deviceId: co.deviceId, isShop: false });
  return k;
};
const op = async (name: string, token: string, input: object = {}) => {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload: input });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
};
const setTier = (tier: string, co = A) => t.asAdmin((q) => q('UPDATE companies SET plan_tier = $2 WHERE id = $1', [co.companyId, tier]));
const recurring = () => ({
  label: `Loyer ${randomUUID().slice(0, 8)}`, direction: 'out', amountCentimes: 100000, category: 'rent',
  frequency: 'monthly', dayOfMonth: 5, startOn: '2026-01-01', endOn: null,
});
const rows = () => t.asAdmin((q) => q<Record<string, unknown>>(
  'SELECT * FROM cash_recurring_items WHERE company_id = $1 ORDER BY id', [A.companyId]));

/** One call of each of the four groups (a recurring item id for update / archive). */
const calls = (id: string): [string, object][] => [
  ['cash_forecast.get', { days: 30 }],
  ['money.cash_thirteen_weeks', {}],
  ['cash_recurring.list', { includeInactive: false }],
  ['cash_recurring.create', recurring()],
  ['cash_recurring.update', { id, ...recurring() }],
  ['cash_recurring.archive', { id, active: false }],
  ['company.set_cash_forecast', { on: true }],
];

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t);
  app = buildServer({ db: pool, sessions: mirrorSessions(sessions), config: testConfig() });
  A = await seedCompany(t, 'Prévision SARL');
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('the cash forecast ops by plan', () => {
  it('Basic (atelier): every forecast op answers 403 plan_module_locked and writes nothing', async () => {
    const k = owner(A);
    await setTier('pro');
    expect((await op('company.set_cash_forecast', k, { on: true })).status).toBe(200);
    const created = await op('cash_recurring.create', k, recurring());
    expect(created.status).toBe(200);
    const id = (created.body.data as { id: string }).id;
    const before = await rows();

    await setTier('atelier');
    for (const [name, input] of calls(id)) {
      const r = await op(name, k, input);
      expect([name, r.status, r.body.code]).toEqual([name, 403, 'plan_module_locked']);
    }
    expect(await rows()).toEqual(before);
    // plain treasury stays in every plan
    expect((await op('accounting.dashboard', k)).status).toBe(200);
  });

  it.each(['pro', 'marches'])('%s runs the forecast ops', async (tier) => {
    const k = owner(A);
    await setTier(tier);
    for (const [name, input] of calls(((await op('cash_recurring.create', k, recurring())).body.data as { id: string }).id)) {
      const r = await op(name, k, input);
      expect([name, r.status, r.body.code]).toEqual([name, 200, undefined]);
    }
  });

  it('a trial company on its default tier runs the forecast', async () => {
    const trial = await seedCompany(t, 'Essai Prévision SARL');
    // a new company (and so a fresh trial) gets the column default; the seed itself writes 'marches'
    const dflt = await t.asAdmin((q) => q<{ d: string }>(`SELECT column_default AS d FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'companies' AND column_name = 'plan_tier'`));
    expect(dflt[0]!.d).toContain("'pro'");
    await t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', plan_tier = DEFAULT, trial_ends_on = app._casablanca_day(now()) + 10 WHERE id = $1`, [trial.companyId]));
    const k = owner(trial);
    expect((await op('company.set_cash_forecast', k, { on: true })).status).toBe(200);
    expect((await op('cash_forecast.get', k, { days: 30 })).status).toBe(200);
    expect((await op('money.cash_thirteen_weeks', k)).status).toBe(200);
  });

  it('downgrade then upgrade keeps the recurring cash items as they were', async () => {
    const k = owner(A);
    await setTier('pro');
    const before = await rows();
    expect(before.length).toBeGreaterThan(0);
    const listed = await op('cash_recurring.list', k, { includeInactive: true });
    await setTier('atelier');
    expect((await op('cash_recurring.list', k, { includeInactive: true })).status).toBe(403);
    expect(await rows()).toEqual(before);
    await setTier('pro');
    expect(await rows()).toEqual(before);
    expect(await op('cash_recurring.list', k, { includeInactive: true })).toEqual(listed);
  });
});

describe('Mosaid IA and the cash forecast', () => {
  const FORECAST_TOOLS = ['finance.cash_forecast', 'finance.thirteen_weeks', 'finance.cash_simulation'];

  it('the tool list of a Basic company (or of an unknown tier: fail closed) has no forecast tool; Pro and Marchés keep them', () => {
    const tools = agentTools({ pool, now: () => new Date(), sessions });
    for (const name of FORECAST_TOOLS) expect([name, tools.has(name)]).toEqual([name, true]);
    const basic = toolsForPlan(tools, 'atelier');
    for (const name of FORECAST_TOOLS) expect([name, basic.has(name)]).toEqual([name, false]);
    // the rest of Mosaid Finance stays
    for (const name of ['finance.weekly', 'finance.receivables', 'finance.bank_gaps', 'finance.tax_social']) expect([name, basic.has(name)]).toEqual([name, true]);
    expect(basic.size).toBe(tools.size - FORECAST_TOOLS.length);
    for (const tier of ['pro', 'marches'] as const) expect(toolsForPlan(tools, tier)).toBe(tools);
    expect([...toolsForPlan(tools, undefined).keys()]).toEqual([...basic.keys()]);
  });

  async function company(tier: string, lang: 'fr' | 'ar', prompt: string) {
    const id = `forecast-${tier}-${lang}-${randomUUID().slice(0, 6)}`;
    const { exec, token } = await fixture(t, {
      id, lang, prompt, context: 'i1', channel: 'text', surface: 'record', slice: 1, expect: { outcome: 'done', records: [] },
    });
    const setTo = (to: string) => t.asAdmin((q) => q(`UPDATE companies SET plan_tier = $2 WHERE name = $1`, ['Golden ' + id, to]));
    await setTo(tier);
    return { exec, token, setTo };
  }

  async function turn(tier: string, lang: 'fr' | 'ar', prompt: string, ctx?: Awaited<ReturnType<typeof company>>, messageId = randomUUID()) {
    const { exec, token } = ctx ?? await company(tier, lang, prompt);
    const input = AgentMessage.parse({ agentVersion: 1, messageId, message: prompt, language: lang });
    const results: { state: unknown; code: unknown }[] = [];
    const citations: unknown[] = [];
    await aiChannel(async () => {
      const claim = await claimTurn(exec, token, input);
      expect(claim.planTier).toBe(tier);
      await runTurn(exec, token, input, claim, agentTools(exec), async () => { throw new Error('no model'); },
        AbortSignal.timeout(60_000), (event, data) => {
          if (event === 'result') results.push({ state: data.state, code: data.code });
          if (event === 'citation') citations.push(data);
        });
    })();
    expect(citations).toEqual([]);
    return results;
  }

  it.each([
    ['fr', 'montre les prévisions de trésorerie'],
    ['ar', 'عرض توقعات الخزينة'],
  ] as const)('Basic (%s): the forecast command gets the neutral answer, no forecast handoff', async (lang, prompt) => {
    expect(await turn('atelier', lang, prompt)).toEqual([{ state: 'blocked', code: 'op_not_allowed' }]);
  }, 120_000);

  it('Basic: the 13-week command gets the neutral answer too', async () => {
    expect(await turn('atelier', 'fr', 'montre la trésorerie sur 13 semaines')).toEqual([{ state: 'blocked', code: 'op_not_allowed' }]);
  }, 120_000);

  it('Pro: the forecast command still hands off to the forecast screen', async () => {
    expect(await turn('pro', 'fr', 'montre les prévisions de trésorerie')).toEqual([{ state: 'blocked', code: 'forecast_handoff' }]);
  }, 120_000);

  it('a replay on a company now on Basic does not re-emit the forecast handoff (neutral answer, no link)', async () => {
    const prompt = 'montre les prévisions de trésorerie';
    const ctx = await company('pro', 'fr', prompt);
    const messageId = randomUUID();
    expect(await turn('pro', 'fr', prompt, ctx, messageId)).toEqual([{ state: 'blocked', code: 'forecast_handoff' }]);
    // the same message again: a replay of the saved thread
    expect(await turn('pro', 'fr', prompt, ctx, messageId)).toEqual([{ state: 'blocked', code: 'forecast_handoff' }]);
    await ctx.setTo('atelier');
    expect(await turn('atelier', 'fr', prompt, ctx, messageId)).toEqual([{ state: 'blocked', code: 'op_not_allowed' }]);
  }, 120_000);

  it('replayTurn drops the citations of a hidden tool and keeps the others', async () => {
    const prompt = 'montre les prévisions de trésorerie';
    const ctx = await company('pro', 'fr', prompt);
    const messageId = randomUUID();
    let threadId = '';
    await aiChannel(async () => {
      const input = AgentMessage.parse({ agentVersion: 1, messageId, message: prompt, language: 'fr' });
      const claim = await claimTurn(ctx.exec, ctx.token, input);
      threadId = claim.id;
      await runTurn(ctx.exec, ctx.token, input, claim, agentTools(ctx.exec), async () => { throw new Error('no model'); },
        AbortSignal.timeout(60_000), () => {});
    })();
    const saved = await aiChannel(() => runOp({ ...ctx.exec, aiChannel: true }, REGISTRY.get('agent.thread_get')!, ctx.token, { id: threadId }))() as { steps: Record<string, unknown>[] };
    const base = saved.steps[0]!;
    const ref = { type: 'invoice', id: randomUUID() };
    const thread = { ...saved, steps: [
      ...saved.steps,
      { ...base, id: randomUUID(), ordinal: 90, kind: 'tool_read', tool: 'finance.cash_forecast', recordRefs: [ref] },
      { ...base, id: randomUUID(), ordinal: 91, kind: 'tool_read', tool: 'finance.weekly', recordRefs: [ref] },
    ] };
    const emitted = (hidden?: Set<string>) => {
      const out: [string, unknown][] = [];
      replayTurn(thread as never, (event, data) => { if (event === 'citation') out.push([event, data.tool]); }, hidden);
      return out;
    };
    expect(emitted()).toEqual([['citation', 'finance.cash_forecast'], ['citation', 'finance.weekly']]);
    expect(emitted(new Set(FORECAST_TOOLS))).toEqual([['citation', 'finance.weekly']]);
  }, 120_000);
});

describe('a batch step of a forecast op on Basic', () => {
  it('answers 403 plan_module_locked before its SQL runs', async () => {
    const k = owner(A);
    await setTier('atelier');
    let reached = 0;
    const spy = (name: string): RegistryEntry => {
      const entry = REGISTRY.get(name)!;
      return { ...entry, async prepare(input, deps) { reached++; return entry.prepare ? entry.prepare(input, deps) : entry.params(input as never); } };
    };
    const read = spy('cash_forecast.get');
    const write = spy('cash_recurring.create');
    const before = await rows();
    const result = await runBatch({ pool, sessions: mirrorSessions(sessions), now: () => new Date() }, k,
      { name: 'imports.run', stepUp: false, shop: false }, {}, async (tx) => [
        await tx.attempt(() => tx.run(read, { days: 30 })),
        await tx.attempt(() => tx.run(write, recurring())),
      ], { commit: true, allowEntry: (entry) => [read, write].includes(entry) });
    expect(result).toEqual([
      { ok: false, status: 403, code: 'plan_module_locked' },
      { ok: false, status: 403, code: 'plan_module_locked' },
    ]);
    expect(reached).toBe(0);
    expect(await rows()).toEqual(before);
  });
});
