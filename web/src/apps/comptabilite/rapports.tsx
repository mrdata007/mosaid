// Comptabilité › Analyse (audit 2026-11-20 row S6): the report screens the database already answers.
// - Balance âgée des clients (C-49 / C-11): receivables.aging (payments.view), one row per customer at a day.
// - Balance âgée des fournisseurs (C-50): payables.aging (supplier_payments.view), one row per supplier.
// - Rapport de taxes (C-45): vat.summary (vat.view), the month's VAT by side / source / rate and the VAT settled.
// Read only. Every amount is the server's, shown as it comes: the web sums nothing and draws no total line (the
// ops give none). Buckets are ours (1-30, 31-60, 61-90, +90), not Odoo's 91-120 / 120+ (gaps C-11).
// A partner's name opens his record only when the person may open it (apps/links.ts).
import { payablesAging, receivablesAging, vatSummary, type OpOutput } from '@erp/contract';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { i18n, LOCALE } from '../../i18n';
import { Money } from '../../i18n/Money';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { DateInput } from '../../views/form/DateInput';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { useOpenable } from '../links';
import type { LabelKey } from '../registry';
import { VatDeductionsTab, VatReturnTab } from './ledger.vat';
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
/** "20 %" from 2000 bp, "5,5 %" from 550 (a rate, not money; the catalogue's pattern). */
export function rateText(bp: number): string {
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

function AsOfBar({ asOf, onChange }: { asOf: string | null; onChange: (v: string | null) => void }) {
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
      {asOf === null && <p className="o-pf-note">{label(k('asOfToday'))}</p>}
    </div>
  );
}

function AgingTable({ side, rows }: { side: AgingSide; rows: AgingRow[] }) {
  const label = useLabel();
  const openable = useOpenable();
  return (
    <div className="o-pf-scroll">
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
        <AsOfBar asOf={asOf} onChange={setAsOf} />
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

function VatTables({ v }: { v: Vat }) {
  const label = useLabel();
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
                    <td>{codeText(label, 'side', l.side)}</td>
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
                    <td>{codeText(label, 'side', s.side)}</td>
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

type VatTab = 'month' | 'return' | 'releve';

/** Rapport de taxes: the month's VAT table, and (with ledger.view) the VAT return and the relevé des déductions of the ledger. */
export function RapportTaxes() {
  const a = useAction();
  const label = useLabel();
  const ledger = usePermissions().has('ledger.view');
  const [tab, setTab] = useState<VatTab>('month');
  const tabs: VatTab[] = ledger ? ['month', 'return', 'releve'] : ['month'];
  if (tab === 'month' && tabs.length === 1) return <RapportTaxesMonth />;
  return (
    <div className="o-pf-view">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} />
      <div className="o-content o-pf-content">
        <div className="o-notebook">
          <div className="o-notebook__tabs" role="tablist" aria-label={label(k('vat.tabs'))}>
            {tabs.map((t) => (
              <button key={t} type="button" role="tab" id={`vat-tab-${t}`} aria-selected={tab === t} aria-controls={`vat-panel-${t}`} className="o-notebook__tab" onClick={() => setTab(t)}>
                {label(`compta:ledger.vat.tab.${t}` as LabelKey)}
              </button>
            ))}
          </div>
          <div role="tabpanel" id={`vat-panel-${tab}`} aria-labelledby={`vat-tab-${tab}`} className="o-notebook__panel">
            {tab === 'month' && <RapportTaxesMonth embedded />}
            {tab === 'return' && <VatReturnTab />}
            {tab === 'releve' && <VatDeductionsTab />}
          </div>
        </div>
      </div>
    </div>
  );
}

function RapportTaxesMonth({ embedded = false }: { embedded?: boolean }) {
  const a = useAction();
  const label = useLabel();
  const ids = useId();
  const [period, setPeriod] = useState(thisMonth);
  const q = useOp(vatSummary, period, { keepPrevious: true });
  let body;
  if (q.isPending) body = <Loading rows={4} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else body = <VatTables v={q.data} />;
  const content = (
    <>
        <p className="o-pf-legal" role="note">
          {label(k('vat.note'))}
        </p>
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
        </div>
        <Refreshing on={q.isFetching && !q.isPending} />
        <div className="o-rp-body" aria-busy={q.isFetching || undefined}>
          {body}
        </div>
    </>
  );
  if (embedded) return content;
  return (
    <div className="o-pf-view">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} />
      <div className="o-content o-pf-content">{content}</div>
    </div>
  );
}
