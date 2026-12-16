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

const fr = 'Crée une tâche "Mesurer les portes" dans ce projet';
const cases = [
  { lang: 'fr', message: fr.replace('Mesurer les portes', 'Paie'), expected: 'instruction' },
  { lang: 'fr', message: fr, expected: 'record' },
  { lang: 'fr', message: fr, expected: 'executed' },
  { lang: 'ar', message: 'أنشئ مهمة "قياس الباب" لهذا المشروع', expected: 'executed' },
  { lang: 'ary', message: 'زيد ليا مهمة "قياس الباب" فهاد المشروع', expected: 'executed' },
  { lang: 'fr', message: fr, expected: 'rejected' },
  { lang: 'fr', message: fr, expected: 'stale' },
];

it.each(cases)('project task $lang — $expected', async ({ lang, message, expected }) => {
  const c = await seedInvoicing(db, 'Synthetic task ' + lang + ' ' + expected);
  const { companyId, deviceId, userIds } = c.co;
  const token = randomUUID();
  const exec: ExecDeps = {
    pool: poolFor(db), now: () => new Date(),
    sessions: fakeSessions({ [token]: { userId: userIds.owner, companyId, deviceId } }),
  };
  await db.asAdmin(q => q("UPDATE companies SET agent_actions=true, text_chat=true, text_chat_notice='2026-11-28' WHERE id=$1", [companyId]));
  const [project] = await db.asUser(c.as('owner'), q => q<{id:string}>(
    "SELECT app.project_create_once($1, 'Cuisine', 'placeholder:web', '{}'::jsonb)::text AS id", [randomUUID()]));
  const projectId = project!.id;
  const tasks = () => db.asAdmin(q => q('SELECT id, project_id, title, state, deadline FROM project_tasks WHERE company_id=$1', [companyId]));
  const input = AgentMessage.parse({
    agentVersion: 1, messageId: randomUUID(), message, language: lang === 'fr' ? 'fr' : 'ar',
    page: expected === 'record' ? { app: 'ventes', action: 'clients', recordId: projectId }
      : { app: 'projet', action: 'projets', recordId: projectId },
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
  if (expected === 'instruction' || expected === 'record') {
    expect(results).toEqual([{ state: 'blocked', code: expected }]);
    expect(actions).toEqual([]);
    expect(asks).toEqual([]);
    expect(await tasks()).toEqual([]);
    return;
  }
  expect(results).toEqual([{ state: 'awaiting_approval', code: 'approval_required' }]);
  expect(asks).toEqual([['agent_summary', '["proposed"]']]);
  expect(actions).toHaveLength(1);
  const action = actions[0]!;
  const title = lang === 'fr' ? 'Mesurer les portes' : 'قياس الباب';
  expect(action.preview.records).toEqual([expect.objectContaining({ type: 'project_task', change: 'create', id: null })]);
  expect(action.preview.diff.map(d => d.after)).toEqual(['Cuisine', title, expect.any(String)]);
  expect(await tasks()).toEqual([]);
  if (expected === 'stale') {
    await db.asAdmin(q => q("UPDATE projects SET name='Atelier' WHERE id=$1 AND company_id=$2", [projectId, companyId]));
  }
  const decision = await decideAction(exec, token, tools, action.id, expected === 'rejected' ? 'reject' : 'approve', randomUUID(), signal);
  expect(decision.state).toBe(expected);
  if (expected !== 'executed') {
    expect(await tasks()).toEqual([]);
    return;
  }
  expect(decision.resultRefs).toEqual([{ type: 'project_task', id: expect.any(String) }]);
  const id = decision.resultRefs[0]!.id;
  expect(await tasks()).toEqual([{ id, project_id: projectId, title, state: 'in_progress', deadline: null }]);
  expect(await db.asAdmin(q => q('SELECT employee_id FROM project_task_assignees WHERE task_id=$1 AND company_id=$2', [id, companyId]))).toEqual([]);
}, 90_000);
