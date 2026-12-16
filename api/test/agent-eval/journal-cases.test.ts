import { randomUUID } from 'node:crypto';
import { AgentPreview, z } from '@erp/contract';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, ledgerOn, lockPeriodForTest, type TestDb } from '../../../db/src/testing.js';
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

const fr = 'Prépare un brouillon d’écriture OD du 2025-11-30, débit 61254 125,50 DH, crédit 61251 125.5 MAD';
const ar = 'حضّر مسودة قيد OD بتاريخ 2025-11-30، مدين 61254 125.50 درهم، دائن 61251 125,5 درهم';
const cases = [
  { lang: 'fr', message: fr.replace('61254', '3421'), expected: 'blocked' },
  { lang: 'fr', message: fr, expected: 'executed' },
  { lang: 'ar', message: ar, expected: 'executed' },
  { lang: 'ary', message: ar.replace('حضّر', 'صاوب ليا'), expected: 'executed' },
  { lang: 'fr', message: fr, expected: 'rejected' },
  { lang: 'fr', message: fr, expected: 'stale' },
];

it.each(cases)('journal draft $lang — $expected', async ({ lang, message, expected }) => {
  const c = await seedInvoicing(db, 'Synthetic OD ' + lang + ' ' + expected);
  const { companyId, deviceId, userIds } = c.co;
  const token = randomUUID();
  const exec: ExecDeps = {
    pool: poolFor(db), now: () => new Date(),
    sessions: fakeSessions({ [token]: { userId: userIds.owner, companyId, deviceId } }),
  };
  await ledgerOn(db, companyId);
  await db.asAdmin(q => q("UPDATE companies SET agent_actions=true, text_chat=true, text_chat_notice='2026-11-28' WHERE id=$1", [companyId]));
  const drafts = () => db.asAdmin(q => q("SELECT id, created_by, entry_date::text, amount_centimes::int FROM ledger_od_drafts WHERE company_id=$1", [companyId]));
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
  if (expected === 'blocked') {
    expect(results).toEqual([{ state: 'blocked', code: 'invalid_input' }]);
    expect(actions).toEqual([]);
    expect(asks).toEqual([]);
    expect(await drafts()).toEqual([]);
    return;
  }
  expect(results).toEqual([{ state: 'awaiting_approval', code: 'approval_required' }]);
  expect(asks).toEqual([['agent_summary', '["proposed"]']]);
  expect(actions).toHaveLength(1);
  const action = actions[0]!;
  expect(action.preview.records).toEqual([expect.objectContaining({ type: 'journal_draft', change: 'create', id: null })]);
  expect(action.preview.amounts.map(a => [a.currency, a.centimes])).toEqual([['MAD', 12550], ['MAD', 12550]]);
  expect(action.preview.diff.map(d => d.after)).toEqual(['2025-11-30', expect.stringMatching(/^61254 /), expect.stringMatching(/^61251 /)]);
  expect(await drafts()).toEqual([]);
  if (expected === 'stale') await lockPeriodForTest(db, companyId, 2025, 11);
  const decision = await decideAction(exec, token, tools, action.id, expected === 'rejected' ? 'reject' : 'approve', randomUUID(), signal);
  expect(decision.state).toBe(expected);
  expect(await db.asAdmin(q => q('SELECT id FROM ledger_entries WHERE company_id=$1', [companyId]))).toEqual([]);
  if (expected !== 'executed') {
    expect(await drafts()).toEqual([]);
    return;
  }
  expect(decision.resultRefs).toEqual([{ type: 'journal_draft', id: expect.any(String) }]);
  expect(await drafts()).toEqual([{ id: decision.resultRefs[0]!.id, created_by: userIds.owner, entry_date: '2025-11-30', amount_centimes: 12550 }]);
}, 90_000);
