import { ledgerPeriods, ledgerSettings, ledgerVatDeclare, ledgerVatDeductions, ledgerVatDeductionsCsv, ledgerVatHistory, ledgerVatReview, type OpOutput } from '@erp/contract';
import { useState } from 'react';
import { SetupPanel } from './SetupPanel';
import { Link, useSearchParams } from 'react-router';
import { ApiFailure } from '../../../api/errors';
import { useOp, useOpMutation } from '../../../api/query';
import { i18n } from '../../../i18n';
import { formatBigIntMoney } from '../../../i18n/format';
import { frDay, usePlan } from '../../../plan/context';
import { Breadcrumbs, useAction } from '../../../shell/ActionPage';
import { useLabel, usePermissions } from '../../../shell/context';
import { ControlPanel } from '../../../views/ControlPanel';
import { Empty, ErrorState, Loading } from '../../../views/states/states';
import { InfoHint } from '../../../views/info/InfoHint';
import { todayIso } from '../money';
import type { LabelKey } from '../../registry';
import { messageKey, useLedgerCommand } from './commands';
import { base, day, reportUrl } from './model';
import { Table, Words } from './reports';
import { filings, filingState, rateLabel, saveDeductions, vatTotals, type Filing, type Figures } from './vat';

const k = (s: string) => `compta:books.vat.${s}` as LabelKey;
const money = (value: number | string) => <bdi dir="ltr">{formatBigIntMoney(BigInt(value))}</bdi>;
const divider = ' · ';
const flags = (value: string | null) => value ? value.split(',').map((code) =>
  i18n.t(('books.vat.flags.' + code.trim()) as 'books.vat.flags.missing_fields', {
    ns: 'compta', defaultValue: i18n.t('books.vat.review', { ns: 'compta' }),
  })).join(divider) : '';

function FiguresTable({ rows }: { rows: Figures }) {
  const label = useLabel();
  const detail = rows.filter((r) => r.side !== 'total');
  const summary = vatTotals.flatMap((id) => {
    const line = rows.find((r) => r.side === 'total' && r.line === id);
    return line ? [{ id, cells: [label(k(id)), money(line.vatCentimes)], emphasis: id === 'due' || id === 'credit' }] : [];
  });
  return (
    <>
      <Table title={label(k('summary'))} labels={['label', 'vat.amount']} numeric={1} rows={summary} />
      {detail.length > 0 && <Table title={label(k('items'))}
        labels={['label', 'vat.attention', 'vat.rate', 'vat.taxable', 'vat.amount']} numeric={2}
        rows={detail.map((r, i) => {
          const codes = r.line.split(':');
          const names = codes.map((code) => i18n.t(('books.vat.lines.' + code) as 'books.vat.lines.sales',
            { ns: 'compta', defaultValue: label(k('review')) }));
          return { id: String(i), cells: [
            [label(k(r.side)), ...names].join(divider), flags(r.flag),
            <bdi key="rate" dir="ltr">{rateLabel(r.vatRateBp)}</bdi>, money(r.baseCentimes), money(r.vatCentimes),
          ] };
        })} />}
    </>
  );
}

function Deductions({ rows }: { rows: OpOutput<typeof ledgerVatDeductions> }) {
  const label = useLabel();
  if (!rows.length) return <p>{label(k('empty'))}</p>;
  const why = (missing: string | null) => missing?.split(',').map((s) =>
    label(k(s.includes('ICE') ? 'missingIce' : s.includes('IF') ? 'missingIf' : s.includes('facture') ? 'missingNumber' : 'review'))).join(divider);
  return (
    <Table title={label(k('deductions'))} labels={['vat.supplier', 'vat.bill', 'vat.paid', 'vat.attention', 'vat.rate', 'vat.ht', 'vat.amount', 'vat.lost', 'vat.ttc']}
      numeric={4} rows={rows.map((r) => ({
        id: String(r.orderNo),
        cells: [
          <Words key="supplier">{[r.supplierName, r.supplierIce, r.supplierIf].filter(Boolean).join(divider) || (r.description ?? '')}</Words>,
          <span key="bill">{[r.invoiceNo, r.invoiceDate && frDay(r.invoiceDate)].filter(Boolean).map((x, n) => <bdi key={n} dir="ltr" className="mo-line">{x}</bdi>)}</span>,
          r.paymentDate && <bdi key="paid" dir="ltr">{frDay(r.paymentDate)}</bdi>,
          [r.status === 'excluded' && label(k('excluded')), why(r.missing), flags(r.flag)].filter(Boolean).join(divider),
          <bdi key="rate" dir="ltr">{rateLabel(r.vatRateBp)}</bdi>, money(r.htCentimes), money(r.vatCentimes), money(r.lostCentimes), money(r.ttcCentimes),
        ],
      }))} />
  );
}

function ReturnPeriod({ f, state }: { f: Filing; state: ReturnType<typeof filingState> }) {
  const label = useLabel();
  const args = { year: f.year, period: f.period, kind: f.kind };
  const review = useOp(ledgerVatReview, args);
  const csv = useOpMutation(ledgerVatDeductionsCsv);
  const cmd = useLedgerCommand();
  const [, setParams] = useSearchParams();
  const [approved, setApproved] = useState<string | null>(null);
  // Forget consent before displaying a different revision, even if it later changes back.
  if (approved !== null && approved !== review.data?.revision) setApproved(null);
  if (review.isError) return <ErrorState error={review.error} onRetry={() => void review.refetch()} />;
  if (review.isPending) return <Loading />;
  const { figures, deductions, revision, filed } = review.data;
  const confirmed = approved === revision;
  const complete = vatTotals.every((line) => figures.some((r) => r.side === 'total' && r.line === line));
  // 1615: the row of a credit note is information, nothing to check.
  const warned = figures.some((r) => r.flag) || deductions.some((r) => r.status === 'excluded' || (r.flag && r.flag !== 'credit_note'));
  const range = { from: f.start, to: f.end };
  const error = messageKey(cmd.error);
  return (
    <>
      <p className="o-pf-legal">
        {label(k(filed ? 'frozen' : 'preview'))}
        {!filed && <InfoHint label={label('compta:menu.declaration-tva')}>{label(k('previewInfo'))}</InfoHint>}
      </p>
      {warned && <p role="alert">{label(k('warning'))}</p>}
      <FiguresTable rows={figures} />
      <h2>{label(k('deductions'))}</h2>
      <Deductions rows={deductions} />
      <button className="o-btn o-btn--secondary" disabled={csv.isPending}
        onClick={() => csv.mutate(args, { onSuccess: ({ csv: text }) => saveDeductions(f, text) })}>
        {label(k('export'))}
      </button>
      {csv.isError && <ErrorState error={csv.error} />}
      {!filed && state === 'ready' ? (
        <>
          <p>{label(k('scope'))}</p>
          {!complete && <p role="alert">{label(k('incomplete'))}</p>}
          <label className="mo-books-confirm">
            <input type="checkbox" checked={confirmed} disabled={cmd.busy || review.isFetching}
              onChange={(e) => { cmd.clearError(); setApproved(e.target.checked ? revision : null); }} />
            {label(k('confirm'))}
          </label>
          <button className="o-btn o-btn--primary"
            disabled={!complete || !confirmed || cmd.busy || review.isFetching}
            onClick={() => {
              setParams({ asOf: f.start }, { replace: true });
              void cmd.run('vat-' + f.start + '-' + revision, k('recorded'), async (clientEventId) => {
                try {
                  await cmd.client.callOp(ledgerVatDeclare, { clientEventId, ...args, revision });
                } catch (e) {
                  if (e instanceof ApiFailure && e.code === 'vat_review_changed') {
                    setApproved(null);
                    await review.refetch();
                  }
                  throw e;
                }
              }, true);
            }}>
            {label(k('post'))}
          </button>
          {cmd.error != null && (error ? <p role="alert">{label(error)}</p> : <ErrorState error={cmd.error} />)}
        </>
      ) : !filed && state !== 'frozen' && <p role="note">{label(k(state))}</p>}
      <nav className="o-pf-bar" aria-label={label('compta:books.navigation')}>
        <Link className="o-link" to={reportUrl('journal-cgnc', range)}>{label('compta:menu.journal-cgnc')}</Link>
        <Link className="o-link" to={reportUrl('balance-cgnc', range)}>{label('compta:menu.balance-cgnc')}</Link>
        <Link className="o-link" to={base + 'cloture-periode'}>{label('compta:menu.cloture-periode')}</Link>
      </nav>
    </>
  );
}

function Returns({ settings }: { settings: OpOutput<typeof ledgerSettings> }) {
  const label = useLabel();
  const [params, setParams] = useSearchParams();
  const permissions = usePermissions();
  const plan = usePlan();
  const periods = useOp(ledgerPeriods, {});
  const history = useOp(ledgerVatHistory, {});
  if (periods.isPending || history.isPending) return <Loading />;
  if (periods.isError) return <ErrorState error={periods.error} onRetry={() => void periods.refetch()} />;
  if (history.isError) return <ErrorState error={history.error} onRetry={() => void history.refetch()} />;
  const today = todayIso();
  const all = filings(settings.booksStart ?? '', settings.vatPeriod, periods.data, today, history.data);
  const date = day(params.get('asOf'));
  const current = all.find((f) => date && f.start <= date && date <= f.end) ?? all.find((f) => !f.frozen) ?? all.at(-1);
  if (!current) return <Empty help={label(k('noPeriod'))} />;
  const state = filingState(current, all, today, settings.live && permissions.has('periods.close') && plan?.access === 'full');
  return (
    <>
      <label className="o-field mo-books-choice">{label(k(current.kind))}
        <select className="o-field__input" value={current.start} onChange={(e) => setParams({ asOf: e.target.value })}>
          {all.map((f) => <option key={f.start} value={f.start}>
            {frDay(f.start)}{divider}{frDay(f.end)}{divider}{label(k(f.frozen ? 'final' : 'draft'))}
          </option>)}
        </select>
      </label>
      <ReturnPeriod key={current.start + current.kind + state} f={current} state={state} />
    </>
  );
}

export function VatReturn() {
  const action = useAction();
  const label = useLabel();
  const q = useOp(ledgerSettings, {});
  return (
    <div className="o-pf-view mo-books">
      <ControlPanel start={<Breadcrumbs crumbs={action.crumbs} />} />
      <div className="o-content o-pf-content">
        {q.isPending ? <Loading /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> :
          q.data.paused ? <p role="note">{label('compta:books.paused')}</p> :
          q.data.live ? <Returns settings={q.data} /> :
            <SetupPanel />}
      </div>
    </div>
  );
}
