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

const fr = 'Prépare un brouillon de transfert de 3 unités de base de cet article du dépôt "Central" au dépôt "Nord".';
const cases = [
  { lang: 'fr', message: fr, expected: 'executed' },
  { lang: 'ar', message: 'حضّر مسودة تحويل 3 وحدات أساسية من هذا الصنف من المستودع "Central" إلى المستودع "Nord".', expected: 'executed' },
  { lang: 'ary', message: 'صاوب ليا مسودة تحويل 3 وحدات أساسية من هاد المادة من المخزن "Central" للمخزن "Nord".', expected: 'executed' },
  { lang: 'fr', message: fr, expected: 'rejected' },
  { lang: 'fr', message: fr, expected: 'stale' },
];

it.each(cases)('warehouse transfer $lang — $expected', async ({ lang, message, expected }) => {
  const c = await seedInvoicing(db, 'Synthetic transfer ' + lang + ' ' + expected);
  const { companyId, deviceId, userIds } = c.co;
  await db.asAdmin(q => q("UPDATE companies SET agent_actions=true, text_chat=true, text_chat_notice='2026-11-28' WHERE id=$1", [companyId]));
  const { wood, warehouse } = c.cat;
  await db.asAdmin(async q => {
    await q("UPDATE locations SET name='Central' WHERE company_id=$1 AND id=$2", [companyId, warehouse]);
    await q("UPDATE items SET item_type='stockable', active=true, tracks_batches=false WHERE company_id=$1 AND id=$2", [companyId, wood]);
  });
  const [target] = await db.asUser(c.as('owner'), q => q<{ id: string }>(
    'SELECT app.save_location($1::jsonb) AS id', [JSON.stringify({ name: 'Nord', kind: 'warehouse' })]));
  await db.asUser(c.as('owner'), q => q("SELECT app.post_stock_movement_once(NULL, $1,$2,NULL,'receipt',8::numeric,8000::bigint,'fixture',NULL)", [wood, warehouse]));
  const levels = () => db.asAdmin(q => q("SELECT location_id, qty_base::int AS qty FROM stock_levels WHERE company_id=$1 AND item_id=$2 ORDER BY qty_base", [companyId, wood]));
  const movements = () => db.asAdmin(q => q('SELECT id FROM stock_movements WHERE company_id=$1 ORDER BY seq', [companyId]));
  const drafts = () => db.asAdmin(q => q("SELECT id,status,payload FROM ai_drafts WHERE company_id=$1 AND kind='transfer'", [companyId]));
  const before = await movements();
  const token = randomUUID();
  const exec: ExecDeps = {
    pool: poolFor(db), now: () => new Date(),
    sessions: fakeSessions({ [token]: { userId: userIds.owner, companyId, deviceId } }),
  };
  const input = AgentMessage.parse({
    page: { app: 'inventaire', action: 'produits', recordId: wood },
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
  expect(action.preview.records).toEqual([expect.objectContaining({ type: 'ai_draft', change: 'create' })]);
  expect(action.preview.diff[1]).toMatchObject({ before: 'Central', after: 'Nord' });
  expect(await movements()).toEqual(before);
  expect(await drafts()).toEqual([]);
  if (expected === 'stale') await db.asAdmin(q => q("UPDATE locations SET name='Est' WHERE company_id=$1 AND id=$2", [companyId, target!.id]));
  const event = randomUUID();
  const decide = () => decideAction(exec, token, tools, action.id, expected === 'rejected' ? 'reject' : 'approve', event, signal);
  const result = await decide();
  expect(result.state).toBe(expected);
  if (expected !== 'executed') {
    expect(await movements()).toEqual(before);
    expect(await drafts()).toEqual([]);
    return;
  }
  expect(result.resultRefs).toEqual([{ type: 'ai_draft', id: expect.any(String) }]);
  expect((await decide()).state).toBe('executed');
  expect(await movements()).toEqual(before);
  expect(await levels()).toEqual([{ location_id: warehouse, qty: 8 }]);
  const saved = await drafts();
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ id: result.resultRefs[0]!.id, status: 'proposed',
    payload: { from_location_id: warehouse, to_location_id: target!.id, lines: [{ item_id: wood, qty_base: 3 }] } });
}, 120_000);
