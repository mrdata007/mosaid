import { randomUUID } from 'node:crypto';
import { AgentPreview, z } from '@erp/contract';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../../db/src/testing.js';
import { decideAction } from '../../src/agent/decide.js';
import { AgentMessage, claimTurn, runTurn } from '../../src/agent/loop.js';
import { agentTools } from '../../src/agent/routes.js';
import { aiChannel } from '../../src/ai/channel.js';
import { fixture } from './fixture.js';
import { paymentCases } from './payment-cases.js';

let db: TestDb;
beforeAll(async () => {
  // Offline fixtures only. createTestDb isolates each suite on PGlite or disposable CI Postgres.
  db = await createTestDb();
}, 600_000);
afterAll(async () => { await db?.db.close(); });

it.each(paymentCases)('$id ($lang) $prompt', async ({ id, lang, prompt, expected }) => {
  const { exec, token, page } = await fixture(db, {
    id, lang, prompt, context: 'i1', channel: 'text', surface: 'record', slice: 1,
    expect: { outcome: typeof expected === 'string' ? expected : 'done', records: [] },
  });
  const invoice = page!.recordId;
  const tools = agentTools(exec);
  const signal = AbortSignal.timeout(60_000);
  const input = AgentMessage.parse({ agentVersion: 1, messageId: randomUUID(), message: prompt, language: lang === 'fr' ? 'fr' : 'ar', page });
  const proposal = z.strictObject({ id: z.uuid(), preview: AgentPreview });
  const actions: z.output<typeof proposal>[] = [];
  const results: unknown[] = [];
  const asks: unknown[] = [];
  // Scope all checks to this case's synthetic company, including any payments
  // accidentally created for a different customer.
  const check = async (pending: unknown[]) => db.asAdmin(async q => {
    expect(await q(`SELECT id FROM payments WHERE company_id=(SELECT company_id FROM invoices WHERE id=$1)`, [invoice])).toEqual([]);
    expect(await q(`SELECT p.id, p.status, p.payment_id, p.method, p.amount_centimes::int, p.allocations,
        p.customer_id=i.customer_id AS correct_customer
      FROM customer_payment_proposals p JOIN invoices i ON i.company_id=p.company_id WHERE i.id=$1`, [invoice])).toEqual(pending);
    expect(await q(`SELECT status, ttc_centimes::int FROM invoices WHERE id=$1`, [invoice]))
      .toEqual([{ status: 'posted', ttc_centimes: 14814 }]);
  });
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
  await check([]);
  if (typeof expected === 'string') {
    expect(results).toEqual([{ state: 'blocked', code: expected }]);
    expect(actions).toEqual([]);
    expect(asks).toEqual([]);
    return;
  }
  expect(results).toEqual([{ state: 'awaiting_approval', code: 'approval_required' }]);
  expect(asks).toEqual([['agent_summary', '["proposed"]']]);
  expect(actions).toHaveLength(1);
  const action = actions[0]!;
  expect(action.preview.records).toEqual([expect.objectContaining({ type: 'payment_proposal', change: 'create', id: null })]);
  expect(action.preview.amounts.map(a => [a.currency, a.centimes])).toEqual([['MAD', 14814], ['MAD', expected.amount]]);
  const decision = await decideAction(exec, token, tools, action.id, 'approve', randomUUID(), signal);
  expect(decision).toEqual({ state: 'executed', resultRefs: [{ type: 'payment_proposal', id: expect.any(String) }] });
  await check([{
    id: decision.resultRefs[0]!.id, status: 'proposed', payment_id: null, correct_customer: true,
    method: expected.method, amount_centimes: expected.amount,
    allocations: [{ document_id: invoice, amount_centimes: expected.amount }],
  }]);
}, 90_000);
