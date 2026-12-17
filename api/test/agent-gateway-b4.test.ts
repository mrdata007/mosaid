import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TEXT_CHAT_MODEL, z } from '@erp/contract';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { createAgentGateway } from '../src/agent/gateway.js';
import { isAiChannel } from '../src/ai/channel.js';
import { createRouter, DEFAULT_PRICES, DEFAULT_ROUTES } from '../src/ai/router/index.js';
import { fakeAdapter, textAnswer, type FakeScript } from '../src/ai/router/adapters/fake.js';
import { AdapterError } from '../src/ai/router/types.js';
import type { ExecDeps } from '../src/executor.js';
import { fakeSessions, poolFor, testConfig } from './helpers.js';

const schema = z.strictObject({ answer: z.literal('ok') });
const valid = '{"answer":"ok"}';
const config = testConfig({ textChat: 'fake' });
let db: TestDb;
let company: SeededCompany;
let exec: ExecDeps;

const enable = (c: SeededCompany, on: boolean) => db.asAdmin(q => q(
  "UPDATE companies SET agent_actions = $2, text_chat = true, text_chat_notice = '2026-11-28' WHERE id = $1",
  [c.companyId, on],
));

beforeAll(async () => {
  db = await createTestDb();
  company = await seedCompany(db, 'Agent gateway');
  const closed = await seedCompany(db, 'Consent pending', { acceptAiData: false });
  await enable(company, true);
  await enable(closed, true);
  const session = (c: SeededCompany) => ({ userId: c.userIds.owner, companyId: c.companyId, deviceId: c.deviceId });
  exec = { pool: poolFor(db), now: () => new Date(), sessions: fakeSessions({ owner: session(company), closed: session(closed) }) };
}, 600_000);

afterAll(async () => {
  await exec?.pool.end();
  await db?.db.close();
});

const usage = () => db.asAdmin(q => q(
  "SELECT model, input_tokens::int AS i, output_tokens::int AS o, outcome FROM ai_usage WHERE company_id = $1 AND task = 'text_chat' ORDER BY created_at",
  [company.companyId],
));

function fixture(script: FakeScript, token = 'owner', controller = new AbortController()) {
  const adapter = fakeAdapter(script);
  const target = { provider: 'fake' as const, model: TEXT_CHAT_MODEL, modelSource: 'fixed' as const, options: {}, fallback: null };
  const router = createRouter({
    routes: {
      ...DEFAULT_ROUTES, agent_route: target, agent_summary: target,
      agent_plan: { ...target, fallback: { ...target, model: 'gemini-4-neon' } },
    },
    prices: DEFAULT_PRICES, adapters: { fake: adapter }, log: () => {},
  });
  const { ask } = createAgentGateway(config, exec, token, controller.signal, router);
  return { ask, adapter, router };
}

describe('agent gateway', () => {
  it('rejects missing consent, a disabled server and fake mode without an injected router', async () => {
    const { ask, adapter, router } = fixture(() => textAnswer(valid), 'closed');
    await expect(ask('agent_route', 'route', 'question', schema)).rejects.toThrow('ai_data_not_accepted');
    const signal = new AbortController().signal;
    await expect(createAgentGateway(testConfig(), exec, 'owner', signal, router)
      .ask('agent_route', 'route', 'question', schema)).rejects.toThrow('text_chat_off');
    await expect(createAgentGateway({ ...config, geminiApiKey: 'unused' }, exec, 'owner', signal)
      .ask('agent_route', 'route', 'question', schema)).rejects.toThrow('no_adapter');
    expect(adapter.calls).toHaveLength(0);
  });

  it('counts every repair and fallback in the four attempts and books usage on the correct model', async () => {
    const before = (await usage()).length;
    let calls = 0;
    const { ask, adapter } = fixture(() => {
      expect(isAiChannel()).toBe(true);
      calls++;
      return textAnswer(calls === 1 ? 'not json' : calls === 2 ? '{"answer":true}' : valid,
        { inputTokens: 100 + calls, outputTokens: 20, cachedTokens: 0, cacheWriteTokens: 0 });
    });
    expect(await ask('agent_plan', 'plan', 'question', schema)).toEqual({ answer: 'ok' });
    expect(await ask('agent_summary', 'summary', 'result', schema)).toEqual({ answer: 'ok' });
    await expect(ask('agent_route', 'route', 'question', schema)).rejects.toThrow('model_limit');
    expect(adapter.calls).toHaveLength(4);
    expect(adapter.calls[0]?.req.jsonSchema).toBeDefined();
    expect(adapter.calls[1]?.req.messages.length).toBe(3);
    expect((await usage()).slice(before)).toEqual([
      { model: TEXT_CHAT_MODEL, i: 101, o: 20, outcome: 'echec' },
      { model: TEXT_CHAT_MODEL, i: 102, o: 20, outcome: 'echec' },
      { model: 'gemini-4-neon', i: 103, o: 20, outcome: 'ok' },
      { model: TEXT_CHAT_MODEL, i: 104, o: 20, outcome: 'ok' },
    ]);
  });

  it('charges one credit per message while recording every workflow step and repair', async () => {
    for (let message = 0; message < 2; message++) {
      let calls = 0;
      const { ask } = fixture(() => textAnswer(++calls === 2 ? 'not json' : valid,
        { inputTokens: 501 + message, outputTokens: 20, cachedTokens: 0, cacheWriteTokens: 0 }));
      await ask('agent_route', 'route', 'two chairs', schema);
      await ask('agent_plan', 'plan', 'two chairs', schema);
      await ask('agent_summary', 'summary', 'result', schema);
    }
    const turns = await db.asAdmin(q => q(`SELECT count(*)::int AS attempts,
      sum(l.credits_deducted)::int AS credits, sum(l.prompt_tokens)::int AS tokens
      FROM ai_usage u JOIN app.ai_credit_ledger l ON l.usage_id = u.id
      WHERE u.company_id = $1 AND u.task = 'text_chat' AND u.text_turn_id IS NOT NULL
        AND u.input_tokens IN (501,502)
      GROUP BY u.text_turn_id ORDER BY sum(l.prompt_tokens)`, [company.companyId]));
    expect(turns).toEqual([
      { attempts: 4, credits: 1, tokens: 2004 },
      { attempts: 4, credits: 1, tokens: 2008 },
    ]);
  });

  it('rechecks the agent switch before a repair and settles the rejected answer', async () => {
    const { ask, adapter } = fixture(() => textAnswer('invalid'));
    const complete = adapter.complete.bind(adapter);
    adapter.complete = async (...args) => {
      const answer = await complete(...args);
      await enable(company, false);
      return answer;
    };
    try {
      await expect(ask('agent_plan', 'plan', 'question', schema)).rejects.toThrow('ai_disabled');
      expect(adapter.calls).toHaveLength(1);
      expect((await usage()).at(-1)).toMatchObject({ i: 100, o: 20, outcome: 'echec' });
    } finally {
      await enable(company, true);
    }
  });

  it('reserves the company budget again before a repair and stops when the cap changes', async () => {
    const setBudget = (limit: number | null) =>
      db.asAdmin(q => q('SELECT app.admin_set_ai_budget($1::uuid, $2::bigint)', [company.companyId, limit]));
    const { ask, adapter } = fixture(() => textAnswer('invalid'));
    const complete = adapter.complete.bind(adapter);
    adapter.complete = async (...args) => {
      const answer = await complete(...args);
      await setBudget(0);
      return answer;
    };
    try {
      await expect(ask('agent_plan', 'plan', 'question', schema)).rejects.toThrow('ai_budget_exceeded');
      expect(adapter.calls).toHaveLength(1);
    } finally {
      await setBudget(null);
    }
  });

  it('attributes a failed primary and a successful fallback to their respective models', async () => {
    const { ask } = fixture(({ model }) => model === TEXT_CHAT_MODEL
      ? new AdapterError('model_error', { inputTokens: 47, outputTokens: 8, cachedTokens: 0, cacheWriteTokens: 0 })
      : textAnswer(valid));
    expect(await ask('agent_plan', 'plan', 'question', schema)).toEqual({ answer: 'ok' });
    expect((await usage()).slice(-2)).toEqual([
      { model: TEXT_CHAT_MODEL, i: 47, o: 8, outcome: 'echec' },
      { model: 'gemini-4-neon', i: 100, o: 20, outcome: 'ok' },
    ]);
  });

  it('books a provider error even without any answer', async () => {
    const { ask } = fixture(() => new AdapterError('model_error', {
      inputTokens: 250, outputTokens: 3, cachedTokens: 0, cacheWriteTokens: 0,
    }));
    await expect(ask('agent_route', 'route', 'question', schema)).rejects.toThrow('model_error');
    expect((await usage()).at(-1)).toMatchObject({ i: 250, o: 3, outcome: 'echec' });
  });

  it('enforces the 25 second deadline and prevents any repair or fallback on timeout', async () => {
    const timeout = new AbortController();
    const timer = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
    try {
      const { ask, adapter } = fixture(() => { timeout.abort(); return new AdapterError('model_timeout'); });
      await expect(ask('agent_plan', 'plan', 'question', schema)).rejects.toThrow('model_timeout');
      expect(timer).toHaveBeenCalledWith(25_000);
      expect(adapter.calls).toHaveLength(1);
      expect((await usage()).at(-1)).toMatchObject({ i: 4000, o: 500, outcome: 'echec' });
    } finally {
      timer.mockRestore();
    }
  });
});

it('repairs an invalid answer on the last Pro credit but refuses a new turn', async () => {
    const co = await seedCompany(db, 'Last credit');
    await enable(co, true);
    await db.asAdmin(async q => {
      await q("UPDATE companies SET plan_state='active', plan_tier='pro' WHERE id=$1", [co.companyId]);
      // 249 x 22 + 7 x 3 = 5,499 of Pro's 5,500 credits.
      await q(`INSERT INTO ai_usage(company_id,user_id,task,model,input_tokens,output_tokens,cost_micro_usd,outcome)
        SELECT $1,$2,CASE WHEN n<=249 THEN 'tender_read' ELSE 'inbox_read' END,
          'gemini-4-hydrogen',100,10,100,'ok' FROM generate_series(1,256) n`, [co.companyId,co.userIds.owner]);
    });
    const deps = { ...exec, sessions: fakeSessions({ last: {
      userId: co.userIds.owner, companyId: co.companyId, deviceId: co.deviceId,
    } }) };
    let calls = 0;
    const { router } = fixture(() => textAnswer(++calls === 1 ? 'not json' : valid,
      { inputTokens: 501, outputTokens: 20, cachedTokens: 0, cacheWriteTokens: 0 }));
    const turn = () => createAgentGateway(config, deps, 'last', new AbortController().signal, router)
      .ask('agent_plan', 'plan', 'question', schema);
    expect(await turn()).toEqual({ answer: 'ok' });
    await expect(turn()).rejects.toThrow('ai_budget_exceeded');
    expect(calls).toBe(2);
    expect(await db.asAdmin(q => q(`SELECT count(*)::int AS attempts, sum(credits_deducted)::int AS credits
      FROM app.ai_credit_ledger WHERE company_id=$1 AND route_tag='text_chat'`, [co.companyId])))
      .toEqual([{ attempts: 2, credits: 1 }]);
});

it('keeps the last unit held by a concurrent message when an earlier turn settles its summary', async () => {
  const co = await seedCompany(db, 'Concurrent messages');
  await enable(co, true);
  await db.asAdmin(async q => {
    await q("UPDATE companies SET plan_state='active', plan_tier='pro' WHERE id=$1", [co.companyId]);
    // 249 x 22 + 6 x 3 + 2 = 5,498 credits.
    await q(`INSERT INTO ai_usage(company_id,user_id,task,model,input_tokens,output_tokens,cost_micro_usd,outcome)
      SELECT $1,$2,CASE WHEN n<=249 THEN 'tender_read' WHEN n<=255 THEN 'inbox_read' ELSE 'text_chat' END,
        'gemini-4-hydrogen',100,10,100,'ok' FROM generate_series(1,257) n`, [co.companyId,co.userIds.owner]);
  });
  const deps = { ...exec, sessions: fakeSessions({ concurrent: {
    userId: co.userIds.owner, companyId: co.companyId, deviceId: co.deviceId,
  } }) };
  const balance = () => db.asAdmin(q => q(`SELECT sum(credits_deducted)::int AS used,
    (SELECT coalesce(sum(units),0)::int FROM app.ai_credit_holds WHERE company_id=$1) AS held
    FROM app.ai_credit_ledger WHERE company_id=$1`, [co.companyId]));
  const gateway = (router: ReturnType<typeof fixture>['router']) =>
    createAgentGateway(config, deps, 'concurrent', new AbortController().signal, router);
  const a = gateway(fixture(() => textAnswer(valid)).router);
  const b = fixture(() => textAnswer(valid));
  const c = fixture(() => textAnswer(valid));
  let resume!: () => void;
  let entered!: () => void;
  const paused = new Promise<void>(resolve => { entered = resolve; });
  const release = new Promise<void>(resolve => { resume = resolve; });
  const complete = b.adapter.complete.bind(b.adapter);
  b.adapter.complete = async (...args) => {
    entered();
    await release;
    return complete(...args);
  };
  await a.ask('agent_route', 'route', 'A', schema);
  const pending = gateway(b.router).ask('agent_route', 'route', 'B', schema);
  try {
    await Promise.race([paused, pending]);
    expect(await balance()).toEqual([{ used: 5499, held: 1 }]);
    await a.ask('agent_summary', 'summary', 'A', schema);
    expect(await balance()).toEqual([{ used: 5499, held: 1 }]);
    await expect(gateway(c.router).ask('agent_route', 'route', 'C', schema)).rejects.toThrow('ai_budget_exceeded');
    expect(c.adapter.calls).toHaveLength(0);
  } finally {
    resume();
    await pending;
  }
  expect(await balance()).toEqual([{ used: 5500, held: 0 }]);
});
