// Portefeuille (M-C-80): totals by status at the top, filters (status, bank, amount, day ranges, bank account) and
// the Excel/CSV export. Read only. Every figure is the server's (instruments.totals, integer centimes): the web
// only turns what is typed into the op input (amounts in dirhams -> centimes with parseMoney) and never adds up.
// The extra filters live in a small store shared by the list, the board and this header (one screen at a time).
import { instrumentsTotals, type OpInput, type OpOutput } from '@erp/contract';
import { useId, useState, useSyncExternalStore } from 'react';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Money } from '../../i18n/Money';
import { useLabel } from '../../shell/context';
import { ExportDialog } from '../../views/list/ExportDialog';
import { DateInput } from '../../views/form/DateInput';
import { parseMoney } from '../../views/form/parse';
import '../../views/form/form.css';
import '../../views/form/formbar.css';
import type { LabelKey } from '../registry';
import { ChequeAlertsBanner } from './cheque-alerts';
import { useActiveBankAccounts } from './money';
import './portfolio.css';

const k = (s: string) => `compta:portefeuille.${s}` as LabelKey;
type Totals = OpOutput<typeof instrumentsTotals>;
export type PortfolioStatus = Totals['rows'][number]['status'];
export const PORTFOLIO_STATUSES: readonly PortfolioStatus[] = ['recorded', 'deposited', 'cleared', 'bounced', 'cancelled', 'endorsed'];

/** A state's name: on a cheque we issued, cashed by the supplier reads "Payé" (money out is never "Encaissé"). */
export const statusKey = (status: PortfolioStatus, direction: unknown) => k(`status.${status === 'cleared' && direction === 'out' ? 'paidOut' : status}`);

/** What is typed in the filter panel (strings as typed; empty = no filter). */
export interface PortfolioFilters {
  status: PortfolioStatus | null;
  bankName: string;
  bankAccountId: string;
  min: string;
  max: string;
  issueFrom: string | null;
  issueTo: string | null;
  dueFrom: string | null;
  dueTo: string | null;
  depositFrom: string | null;
  depositTo: string | null;
}
export const NO_FILTERS: PortfolioFilters = {
  status: null, bankName: '', bankAccountId: '', min: '', max: '',
  issueFrom: null, issueTo: null, dueFrom: null, dueTo: null, depositFrom: null, depositTo: null,
};

type FilterFields = Pick<
  OpInput<typeof instrumentsTotals>,
  'bankName' | 'bankAccountId' | 'minCentimes' | 'maxCentimes' | 'issueFrom' | 'issueTo' | 'dueFrom' | 'dueTo' | 'depositFrom' | 'depositTo'
>;

/**
 * The op fields of the typed filters (pure). Only what is set is sent. Amounts are typed in dirhams and sent as
 * integer centimes; a bad amount, or a minimum above the maximum, applies NO amount filter and says so (badAmount).
 * Day ranges with the end before the start are sent as typed: the server answers nothing for them.
 */
export function filterFields(f: PortfolioFilters): { fields: Partial<FilterFields>; statuses: PortfolioStatus[] | null; badAmount: boolean } {
  const fields: Partial<FilterFields> = {};
  const bank = f.bankName.trim();
  if (bank) fields.bankName = bank;
  if (f.bankAccountId) fields.bankAccountId = f.bankAccountId;
  const min = f.min.trim() === '' ? null : parseMoney(f.min);
  const max = f.max.trim() === '' ? null : parseMoney(f.max);
  const badAmount = (f.min.trim() !== '' && min === null) || (f.max.trim() !== '' && max === null) || (min !== null && max !== null && min > max);
  if (!badAmount) {
    if (min !== null) fields.minCentimes = min;
    if (max !== null) fields.maxCentimes = max;
  }
  for (const key of ['issueFrom', 'issueTo', 'dueFrom', 'dueTo', 'depositFrom', 'depositTo'] as const) if (f[key]) fields[key] = f[key]!;
  return { fields, statuses: f.status ? [f.status] : null, badAmount };
}

/** True when any filter of the panel (or the status) is set. */
export const hasFilters = (f: PortfolioFilters) => JSON.stringify(f) !== JSON.stringify(NO_FILTERS);

let current: PortfolioFilters = NO_FILTERS;
const listeners = new Set<() => void>();
export function setPortfolioFilters(patch: Partial<PortfolioFilters>) {
  current = { ...current, ...patch };
  listeners.forEach((l) => l());
}
export const resetPortfolioFilters = () => setPortfolioFilters({ ...NO_FILTERS });
export function usePortfolioFilters(): PortfolioFilters {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => current,
  );
}

/** The instruments.list fields the panel adds to the screen's own input (status + panel filters). */
export function usePortfolioExtra() {
  const f = usePortfolioFilters();
  const { fields, statuses } = filterFields(f);
  return { ...fields, ...(statuses ? { statuses } : {}) };
}

function TotalsTiles({ rows, direction }: { rows: Totals['rows']; direction: unknown }) {
  const label = useLabel();
  const f = usePortfolioFilters();
  const [all, setAll] = useState(false);
  const kept = rows.filter(r => r.status === 'recorded' || r.status === 'bounced' || f.status === r.status);
  return (
    <section className="o-pf-totals" aria-label={label(k('totals.title'))} data-testid="portfolio-totals">
      {(all ? rows : kept).map((r) => (
        <button
          key={r.status}
          type="button"
          className="o-pf-totals__tile"
          data-status={r.status}
          aria-pressed={f.status === r.status}
          title={label(k('totals.toggle'))}
          onClick={() => setPortfolioFilters({ status: f.status === r.status ? null : r.status })}
        >
          <span className="o-pf-totals__name">{label(statusKey(r.status, direction))}</span>
          <span className="o-pf-totals__amount">
            <Money centimes={r.totalCentimes} />
          </span>
          <span className="o-pf-totals__count">{i18n.t('portefeuille.totals.pieces', { ns: 'compta', count: r.count })}</span>
        </button>
      ))}
      {rows.length > kept.length && <button type="button" className="o-btn o-btn--secondary" aria-expanded={all} onClick={() => setAll(!all)}>{label('compta:remainingTotals')}</button>}
    </section>
  );
}

function DateRange({ label, from, to, onFrom, onTo }: { label: string; from: string | null; to: string | null; onFrom: (v: string | null) => void; onTo: (v: string | null) => void }) {
  const ids = useId();
  const l = useLabel();
  return (
    <fieldset className="o-pf-range">
      <legend className="o-field__label">{label}</legend>
      <div className="o-field" data-size="date">
        <label className="o-field__label" htmlFor={`${ids}-a`}>
          {l(k('filter.from'))}
        </label>
        <div className="o-field__value">
          <DateInput id={`${ids}-a`} value={from} onChange={onFrom} stops="nothing" />
        </div>
      </div>
      <div className="o-field" data-size="date">
        <label className="o-field__label" htmlFor={`${ids}-b`}>
          {l(k('filter.to'))}
        </label>
        <div className="o-field__value">
          <DateInput id={`${ids}-b`} value={to} onChange={onTo} stops="nothing" />
        </div>
      </div>
    </fieldset>
  );
}

function FilterPanel({ badAmount }: { badAmount: boolean }) {
  const label = useLabel();
  const ids = useId();
  const f = usePortfolioFilters();
  const accounts = useActiveBankAccounts();
  return (
    <details className="o-pf-filters" open={hasFilters({ ...f, status: null }) || undefined}>
      <summary>{label(k('filter.title'))}</summary>
      <div className="o-pf-filters__grid">
        <div className="o-field">
          <label className="o-field__label" htmlFor={`${ids}-bank`}>
            {label(k('filter.bank'))}
          </label>
          <div className="o-field__value">
            <input id={`${ids}-bank`} className="o-field__input" placeholder={label(k('filter.bankHint'))} value={f.bankName} onChange={(e) => setPortfolioFilters({ bankName: e.target.value })} />
          </div>
        </div>
        {accounts.canReadBanks && accounts.banks.length > 0 && (
          <div className="o-field">
            <label className="o-field__label" htmlFor={`${ids}-acc`}>
              {label(k('filter.account'))}
            </label>
            <div className="o-field__value">
              <select id={`${ids}-acc`} className="o-field__input" value={f.bankAccountId} onChange={(e) => setPortfolioFilters({ bankAccountId: e.target.value })}>
                <option value="">{label(k('filter.allAccounts'))}</option>
                {accounts.banks.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
        <div className="o-field" data-size="short">
          <label className="o-field__label" htmlFor={`${ids}-min`}>
            {label(k('filter.min'))}
          </label>
          <div className="o-field__value">
            <input id={`${ids}-min`} className="o-field__input" inputMode="decimal" dir="ltr" value={f.min} onChange={(e) => setPortfolioFilters({ min: e.target.value })} aria-invalid={badAmount || undefined} />
          </div>
        </div>
        <div className="o-field" data-size="short">
          <label className="o-field__label" htmlFor={`${ids}-max`}>
            {label(k('filter.max'))}
          </label>
          <div className="o-field__value">
            <input id={`${ids}-max`} className="o-field__input" inputMode="decimal" dir="ltr" value={f.max} onChange={(e) => setPortfolioFilters({ max: e.target.value })} aria-invalid={badAmount || undefined} />
          </div>
        </div>
        <DateRange label={label(k('filter.issue'))} from={f.issueFrom} to={f.issueTo} onFrom={(v) => setPortfolioFilters({ issueFrom: v })} onTo={(v) => setPortfolioFilters({ issueTo: v })} />
        <DateRange label={label(k('filter.due'))} from={f.dueFrom} to={f.dueTo} onFrom={(v) => setPortfolioFilters({ dueFrom: v })} onTo={(v) => setPortfolioFilters({ dueTo: v })} />
        <DateRange label={label(k('filter.deposit'))} from={f.depositFrom} to={f.depositTo} onFrom={(v) => setPortfolioFilters({ depositFrom: v })} onTo={(v) => setPortfolioFilters({ depositTo: v })} />
      </div>
      {badAmount && (
        <p className="o-money__refusal" role="alert">
          {label(k('filter.badAmount'))}
        </p>
      )}
    </details>
  );
}

/** The columns of the export of the portfolio (api/src/export/lists/instruments.ts). */
export const PORTFOLIO_EXPORT_COLUMNS = ['dueDate', 'direction', 'method', 'instrument', 'partner', 'bank', 'paidOn', 'depositedOn', 'slip', 'daysLate', 'amount', 'status'];

/**
 * Above the list and the board: totals by status, the filters, the export, the alerts. `listInput` is the screen's
 * own instruments.list input (direction, due preset, status and panel filters): the totals use it without `statuses`.
 */
export function PortfolioHeader({ listInput }: { listInput: Record<string, unknown> }) {
  const label = useLabel();
  const f = usePortfolioFilters();
  const [exporting, setExporting] = useState(false);
  const { statuses: _s, depositable: _d, ...rest } = listInput as Record<string, unknown> & { statuses?: unknown; depositable?: unknown };
  const totalsInput = rest as OpInput<typeof instrumentsTotals>;
  const q = useOp(instrumentsTotals, totalsInput, { keepPrevious: true, retry: false });
  const shown = q.data ? q.data.rows.filter((r) => !f.status || r.status === f.status).reduce((n, r) => n + r.count, 0) : 0;
  const { badAmount } = filterFields(f);
  return (
    <div className="o-pf-header">
      {q.data && <TotalsTiles rows={q.data.rows} direction={listInput.direction} />}
      <div className="o-pf-header__actions">
        <FilterPanel badAmount={badAmount} />
        {hasFilters(f) && (
          <button type="button" className="o-btn o-btn--secondary" onClick={resetPortfolioFilters}>
            {label(k('filter.reset'))}
          </button>
        )}
        <button type="button" className="o-btn o-btn--secondary" disabled={!q.data} onClick={() => setExporting(true)}>
          {label(k('export'))}
        </button>
      </div>
      <ChequeAlertsBanner />
      {exporting && <ExportDialog op="instruments.list" query={listInput} columns={PORTFOLIO_EXPORT_COLUMNS} total={shown} onClose={() => setExporting(false)} />}
    </div>
  );
}
