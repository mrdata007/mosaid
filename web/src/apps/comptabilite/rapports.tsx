// Comptabilité › Analyse (audit 2026-11-20 row S6): the report screens the database already answers.
// - Balance âgée des clients (C-49 / C-11): receivables.aging (payments.view), one row per customer at a day.
// - Balance âgée des fournisseurs (C-50): payables.aging (supplier_payments.view), one row per supplier.
// - Rapport de taxes (C-45): vat.summary (vat.view), the month's VAT by side / source / rate and the VAT settled.
//   0727 (GA-01): a company on the 'ttc' cost basis (me.company) does not recover VAT: its purchase VAT is part
//   of its costs, so the purchase side reads "TVA non récupérable (incluse dans les coûts)" with a plain note,
//   never "déductible" (the same VAT was counted as recoverable here AND inside its stock value). Screen only.
// Read only. Every amount is the server's, shown as it comes: the web sums nothing and draws no total line (the
// ops give none). Buckets are ours (1-30, 31-60, 61-90, +90), not Odoo's 91-120 / 120+ (gaps C-11).
// A partner's name opens his record only when the person may open it (apps/links.ts).
import { meCompany, payablesAging, receivablesAging, vatSummary, type OpOutput } from '@erp/contract';
import { useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useOp } from '../../api/query';
import { i18n, LOCALE } from '../../i18n';
import { Money } from '../../i18n/Money';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { AccountantCard, ReportButtons } from '../../views/export/ReportButtons';
import { DateInput } from '../../views/form/DateInput';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { useOpenable } from '../links';
import type { LabelKey } from '../registry';
import { todayIso } from './money';
import '../../views/form/form.css';
import '../../views/list/list.css';
import './portfolio.css';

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

export type AgingSide = 'customers' | 'suppliers';

/** Where a partner's row leads: the customer / supplier record of Comptabilité. */
export function partnerPath(side: AgingSide, partnerId: string): string {
  return `/a/comptabilite/${side === 'customers' ? 'clients' : 'fournisseurs'}/${encodeURIComponent(partnerId)}`;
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
  const t = text.trim();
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
          <DateInput id={`${ids}-d`} value={asOf} onChange={onChange} invalid={false} />
        </div>
      </div>
      <ReportButtons report={side === 'customers' ? 'aged_customers' : 'aged_suppliers'} params={{ asOf }} />
      {asOf === null && <p className="o-pf-note">{label(k('asOfToday'))}</p>}
    </div>
  );
}

function AgingTable({ side, rows }: { side: AgingSide; rows: AgingRow[] }) {
  const label = useLabel();
  const openable = useOpenable();
  return (
    <div className="o-pf-aging-region">
      <p className="o-pf-aging-help">{label(k('aging.scroll'))}</p>
      <div className="o-pf-scroll" role="region" tabIndex={0} aria-label={label(k('aging.scroll'))}>
        <table className="o-list o-pf-table o-rp-aging">
          <thead>
            <tr>
              <th>{label(k(side === 'customers' ? 'aging.customer' : 'aging.supplier'))}</th>
              {AGING_COLUMNS.map((c) => (
                <th key={c} className="o-pf-col-money" data-num>
                  {label(k(`aging.${c}`))}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const name = r.partnerName ?? label(k('aging.noName'));
              const to = openable(partnerPath(side, r.partnerId));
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
                    <td key={c} data-num data-strong={c === 'totalOpenCentimes' ? true : undefined}>
                      <Money centimes={r[c]} />
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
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
  const q = useOp(side === 'customers' ? receivablesAging : payablesAging, { asOf }, { keepPrevious: true });
  let body;
  if (q.isPending) body = <Loading rows={5} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.length === 0) body = <Empty help={label(k(side === 'customers' ? 'aging.emptyCustomers' : 'aging.emptySuppliers'))} />;
  else body = <AgingTable side={side} rows={q.data} />;
  return (
    <div className="o-pf-view">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} />
      <div className="o-content o-pf-content">
        <p className="o-pf-legal" role="note">
          {label(k('aging.note'))}
        </p>
        <AsOfBar side={side} asOf={asOf} onChange={setAsOf} />
        <Refreshing on={q.isFetching && !q.isPending} />
        <div className="o-rp-body" aria-busy={q.isFetching || undefined}>
          {body}
        </div>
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

function VatTables({ v, ttc }: { v: Vat; ttc: boolean }) {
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
                    <td>{codeText(label, 'source', l.source)}</td>
                    <td data-num>{rateText(l.vatRateBp)}</td>
                    <td data-num>
                      <Money centimes={l.baseHtCentimes} />
                    </td>
                    <td data-num>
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
                    <td data-num>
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
        className="o-field__input o-pf-days"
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
        <p className="o-pf-legal" role="note">
          {label(k('vat.note'))}
        </p>
        {ttc && (
          <p className="o-pf-legal o-rp-ttc-note" role="note">
            {label(k('vat.ttcNote'))}
          </p>
        )}
        <div className="o-pf-bar">
          <button type="button" className="o-btn o-btn--secondary" disabled={!canShift(period, -1)} onClick={() => setPeriod((p) => shiftMonth(p, -1))}>
            {label(k('vat.previous'))}
          </button>
          <div className="o-field">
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
          <div className="o-field">
            <label className="o-field__label" htmlFor={`${ids}-y`}>
              {label(k('vat.year'))}
            </label>
            <div className="o-field__value">
              <YearInput key={period.year} id={`${ids}-y`} year={period.year} onChange={(y) => setPeriod((p) => ({ ...p, year: y }))} />
            </div>
          </div>
          <button type="button" className="o-btn o-btn--secondary" disabled={!canShift(period, 1)} onClick={() => setPeriod((p) => shiftMonth(p, 1))}>
            {label(k('vat.next'))}
          </button>
          <ReportButtons report="tax_report" params={period} />
        </div>
        <Refreshing on={q.isFetching && !q.isPending} />
        <div className="o-rp-body" aria-busy={q.isFetching || undefined}>
          {body}
        </div>
        <AccountantCard key={`${period.year}-${period.month}`} {...period} />
      </div>
    </div>
  );
}
