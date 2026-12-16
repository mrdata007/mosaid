import { randomUUID } from 'node:crypto';
import { isPlanReadOp } from '@erp/contract';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { seedCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { decideAction } from '../src/agent/decide.js';
import { salesTools } from '../src/agent/tools/erp/index.js';
import { ToolStop } from '../src/agent/tools/erp/shared.js';
import type { ToolDef } from '../src/agent/types.js';
import { aiChannel } from '../src/ai/channel.js';
import { runBatch, runOp, type ExecDeps } from '../src/executor.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';
import { fakeSessions, poolFor } from './helpers.js';

let db: TestDb;
let exec: ExecDeps;
let company: InvoicingCo;
const signal = new AbortController().signal;
const { createQuote, draftInvoice } = salesTools({
  read: (ctx, work) => runBatch({ ...exec, aiChannel: true }, ctx.token,
    { name: 'agent.propose', shop: false, stepUp: false }, {}, work,
    { commit: false, allowEntry: e => isPlanReadOp(e.op.name) }),
});
const tools = new Map<string, ToolDef<any>>([[createQuote.name, createQuote], [draftInvoice.name, draftInvoice]]);

beforeAll(async () => {
  db = await createTestDb();
  company = await seedInvoicing(db, 'Decision A');
  const other = await seedCompany(db, 'Decision B');
  await db.asAdmin(q => q("UPDATE companies SET agent_actions = true, text_chat = true, text_chat_notice = '2026-11-28'"));
  await db.asUser(company.as('owner'), async q => {
    await q('SELECT app.set_company_prices_include_vat(false)');
    await q('SELECT app.save_item($1::jsonb)', [JSON.stringify({
      id: company.chair, sale_price_centimes: 150000, sale_vat_rate_bp: 2000,
    })]);
  });
  exec = { pool: poolFor(db), now: () => new Date(), sessions: fakeSessions({
    owner: { ...company.as('owner'), deviceId: company.co.deviceId },
    ventes: { ...company.as('ventes'), deviceId: company.co.deviceId },
    other: { companyId: other.companyId, userId: other.userIds.owner, deviceId: other.deviceId },
  }) };
}, 600_000);
afterAll(async () => { await exec?.pool.end(); await db?.db.close(); });

async function op(name: string, input: object) {
  const entry = INTERNAL_REGISTRY.get(name) ?? REGISTRY.get(name)!;
  return runOp({ ...exec, aiChannel: true }, entry, 'owner', entry.op.input.parse(input));
}
async function propose(changes: object = {}, quantity = 2) {
  const { id: threadId } = await op('agent._thread_open', { clientEventId: randomUUID() }) as { id: string };
  const logicalInput = { customerId: company.p.customer, lines: [{ item: 'Chaise', quantity }] };
  const { preview, sourceDigest } = await createQuote.propose({
    token: 'owner', threadId, aiChannel: true, lang: 'ar', signal, now: exec.now,
  }, logicalInput);
  const { id } = await op('agent._action_propose', {
    clientEventId: randomUUID(), threadId, tool: createQuote.name,
    input: { logicalInput, sourceDigest, lang: 'ar' }, preview, ops: createQuote.ops,
    requiredPermission: createQuote.requiredPermission, needsPin: false, ...changes,
  }) as { id: string };
  await op('agent._action_publish', { id });
  return id;
}
const count = () => db.asAdmin(q => q('SELECT count(*)::int AS n FROM quotes WHERE customer_id=$1', [company.p.customer]));
const approve = (id: string, event: string = randomUUID(), token = 'owner') =>
  decideAction(exec, token, tools, id, 'approve', event, signal);

it('commits a real ERP quote as the approver, replays without duplication and refuses a second decision', async () => {
  const id = await propose();
  const event = randomUUID();
  const result = await approve(id, event, 'ventes');
  expect(result).toEqual({ state: 'executed', resultRefs: [{ type: 'quote', id: expect.any(String) }] });
  expect(await approve(id, event, 'ventes')).toEqual(result);
  await expect(approve(id)).rejects.toThrow('already_decided');
  expect(await count()).toEqual([{ n: 1 }]);
  expect(await db.asAdmin(q => q("SELECT user_id FROM audit_log WHERE table_name='quotes' AND action='insert' AND row_id=$1",
    [result.resultRefs[0]!.id]))).toEqual([{ user_id: company.co.userIds.ventes }]);
});

async function pendingInvoice() {
  const quote = await approve(await propose({}, 4));
  const [order] = await db.asUser(company.as('owner'), q =>
    q<{id: string}>('SELECT app.confirm_quote($1)::text AS id', [quote.resultRefs[0]!.id]));
  const orderId = order!.id;
  const { id: threadId } = await op('agent._thread_open', { clientEventId: randomUUID() }) as { id: string };
  const logicalInput = { orderId };
  const { preview, sourceDigest } = await draftInvoice.propose({
    token: 'owner', threadId, aiChannel: true, lang: 'fr', signal, now: exec.now,
  }, logicalInput);
  const { id } = await op('agent._action_propose', {
    clientEventId: randomUUID(), threadId, tool: draftInvoice.name,
    input: { logicalInput, sourceDigest, lang: 'fr' }, preview, ops: draftInvoice.ops,
    requiredPermission: draftInvoice.requiredPermission, needsPin: draftInvoice.needsPin,
  }) as { id: string };
  await op('agent._action_publish', { id });
  const invoices = () => db.asAdmin(q => q(
    'SELECT id, status, number, ttc_centimes::int AS total FROM invoices WHERE sales_order_id=$1', [orderId],
  ));
  return { id, orderId, invoices };
}

it('rolls back the invoice and decision together on a finish interruption, then replays one draft', async () => {
  const { id, invoices } = await pendingInvoice();
  const event = randomUUID();
  // Interrupt the actual finish UPDATE only after observing the returned invoice in this transaction.
  await db.asAdmin(async q => {
    await q(`CREATE FUNCTION public.test_stop_invoice_finish() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM public.invoices i
          WHERE i.company_id = NEW.company_id AND i.id = (NEW.result_refs->0->>'id')::uuid
            AND i.status = 'draft' AND i.ttc_centimes = 720000) THEN
          RAISE EXCEPTION 'missing_draft_at_finish';
        END IF;
        RAISE EXCEPTION 'interrupted_invoice_finish';
      END $$`);
    await q(`CREATE TRIGGER test_stop_invoice_finish BEFORE UPDATE ON public.agent_pending_actions
      FOR EACH ROW WHEN (OLD.state = 'committing' AND NEW.state = 'executed' AND NEW.tool = 'erp.draft_invoice')
      EXECUTE FUNCTION public.test_stop_invoice_finish()`);
  });
  try {
    await expect(approve(id, event)).rejects.toThrow('interrupted_invoice_finish');
  } finally {
    await db.asAdmin(async q => {
      await q('DROP TRIGGER test_stop_invoice_finish ON public.agent_pending_actions');
      await q('DROP FUNCTION public.test_stop_invoice_finish()');
    });
  }
  expect(await invoices()).toEqual([]);
  expect(await op('agent.action_get', { id })).toMatchObject({
    state: 'awaiting_user_approval', resultRefs: [], decidedAtLocal: null,
  });
  const result = await approve(id, event);
  expect(result).toEqual({ state: 'executed', resultRefs: [{ type: 'invoice', id: expect.any(String) }] });
  // Lost HTTP response after commit. The remaining quantity is zero, but replay must return the original ref.
  expect(await approve(id, event)).toEqual(result);
  expect(await invoices()).toEqual([{ id: result.resultRefs[0]!.id, status: 'draft', number: null, total: 720000 }]);
  expect(await op('agent.action_get', { id })).toMatchObject(result);
});

it('keeps a genuinely changed order stale without creating any invoice', async () => {
  const { id, orderId, invoices } = await pendingInvoice();
  await db.asUser(company.as('owner'), q => q('SELECT app.cancel_sales_order($1)', [orderId]));
  expect(await approve(id)).toEqual({ state: 'stale', resultRefs: [] });
  expect(await invoices()).toEqual([]);
  expect(await op('agent.action_get', { id })).toMatchObject({ state: 'stale', errorCode: 'stale_proposal' });
});

it('rejects without running tools and blocks other tenants and model channels', async () => {
  const id = await propose();
  const before = await count();
  await expect(approve(id, randomUUID(), 'other')).rejects.toThrow('not_found');
  await expect(aiChannel(() => approve(id))()).rejects.toThrow('forbidden_role');
  const event = randomUUID();
  const reject = () => decideAction(exec, 'owner', new Map(), id, 'reject', event, signal);
  expect(await reject()).toEqual({ state: 'rejected', resultRefs: [] });
  expect(await reject()).toEqual({ state: 'rejected', resultRefs: [] });
  expect(await count()).toEqual(before);
});

it('refuses a missing PIN and an expired proposal before any business write', async () => {
  const before = await count();
  const gated = await propose({ needsPin: true, ops: ['invoices.post'] });
  await expect(approve(gated)).rejects.toThrow('pin_required');
  const id = await propose();
  await db.asAdmin(async q => {
    await q('SET LOCAL session_replication_role = replica');
    await q("UPDATE agent_pending_actions SET proposed_at=now()-interval '25 hours', expires_at=now()-interval '1 hour' WHERE id=$1", [id]);
  });
  await expect(approve(id)).rejects.toThrow('deadline_passed');
  expect(await count()).toEqual(before);
});

it('marks mismatched static policy and changed source data stale', async () => {
  const before = await count();
  const mismatch = await propose({ ops: ['quotes.create'] });
  expect(await approve(mismatch)).toEqual({ state: 'stale', resultRefs: [] });
  const id = await propose();
  await db.asUser(company.as('owner'), q => q('SELECT app.save_item($1::jsonb)', [JSON.stringify({
    id: company.chair, sale_price_centimes: 170000, sale_vat_rate_bp: 2000,
  })]));
  expect(await approve(id)).toEqual({ state: 'stale', resultRefs: [] });
  expect(await count()).toEqual(before);
});

it('rolls back a successful SQL write if a later step reports stale data, retaining only the decision trace', async () => {
  const before = await count();
  const id = await propose();
  const mock = new Map<string, ToolDef<any>>([[createQuote.name, {
    ...createQuote,
    async commit(ctx, input, event) {
      await createQuote.commit(ctx, input, event);
      throw new ToolStop('stale_proposal');
    },
  }]]);
  const event = randomUUID();
  expect(await decideAction(exec, 'owner', mock, id, 'approve', event, signal)).toEqual({ state: 'stale', resultRefs: [] });
  expect(await approve(id, event)).toEqual({ state: 'stale', resultRefs: [] });
  expect(await count()).toEqual(before);
});

it('refuses a replacement event key even for a declared operation', async () => {
  const before = await count();
  const id = await propose();
  const mock = new Map<string, ToolDef<any>>([[createQuote.name, {
    ...createQuote,
    async commit(ctx) {
      await ctx.approved!.tx.run(REGISTRY.get('quotes.create')!, { clientEventId: randomUUID() });
      return { resultRefs: [] };
    },
  }]]);
  const result = await decideAction(exec, 'owner', mock, id, 'approve', randomUUID(), signal);
  expect(result).toEqual({ state: 'failed', resultRefs: [] });
  expect(await op('agent.action_get', { id })).toMatchObject({ errorCode: 'invalid_event' });
  expect(await count()).toEqual(before);
});

it('does not return a replayed result after the approver loses the required permission', async () => {
  const id = await propose();
  const event = randomUUID();
  expect((await approve(id, event, 'ventes')).state).toBe('executed');
  const before = await count();
  const args = [company.co.companyId, company.co.roleIds.ventes, createQuote.requiredPermission];
  await db.asAdmin(q => q('DELETE FROM role_permissions WHERE company_id=$1 AND role_id=$2 AND permission_code=$3', args));
  try {
    await expect(approve(id, event, 'ventes')).rejects.toThrow(/not_found|forbidden_role/);
    expect(await count()).toEqual(before);
  } finally {
    await db.asAdmin(q => q('INSERT INTO role_permissions(company_id,role_id,permission_code) VALUES ($1,$2,$3)', args));
  }
});
