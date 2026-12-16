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

const fr = 'Rappelle-moi de suivre cette opportunité le ';
const cases = [
  { lang: 'fr', prefix: fr, expected: 'record' },
  { lang: 'fr', prefix: fr, expected: 'invalid_date' },
  { lang: 'fr', prefix: fr, expected: 'executed' },
  { lang: 'ar', prefix: 'ذكّرني بمتابعة هذه الفرصة بتاريخ ', expected: 'executed' },
  { lang: 'ary', prefix: 'فكرني نتابع هاد الفرصة نهار ', expected: 'executed' },
  { lang: 'fr', prefix: fr, expected: 'rejected' },
  { lang: 'fr', prefix: fr, expected: 'stale' },
];

it.each(cases)('CRM reminder $lang — $expected', async ({ lang, prefix, expected }) => {
  const c = await seedInvoicing(db, 'Synthetic CRM ' + lang + ' ' + expected);
  const { companyId, deviceId, userIds } = c.co;
  const token = randomUUID();
  const exec: ExecDeps = {
    pool: poolFor(db), now: () => new Date(),
    sessions: fakeSessions({ [token]: { userId: userIds.owner, companyId, deviceId } }),
  };
  await db.asAdmin(q => q("UPDATE companies SET agent_actions=true, text_chat=true, text_chat_notice='2026-11-28' WHERE id=$1", [companyId]));
  const [card] = await db.asUser(c.as('owner'), q => q<{id: string; due: string}>(
    "SELECT app.opportunity_create_once($1, 'Cuisine', NULL, '{}'::jsonb)::text AS id, (app.today()+$2::integer)::text AS due",
    [randomUUID(), expected === 'invalid_date' ? -1 : 1]));
  const opportunityId = card!.id;
  const message = prefix + card!.due;
  const reminders = () => db.asAdmin(q => q(
    'SELECT record_id, assigned_user_id, created_by, due_date::text, state, summary, note FROM record_activities WHERE company_id=$1',
    [companyId]));
  const input = AgentMessage.parse({
    agentVersion: 1, messageId: randomUUID(), message, language: lang === 'fr' ? 'fr' : 'ar',
    page: expected === 'record' ? { app: 'ventes', action: 'clients', recordId: opportunityId }
      : { app: 'crm', action: 'pipeline', recordId: opportunityId },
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
  if (expected === 'invalid_date' || expected === 'record') {
    expect(results).toEqual([{ state: 'blocked', code: expected }]);
    expect(actions).toEqual([]);
    expect(asks).toEqual([]);
    expect(await reminders()).toEqual([]);
    return;
  }
  expect(results).toEqual([{ state: 'awaiting_approval', code: 'approval_required' }]);
  expect(asks).toEqual([['agent_summary', '["proposed"]']]);
  expect(actions).toHaveLength(1);
  const action = actions[0]!;
  expect(action.preview.records).toEqual([expect.objectContaining({ type: 'opportunity', change: 'update', id: opportunityId })]);
  expect(action.preview.diff.map(d => d.after)).toEqual(['Cuisine', expect.any(String), card!.due]);
  expect(await reminders()).toEqual([]);
  if (expected === 'stale') {
    await db.asAdmin(q => q("UPDATE opportunities SET name='Atelier' WHERE id=$1 AND company_id=$2", [opportunityId, companyId]));
  }
  const decision = await decideAction(exec, token, tools, action.id, expected === 'rejected' ? 'reject' : 'approve', randomUUID(), signal);
  expect(decision.state).toBe(expected);
  if (expected !== 'executed') {
    expect(await reminders()).toEqual([]);
    return;
  }
  expect(decision.resultRefs).toEqual([{ type: 'opportunity', id: opportunityId }]);
  expect(await reminders()).toEqual([{ record_id: opportunityId, assigned_user_id: userIds.owner, created_by: userIds.owner,
    due_date: card!.due, state: 'planned', summary: '', note: '' }]);
}, 90_000);
