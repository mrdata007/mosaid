import {
  cashSimulationInput, simulateCash, cashForecastGet, moneyCashThirteenWeeks, moneyInstrumentExposure, moneyMargins, moneyReceivables, moneyWeekly, moneyWeeklyRows,
  type CashProjectionLine, type OpDef, type OpOutput, type z,
} from '@erp/contract';
import { moneyBankGaps } from '@erp/contract';
import { isAiChannel } from '../../../ai/channel.js';
import { defineTool, type ReadToolDef, type RecordRef } from '../../types.js';
import { moneyTaxSocial } from '@erp/contract';
import { followUpTool } from './follow-up.js';
import { reader, type FinanceRuntime } from './runtime.js';

const treasury = '/a/finance/tresorerie';
const reconciliation = '/a/finance/rapprochement';
const weekly = '/a/finance/resume';
const forecast = '/a/comptabilite/tresorerie-previsionnelle';

function answer(route: string, data: Record<string, unknown>, refs: RecordRef[] = []) {
  const unique = new Map(refs.map(r => [r.type + ':' + r.id, r]));
  // 1535 caps each step at 50 distinct citations. Keep the full count and
  // exact totals, and link to the complete proof in the source screen.
  return { rows: [{ route, ...data, refsTruncated: unique.size > 50 }], resultRefs: [...unique.values()].slice(0, 50) };
}
const manual = (route: string) => answer(route, { state: 'manual_only' });

function projectionRef(line: CashProjectionLine): RecordRef[] {
  if (!line.id) return [];
  // 1539 does not distinguish outgoing payments from issued instruments.
  const types: Partial<Record<CashProjectionLine['kind'], string>> = {
    customer_invoice: 'invoice', customer_invoice_late: 'invoice', supplier_bill: 'supplier_invoice',
    cheque_in: 'payment_in', lcn_in: 'payment_in', cheque_out: 'instrument', lcn_out: 'instrument',
    recurring: 'cash_recurring_item', vat: 'vat',
  };
  const type = types[line.kind];
  return type ? [{ type, id: line.id }] : [];
}

export function financeTools(runtime: FinanceRuntime) {
  function read<T extends OpDef>(name: string, op: T, route: string, project: (data: OpOutput<T>) => ReturnType<typeof answer>) {
    const ops = Object.freeze([op.name]);
    const tool: ReadToolDef<T['input']> = {
      name, agent: 'treasury_forecast', kind: 'read', ops, input: op.input,
      async run(ctx, raw) {
        ctx.signal.throwIfAborted();
        const selection = op.input.parse(raw) as z.input<T['input']>;
        // 1191/1192, 1524, 1537–1539 explicitly forbid AI sessions. Never
        // open another session or turn off the channel to obtain figures.
        if (ctx.aiChannel || isAiChannel()) return manual(route);
        return runtime.read(ctx, async tx => project(await reader(tx, ops, ctx.signal)(op, selection)));
      },
    };
    return defineTool(tool);
  }
  return {
    cashForecast: read('finance.cash_forecast', cashForecastGet, forecast, data => {
      if (data.payrollIncluded || data.lines.some(l => l.kind.startsWith('payroll_') || l.refType === 'pay_run')) return manual(forecast);
      const { asOf, until, start, days, lowPoint, lines } = data;
      return answer(forecast, { asOf, until, start, days, lowPoint },
        lines.flatMap(l => l.refId ? [{ type: l.refType, id: l.refId }] : []));
    }),
    taxSocial: read('finance.tax_social', moneyTaxSocial, '/a/finance/fiscalite', data => {
      const route = '/a/finance/fiscalite';
      if (data.state !== 'ready') return answer(route, data);
      // Payroll evidence stays in the permission-checked manual view.
      const { today, vat } = data;
      return answer(route, { today, vat }, vat?.declaration ? [{ type: 'vat', id: vat.declaration.id }] : []);
    }),
    weekly: read('finance.weekly', moneyWeekly, weekly, data => answer(weekly, data)),
    weeklyRows: read('finance.weekly_rows', moneyWeeklyRows, weekly, data =>
      answer(weekly, { stale: data.stale, nextCursor: data.nextCursor,
        rows: data.rows.map(({ id, source, dueDate, centimes }) => ({ id, source, dueDate, centimes })) },
      data.rows.map(r => ({ type: r.source, id: r.id })))),
    receivables: read('finance.receivables', moneyReceivables, '/a/finance/creances', data => {
      const { state, today, count, totalCentimes, next } = data;
      const rows = data.rows.map(({ invoiceId, kind, dueDate, daysLate, openCentimes, action, promiseOn }) =>
        ({ invoiceId, kind, dueDate, daysLate, openCentimes, action, promiseOn }));
      return answer('/a/finance/creances', { state, today, count, totalCentimes, next, rows },
        rows.map(r => ({ type: 'invoice', id: r.invoiceId })));
    }),
    margins: read('finance.margins', moneyMargins, '/a/finance/marges', data => {
      const route = '/a/finance/marges';
      if (data.state !== 'detail') return answer(route, data.state === 'off' ? data : { state: data.state, scopes: data.scopes });
      // Never return names, staff time or wage-related proof through an agent.
      if (data.rows.some(r => r.kind === 'labour' || r.kind === 'runTime')) return manual(route);
      return answer(route, { basis: data.basis, sales: data.sales, costs: data.costs, margin: data.margin, issues: data.issues },
        data.rows.filter(r => r.kind === 'sale' || r.kind === 'credit').map(r => ({ type: 'invoice', id: r.id })));
    }),
    instruments: read('finance.instruments', moneyInstrumentExposure, '/a/finance/instruments', data => {
      if (data.state !== 'ready') return answer('/a/finance/instruments', data);
      const { items, ...summary } = data;
      const rows = items.map(({ id, method, status, dueDate, amountCentimes, ifUnpaidCentimes, invoices }) => ({
        id, method, status, dueDate, amountCentimes, ifUnpaidCentimes,
        invoices: invoices.map(({ id, appliedCentimes, openCentimes }) => ({ id, appliedCentimes, openCentimes })),
      }));
      return answer('/a/finance/instruments', { ...summary, rows }, [
        ...rows.map(r => ({ type: 'payment_in', id: r.id })),
        ...rows.flatMap(r => r.invoices.map(i => ({ type: 'invoice', id: i.id }))),
      ]);
    }),
    bankGaps: read('finance.bank_gaps', moneyBankGaps, reconciliation, data => {
      if (data.state !== 'ready') return answer(reconciliation, data);
      const { today, ledgerLive, sales } = data;
      const totals = data.totals.map(({ bucket, count, centimes }) => ({ bucket, count, centimes }));
      const accounts = data.accounts.map(({ lastReconciled, ledgerGap, statement }) => ({
        lastReconciled, ledgerGap, statementEnd: statement?.to ?? null, stale: statement?.stale ?? null,
      }));
      return answer(reconciliation, { today, ledgerLive, sales, totals, accounts },
        data.accounts.flatMap(a => a.statement ? [{ type: 'bank_statement', id: a.statement.id }] : []));
    }),
    thirteenWeeks: read('finance.thirteen_weeks', moneyCashThirteenWeeks, treasury, data => {
      if (data.state !== 'ready') return answer(treasury, data);
      const lines = data.weeks.flatMap(w => w.days.flatMap(d => d.rows)).concat(data.excluded);
      if (data.payroll || lines.some(l => l.kind.startsWith('payroll_'))) return manual(treasury);
      const { basis, firstWith, firstWithout, bankDay } = data;
      const weeks = data.weeks.map(({ days: _days, ...week }) => week);
      return answer(treasury, { basis, firstWith, firstWithout, bankDay, weeks, excludedCount: data.excluded.length },
        lines.flatMap(projectionRef));
    }),
    cashSimulation: defineTool({
      name: 'finance.cash_simulation', agent: 'treasury_forecast', kind: 'read',
      ops: Object.freeze([moneyCashThirteenWeeks.name]), input: cashSimulationInput,
      async run(ctx, raw) {
        ctx.signal.throwIfAborted();
        const assumption = cashSimulationInput.parse(raw);
        if (ctx.aiChannel || isAiChannel()) return manual(treasury);
        return runtime.read(ctx, async tx => {
          const data = await reader(tx, [moneyCashThirteenWeeks.name], ctx.signal)(moneyCashThirteenWeeks, {});
          if (data.state !== 'ready') return answer(treasury, data);
          const days = data.weeks.flatMap(w => w.days);
          const lines = days.flatMap(d => d.rows);
          if (data.payroll || lines.concat(data.excluded).some(l => l.kind.startsWith('payroll_'))) return manual(treasury);
          const result = simulateCash(data, assumption);
          if (result.state !== 'ready') return answer(treasury, { state: result.state, basis: data.basis });
          return answer(treasury, {
            ...result, assumption, estimate: true, bankDay: data.bankDay, vat: data.vat,
            from: days[0]!.day, to: days.at(-1)!.day, excludedCount: data.excluded.length,
          }, lines.flatMap(projectionRef));
        });
      },
    }),
    draftFollowUp: followUpTool(runtime),
  };
}
