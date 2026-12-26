import '../../../i18n/ns/compta';
import '../../../i18n/ns/views';
import {
  ledgerAccountLines, ledgerAccounts, ledgerBalanceSheet, ledgerCpc, ledgerEntries, ledgerEntryGet, ledgerJournals,
  ledgerSettings, ledgerTrialBalance, type OpOutput,
} from '@erp/contract';
import { SetupPanel } from './SetupPanel';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useOp } from '../../../api/query';
import '../../../views/form/form.css';
import '../../../views/list/list.css';
import '../portfolio.css';
import { i18n } from '../../../i18n';
import { formatBigIntMoney } from '../../../i18n/format';
import { usePlan } from '../../../plan/context';
import { Breadcrumbs, useAction } from '../../../shell/ActionPage';
import { useLabel, usePermissions } from '../../../shell/context';
import { ControlPanel } from '../../../views/ControlPanel';
import { DateInput } from '../../../views/form/DateInput';
import { Empty, ErrorState, Loading } from '../../../views/states/states';
import { useOpenable } from '../../links';
import type { LabelKey } from '../../registry';
import { todayIso } from '../money';
import { ManualEntry } from './ManualEntry';
import { day, reportUrl, reports, sourcePath, totals, trialTotals, type Range, type Report } from './model';
import './ledger.css';
import { journalLabel } from '../../../i18n/seed-label';

const key = (s: string) => `compta:books.${s}` as LabelKey;
const menu = (id: Report) => `compta:menu.${id}` as LabelKey;
const amount = (s: string | bigint) => <bdi dir="ltr">{formatBigIntMoney(s)}</bdi>;
const date = (s: string) => <bdi dir="ltr">{s.split('-').reverse().join('/')}</bdi>;
const limit = 50;
const separator = ' · ';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const number = (r: { journal: string; number: number | null; seq: number }) =>
  <bdi dir="ltr">{r.journal} {r.number ?? '#' + r.seq}</bdi>;

/** Text of a cell: a word stays whole (ledger.css), only a reference too long for a column is cut. */
export const Words = ({ children }: { children: string }) => (
  <bdi>{children.split(/(\S{21,})/).map((s, i) => (i % 2 ? <span key={i} className="mo-books-long">{s}</span> : s))}</bdi>
);

type Row = { id: string; cells: ReactNode[]; emphasis?: boolean };
export function Table({ title, labels, rows, numeric }: { title: string; labels: string[]; rows: Row[]; numeric: number }) {
  const label = useLabel();
  if (!rows.length) return <Empty help={label(key('empty'))} />;
  return (
    <div className="o-pf-scroll mo-books-grid" role="region" aria-label={title} tabIndex={0} data-wide={labels.length > 6 || undefined}>
      <table className="o-list" aria-label={title}>
        <thead><tr>{labels.map((s, i) => <th key={s} scope="col" data-money={i >= numeric || undefined}>{label(key(s))}</th>)}</tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.id} data-total={r.emphasis || undefined}>{r.cells.map((cell, i) => (
            <td key={labels[i]} data-money={i >= numeric || undefined} data-heading={label(key(labels[i]!))}>{cell}</td>
          ))}</tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function Detail({ id, range }: { id: string; range: Range }) {
  const label = useLabel();
  const openable = useOpenable();
  const q = useOp(ledgerEntryGet, { id }, { retry: false });
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const e = q.data;
  const source = openable(sourcePath(e));
  const rows: Row[] = e.lines.map((line) => ({
    id: String(line.lineNo),
    cells: [
      <Link key="link" className="o-link" to={reportUrl('grand-livre-cgnc', range, { account: line.accountCode })}>
        <Words>{line.accountCode + separator + line.accountName}</Words>
      </Link>,
      <Words key="label">{line.label ?? e.label}</Words>, amount(line.debitCentimes), amount(line.creditCentimes),
    ],
  }));
  const debit = e.lines.reduce((s, l) => s + BigInt(l.debitCentimes), 0n);
  const credit = e.lines.reduce((s, l) => s + BigInt(l.creditCentimes), 0n);
  rows.push({ id: 'sum', emphasis: true, cells: [label(key('total')), null, amount(debit), amount(credit)] });
  return (
    <section>
      <h2>{number(e)}{separator}<bdi>{e.label}</bdi></h2>
      <p>{label(key('date'))} {date(e.entryDate)}{separator}{label(key('docDate'))} {date(e.docDate)}</p>
      <div className="o-pf-bar">
        {source && <Link className="o-btn o-btn--primary" to={source}>{label(key('source'))}</Link>}
        {e.reversesId && <Link className="o-link" to={reportUrl('journal-cgnc', range, { entry: e.reversesId })}>{label(key('reversed'))}</Link>}
      </div>
      {debit !== credit && <p role="alert">{label(key('mismatch'))}</p>}
      <Table title={label(key('detail'))} labels={['account', 'label', 'debit', 'credit']} numeric={2} rows={rows} />
    </section>
  );
}

type PageProps = { range: Range; journal: string | null; accountId: string | null };
function Movements({ range, journal, accountId }: PageProps) {
  const label = useLabel();
  // Look ahead by one. Continue from the last *displayed* cursor, never the look-ahead row.
  const [pages, setPages] = useState<string[]>([]);
  const input = { ...range, limit: limit + 1, after: pages.at(-1) ?? null };
  const entries = useOp(ledgerEntries, { ...input, journal }, { enabled: !accountId });
  const lines = useOp(ledgerAccountLines, { ...input, accountId: accountId ?? '' }, { enabled: !!accountId });
  const q = accountId ? lines : entries;
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const next = q.data.length > limit ? q.data[limit - 1]!.cursor : null;
  const rows = q.data.slice(0, limit).map((r) => {
    const id = 'entryId' in r ? r.entryId : r.id;
    return {
      id: 'lineId' in r ? r.lineId : id,
      cells: [
        date(r.entryDate),
        <Link key="link" className="o-link" to={reportUrl('journal-cgnc', range, { entry: id })}>{number(r)}</Link>,
        <Words key="label">{r.label ?? '—'}</Words>,
        ...('runningCentimes' in r ? [amount(r.debitCentimes), amount(r.creditCentimes), amount(r.runningCentimes)] : [amount(r.totalCentimes)]),
      ],
    };
  });
  return (
    <>
      <Table title={label(menu(accountId ? 'grand-livre-cgnc' : 'journal-cgnc'))} numeric={3}
        labels={['date', 'entry', 'label', ...(accountId ? ['debit', 'credit', 'running'] : ['total'])]} rows={rows} />
      {(next || pages.length > 0) && (
        <div className="o-pf-bar">
          <button className="o-btn" disabled={!pages.length} onClick={() => setPages(pages.slice(0, -1))}>{label(key('previous'))}</button>
          <button className="o-btn" disabled={!next} onClick={() => next && setPages([...pages, next])}>{label(key('next'))}</button>
        </div>
      )}
    </>
  );
}

function Journal({ range }: { range: Range }) {
  const label = useLabel();
  const q = useOp(ledgerJournals, {});
  const [params, setParams] = useSearchParams();
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const journal = q.data.find((j) => j.code === params.get('journal'))?.code ?? null;
  function choose(code: string) {
    const query = new URLSearchParams(params);
    query.set('journal', code);
    setParams(query);
  }
  return (
    <>
      {q.data.length <= 5 ? (
        <div className="mo-book-filter" role="group" aria-label={label(key('journal'))}>
          <button type="button" aria-pressed={!journal} onClick={() => choose('')}>{label(key('all'))}</button>
          {q.data.map(j => (
            <button type="button" key={j.id} data-journal-code={j.code} aria-pressed={journal === j.code} onClick={() => choose(j.code)}>
              <bdi>{j.code}</bdi>{journalLabel(j.name)}
            </button>
          ))}
        </div>
      ) : (
        <label className="o-field mo-books-choice">{label(key('journal'))}
          <select className="o-field__input" value={journal ?? ''} onChange={(e) => choose(e.target.value)}>
            <option value="">{label(key('all'))}</option>
            {q.data.map((j) => <option key={j.id} value={j.code}>{j.code}{separator}{journalLabel(j.name)}</option>)}
          </select>
        </label>
      )}
      <Movements key={journal} range={range} journal={journal} accountId={null} />
    </>
  );
}

function Book({ range }: { range: Range }) {
  const label = useLabel();
  const q = useOp(ledgerAccounts, {});
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState('');
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const accounts = q.data.filter((a) => !a.isGroup);
  const selected = accounts.find((a) => a.code === params.get('account'));
  const options = accounts.filter((a) => a === selected || (a.code + ' ' + a.name).toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <>
      <div className="o-pf-bar">
        <label className="o-field">{label(key('search'))}
          <input className="o-field__input" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <label className="o-field mo-books-choice">{label(key('account'))}
          <select className="o-field__input" value={selected?.code ?? ''} onChange={(e) => {
            const query = new URLSearchParams(params);
            query.set('account', e.target.value);
            setParams(query);
          }}>
            <option value="">{label(key('choose'))}</option>
            {options.map((a) => <option key={a.id} value={a.code}>{a.code}{separator}{a.name}</option>)}
          </select>
        </label>
      </div>
      {selected ? <Movements key={selected.id} range={range} journal={null} accountId={selected.id} />
        : <Empty help={label(key('choose'))} />}
    </>
  );
}

function TrialBalance({ range }: { range: Range }) {
  const label = useLabel();
  const q = useOp(ledgerTrialBalance, { ...range, level: null });
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const { sums, balanced } = trialTotals(q.data);
  const rows: Row[] = q.data.map((r) => ({
    id: r.accountCode,
    cells: [
      <Link key="link" className="o-link" to={reportUrl('grand-livre-cgnc', range, { account: r.accountCode })}>
        <bdi>{r.accountCode}{separator}<Words>{r.accountName}</Words></bdi>
      </Link>,
      ...totals.map((k) => amount(r[k])),
    ],
  }));
  if (rows.length) rows.push({ id: 'sum', emphasis: true, cells: [label(key('total')), ...sums.map(amount)] });
  return (
    <>
      {!balanced && <p role="alert">{label(key('mismatch'))}</p>}
      <Table title={label(menu('balance-cgnc'))} labels={['account', ...totals]} numeric={1} rows={rows} />
    </>
  );
}

type StatementLine = OpOutput<typeof ledgerCpc>[number];
function Statement({ range, balanceSheet }: { range: Range; balanceSheet: boolean }) {
  const label = useLabel();
  const sheet = useOp(ledgerBalanceSheet, { asOf: range.to }, { enabled: balanceSheet });
  const cpc = useOp(ledgerCpc, range, { enabled: !balanceSheet });
  const q = balanceSheet ? sheet : cpc;
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const row = (r: StatementLine): Row => ({
    id: String(r.ord), emphasis: r.kind !== 'line',
    cells: [i18n.t(`books.lines.${r.section}.${r.ord}` as 'books.label', { ns: 'compta', defaultValue: r.label }), amount(r.amountCentimes)],
  });
  return (
    <>
      <p className="o-pf-legal">{label(key('working'))}</p>
      {(balanceSheet ? ['bilan_actif', 'bilan_passif'] : ['cpc']).map((s) => (
        <section key={s}>
          <h2>{label(key(s))}</h2>
          <Table title={label(key(s))} numeric={1} labels={['label', 'total']} rows={q.data.filter((r) => r.section === s).map(row)} />
        </section>
      ))}
    </>
  );
}

function useManualPosting() {
  const plan = usePlan();
  const rights = usePermissions();
  return plan?.access === 'full' && rights.has('ledger.post_manual');
}

function Body({ report, range, entry, manual }: { report: string; range: Range; entry: string | null; manual: boolean }) {
  const q = useOp(ledgerSettings, {});
  const label = useLabel();
  const canWrite = useManualPosting();
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (manual && (!q.data.live || q.data.paused)) return <>
    <p role="status">{label(key(q.data.paused ? 'paused' : 'inactive'))}</p>
    <Link className="o-link" to="/a/comptabilite/cloture-periode">{label('compta:menu.cloture-periode')}</Link>
  </>;
  if (!q.data.live && !q.data.paused) return <SetupPanel />;
  if (manual) return <ManualEntry start={q.data.booksStart} range={range} />;
  return (
    <>
      {q.data.paused && <p className="o-pf-legal" role="status">{label(key('paused'))}</p>}
      {report === 'journal-cgnc' && !entry && canWrite && q.data.live && !q.data.paused &&
        <Link className="o-btn o-btn--primary mo-book-create" to={reportUrl('journal-cgnc', range, { new: 'OD' })}>{label('compta:dashboard.newEntry')}</Link>}
      {report === 'journal-cgnc' && (entry ? <Detail id={entry} range={range} /> : <Journal range={range} />)}
      {report === 'grand-livre-cgnc' && <Book range={range} />}
      {report === 'balance-cgnc' && <TrialBalance range={range} />}
      {(report === 'cpc-cgnc' || report === 'bilan-cgnc') && <Statement range={range} balanceSheet={report === 'bilan-cgnc'} />}
    </>
  );
}

export function LedgerReports() {
  const action = useAction();
  const label = useLabel();
  const [params, setParams] = useSearchParams();
  const today = todayIso();
  const get = (k: string, fallback: string) => params.has(k) ? day(params.get(k)) ?? '' : fallback;
  const to = get('to', today);
  const from = get('from', (to || today).slice(0, 7) + '-01');
  const report = action.actionId;
  const settings = useOp(ledgerSettings, {});
  const current = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    current.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [report]);
  const asOf = report === 'bilan-cgnc';
  const valid = !!to && (asOf || (!!from && from <= to));
  const range = { from: asOf && (!from || from > to) ? to.slice(0, 7) + '-01' : from, to };
  const entry = report === 'journal-cgnc' && uuid.test(params.get('entry') ?? '') ? params.get('entry') : null;
  const canWrite = useManualPosting();
  const manual = !entry && report === 'journal-cgnc' && canWrite && params.get('new') === 'OD';
  function change(k: string, v: string | null) {
    const next = new URLSearchParams(params);
    next.set('from', range.from);
    next.set('to', to);
    next.set(k, v ?? '');
    setParams(next);
  }
  return (
    <div className="o-pf-view mo-books" data-bureau="books" data-report={entry ? 'entry' : manual ? 'manual' : report}>
      <ControlPanel start={<Breadcrumbs crumbs={action.crumbs} />} />
      <div className="o-content o-pf-content">
        <nav className="o-pf-bar" aria-label={label(key('navigation'))}>
          {reports.map((id) => <Link key={id} ref={id === report ? current : undefined} className="o-link" aria-current={id === report && !entry ? 'page' : undefined}
            to={reportUrl(id, range)}>{id === 'cpc-cgnc' ? label('compta:cpcShort') : label(menu(id))}</Link>)}
          <Link className="o-link" to="/a/comptabilite/cloture-periode">{label('compta:menu.cloture-periode')}</Link>
          <Link className="o-link" to={'/a/comptabilite/declaration-tva?asOf=' + range.to}>{label('compta:menu.declaration-tva')}</Link>
        </nav>
        {(settings.data?.live || settings.data?.paused) && !entry && !manual && <div className="o-pf-bar mo-book-range">
          {!asOf && <div className="o-field">
            <label htmlFor="books-start">{label(key('from'))}</label>
            <DateInput id="books-start" value={from || null} onChange={(v) => change('from', v)} required stops="nothing" />
          </div>}
          <div className="o-field">
            <label htmlFor="books-end">{label(key(asOf ? 'asOf' : 'to'))}</label>
            <DateInput id="books-end" value={to || null} onChange={(v) => change('to', v)} required stops="nothing" />
          </div>
        </div>}
        {settings.data && !settings.data.live && !settings.data.paused ? <SetupPanel /> : valid ? <Body key={report + from + to} report={report} range={range} entry={entry} manual={manual} />
          : <p role="alert">{label(key('invalid'))}</p>}
      </div>
    </div>
  );
}
