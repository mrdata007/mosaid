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

const fr = 'Remplace le téléphone de ce client par 0612345678';
const cases = [
  ['fr', 'customer', fr, 'record'],
  ['ar', 'customer', fr, 'invalid_input'],
  ['ar', 'supplier', 'Change le téléphone de ce fournisseur en 0612345678', 'invalid_input'],
  ['fr', 'customer', fr, 'executed'],
  ['ar', 'supplier', 'غيّر رقم هاتف هذا المورد إلى ٠٦١٢٣٤٥٦٧٨', 'executed'],
  ['ary', 'customer', 'بدل نمرة هاد الزبون ب 0612345678', 'executed'],
  ['fr', 'supplier', 'Change le téléphone de ce fournisseur en 0612345678', 'rejected'],
  ['fr', 'customer', fr, 'stale'],
] as const;

it.each(cases)('contact phone %s %s %s — %s', async (lang, kind, message, expected) => {
  const c = await seedInvoicing(db, 'Synthetic phone ' + lang + ' ' + expected);
  const { companyId, deviceId, userIds } = c.co;
  const token = randomUUID();
  const exec: ExecDeps = {
    pool: poolFor(db), now: () => new Date(),
    sessions: fakeSessions({ [token]: { userId: userIds.owner, companyId, deviceId } }),
  };
  await db.asAdmin(q => q("UPDATE companies SET agent_actions=true, text_chat=true, text_chat_notice='2026-11-28' WHERE id=$1", [companyId]));
  const [row] = await db.asUser(c.as('owner'), q => q<{ id: string }>(
    `SELECT app.create_${kind}($1, 'ph/demo', '{"phone":"0522000000"}'::jsonb) AS id`, [expected === 'invalid_input' ? 'Atlas ٢' : 'Atlas']));
  const id = row!.id;
  const phone = async () => (await db.asAdmin(q => q<{ phone: string }>(
    `SELECT phone FROM ${kind}s WHERE company_id=$1 AND id=$2`, [companyId, id])))[0]!.phone;
  const input = AgentMessage.parse({
    agentVersion: 1, messageId: randomUUID(), message, language: lang === 'fr' ? 'fr' : 'ar',
    page: kind === 'supplier' || expected === 'record' ? { app: 'achats', action: 'fournisseurs', recordId: id }
      : { app: 'ventes', action: 'clients', recordId: id },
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
  if (expected === 'record' || expected === 'invalid_input') {
    expect(results).toEqual([{ state: 'blocked', code: expected }]);
    expect(actions).toEqual([]);
    expect(asks).toEqual([]);
    expect(await phone()).toBe('0522000000');
    return;
  }
  expect(results).toEqual([{ state: 'awaiting_approval', code: 'approval_required' }]);
  expect(asks).toEqual([['agent_summary', '["proposed"]']]);
  expect(actions).toHaveLength(1);
  const action = actions[0]!;
  expect(action.preview.records).toEqual([expect.objectContaining({ type: kind, change: 'update', id })]);
  expect(action.preview.diff).toEqual([expect.objectContaining({ field: 'phone', before: '0522000000', after: '0612345678' })]);
  expect(await phone()).toBe('0522000000');
  if (expected === 'stale') {
    await db.asUser(c.as('owner'), q => q(`SELECT app.update_${kind}($1, '{"phone":"0712345678"}'::jsonb)`, [id]));
  }
  const decision = await decideAction(exec, token, tools, action.id, expected === 'rejected' ? 'reject' : 'approve', randomUUID(), signal);
  expect(decision.state).toBe(expected);
  expect(await phone()).toBe(expected === 'executed' ? '0612345678' : expected === 'stale' ? '0712345678' : '0522000000');
  if (expected === 'executed') expect(decision.resultRefs).toEqual([{ type: kind, id }]);
}, 90_000);
