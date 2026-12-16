import { randomUUID } from 'node:crypto';
import { isPlanReadOp, PIN_OPS_FROZEN, type z } from '@erp/contract';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { seedCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { decideAction } from '../src/agent/decide.js';
import { paymentInput, paymentTool } from '../src/agent/tools/erp/payment.js';
import { aiChannel } from '../src/ai/channel.js';
import { runBatch, runOp, type ExecDeps } from '../src/executor.js';
import { INTERNAL_REGISTRY } from '../src/registry/index.js';
import { fakeSessions, poolFor } from './helpers.js';

let db: TestDb;
let exec: ExecDeps;
let company: InvoicingCo;
let invoiceId: string;
let draft: string;
let today: string;
const signal = new AbortController().signal;
const tool = paymentTool({
  read: (ctx, work) => runBatch({ ...exec, aiChannel: true }, ctx.token,
    { name: 'agent.read', shop: false, stepUp: false }, {}, work,
    { commit: false, requireFullPlan: true, allowEntry: e => isPlanReadOp(e.op.name) }),
});
const tools = new Map([[tool.name, tool]]);
type Input = z.output<typeof paymentInput>;
const input = (): Input => ({ invoiceId, method: 'cash', amountCentimes: 'balance', paidOn: 'today' });
const context = () => ({ token: 'owner', threadId: randomUUID(), aiChannel: true, signal, now: exec.now, lang: 'fr' as const });

beforeAll(async () => {
  // Offline fixtures only. createTestDb isolates each suite on PGlite or disposable CI Postgres.
  db = await createTestDb();
  company = await seedInvoicing(db, 'Payment proposals');
  const other = await seedCompany(db, 'Other');
  await db.asAdmin(q => q("UPDATE companies SET agent_actions=true,text_chat=true,text_chat_notice='2026-11-28' WHERE id IN ($1,$2)",
    [company.co.companyId, other.companyId]));
  const owner = company.as('owner');
  const [dates] = await db.asUser(owner, async q => {
    await q('SELECT app.set_company_prices_include_vat(false)');
    return q<{day: string; issued: string}>('SELECT app.today()::text AS day, (app.today()-40)::text AS issued');
  });
  today = dates!.day;
  invoiceId = await createInvoice(db, owner, company.p.customer, [serviceLine(12345)], dates!.issued);
  await approveInvoiceText(db, company, invoiceId);
  await postInvoice(db, owner, invoiceId);
  draft = await createInvoice(db, owner, company.p.customer, [serviceLine(7000)]);
  exec = { pool: poolFor(db), now: () => new Date(today + 'T12:00:00Z'), sessions: fakeSessions({
    owner: { ...owner, deviceId: company.co.deviceId },
    other: { companyId: other.companyId, userId: other.userIds.owner, deviceId: other.deviceId },
  }) };
}, 600_000);
afterAll(async () => { await exec?.pool.end(); await db?.db.close(); });

async function op(name: string, args: object) {
  const entry = INTERNAL_REGISTRY.get(name)!;
  return runOp({ ...exec, aiChannel: true }, entry, 'owner', entry.op.input.parse(args)) as Promise<{id: string}>;
}
async function pending(logicalInput: Input, tamper = false) {
  const { id: threadId } = await op('agent._thread_open', { clientEventId: randomUUID() });
  const { preview, sourceDigest } = await tool.propose({ ...context(), threadId }, logicalInput);
  if (tamper) preview.amounts[1]!.centimes++;
  const { id } = await op('agent._action_propose', {
    clientEventId: randomUUID(), threadId, tool: tool.name, input: { logicalInput, sourceDigest, lang: 'fr' },
    preview, ops: tool.ops, requiredPermission: tool.requiredPermission, needsPin: tool.needsPin,
  });
  await op('agent._action_publish', { id });
  return id;
}

it('admits only server-bound cash and transfer proposals', async () => {
  expect(tool.ops).toEqual(['me.permissions', 'invoices.get', 'payments.propose']);
  expect(tool.ops.some(op => PIN_OPS_FROZEN.has(op))).toBe(false);
  expect(tool.needsPin).toBe(false);
  expect(tool.requiredPermission).toBe('payments.propose');
  for (const change of [{ method: 'cheque' }, { method: 'lcn' }, { instrument: {} }, { allocations: [] },
    { cashRegisterId: randomUUID() }, { bankAccountId: randomUUID() }, { customerId: randomUUID() },
    { clientEventId: randomUUID() }, { amountCentimes: 0 }, { amountCentimes: 1.2 }, { amountCentimes: 1e12 + 1 }])
    expect(paymentInput.safeParse({ ...input(), ...change }).success).toBe(false);
  await expect(tool.commit({ ...context(), aiChannel: false }, input(), randomUUID())).rejects.toThrow('approval_required');
  await expect(tool.propose(context(), { ...input(), invoiceId: draft })).rejects.toThrow('invalid_transition');
  await expect(tool.propose({ ...context(), token: 'other' }, input())).rejects.toThrow('not_found');
  await expect(tool.propose(context(), { ...input(), amountCentimes: 14815 })).rejects.toThrow('invalid_amount');
  await expect(tool.propose(context(), { ...input(), paidOn: '2999-01-01' })).rejects.toThrow('invalid_date');
  const { preview } = await tool.propose({ ...context(), lang: 'ar' }, input());
  expect(preview.amounts.map(a => a.centimes)).toEqual([14814, 14814]);
  expect(preview.diff.map(d => d.after).slice(1)).toEqual(['نقداً', today]);
  expect(preview.records).toEqual([expect.objectContaining({ type: 'payment_proposal', change: 'create', id: null })]);
});

it('rejects altered previews and AI decisions and leaves no business proposal on rejection', async () => {
  const id = await pending(input(), true);
  const approve = () => decideAction(exec, 'owner', tools, id, 'approve', randomUUID(), signal);
  await expect(aiChannel(approve)()).rejects.toThrow('forbidden_role');
  expect((await approve()).state).toBe('stale');
  const result = await decideAction(exec, 'owner', tools, await pending(input()), 'reject', randomUUID(), signal);
  expect(result.state).toBe('rejected');
  expect(await db.asAdmin(q => q('SELECT id FROM customer_payment_proposals WHERE company_id=$1', [company.co.companyId]))).toEqual([]);
});

it.each(['cash', 'transfer'] as const)('creates only a %s proposal and replays the identical reference', async method => {
  const logical: Input = method === 'cash' ? input() : { invoiceId, method, amountCentimes: 2100, paidOn: today };
  const amount = method === 'cash' ? 14814 : 2100;
  const [mark] = await db.asAdmin(q => q<{id: string}>('SELECT max(id)::text AS id FROM audit_log WHERE company_id=$1', [company.co.companyId]));
  const id = await pending(logical);
  const event = randomUUID();
  const approve = () => decideAction(exec, 'owner', tools, id, 'approve', event, signal);
  const result = await approve();
  expect(result).toEqual({ state: 'executed', resultRefs: [{ type: 'payment_proposal', id: expect.any(String) }] });
  expect(await approve()).toEqual(result);
  const proposalId = result.resultRefs[0]!.id;
  await db.asAdmin(async q => {
    expect(await q(`SELECT table_name, action, row_id FROM audit_log
      WHERE company_id=$1 AND id>$2 AND table_name<>'agent_pending_actions'`, [company.co.companyId, mark!.id]))
      .toEqual([{ table_name: 'customer_payment_proposals', action: 'insert', row_id: proposalId }]);
    expect(await q(`SELECT method, paid_on::text, amount_centimes::int, allocations, instrument, payment_id, status
      FROM customer_payment_proposals WHERE company_id=$1 AND customer_id=$2 AND id=$3 AND proposed_by=$4`,
    [company.co.companyId, company.p.customer, proposalId, company.co.userIds.owner])).toEqual([{
      method, paid_on: today, amount_centimes: amount, instrument: {}, status: 'proposed', payment_id: null,
      allocations: [{ document_id: invoiceId, amount_centimes: amount }],
    }]);
    expect(await q('SELECT id FROM payments WHERE company_id=$1', [company.co.companyId])).toEqual([]);
  });
});
