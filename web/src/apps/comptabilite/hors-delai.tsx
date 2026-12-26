// Comptabilité › Fournisseurs › Factures hors délai (M-C-83, Mosaid): the supplier bills paid, or still unpaid at
// the chosen day, more than N1 / N2 days after their invoice date — two bands — from bills.late_list
// (supplier_payments.view). A list for the accountant: no fine, no rate, no figure of law (the note says so).
// The two thresholds are company settings (company.set_late_bill_days, company.edit, no PIN): editable here
// with company.edit, read only otherwise. The days and amounts are the server's.
import { billsLateList, companySetLateBillDays, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { Money } from '../../i18n/Money';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { DateInput } from '../../views/form/DateInput';
import { formatDateValue } from '../../views/list/widgets';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';
import type { LabelKey } from '../registry';
import { billNumber } from './money';
import { useMediaQuery } from '../../styles/useMediaQuery';
import { showStubs } from '../../views/replica';
import '../../views/form/form.css';
import '../../views/form/formbar.css';
import '../../views/list/list.css';
import './portfolio.css';
import { normalizeNumberText } from '../../views/form/parse';

const k = (s: string) => `compta:horsDelai.${s}` as LabelKey;
type LateList = OpOutput<typeof billsLateList>;
type LateRow = LateList['rows'][number];

/** The two bands, the longer first (pure): rows keep the server's order inside a band. */
export function lateBands(l: LateList): { band: LateRow['band']; title: string; rows: LateRow[] }[] {
  return [
    { band: 'over_second' as const, title: i18n.t('horsDelai.bandSecond', { ns: 'compta', count: l.secondDays }), rows: l.rows.filter((r) => r.band === 'over_second') },
    { band: 'over_first' as const, title: i18n.t('horsDelai.bandFirst', { ns: 'compta', from: l.firstDays + 1, count: l.secondDays }), rows: l.rows.filter((r) => r.band === 'over_first') },
  ].filter((b) => b.rows.length > 0);
}

/** The thresholds as typed: whole days, 1 <= first < second <= 3650; else null (nothing is sent). */
export function parseThresholds(first: string, second: string): { firstDays: number; secondDays: number } | null {
  first = normalizeNumberText(first);
  second = normalizeNumberText(second);
  const a = Number(first);
  const b = Number(second);
  if (!/^\d+$/.test(first) || !/^\d+$/.test(second)) return null;
  return a >= 1 && b <= 3650 && a < b ? { firstDays: a, secondDays: b } : null;
}

function Thresholds({ firstDays, secondDays }: { firstDays: number; secondDays: number }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const ids = useId();
  const [first, setFirst] = useState(String(firstDays));
  const [second, setSecond] = useState(String(secondDays));
  const [busy, setBusy] = useState(false);
  const savingRef = useRef(false);
  const [refused, setRefused] = useState<LabelKey | null>(null);
  async function save() {
    if (savingRef.current) return;
    const t = parseThresholds(first, second);
    if (!t) return setRefused(k('settings.invalid'));
    savingRef.current = true;
    setBusy(true);
    setRefused(null);
    try {
      await client.callOp(companySetLateBillDays, t);
      await queryClient.invalidateQueries();
      toast.success(label(k('settings.saved')));
    } catch (e) {
      setRefused(e instanceof ApiFailure && e.code === 'invalid_event' ? k('settings.invalid') : e instanceof ApiFailure && e.status === 403 ? ('compta:money.refusal.forbidden' as LabelKey) : ('compta:money.refusal.other' as LabelKey));
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  }
  return (
    <form
      className="o-formbar"
      aria-label={label(k('settings.title'))}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="o-field" data-size="short">
        <label className="o-field__label" htmlFor={`${ids}-a`}>
          {label(k('settings.first'))}
        </label>
        <div className="o-field__value">
          <input id={`${ids}-a`} className="o-field__input" inputMode="numeric" dir="ltr" value={first} onChange={(e) => setFirst(e.target.value)} />
        </div>
      </div>
      <div className="o-field" data-size="short">
        <label className="o-field__label" htmlFor={`${ids}-b`}>
          {label(k('settings.second'))}
        </label>
        <div className="o-field__value">
          <input id={`${ids}-b`} className="o-field__input" inputMode="numeric" dir="ltr" value={second} onChange={(e) => setSecond(e.target.value)} />
        </div>
      </div>
      <div className="o-formbar__actions">
        <button type="submit" className="o-btn o-btn--secondary" disabled={busy}>
          {label(k('settings.save'))}
        </button>
      </div>
      {refused && (
        <p className="o-money__refusal o-formbar__line" role="alert">
          {label(refused)}
        </p>
      )}
    </form>
  );
}

function Band({ title, rows }: { title: string; rows: LateRow[] }) {
  const label = useLabel();
  const col = (c: string) => label(k(`columns.${c}`));
  return (
    <section className="o-pf-band" aria-label={title}>
      <h2 className="o-pf-band__title">
        {title} <span className="o-pf-band__count">{rows.length}</span>
      </h2>
      <div className="o-pf-scroll">
        <table className="o-list o-pf-table o-pf-table--late">
          <thead>
            <tr>
              <th>{col('supplier')}</th>
              <th>{col('ref')}</th>
              <th>{col('number')}</th>
              <th className="o-pf-col-date">{col('invoiceDate')}</th>
              <th className="o-pf-col-date">{col('dueDate')}</th>
              <th className="o-pf-col-money" data-num>
                {col('total')}
              </th>
              <th className="o-pf-col-money" data-num>
                {col('open')}
              </th>
              <th className="o-pf-col-date">{col('settledOn')}</th>
              <th className="o-pf-col-days" data-num>
                {col('days')}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.billId} data-band={r.band}>
                <td>{r.supplierName}</td>
                <td data-label={col('ref')}>{r.supplierRef ?? ''}</td>
                <td data-label={col('number')}>
                  <Link className="o-link" to={`/a/comptabilite/factures-fournisseurs/${encodeURIComponent(r.billId)}`}>{billNumber(r)}</Link>
                </td>
                <td data-label={col('invoiceDate')}>{formatDateValue(r.invoiceDate)}</td>
                <td data-label={col('dueDate')}>{r.dueDate ? formatDateValue(r.dueDate) : ''}</td>
                <td data-num data-label={col('total')}>
                  <Money centimes={r.totalCentimes} />
                </td>
                <td data-num data-strong data-label={col('open')}>{r.openCentimes > 0 ? <Money centimes={r.openCentimes} /> : ''}</td>
                <td data-label={col('settledOn')}>{r.settledOn ? formatDateValue(r.settledOn) : label(k('open'))}</td>
                <td data-num data-label={col('days')}>
                  {r.daysToPay}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function FacturesHorsDelai() {
  const a = useAction();
  const label = useLabel();
  const granted = usePermissions();
  const ids = useId();
  // null = the server's today (Casablanca)
  const [asOf, setAsOf] = useState<string | null>(null);
  const q = useOp(billsLateList, { asOf, from: null }, { keepPrevious: true });
  const canEdit = granted.has('company.edit');
  const wide = useMediaQuery('(width >= 64em)') && !showStubs();

  let body;
  if (q.isPending) body = <Loading rows={5} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else {
    const bands = lateBands(q.data);
    body = (
      <>
        {bands.length === 0 ? <Empty help={i18n.t('horsDelai.empty', { ns: 'compta', count: q.data.firstDays })} /> : bands.map((b) => <Band key={b.band} title={b.title} rows={b.rows} />)}
      </>
    );
  }

  // audit M11: on a computer the date and the thresholds stand on the title's line, the note under the lists
  const filters = (
        <div className={wide ? 'o-rp-head' : 'o-rp-toolbar'}>
        <div className="o-formbar">
          <div className="o-field" data-size="date">
            <label className="o-field__label" htmlFor={`${ids}-d`}>
              {label(k('asOf'))}
            </label>
            <div className="o-field__value">
              <DateInput id={`${ids}-d`} value={asOf ?? q.data?.asOf ?? null} onChange={setAsOf} formatHint stops="nothing" />
            </div>
          </div>
        </div>
        {q.data && (canEdit ? (
          <Thresholds key={`${q.data.firstDays}-${q.data.secondDays}`} firstDays={q.data.firstDays} secondDays={q.data.secondDays} />
        ) : (
          <p className="o-pf-note">{i18n.t('horsDelai.settings.readOnly', { ns: 'compta', first: q.data.firstDays, count: q.data.secondDays })}</p>
        ))}
        </div>
  );
  return (
    <div className="o-pf-view" data-bureau="journal">
      <ControlPanel start={<Breadcrumbs crumbs={a.crumbs} />} end={wide ? filters : undefined} />
      <div className="o-content o-pf-content">
        {!wide && filters}
        {body}
        <p className="o-pf-legal" role="note">
          {label(k('note'))}
        </p>
      </div>
    </div>
  );
}
