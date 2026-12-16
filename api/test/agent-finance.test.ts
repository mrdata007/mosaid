import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isPayrollOp, isPlanReadOp, type ReceivableRow } from '@erp/contract';
import { financeTools } from '../src/agent/tools/finance/index.js';
import { documentTools } from '../src/agent/tools/document/index.js';
import { reader } from '../src/agent/tools/finance/runtime.js';
import { deriveOpEventId, type CommitContext } from '../src/agent/types.js';
import { aiChannel } from '../src/ai/channel.js';
import type { BatchTx } from '../src/executor.js';
import { pinOp } from '../src/mcp/run.js';
import { REGISTRY } from '../src/registry/index.js';

const person = { token: 'test', aiChannel: false as const, threadId: randomUUID(), lang: 'fr' as const,
  signal: new AbortController().signal, now: () => new Date() };
const model = { ...person, aiChannel: true };
const invoiceId = randomUUID();
const today = '2026-12-15';
const selection = { invoiceId };
const initial: ReceivableRow = {
  invoiceId, revision: '1'.repeat(64), kind: 'invoice', customer: 'Client', reference: 'F-2',
  dueDate: '2026-12-01', daysLate: 14, openCentimes: '59996', action: 'allowed',
  phone: 'private-phone', lastContact: null, promiseOn: null, pause: null,
};
function fixture() {
  const row = { ...initial };
  const calls: string[] = [];
  const replies: Record<string, unknown> = {
    'money.receivables': { state: 'ready', today, count: 1, totalCentimes: row.openCentimes, next: null, rows: [row] },
    'money.receivable_check': { valid: true },
  };
  const tx: Pick<BatchTx, 'run'> = {
    async run(entry) {
      calls.push(entry.op.name);
      if (!isPlanReadOp(entry.op.name)) throw new Error('unexpected_write');
      return replies[entry.op.name];
    },
  };
  const tools = financeTools({ read: (_ctx, work) => work(tx) });
  return { calls, tools, tx, replies, row };
}

describe('Finance and inbox tool boundaries', () => {
  it('owns a closed catalogue with no PIN, payroll, tenant selector, internal op or deletion', () => {
    const { tools, tx } = fixture();
    const docs = documentTools({ read: (_, work) => work(tx) });
    for (const tool of [...Object.values(tools), ...Object.values(docs)]) {
      expect(Object.isFrozen(tool.ops) && Object.isFrozen(tool)).toBe(true);
      expect(tool.input.safeParse({ companyId: randomUUID() }).success).toBe(false);
      for (const op of tool.ops) {
        expect(isPayrollOp(op) || pinOp(op, REGISTRY.get(op)!)).toBe(false);
        expect(op).not.toMatch(/^agent\.|delete|bin|payroll|employee|release_from_rh/);
        if (!isPlanReadOp(op)) expect(op).toBe('bills.propose');
      }
    }
    expect(Object.values(tools).filter(t => t.kind === 'write')).toEqual([tools.draftFollowUp]);
    expect(tools.draftFollowUp.input.safeParse({ ...selection, message: 'pay me', amount: 1 }).success).toBe(false);
  });

  it('respects both AI flags without reading protected data, including inherited async context', async () => {
    const { tools, calls } = fixture();
    const response = await tools.receivables.run!(model, { after: null });
    expect(response.rows).toMatchObject([{ state: 'manual_only', route: '/a/finance/creances' }]);
    expect(await aiChannel(() => tools.receivables.run!(person, { after: null }))()).toEqual(response);
    await expect(tools.draftFollowUp.propose(model, selection)).rejects.toThrow('manual_only');
    expect(calls).toEqual([]);
  });

  it('keeps payroll out of the tax tool and does not run the read on an AI channel', async () => {
    const { tools, calls, replies } = fixture();
    expect((await tools.taxSocial.run!(model, {})).rows).toMatchObject([{ state: 'manual_only' }]);
    expect(calls).toEqual([]);
    replies['money.tax_social'] = { state: 'ready', today, vat: null, cnss: [] };
    const reply = await tools.taxSocial.run!(person, {});
    expect(reply.rows).toMatchObject([{ today, vat: null }]);
    expect(reply.rows[0]).not.toHaveProperty('cnss');
  });

  it('rejects a different registry op, a copied op, and an aborted read', async () => {
    const { tx, calls } = fixture();
    const op = REGISTRY.get('money.weekly')!.op;
    await expect(reader(tx, ['inbox.get'], person.signal)(op, {})).rejects.toThrow('op_not_allowed');
    await expect(reader(tx, [op.name], person.signal)({ ...op }, {})).rejects.toThrow('op_not_allowed');
    await expect(reader(tx, [op.name], AbortSignal.abort())(op, {})).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it('keeps reconciliation manual on AI channels and excludes bank details from tool output', async () => {
    const { tools, replies, calls } = fixture();
    expect((await tools.bankGaps.run!(model, {})).rows).toMatchObject([{ state: 'manual_only' }]);
    expect(calls).toEqual([]);
    replies['money.bank_gaps'] = { state: 'ready', today, ledgerLive: true, sales: true, totals: [], rows: [],
      accounts: [{ id: randomUUID(), active: true, label: 'Private', lastReconciled: null, ledgerGap: false,
        statement: { id: invoiceId, from: today, to: today, status: 'balanced', stale: false, closing: '87998' } }] };
    const result = await tools.bankGaps.run!(person, {});
    expect(result.resultRefs).toEqual([{ type: 'bank_statement', id: invoiceId }]);
    expect(JSON.stringify(result)).not.toMatch(/Private|87998/);
  });

  it('keeps both cash scenarios and excludes any projection containing payroll', async () => {
    const { tools, replies } = fixture();
    const point = { date: today, balanceCentimes: 12 };
    const forecast = {
      asOf: today, daysCount: 1, until: today,
      start: { cashCentimes: 12, bankCentimes: null, totalCentimes: 12, bankAsOf: null, stale: false },
      payrollIncluded: false, payrollExcludedBanner: true, vatIncluded: false,
      chequesOutCount: 0, chequesOutCentimes: 0, uncertainCount: 0, uncertainTotalCentimes: 0,
      lines: [{ date: today, prudentDate: null, agreedDate: today, kind: 'customer_invoice', direction: 'in',
        certainty: 'expected', estimate: false, amountCentimes: 59996, label: null, docRef: null,
        category: null, refType: 'invoice', refId: invoiceId }],
      days: [{ date: today, prudentInCentimes: 0, prudentOutCentimes: 0, prudentBalanceCentimes: 12,
        agreedInCentimes: 59996, agreedOutCentimes: 0, agreedBalanceCentimes: 60008 }],
      lowPoint: { prudent: point, agreed: { date: today, balanceCentimes: 60008 } }, answer: 'ok',
    };
    replies['cash_forecast.get'] = forecast;
    const result = await tools.cashForecast.run!(person, { days: 1 });
    expect(result.rows[0]).toMatchObject({ days: forecast.days });
    expect(result.resultRefs).toEqual([{ type: 'invoice', id: invoiceId }]);
    forecast.payrollIncluded = true;
    expect((await tools.cashForecast.run!(person, {})).rows[0]).toMatchObject({ state: 'manual_only' });
    const line = { kind: 'customer_invoice', direction: 'in', id: invoiceId, due: today, centimes: '59996',
      estimate: false, label: null, reference: null };
    const balances = { with: '60008', without: '12' };
    const day = { ...balances, day: today, rows: [line] };
    const week = { ...balances, from: today, to: today, in: '59996', out: null, days: Array(7).fill(day) };
    const projection = { state: 'ready', basis: 'ready', bankDay: null, payroll: false, vat: false,
      opening: null, firstWith: null, firstWithout: null, excluded: [], weeks: Array(13).fill(week) };
    replies['money.cash_thirteen_weeks'] = projection;
    const weeks = await tools.thirteenWeeks.run!(person, {});
    expect(weeks.rows[0]?.weeks).toHaveLength(13);
    expect(weeks.resultRefs).toEqual([{ type: 'invoice', id: invoiceId }]);
    line.kind = 'payroll_net';
    expect((await tools.thirteenWeeks.run!(person, {})).resultRefs).toEqual([]);
  });

  it('simulates only authorized closes, with manual-only AI and payroll boundaries', async () => {
    const { tools, replies, calls } = fixture();
    const tool = tools.cashSimulation;
    const input = { date: '2028-01-31', frequency: 'monthly' as const, centimes: '1000' };
    expect(tool.ops).toEqual(['money.cash_thirteen_weeks']);
    expect(tool.input.safeParse({ ...input, companyId: randomUUID() }).success).toBe(false);
    expect((await tool.run!(model, input)).rows[0]).toMatchObject({ state: 'manual_only' });
    expect((await aiChannel(() => tool.run!(person, input))()).rows[0]).toMatchObject({ state: 'manual_only' });
    expect(calls).toEqual([]);
    const reply = (data: unknown) => { replies['money.cash_thirteen_weeks'] = data; };
    reply({ state: 'off' });
    expect((await tool.run!(person, input)).rows[0]).toMatchObject({ state: 'off' });
    const date = (n: number) => new Date(Date.UTC(2028, 0, 31 + n)).toISOString().slice(0, 10);
    const close = (n: number) => ({ with: n === 0 ? '10000' : n === 1 ? '9998' : '11998', without: n ? '9998' : '10000' });
    const payment = { kind: 'customer_invoice', direction: 'in', id: invoiceId, due: date(2), centimes: '2000',
      estimate: false, label: 'private customer', reference: 'F1' };
    const projection = {
      state: 'ready', basis: 'ready', payroll: false, vat: false, firstWith: null, firstWithout: null, bankDay: date(0),
      opening: { centimes: '10000', rows: [{ kind: 'bank', label: null, date: date(0), centimes: '10000' }] },
      excluded: [], weeks: Array.from({ length: 13 }, (_, i) => ({
        from: date(i * 7), to: date(i * 7 + 6), ...close(i * 7 + 6), in: i ? null : '2000', out: i ? null : '2',
        days: Array.from({ length: 7 }, (_, j) => {
          const n = i * 7 + j;
          return { day: date(n), ...close(n), rows: n === 2 ? [payment] : n === 1 ? [
            { ...payment, id: null, kind: 'supplier_bill', direction: 'out', due: date(n), centimes: '2' },
          ] : [] };
        }),
      })),
    };
    reply(projection);
    const result = await tool.run!(person, input);
    expect(result.rows[0]).toMatchObject({
      state: 'ready', dates: ['2028-01-31', '2028-02-29', '2028-03-31', '2028-04-30'], totalCentimes: '4000',
      with: { before: { date: '2028-02-01', centimes: '9998' }, after: { date: '2028-04-30', centimes: '7998' } },
      without: { before: { date: '2028-02-01', centimes: '9998' }, after: { date: '2028-04-30', centimes: '5998' } },
    });
    expect(JSON.stringify(result)).not.toContain('private customer');
    expect(result.resultRefs).toEqual([{ type: 'invoice', id: invoiceId }]);
    reply({ ...projection, basis: 'partial', opening: null });
    expect((await tool.run!(person, input)).rows[0]).toMatchObject({ state: 'unavailable', basis: 'partial' });
    reply({ ...projection, payroll: true });
    expect((await tool.run!(person, input)).rows[0]).toMatchObject({ state: 'manual_only' });
    reply({ ...projection, excluded: [{ ...payment, kind: 'payroll_net' }] });
    expect((await tool.run!(person, input)).rows[0]).toMatchObject({ state: 'manual_only' });
    expect([...new Set(calls)]).toEqual(['money.cash_thirteen_weeks']);
  });

  it('returns exact SQL facts, bounded source links and no contact fields', async () => {
    const { tools, replies } = fixture();
    const result = await tools.receivables.run!(person, { after: null });
    expect(result.resultRefs).toEqual([{ type: 'invoice', id: invoiceId }]);
    expect(JSON.stringify(result)).not.toContain('private-phone');
    expect(result.rows[0]).toMatchObject({ rows: [{ openCentimes: '59996' }] });
    replies['money.weekly'] = { state: 'ready', today, monday: '2026-12-14',
      facts: [{ key: 'late', count: 1, centimes: '9007199254740993', revision: 'current' }] };
    expect((await tools.weekly.run!(person, {})).rows[0]).toMatchObject({ facts: [{ centimes: '9007199254740993' }] });
    replies['money.weekly_rows'] = { stale: false, nextCursor: null,
      rows: [{ id: invoiceId, source: 'invoice', reference: 'F', party: 'X', dueDate: today, status: 'posted', centimes: '59996' }] };
    expect((await tools.weeklyRows.run!(person, { key: 'late', revision: 'current', cursor: null })).resultRefs)
      .toEqual([{ type: 'invoice', id: invoiceId }]);
    const cheque = randomUUID();
    replies['money.instrument_exposure'] = { state: 'ready', today, bucket: 'pending', page: 1, pendingCount: 1,
      pendingCentimes: '30003', bouncedCount: 0, bouncedCentimes: null, items: [{ id: cheque, method: 'cheque', status: 'recorded',
        reference: 'CH', party: 'X', dueDate: today, changedOn: today, amountCentimes: '30003', unallocatedCentimes: null,
        ifUnpaidCentimes: '89999', hasReplacement: false, invoices: [{ id: invoiceId, reference: 'F', appliedCentimes: '30003',
          openCentimes: '59996', ifUnpaidCentimes: '89999' }] }] };
    expect((await tools.instruments.run!(person, {})).resultRefs).toEqual([{ type: 'payment_in', id: cheque }, { type: 'invoice', id: invoiceId }]);
  });
});

describe('follow-up draft', () => {
  it('only links to the matching row for e-mail review, without addresses, approval or send access', async () => {
    const { tools: { draftFollowUp }, row, calls } = fixture();
    const input = { ...selection, channel: 'email' as const };
    await expect(draftFollowUp.propose(model, input)).rejects.toThrow('manual_only');
    expect(draftFollowUp.input.safeParse({ ...input, confirm: true }).success).toBe(false);
    const proposal = await draftFollowUp.propose(person, input);
    expect(proposal.preview.records[0]?.route).toBe('/a/finance/creances?reminder=' + row.revision);
    expect(JSON.stringify(proposal.preview)).not.toContain(row.customer);
    expect(calls).toEqual(['money.receivables', 'money.receivable_check']);
  });

  it('uses the partial remainder and persists only the approval receipt, never a contact or a send', async () => {
    const { tools: { draftFollowUp: tool }, calls, row, tx } = fixture();
    const event = randomUUID();
    const proposal = await tool.propose(person, selection);
    expect(proposal.preview.amounts[0]?.centimes).toBe(59996);
    expect(proposal.preview.diff[0]?.after).toContain('599,96 DH');
    await expect(tool.commit(person, selection, event)).rejects.toThrow('approval_required');
    const actionId = randomUUID();
    const context: CommitContext = { ...person, approved: {
      actionId, tool: tool.name, clientEventId: event, tx: tx as BatchTx, preview: proposal.preview,
      eventIdFor: i => deriveOpEventId(event, i), stored: { logicalInput: selection, lang: 'fr', sourceDigest: proposal.sourceDigest! },
    } };
    await expect(aiChannel(() => tool.commit(context, selection, event))()).rejects.toThrow('approval_required');
    await expect(tool.commit(context, selection, randomUUID())).rejects.toThrow('approval_required');
    await expect(tool.commit(context, { invoiceId: randomUUID() }, event)).rejects.toThrow('approval_required');
    const first = await tool.commit(context, selection, event);
    expect(first.resultRefs).toContainEqual({ type: 'agent_action', id: actionId });
    expect(await tool.commit(context, selection, event)).toEqual(first);
    row.openCentimes = '59995';
    await expect(tool.commit(context, selection, event)).rejects.toThrow('stale_proposal');
    expect([...new Set(calls)]).toEqual(['money.receivables', 'money.receivable_check']);
  });

  it('keeps promises, pauses and disabled actions closed, even for a caller supplying a valid ID', async () => {
    const { tools, row, replies } = fixture();
    for (const action of ['promised', 'paused', 'undated', 'view', 'not_due', 'disabled'] as const) {
      Object.assign(row, { action, phone: null });
      await expect(tools.draftFollowUp.propose(person, selection)).rejects.toThrow('follow_up_unavailable');
    }
    Object.assign(row, initial, { promiseOn: today });
    await expect(tools.draftFollowUp.propose(person, selection)).rejects.toThrow('follow_up_unavailable');
    Object.assign(row, initial);
    replies['money.receivable_check'] = { valid: false };
    await expect(tools.draftFollowUp.propose(person, selection)).rejects.toThrow('stale_proposal');
  });
});
