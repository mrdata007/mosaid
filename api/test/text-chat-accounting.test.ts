import { randomUUID } from 'node:crypto';
import { TEXT_CHAT_MODEL, TEXT_CHAT_NOTICE_VERSION } from '@erp/contract';
import { expect, it } from 'vitest';
import { createTestDb } from '../../db/src/testing.js';
import { seedInvoicing } from '../../db/test/fixtures/invoicing.js';
import { DEFAULT_ROUTES } from '../src/ai/router/routes.js';
import { makePinHasher } from '../src/auth/pin.js';
import { buildServer } from '../src/server.js';
import { geminiTextChatClient } from '../src/text-chat/client.js';
import { TEXT_CHAT_MESSAGE_PATH } from '../src/text-chat/routes.js';
import { codeFor, countingHasher, ownerPhone, PEPPER, post } from './auth-helpers.js';
import { poolFor, testConfig } from './helpers.js';
import { Browser, ORIGIN } from './mcp-helpers.js';

it.each([
  { perMinute: 12, companyPerDay: 300 },
  { perMinute: 1, companyPerDay: 300 },
  { perMinute: 12, companyPerDay: 1 },
  { perMinute: 2, companyPerDay: 2 },
])('reserves and settles routed chat, tool reads and fallback at their own model prices %j', async (turnLimits) => {
  const t = await createTestDb();
  const { co } = await seedInvoicing(t, 'Atelier routage');
  const db = poolFor(t, 8);
  const neon = 'gemini-4-neon';
  const routes = structuredClone(DEFAULT_ROUTES);
  routes.text_chat.model = neon;
  routes.text_chat.fallback = { provider: 'google', model: TEXT_CHAT_MODEL, options: {} };
  let calls = 0;
  const answers: unknown[] = [{ functionCall: { name: 'caisses', args: {} } }, { text: 'Lu' }, null, { text: 'Repli' }];
  const client = geminiTextChatClient(async () => {
    calls++;
    const part = answers.shift();
    return {
      ok: !!part, status: part ? 200 : 503,
      json: async () => ({
        candidates: [{ content: { parts: [part] } }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20 },
      }),
    };
  }, 'fake', { routes });
  const app = buildServer({
    db, textChatClient: client, textChatLimits: { turnLimits },
    config: testConfig({ pinPepper: PEPPER, webOrigins: [ORIGIN], textChat: 'fake' }),
    pins: countingHasher(makePinHasher(PEPPER, { cost: 1024 })),
  });
  try {
    await app.ready();
    const pin = '483920';
    const owner = await ownerPhone(t, app, co.companyId, co.userIds.owner, pin);
    expect((await post(app, '/v1/auth/step-up', { pin }, owner.token!)).status).toBe(200);
    const code = await codeFor(app, owner.token!, co.userIds.owner);
    const web = new Browser(() => app);
    expect((await web.post('/v1/web/enrol', { code })).status).toBe(200);
    expect((await web.post('/v1/web/login', { pin })).status).toBe(200);
    expect((await web.post('/v1/auth/step-up', { pin })).status).toBe(200);
    expect((await web.post('/v1/op/company.enable_text_chat', { noticeVersion: TEXT_CHAT_NOTICE_VERSION })).status).toBe(200);
    const ask = () => web.post(TEXT_CHAT_MESSAGE_PATH, { conversationId: randomUUID(), language: 'fr', message: 'Bonjour' });
    const budget = (amount: number) => t.asAdmin(q => q('SELECT app.admin_set_ai_budget($1::uuid,$2)', [co.companyId, amount]));

    // Helium (TEXT_CHAT_MODEL, priced as Hydrogen) fits this budget, Neon does not. No request may reach even the stub.
    await budget(300_000);
    expect((await web.post('/v1/op/text_chat.status', {})).body).toMatchObject({ data: { budgetBlocked: true } });
    expect((await ask()).body).toEqual({ code: 'ai_budget_exceeded' });
    expect(calls).toBe(0);
    await budget(50_000_000);
    expect((await ask()).status).toBe(200);
    const limit = Math.min(turnLimits.perMinute, turnLimits.companyPerDay);
    if (limit > 1) expect((await ask()).status).toBe(200);
    expect(calls).toBe(limit === 1 ? 2 : 4);
    const usage = () => t.asAdmin(q => q(
      "SELECT model, outcome, cost_micro_usd::int AS cost FROM ai_usage WHERE company_id=$1 AND task='text_chat' ORDER BY created_at",
      [co.companyId],
    ));
    expect(await usage()).toEqual([
      { model: neon, outcome: 'ok', cost: 600 },
      { model: TEXT_CHAT_MODEL, outcome: 'ok', cost: 300 },
      { model: neon, outcome: 'echec', cost: 0 },
      { model: TEXT_CHAT_MODEL, outcome: 'ok', cost: 300 },
    ].slice(0, limit * 2));
    if (limit <= 2) {
      const blocked = await ask();
      expect(blocked.status).toBe(429);
      expect(blocked.body).toEqual({ code: 'rate_limited' });
      expect(calls).toBe(limit * 2);
      expect(await usage()).toHaveLength(limit * 2);
      return;
    }

    // A refused, more expensive fallback never runs and cannot book a phantom row.
    routes.text_chat.model = TEXT_CHAT_MODEL;
    routes.text_chat.fallback.model = neon;
    await budget(300_000);
    expect((await ask()).body).toEqual({ code: 'ai_budget_exceeded' });
    expect(calls).toBe(5);
    expect((await usage()).slice(4)).toEqual([{ model: TEXT_CHAT_MODEL, outcome: 'echec', cost: 0 }]);

    routes.text_chat.provider = 'off';
    expect(client.modelFor?.([])).toBeNull();
    expect((await ask()).body).toEqual({ code: 'text_chat_off' });
    expect(calls).toBe(5);
  } finally {
    await app.close();
    await db.end();
    await t.db.close();
  }
}, 600_000);
