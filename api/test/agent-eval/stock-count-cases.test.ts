import { randomUUID } from 'node:crypto';
import { AgentPreview, z } from '@erp/contract';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../../db/src/testing.js';
import { seedInvoicing } from '../../../db/test/fixtures/invoicing.js';
import { decideAction } from '../../src/agent/decide.js';
import { AgentMessage, claimTurn, runTurn } from '../../src/agent/loop.js';
import { agentTools } from '../../src/agent/routes.js';
import { aiChannel } from '../../src/ai/channel.js';
import type { ExecDeps } from '../../src/executor.js';
import { fakeSessions, poolFor } from '../helpers.js';

let db: TestDb;
beforeAll(async () => { db = await createTestDb(); }, 600_000);
afterAll(async () => { await db?.db.close(); });

const fr = 'Prépare un brouillon d’inventaire complet du dépôt par défaut.';
const cases = [
  { lang: 'fr', message: fr, expected: 'executed' },
  { lang: 'ar', message: 'حضّر مسودة جرد كامل للمستودع الافتراضي.', expected: 'executed' },
  { lang: 'ary', message: 'صاوب ليا مسودة جرد كامل ديال المخزن الافتراضي.', expected: 'executed' },
  { lang: 'fr', message: fr, expected: 'rejected' },
  { lang: 'fr', message: fr, expected: 'stale' },
];

it.each(cases)('full depot count $lang — $expected', async ({ lang, message, expected }) => {
  const c = await seedInvoicing(db, 'Synthetic count ' + lang + ' ' + expected);
  const { companyId, deviceId, userIds } = c.co;
  await db.asAdmin(q => q("UPDATE companies SET agent_actions=true, text_chat=true, text_chat_notice='2026-11-28' WHERE id=$1", [companyId]));
  const drafts = () => db.asAdmin(q => q("SELECT id, location_id, scope, started_by, number FROM stock_counts WHERE company_id=$1 AND status='draft'", [companyId]));
  const movements = () => db.asAdmin(q => q('SELECT id FROM stock_movements WHERE company_id=$1 ORDER BY seq', [companyId]));
  const before = await movements();
  const token = randomUUID();
  const exec: ExecDeps = {
    pool: poolFor(db), now: () => new Date(),
    sessions: fakeSessions({ [token]: { userId: userIds.owner, companyId, deviceId } }),
  };
  const input = AgentMessage.parse({
    agentVersion: 1, messageId: randomUUID(), message, language: lang === 'fr' ? 'fr' : 'ar',
  });
  const tools = agentTools(exec);
  const signal = AbortSignal.timeout(60_000);
  const proposal = z.strictObject({ id: z.uuid(), preview: AgentPreview });
  const actions: z.output<typeof proposal>[] = [];
  const results: unknown[] = [];
  const asks: unknown[] = [];
  await aiChannel(async () => {
    const claim = await claimTurn(exec, token, input);
    await runTurn(exec, token, input, claim, tools, async (workflow, _system, text, schema) => {
      asks.push([workflow, text]);
      return schema.parse({ outcome: 'approval_required' });
    }, signal, (event, data) => {
      if (event === 'proposal') actions.push(proposal.parse(data));
      if (event === 'result') results.push({ state: data.state, code: data.code });
    });
  })();
  expect(results).toEqual([{ state: 'awaiting_approval', code: 'approval_required' }]);
  expect(asks).toEqual([['agent_summary', '["proposed"]']]);
  expect(actions).toHaveLength(1);
  const action = actions[0]!;
  expect(action.preview.amounts).toEqual([]);
  expect(action.preview.records).toEqual([expect.objectContaining({ type: 'stock_count', id: null, change: 'create' })]);
  expect(await drafts()).toEqual([]);
  if (expected === 'stale') await db.asUser(c.as('owner'), q =>
    q('SELECT app.stock_count_start_once($1,$2,NULL,NULL)', [randomUUID(), c.cat.warehouse]));
  const result = await decideAction(exec, token, tools, action.id, expected === 'rejected' ? 'reject' : 'approve', randomUUID(), signal);
  expect(result.state).toBe(expected);
  expect(await movements()).toEqual(before);
  if (expected !== 'executed') {
    expect(result.resultRefs).toEqual([]);
    expect(await drafts()).toHaveLength(expected === 'stale' ? 1 : 0);
    return;
  }
  expect(result.resultRefs).toEqual([{ type: 'stock_count', id: expect.any(String) }]);
  expect(await drafts()).toEqual([{ id: result.resultRefs[0]!.id, location_id: c.cat.warehouse,
    scope: 'all', started_by: userIds.owner, number: null }]);
}, 120_000);
