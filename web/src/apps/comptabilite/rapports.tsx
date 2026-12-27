// Comptabilité › Analyse (audit 2026-11-20 row S6; GA-10): the report screens the database already answers.
// - Balance âgée des clients (C-49 / C-11): receivables.aging (payments.view), one row per customer at a day.
// - Balance âgée des fournisseurs (C-50): payables.aging (supplier_payments.view), one row per supplier.
// - Rapport de taxes (C-45): vat.summary (vat.view), the month's VAT by side / source / rate and the VAT settled.
//   0727 (GA-01): a company on the 'ttc' cost basis (me.company) does not recover VAT: its purchase VAT is part
//   of its costs, so the purchase side reads "TVA non récupérable (incluse dans les coûts)" with a plain note,
//   never "déductible" (the same VAT was counted as recoverable here AND inside its stock value). Screen only.
// Read only. Every row amount is the server's integer centimes; the aging totals row sums the visible rows
// exactly in integer centimes. Buckets are ours (1-30, 31-60, 61-90, +90), not Odoo's 91-120 / 120+ (gaps C-11).
// A partner's name (and "Relancer" on customers) opens his record only when the person may open it (apps/links.ts).
import { meCompany, payablesAging, receivablesAging, vatSummary, type OpOutput } from '@erp/contract';
import { useId, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useOp } from '../../api/query';
import { i18n, LOCALE } from '../../i18n';
import { formatMoney, isolated } from '../../i18n/format';
import { Money } from '../../i18n/Money';
import { searchFold } from '../../lib/search-fold';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { AccountantCard, ReportButtons } from '../../views/export/ReportButtons';
import { DateInput } from '../../views/form/DateInput';
import { useStackWhenNarrow } from '../../views/list/useStackWhenNarrow';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { InfoHint } from '../../views/info/InfoHint';
import { useOpenable } from '../links';
import type { LabelKey } from '../registry';
import { formatDateValue } from '../../views/list/widgets';
import { todayIso } from './money';
import { useMediaQuery } from '../../styles/useMediaQuery';
import { showStubs } from '../../views/replica';
import '../../views/form/form.css';
import '../../views/form/formbar.css';
import '../../views/list/list.css';
import './portfolio.css';
import { normalizeNumberText } from '../../views/form/parse';

const k = (s: string) => `compta:rapports.${s}` as LabelKey;
export type AgingRow = OpOutput<typeof receivablesAging>[number];
type Vat = OpOutput<typeof vatSummary>;

/** The money columns of an aging row, in the order drawn (each one the server's figure). */
export const AGING_COLUMNS = [
  'totalOpenCentimes',
  'notDueCentimes',
  'd1To30Centimes',
  'd31To60Centimes',
  'd61To90Centimes',
  'd90PlusCentimes',
  'pendingInstrumentsCentimes',
  'unallocatedCentimes',
  'creditCentimes',
] as const satisfies readonly (keyof AgingRow)[];

export type AgingColumn = (typeof AGING_COLUMNS)[number];
export type AgingSide = 'customers' | 'suppliers';
export type AgingFilter = 'all' | 'overdue' | 'gt60' | 'gt90';
export type AgingSortField = 'overdue' | 'partnerName' | AgingColumn;
export interface AgingSort {
  field: AgingSortField;
  dir: 'asc' | 'desc';
}

const AGING_FILTERS: readonly { id: AgingFilter; key: string }[] = [
  { id: 'all', key: 'aging.filterAll' },
  { id: 'overdue', key: 'aging.filterOverdue' },
  { id: 'gt60', key: 'aging.filterGt60' },
  { id: 'gt90', key: 'aging.filterGt90' },
];

const SORT_OPTIONS: readonly AgingSortField[] = ['overdue', ...AGING_COLUMNS, 'partnerName'];

/** Total overdue centimes for a partner (all past-due buckets: 1-30 + 31-60 + 61-90 + >90). */
export function overdueCentimes(r: AgingRow): number {
  return r.d1To30Centimes + r.d31To60Centimes + r.d61To90Centimes + r.d90PlusCentimes;
}

/** GA-10: accent-insensitive search, overdue bucket filter (> 60 / > 90 days), and sort by overdue or bucket. */
export function filterAndSortAging(
  rows: readonly AgingRow[],
  opts: { query: string; filter: AgingFilter; sort: AgingSort },
): AgingRow[] {
  const q = searchFold(opts.query.trim());
  const filtered = rows.filter((r) => {
    if (q && !searchFold(r.partnerName ?? '').includes(q)) return false;
    if (opts.filter === 'overdue') return overdueCentimes(r) > 0;
    if (opts.filter === 'gt60') return r.d61To90Centimes + r.d90PlusCentimes > 0;
    if (opts.filter === 'gt90') return r.d90PlusCentimes > 0;
    return true;
  });
  const sign = opts.sort.dir === 'asc' ? 1 : -1;
  return [...filtered].sort((a, b) => {
    if (opts.sort.field === 'partnerName') {
      return sign * (a.partnerName ?? '').localeCompare(b.partnerName ?? '', 'fr');
    }
    const av = opts.sort.field === 'overdue' ? overdueCentimes(a) : a[opts.sort.field];
    const bv = opts.sort.field === 'overdue' ? overdueCentimes(b) : b[opts.sort.field];
    if (av !== bv) return sign * (av - bv);
    return (a.partnerName ?? '').localeCompare(b.partnerName ?? '', 'fr');
  });
}

/** Exact integer-centime column totals across the visible aging rows. */
export function sumAging(rows: readonly AgingRow[]): Record<AgingColumn, number> {
  const totals = {} as Record<AgingColumn, number>;
  for (const col of AGING_COLUMNS) totals[col] = 0;
  for (const r of rows) {
    for (const col of AGING_COLUMNS) totals[col] += r[col];
  }
  return totals;
}

/** Where a partner's row leads: the customer / supplier record of Comptabilité. */
export function partnerPath(side: AgingSide, partnerId: string): string {
  return `/a/comptabilite/${side === 'customers' ? 'clients' : 'fournisseurs'}/${encodeURIComponent(partnerId)}`;
}

/** Link to the customer statement (Relevé client) with this customer preselected. */
function customerRemindPath(openable: (path: string) => string | null, partnerId: string): string | null {
  return openable(`/a/comptabilite/releve-client?customer=${encodeURIComponent(partnerId)}`);
}

const percent = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 2, useGrouping: false });
/** "20 %" from 2000 bp, "5,5 %" from 550, or "Taux non précisé" when null (a rate, not money). */
export function rateText(bp: number | null): string {
  if (bp === null) return i18n.t('rapports.vat.rateUnknown', { ns: 'compta' });
  return i18n.t('rapports.vat.rate', { ns: 'compta', value: percent.format(bp / 100) });
}

/** The years vat.summary accepts (contract: 2000..2100). */
export const YEAR_MIN = 2000;
export const YEAR_MAX = 2100;
type Period = { year: number; month: number };

/** Can the month move that way without leaving the op's years? (pure) */
export function canShift(p: Period, by: -1 | 1): boolean {
  return by === -1 ? p.year > YEAR_MIN || p.month > 1 : p.year < YEAR_MAX || p.month < 12;
}

/** The month before or after (pure): {year, month} with month 1..12; stays put at the op's year limits. */
export function shiftMonth(p: Period, by: -1 | 1): Period {
  if (!canShift(p, by)) return p;
  const m = p.month + by;
  if (m < 1) return { year: p.year - 1, month: 12 };
  if (m > 12) return { year: p.year + 1, month: 1 };
  return { year: p.year, month: m };
}

/** A typed year: four digits within the op's years, else null (the shown period is kept). */
export function parseYear(text: string): number | null {
  const t = normalizeNumberText(text);
  if (!/^\d{4}$/.test(t)) return null;
  const y = Number(t);
  return y >= YEAR_MIN && y <= YEAR_MAX ? y : null;
}

/** This month in Casablanca (the VAT report's default). */
export function thisMonth(now = new Date()): { year: number; month: number } {
  const t = todayIso(now);
  return { year: Number(t.slice(0, 4)), month: Number(t.slice(5, 7)) };
}

function AsOfBar({ asOf, onChange, side }: { side: AgingSide; asOf: string | null; onChange: (v: string | null) => void }) {
  const label = useLabel();
  const ids = useId();
  return (
    <div className="o-pf-bar">
      <div className="o-field">
        <label className="o-field__label" htmlFor={`${ids}-d`}>
          {label(k('asOf'))}
        </label>
        <div className="o-field__value">
          <DateInput id={`${ids}-d`} value={asOf ?? todayIso()} onChange={onChange} invalid={false} stops="nothing" />
        </div>
      </div>
      <ReportButtons report={side === 'customers' ? 'aged_customers' : 'aged_suppliers'} params={{ asOf }} />
      {asOf && asOf !== todayIso() && <button type="button" className="o-btn o-btn--secondary" onClick={() => onChange(null)}>{label('compta:asToday')}</button>}
    </div>
  );
}

const SORT_UP = '▲';
const SORT_DOWN = '▼';

function AgingControls({
  side,
  query,
  onQuery,
  filter,
  onFilter,
  sort,
  onSort,
}: {
  side: AgingSide;
  query: string;
  onQuery: (v: string) => void;
  filter: AgingFilter;
  onFilter: (v: AgingFilter) => void;
  sort: AgingSort;
  onSort: (v: AgingSort) => void;
}) {
  const label = useLabel();
  const ids = useId();
  const sortOptionLabel = (field: AgingSortField) =>
    field === 'overdue'
      ? label(k('aging.sortOverdue'))
      : field === 'partnerName'
        ? label(k(side === 'customers' ? 'aging.customer' : 'aging.supplier'))
        : label(k(`aging.${field}`));
  return (
    <div className="o-rp-controls">
      <div className="o-field o-rp-search">
        <label className="o-field__label" htmlFor={`${ids}-q`}>
          {label(k('aging.searchLabel'))}
        </label>
        <div className="o-field__value">
          <input
            id={`${ids}-q`}
            type="search"
            className="o-field__input"
            value={query}
            placeholder={label(k(side === 'customers' ? 'aging.searchCustomers' : 'aging.searchSuppliers'))}
            onChange={(e) => onQuery(e.target.value)}
          />
        </div>
      </div>
      <div className="o-rp-filters" role="group" aria-label={label(k('aging.filterLabel'))}>
        {AGING_FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            className="o-rp-pill"
            aria-pressed={filter === f.id}
            onClick={() => onFilter(f.id)}
          >
            {label(k(f.key))}
          </button>
        ))}
      </div>
      <div className="o-rp-sort">
        <div className="o-field">
          <label className="o-field__label" htmlFor={`${ids}-s`}>
            {label(k('aging.sortLabel'))}
          </label>
          <div className="o-field__value">
            <select
              id={`${ids}-s`}
              className="o-field__input"
              value={sort.field}
              onChange={(e) => {
                const field = e.target.value as AgingSortField;
                onSort({ field, dir: field === 'partnerName' ? 'asc' : 'desc' });
              }}
            >
              {SORT_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {sortOptionLabel(opt)}
                </option>
              ))}
            </select>
          </div>
        </div>
        <button
          type="button"
          className="o-btn o-btn--secondary"
          aria-label={label(k(sort.dir === 'asc' ? 'aging.sortAsc' : 'aging.sortDesc'))}
          title={label(k(sort.dir === 'asc' ? 'aging.sortAsc' : 'aging.sortDesc'))}
          onClick={() => onSort({ ...sort, dir: sort.dir === 'asc' ? 'desc' : 'asc' })}
        >
          {sort.dir === 'asc' ? SORT_UP : SORT_DOWN}
        </button>
      </div>
    </div>
  );
}

function AgingTable({
  side,
  rows,
  sort,
  onToggleSort,
}: {
  side: AgingSide;
  rows: AgingRow[];
  sort: AgingSort;
  onToggleSort: (field: AgingSortField) => void;
}) {
  const label = useLabel();
  const openable = useOpenable();
  const totals = useMemo(() => sumAging(rows), [rows]);
  const showRemind = side === 'customers' && rows.some((r) => customerRemindPath(openable, r.partnerId) !== null);
  const ariaSortOf = (field: AgingSortField): 'ascending' | 'descending' | 'none' =>
    sort.field === field ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none';
  const indicator = (field: AgingSortField) => (sort.field === field ? (sort.dir === 'asc' ? SORT_UP : SORT_DOWN) : null);
  // G1: nine amounts per partner never scroll sideways nor get cut: one card per partner when the table does not fit
  const box = useRef<HTMLDivElement>(null);
  const fit = useStackWhenNarrow(box, rows);
  return (
    <div className="o-pf-aging-region" data-fit={fit.measured || undefined}>
      <p className="o-pf-aging-help">{label(k('aging.scroll'))}</p>
      <div ref={box} className="o-pf-scroll" role="region" tabIndex={0} aria-label={label(k('aging.scroll'))}>
        <table className="o-list o-pf-table o-rp-aging" data-stacked={fit.stacked || undefined}>
          <thead>
            <tr>
              <th aria-sort={ariaSortOf('partnerName')}>
                <button type="button" className="o-rp-sort-btn" onClick={() => onToggleSort('partnerName')}>
                  <span>{label(k(side === 'customers' ? 'aging.customer' : 'aging.supplier'))}</span>
                  {indicator('partnerName') && <span aria-hidden="true">{indicator('partnerName')}</span>}
                </button>
              </th>
              {AGING_COLUMNS.map((c) => (
                <th key={c} className="o-pf-col-money" data-num aria-sort={ariaSortOf(c)}>
                  <button type="button" className="o-rp-sort-btn" onClick={() => onToggleSort(c)}>
                    <span>{label(k(`aging.${c}`))}</span>
                    {indicator(c) && <span aria-hidden="true">{indicator(c)}</span>}
                  </button>
                </th>
              ))}
              {showRemind && <th className="o-rp-aging__action">{label(k('aging.action'))}</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const name = r.partnerName ?? label(k('aging.noName'));
              const to = openable(partnerPath(side, r.partnerId));
              const remindTo = side === 'customers' ? customerRemindPath(openable, r.partnerId) : null;
              return (
                <tr key={r.partnerId}>
                  <td>
                    {to ? (
                      <Link className="o-link" to={to}>
                        {name}
                      </Link>
                    ) : (
                      name
                    )}
                  </td>
                  {AGING_COLUMNS.map((c) => (
                    <td
                      key={c}
                      data-num
                      data-label={label(k(`aging.${c}`))}
                      data-strong={c === 'totalOpenCentimes' ? true : undefined}
                      data-danger={(c === 'd61To90Centimes' || c === 'd90PlusCentimes') && r[c] > 0 ? true : undefined}
                    >
                      <Money centimes={r[c]} />
                    </td>
                  ))}
                  {showRemind && (
                    <td className="o-rp-aging__action">
                      {remindTo && (
                        <Link
                          className="o-btn o-btn--secondary o-rp-remind"
                          to={remindTo}
                          aria-label={i18n.t('rapports.aging.remindAria', { ns: 'compta', name })}
                        >
                          {label(k('aging.remind'))}
                        </Link>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="o-rp-aging__total">
              <th scope="row">{label(k('aging.total'))}</th>
              {AGING_COLUMNS.map((c) => (
                <td key={c} data-num data-label={label(k(`aging.${c}`))} data-strong>
                  <Money centimes={totals[c]} />
                </td>
              ))}
              {showRemind && <td className="o-rp-aging__action" />}
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

/** While another day / month loads (the previous figures stay on screen): said, and the table is dimmed (CSS). */
function Refreshing({ on }: { on: boolean }) {
  const label = useLabel();
  return on ? (
    <p className="o-pf-note" role="status">
      {label(k('loading'))}
    </p>
  ) : null;
}

function Aging({ side }: { side: AgingSide }) {
  const a = useAction();
  const label = useLabel();
  // null = the server's today (Casablanca)
  const [asOf, setAsOf] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<AgingFilter>('all');
  const [sort, setSort] = useState<AgingSort>({ field: 'overdue', dir: 'desc' });
  const q = useOp(side === 'customers' ? receivablesAging : payablesAging, { asOf }, { keepPrevious: true });
  const visible = useMemo(() => (q.data ? filterAndSortAging(q.data, { query, filter, sort }) : []), [q.data, query, filter, sort]);
  const toggleSort = (field: AgingSortField) =>
    setSort((cur) => (cur.field === field ? { field, dir: cur.dir === 'asc' ? 'desc' : 'asc' } : { field, dir: field === 'partnerName' ? 'asc' : 'desc' }));
  let body;
  if (q.isPending) body = <Loading rows={5} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.length === 0) body = <Empty help={label(k(side === 'customers' ? 'aging.emptyCustomers' : 'aging.emptySuppliers'))} />;
  else if (visible.length === 0) body = <Empty help={label(k('aging.noMatch'))} />;
  else body = <AgingTable side={side} rows={visible} sort={sort} onToggleSort={toggleSort} />;
  // audit M11: on a computer the date and the files stand on the title's line, so the table starts near the top
  const wide = useMediaQuery('(width >= 64em)') && !showStubs();
  const dateBar = <AsOfBar side={side} asOf={asOf} onChange={setAsOf} />;
  return (
    <div className="o-pf-view" data-bureau="journal">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} end={wide ? <div className="o-rp-head">{dateBar}</div> : undefined} />
      <div className="o-content o-pf-content">
        {/* the search and the sort on one line, the note under the table */}
        <div className="o-rp-toolbar">
          {!wide && dateBar}
          {!q.isPlaceholderData && q.data && <p className="o-pf-note o-rp-asof">{label(k('asOf'))} <bdi dir="ltr">{formatDateValue(asOf ?? todayIso())}</bdi></p>}
          {q.data && q.data.length > 0 && (
            <AgingControls side={side} query={query} onQuery={setQuery} filter={filter} onFilter={setFilter} sort={sort} onSort={setSort} />
          )}
        </div>
        <Refreshing on={q.isFetching && !q.isPending} />
        <div className="o-rp-body" aria-busy={q.isFetching || undefined}>
          {body}
        </div>
        <p className="o-pf-legal" role="note">
          {label(k('aging.note'))}
        </p>
      </div>
    </div>
  );
}

export const BalanceClients = () => <Aging side="customers" />;
export const BalanceFournisseurs = () => <Aging side="suppliers" />;

/** A side / source word from the catalogue; an unknown code shows as the server sent it. */
function codeText(label: (key: LabelKey) => string, group: 'side' | 'source', code: string): string {
  return i18n.exists(`rapports.vat.${group}.${code}`, { ns: 'compta' }) ? label(k(`vat.${group}.${code}`)) : code;
}

/** The side's catalogue code: under the 'ttc' basis the purchase side is not deductible (0727). */
export function vatSideCode(side: string, ttc: boolean): string {
  return ttc && side === 'deductible' ? 'deductibleTtc' : side;
}

function VatTables({ v, ttc, isRange = false }: { v: Vat; ttc: boolean; isRange?: boolean }) {
  const label = useLabel();
  const sideText = (side: string) => codeText(label, 'side', vatSideCode(side, ttc));
  const col = (c: string) => label(k(`vat.columns.${c}`));
  return (
    <>
      <section className="o-pf-band" aria-label={label(k('vat.linesTitle'))}>
        <h2 className="o-pf-band__title">{label(k('vat.linesTitle'))}</h2>
        {v.lines.length === 0 ? (
          <Empty help={label(k('vat.noLines'))} />
        ) : (
          <div className="o-pf-scroll">
            <table className="o-list o-pf-table">
              <thead>
                <tr>
                  <th>{col('side')}</th>
                  <th>{col('source')}</th>
                  <th className="o-pf-col-days" data-num>
                    {col('rate')}
                  </th>
                  <th className="o-pf-col-money" data-num>
                    {col('base')}
                  </th>
                  <th className="o-pf-col-money" data-num>
                    {col('vat')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {v.lines.map((l) => (
                  <tr key={`${l.side}-${l.source}-${l.vatRateBp}`}>
                    <td>{sideText(l.side)}</td>
                    <td data-label={col('source')}>{codeText(label, 'source', l.source)}</td>
                    <td data-num data-label={col('rate')}>
                      {isolated(rateText(l.vatRateBp))}
                    </td>
                    <td data-num data-label={col('base')}>
                      <Money centimes={l.baseHtCentimes} />
                    </td>
                    <td data-num data-label={col('vat')}>
                      <Money centimes={l.vatCentimes} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section className="o-pf-band" aria-label={label(k('vat.settledTitle'))}>
        <h2 className="o-pf-band__title">{label(k('vat.settledTitle'))}</h2>
        {(v.openingSettled ?? [])
          .filter((o) => o.totalCentimes > 0)
          .map((o) => (
            <p key={o.side} className="o-pf-legal o-rp-opening-note" role="note">
              {i18n.t(
                o.side === 'collected'
                  ? isRange
                    ? 'rapports.vat.openingCollectedRange'
                    : 'rapports.vat.openingCollected'
                  : isRange
                    ? 'rapports.vat.openingDeductibleRange'
                    : 'rapports.vat.openingDeductible',
                {
                  ns: 'compta',
                  amount: formatMoney(o.totalCentimes),
                },
              )}
            </p>
          ))}
        {v.settled.length === 0 ? (
          <Empty help={label(k('vat.noSettled'))} />
        ) : (
          <div className="o-pf-scroll">
            <table className="o-list o-pf-table">
              <thead>
                <tr>
                  <th>{col('side')}</th>
                  <th className="o-pf-col-money" data-num>
                    {col('vat')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {v.settled.map((s) => (
                  <tr key={s.side}>
                    <td>{sideText(s.side)}</td>
                    <td data-num data-label={col('vat')}>
                      <Money centimes={s.vatCentimes} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;

/** The year typed as text, sent on blur / Enter; a wrong year is said and the period is kept. */
function YearInput({ id, year, onChange }: { id: string; year: number; onChange: (y: number) => void }) {
  const label = useLabel();
  const [text, setText] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const commit = () => {
    if (text === null) return;
    const y = parseYear(text);
    if (y === null) return setBad(true);
    setBad(false);
    setText(null);
    if (y !== year) onChange(y);
  };
  return (
    <>
      <input
        id={id}
        className="o-field__input"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        dir="ltr"
        aria-invalid={bad || undefined}
        aria-describedby={bad ? `${id}-bad` : undefined}
        value={text ?? String(year)}
        onChange={(e) => {
          setText(e.target.value);
          setBad(false);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          }
        }}
      />
      {bad && (
        <div className="o-field__error" id={`${id}-bad`} role="alert">
          {label(k('vat.badYear'))}
        </div>
      )}
    </>
  );
}

export function RapportTaxes() {
  const a = useAction();
  const declaration = useOpenable()('/a/comptabilite/declaration-tva');
  const label = useLabel();
  const ids = useId();
  const [params, setParams] = useSearchParams();
  const saved = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(params.get('period') ?? '');
  const year = saved ? parseYear(saved[1]!) : null;
  const period = saved && year !== null ? { year, month: Number(saved[2]) } : thisMonth();
  const setPeriod = (change: (current: Period) => Period) => {
    const next = change(period);
    const query = new URLSearchParams(params);
    query.set('period', `${next.year}-${String(next.month).padStart(2, '0')}`);
    setParams(query, { replace: true });
  };
  const q = useOp(vatSummary, period, { keepPrevious: true });
  // 0727: the basis only changes words; while me.company is loading or refused the screen reads as before
  const ttc = useOp(meCompany, {}).data?.costBasis === 'ttc';
  let body;
  if (q.isPending) body = <Loading rows={4} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else body = <VatTables v={q.data} ttc={ttc} />;
  return (
    <div className="o-pf-view">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} />
      <div className="o-content o-pf-content">
        {ttc && (
          <p className="o-pf-legal o-rp-ttc-note" role="note">
            {label(k('vat.ttcNote'))}
          </p>
        )}
        <div className="o-formbar">
          <div className="o-field" data-size="list">
            <label className="o-field__label" htmlFor={`${ids}-m`}>
              {label(k('vat.month'))}
            </label>
            <div className="o-field__value">
              <select id={`${ids}-m`} className="o-field__input" value={period.month} onChange={(e) => setPeriod((p) => ({ ...p, month: Number(e.target.value) }))}>
                {MONTHS.map((m) => (
                  <option key={m} value={m}>
                    {label(k(`vat.months.${m}`))}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="o-field" data-size="short">
            <label className="o-field__label" htmlFor={`${ids}-y`}>
              {label(k('vat.year'))}
            </label>
            <div className="o-field__value">
              <YearInput key={period.year} id={`${ids}-y`} year={period.year} onChange={(y) => setPeriod((p) => ({ ...p, year: y }))} />
            </div>
          </div>
          {/* G2: the month and the year first, then the steps and the files (on a phone: one row each) */}
          <div className="o-formbar__actions">
            <button type="button" className="o-btn o-btn--secondary" disabled={!canShift(period, -1)} onClick={() => setPeriod((p) => shiftMonth(p, -1))}>
              {label(k('vat.previous'))}
            </button>
            <button type="button" className="o-btn o-btn--secondary" disabled={!canShift(period, 1)} onClick={() => setPeriod((p) => shiftMonth(p, 1))}>
              {label(k('vat.next'))}
            </button>
          </div>
          <div className="o-formbar__actions">
            <ReportButtons report="tax_report" params={period} />
            {declaration && <Link className="o-btn o-btn--secondary" to={declaration + '?asOf=' + period.year + '-' + String(period.month).padStart(2, '0') + '-01'}>
              {label('compta:menu.declaration-tva')}
            </Link>}
          </div>
        </div>
        <Refreshing on={q.isFetching && !q.isPending} /><h2 className="o-rp-asof">{label(k(`vat.months.${period.month}`))} {period.year}</h2>
        <div className="o-rp-body" aria-busy={q.isFetching || undefined}>
          {body}
        </div>
        <p className="o-pf-legal" role="note">
          {label(k('vat.note'))}
          <InfoHint label={label(k('vat.linesTitle'))}>{label(k('vat.noteInfo'))}</InfoHint>
        </p>
        <AccountantCard key={`${period.year}-${period.month}`} {...period} />
      </div>
    </div>
  );
}
