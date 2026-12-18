// Comptabilité › Trésorerie prévisionnelle (W5-2d, spec 2026-12-03-w5-architecture.md §2.3).
// Low-literacy phone-first (375 px) + full RTL: one big answer card with icon + colour, horizon chips
// ("Fin du mois", "30 j", "60 j", "90 j"), prudent & agreed low points, stale bank banner, weekly bar strip,
// grouped movements with pictograms tapping through to source docs, and "Charges fixes" CRUD tab.
import {
  cashForecastGet,
  cashRecurringArchive,
  cashRecurringCreate,
  cashRecurringList,
  cashRecurringUpdate,
  companySetCashForecast,
  meCompany,
  type CashForecast,
  type CashForecastLineItem,
  type CashRecurring,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { opKey, useOp, useOpMutation } from '../../../api/query';
import { formatMoney } from '../../../i18n/format';
import { Money } from '../../../i18n/Money';
import { usePermissions } from '../../../shell/context';
import { formatDateValue } from '../../../views/list/widgets';
import { Empty, ErrorState, Loading } from '../../../views/states/states';
import { InfoHint } from '../../../views/info/InfoHint';
import './cash-forecast.css';
import { DateInput } from '../../../views/form/DateInput';
import { normalizeNumberText } from '../../../views/form/parse';

type HorizonKey = 'monthEnd' | 'd30' | 'd60' | 'd90';
type TabKey = 'forecast' | 'recurring';
type Category = CashRecurring['category'];
type Frequency = CashRecurring['frequency'];
type Direction = CashRecurring['direction'];

const CATEGORIES: readonly Category[] = [
  'rent',
  'loan',
  'leasing',
  'utilities',
  'insurance',
  'accountant',
  'tax',
  'other',
];

const FREQUENCIES: readonly Frequency[] = ['monthly', 'quarterly', 'yearly'];
const SIGN_IN = '+';
const SIGN_OUT = '−';
const SP = ' ';

function daysUntilMonthEnd(): number {
  const now = new Date();
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const diff = last.getDate() - now.getDate();
  return Math.max(1, Math.min(diff, 31));
}

function horizonDays(h: HorizonKey): number {
  switch (h) {
    case 'monthEnd':
      return daysUntilMonthEnd();
    case 'd30':
      return 30;
    case 'd60':
      return 60;
    case 'd90':
      return 90;
  }
}

function AnswerIcon({ answer }: { answer: CashForecast['answer'] }) {
  if (answer === 'ok') {
    return (
      <svg className="mo-cf-answer__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
        <circle cx="12" cy="12" r="10" />
        <path d="M8 12.5l2.5 2.5L16 9.5" />
      </svg>
    );
  }
  if (answer === 'tight') {
    return (
      <svg className="mo-cf-answer__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
        <path d="M12 3L2 20h20L12 3z" />
        <path d="M12 9v5" />
        <circle cx="12" cy="17" r="0.8" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg className="mo-cf-answer__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
      <circle cx="12" cy="12" r="10" />
      <path d="M9 9l6 6M15 9l-6 6" />
    </svg>
  );
}

function LinePictogram({ kind }: { kind: CashForecastLineItem['kind'] }) {
  const glyph = (() => {
    switch (kind) {
      case 'customer_invoice':
      case 'customer_invoice_late':
      case 'supplier_bill':
        return <path d="M6 3h9l3 3v15H6V3zm3 7h6M9 14h6" />;
      case 'cheque_in':
      case 'cheque_out':
      case 'lcn_in':
      case 'lcn_out':
        return <path d="M3 7h18v10H3V7zm3 4h6m3 0h3" />;
      case 'recurring':
        return <path d="M4 12a8 8 0 0 1 14-5l2 2M20 12a8 8 0 0 1-14 5l-2-2" />;
      case 'vat':
        return <path d="M5 19L19 5M7 7h.01M17 17h.01" />;
      case 'payroll_net':
      case 'payroll_cnss':
      case 'payroll_ir':
      case 'payroll_other':
        return <path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-7 8a7 7 0 0 1 14 0" />;
    }
  })();
  return (
    <span className="mo-cf-picto" aria-hidden="true">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        {glyph}
      </svg>
    </span>
  );
}

function CategoryGlyph({ category }: { category: Category }) {
  const path = (() => {
    switch (category) {
      case 'rent':
        return <path d="M3 11l9-7 9 7v9H3v-9zm6 9v-6h6v6" />;
      case 'loan':
        return <path d="M3 10h18M5 10v8m4-8v8m6-8v8m4-8v8M2 18h20M12 3l9 5H3l9-5z" />;
      case 'leasing':
        return <path d="M3 13l2-5h14l2 5v5h-2v-2H5v2H3v-5zm3 1h.01M18 14h.01" />;
      case 'utilities':
        return <path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z" />;
      case 'insurance':
        return <path d="M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7l8-4z" />;
      case 'accountant':
        return <path d="M4 4h16v16H4V4zm4 4h8M8 12h2m4 0h2M8 16h2m4 0h2" />;
      case 'tax':
        return <path d="M5 19L19 5M7 7h.01M17 17h.01" />;
      case 'other':
        return <path d="M12 5v14M5 12h14" />;
    }
  })();
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
      {path}
    </svg>
  );
}

function sourceLink(line: CashForecastLineItem): string | null {
  switch (line.refType) {
    case 'invoice':
      return line.refId ? `/a/comptabilite/factures/${line.refId}` : '/a/comptabilite/factures';
    case 'payment_in':
      return line.refId ? `/a/comptabilite/paiements/${line.refId}` : '/a/comptabilite/paiements';
    case 'supplier_invoice':
      return line.refId ? `/a/comptabilite/factures-fournisseurs/${line.refId}` : '/a/comptabilite/factures-fournisseurs';
    case 'payment_out':
      return line.refId ? `/a/comptabilite/paiements-fournisseurs/${line.refId}` : '/a/comptabilite/paiements-fournisseurs';
    case 'issued_instrument':
      return '/a/comptabilite/portefeuille';
    case 'vat':
      return '/a/comptabilite/rapport-taxes';
    case 'pay_run':
      return '/a/paie';
    case 'cash_recurring_item':
      return null;
  }
}

interface WeekBucket {
  index: number;
  start: string;
  end: string;
  minPrudent: number;
}

function buildWeeks(days: CashForecast['days']): WeekBucket[] {
  const out: WeekBucket[] = [];
  for (let i = 0; i < days.length; i += 7) {
    const slice = days.slice(i, i + 7);
    if (!slice.length) continue;
    let minPrudent = slice[0]!.prudentBalanceCentimes;
    for (const d of slice) {
      if (d.prudentBalanceCentimes < minPrudent) minPrudent = d.prudentBalanceCentimes;
    }
    out.push({
      index: out.length + 1,
      start: slice[0]!.date,
      end: slice[slice.length - 1]!.date,
      minPrudent,
    });
  }
  return out;
}

function groupByDate(lines: readonly CashForecastLineItem[]): { date: string; items: CashForecastLineItem[] }[] {
  const map = new Map<string, CashForecastLineItem[]>();
  for (const l of lines) {
    const bucket = map.get(l.date);
    if (bucket) bucket.push(l);
    else map.set(l.date, [l]);
  }
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, items]) => ({ date, items }));
}

/** A typed day of the month: one or two digits (Arabic digits read as 0-9), else NaN; the range is checked by the caller. */
export function dayOfMonthOf(text: string): number {
  const t = normalizeNumberText(text);
  return /^\d{1,2}$/.test(t) ? Number(t) : Number.NaN;
}

function parseDirhamToCentimes(raw: string): number | null {
  const cleaned = normalizeNumberText(raw).replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const val = Math.round(Number(cleaned) * 100);
  if (!Number.isSafeInteger(val) || val <= 0) return null;
  return val;
}

function todayIsoDate(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function RecurringTab({ onChanged }: { onChanged: () => void }) {
  const { t } = useTranslation('compta');
  const qc = useQueryClient();
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState<CashRecurring | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [label, setLabel] = useState('');
  const [direction, setDirection] = useState<Direction>('out');
  const [amountDh, setAmountDh] = useState('');
  const [category, setCategory] = useState<Category>('rent');
  const [frequency, setFrequency] = useState<Frequency>('monthly');
  const [dayOfMonth, setDayOfMonth] = useState('1');
  const [startOn, setStartOn] = useState(todayIsoDate);
  const [endOn, setEndOn] = useState('');
  const [formError, setFormError] = useState(false);

  const list = useOp(cashRecurringList, { includeInactive: showArchived });
  const createMut = useOpMutation(cashRecurringCreate);
  const updateMut = useOpMutation(cashRecurringUpdate);
  const archiveMut = useOpMutation(cashRecurringArchive);

  const openNewWithCategory = (cat: Category) => {
    setEditing(null);
    setCategory(cat);
    setLabel(t(`cashForecast.recurring.categories.${cat}`));
    setDirection('out');
    setAmountDh('');
    setFrequency(cat === 'tax' ? 'quarterly' : 'monthly');
    setDayOfMonth('1');
    setStartOn(todayIsoDate());
    setEndOn('');
    setFormError(false);
    setFormOpen(true);
  };

  const openEdit = (item: CashRecurring) => {
    setEditing(item);
    setCategory(item.category);
    setLabel(item.label);
    setDirection(item.direction);
    setAmountDh((item.amountCentimes / 100).toFixed(2));
    setFrequency(item.frequency);
    setDayOfMonth(String(item.dayOfMonth));
    setStartOn(item.startOn);
    setEndOn(item.endOn ?? '');
    setFormError(false);
    setFormOpen(true);
  };

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: opKey(cashRecurringList, { includeInactive: false }) });
    void qc.invalidateQueries({ queryKey: opKey(cashRecurringList, { includeInactive: true }) });
    onChanged();
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const centimes = parseDirhamToCentimes(amountDh);
    const day = dayOfMonthOf(dayOfMonth);
    if (!label.trim() || centimes === null || !Number.isInteger(day) || day < 1 || day > 31 || !startOn) {
      setFormError(true);
      return;
    }
    setFormError(false);
    const payload = {
      label: label.trim(),
      direction,
      amountCentimes: centimes,
      category,
      frequency,
      dayOfMonth: day,
      startOn,
      endOn: endOn.trim() ? endOn.trim() : null,
    };
    const onDone = () => {
      setFormOpen(false);
      setEditing(null);
      invalidate();
    };
    if (editing) {
      updateMut.mutate({ id: editing.id, ...payload }, { onSuccess: onDone, onError: () => setFormError(true) });
    } else {
      createMut.mutate(payload, { onSuccess: onDone, onError: () => setFormError(true) });
    }
  };

  const busy = createMut.isPending || updateMut.isPending;

  return (
    <div>
      <div className="mo-cf-banner mo-cf-banner--info" role="note">
        <span>{t('cashForecast.recurring.hint')}</span>
      </div>

      <section className="mo-cf-card">
        <h2>{t('cashForecast.recurring.quickAdd')}</h2>
        <div className="mo-cf-tiles">
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              className="mo-cf-cat-tile"
              data-category={cat}
              data-selected={formOpen && category === cat}
              onClick={() => openNewWithCategory(cat)}
            >
              <CategoryGlyph category={cat} />
              <span>{t(`cashForecast.recurring.categories.${cat}`)}</span>
            </button>
          ))}
        </div>
      </section>

      {formOpen && (
        <section className="mo-cf-card">
          <h2>{editing ? t('cashForecast.recurring.editTitle') : t('cashForecast.recurring.newTitle')}</h2>
          <form className="mo-cf-form" onSubmit={onSubmit}>
            <div className="mo-cf-field">
              <label htmlFor="cf-label">{t('cashForecast.recurring.label')}</label>
              <input
                id="cf-label"
                type="text"
                value={label}
                placeholder={t('cashForecast.recurring.labelPlaceholder')}
                onChange={(e) => setLabel(e.currentTarget.value)}
                required
              />
            </div>
            <div className="mo-cf-field">
              <label htmlFor="cf-amount">{t('cashForecast.recurring.amount')}</label>
              <input
                id="cf-amount"
                type="text"
                inputMode="decimal"
                dir="ltr"
                value={amountDh}
                onChange={(e) => setAmountDh(e.currentTarget.value)}
                required
              />
            </div>
            <div className="mo-cf-field">
              <label htmlFor="cf-dir">{t('cashForecast.recurring.direction')}</label>
              <select id="cf-dir" value={direction} onChange={(e) => setDirection(e.currentTarget.value as Direction)}>
                <option value="out">{t('cashForecast.recurring.out')}</option>
                <option value="in">{t('cashForecast.recurring.in')}</option>
              </select>
            </div>
            <div className="mo-cf-field">
              <label htmlFor="cf-cat">{t('cashForecast.recurring.category')}</label>
              <select id="cf-cat" value={category} onChange={(e) => setCategory(e.currentTarget.value as Category)}>
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {t(`cashForecast.recurring.categories.${c}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className="mo-cf-field">
              <label htmlFor="cf-freq">{t('cashForecast.recurring.frequency')}</label>
              <select id="cf-freq" value={frequency} onChange={(e) => setFrequency(e.currentTarget.value as Frequency)}>
                {FREQUENCIES.map((f) => (
                  <option key={f} value={f}>
                    {t(`cashForecast.recurring.frequencies.${f}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className="mo-cf-field">
              <label htmlFor="cf-day">{t('cashForecast.recurring.dayOfMonth')}</label>
              <input
                id="cf-day"
                type="text"
                inputMode="numeric"
                dir="ltr"
                value={dayOfMonth}
                onChange={(e) => setDayOfMonth(e.currentTarget.value)}
                required
              />
            </div>
            <div className="mo-cf-field">
              <label htmlFor="cf-start">{t('cashForecast.recurring.startOn')}</label>
              <DateInput
                id="cf-start"
                value={startOn || null}
                onChange={(v) => setStartOn(v ?? '')}
                required
                formatHint
              />
            </div>
            <div className="mo-cf-field">
              <label htmlFor="cf-end">{t('cashForecast.recurring.endOn')}</label>
              <DateInput
                id="cf-end"
                value={endOn || null}
                onChange={(v) => setEndOn(v ?? '')}
                formatHint
              />
            </div>
            {formError && (
              <div className="o-field__error" role="alert">
                {t('cashForecast.recurring.errorSave')}
              </div>
            )}
            <div className="mo-cf-form-actions">
              <button type="submit" className="o-btn o-btn--primary" disabled={busy}>
                {t('cashForecast.recurring.save')}
              </button>
              <button type="button" className="o-btn o-btn--secondary" onClick={() => setFormOpen(false)}>
                {t('cashForecast.recurring.cancel')}
              </button>
            </div>
          </form>
        </section>
      )}

      <section className="mo-cf-card">
        <div className="mo-cf-header">
          <h2>{t('cashForecast.recurring.title')}</h2>
          <label>
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.currentTarget.checked)}
            />
            {SP}
            {t('cashForecast.recurring.showArchived')}
          </label>
        </div>

        {list.isPending && <Loading rows={3} />}
        {list.isError && <ErrorState error={list.error} onRetry={() => void list.refetch()} />}
        {list.data && list.data.length === 0 && <Empty title={t('cashForecast.recurring.empty')} />}
        {list.data && list.data.length > 0 && (
          <ul className="mo-cf-list">
            {list.data.map((item) => (
              <li key={item.id} className="mo-cf-row">
                <div className="mo-cf-row__left">
                  <span className="mo-cf-picto" aria-hidden="true">
                    <CategoryGlyph category={item.category} />
                  </span>
                  <div className="mo-cf-row__info">
                    <span className="mo-cf-row__title">{item.label}</span>
                    <span className="mo-cf-row__meta">
                      <span>{t(`cashForecast.recurring.categories.${item.category}`)}</span>
                      <span>{t(`cashForecast.recurring.frequencies.${item.frequency}`)}</span>
                      <span>
                        <bdi dir="ltr">{t('cashForecast.recurring.dayShort', { day: item.dayOfMonth })}</bdi>
                      </span>
                      {!item.active && <span className="mo-cf-badge">{t('cashForecast.recurring.archived')}</span>}
                    </span>
                  </div>
                </div>
                <div className="mo-cf-rec-actions">
                  <span className="mo-cf-row__amt" data-dir={item.direction}>
                    <Money centimes={item.amountCentimes} />
                  </span>
                  <button type="button" className="o-btn o-btn--secondary" onClick={() => openEdit(item)}>
                    {t('cashForecast.recurring.edit')}
                  </button>
                  <button
                    type="button"
                    className="o-btn o-btn--secondary"
                    disabled={archiveMut.isPending}
                    onClick={() => archiveMut.mutate({ id: item.id, active: !item.active }, { onSuccess: invalidate })}
                  >
                    {item.active ? t('cashForecast.recurring.archive') : t('cashForecast.recurring.restore')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export function CashForecastPage() {
  const { t } = useTranslation('compta');
  const granted = usePermissions();
  const qc = useQueryClient();
  const [tab, setTab] = useState<TabKey>('forecast');
  const [horizon, setHorizon] = useState<HorizonKey>('d30');

  const company = useOp(meCompany, {});
  const enableMut = useOpMutation(companySetCashForecast);
  const enabled = company.data?.cashForecast === true;
  const days = horizonDays(horizon);
  const forecast = useOp(cashForecastGet, { days }, { enabled: enabled && tab === 'forecast' });

  const canManageRecurring = granted.has('cash_forecast.manage');
  const bankTarget = granted.has('bank.view') ? '/a/comptabilite/rapprocher' : '/a/comptabilite/tableau-de-bord';

  const weeks = useMemo(() => (forecast.data ? buildWeeks(forecast.data.days) : []), [forecast.data]);
  const maxAbsWeek = useMemo(
    () => Math.max(1, ...weeks.map((w) => Math.abs(w.minPrudent))),
    [weeks],
  );
  const expectedLines = useMemo(
    () => (forecast.data ? forecast.data.lines.filter((l) => l.certainty !== 'uncertain') : []),
    [forecast.data],
  );
  const uncertainLines = useMemo(
    () => (forecast.data ? forecast.data.lines.filter((l) => l.certainty === 'uncertain') : []),
    [forecast.data],
  );
  const grouped = useMemo(() => groupByDate(expectedLines), [expectedLines]);

  if (company.isPending) return <Loading rows={4} />;
  if (company.isError) return <ErrorState error={company.error} onRetry={() => void company.refetch()} />;

  if (!enabled) {
    return (
      <div className="mo-cf-page" data-bureau="journal">
        <section className="mo-cf-card">
        <h2>{t('cashForecast.offTitle')}</h2><p>{t('cashForecast.offHelp')}</p>
        {company.data.isOwner && (
          <p>
            <button
              type="button"
              className="o-btn o-btn--primary"
              disabled={enableMut.isPending}
              onClick={() =>
                enableMut.mutate(
                  { on: true },
                  { onSuccess: () => void qc.invalidateQueries({ queryKey: opKey(meCompany, {}) }) },
                )
              }
            >
              {t('cashForecast.enableBtn')}
            </button>
          </p>
        )}
        </section>
      </div>
    );
  }

  const refreshForecast = () => {
    void qc.invalidateQueries({ queryKey: opKey(cashForecastGet, { days }) });
  };

  return (
    <div className="mo-cf-page" data-bureau="journal">
      <header className="mo-cf-header">
        <div>
          <h1>{t('cashForecast.title')}</h1>
          <p className="mo-cf-sub">{t('cashForecast.subtitle')}</p>
        </div>
      </header>

      <div className="mo-cf-tabs" role="tablist" aria-label={t('cashForecast.title')}>
        <button
          type="button"
          role="tab"
          className="mo-cf-tab"
          aria-selected={tab === 'forecast'}
          onClick={() => setTab('forecast')}
        >
          {t('cashForecast.tabs.forecast')}
        </button>
        {canManageRecurring && (
          <button
            type="button"
            role="tab"
            className="mo-cf-tab"
            aria-selected={tab === 'recurring'}
            onClick={() => setTab('recurring')}
          >
            {t('cashForecast.tabs.recurring')}
          </button>
        )}
      </div>

      {tab === 'recurring' && canManageRecurring ? (
        <RecurringTab onChanged={refreshForecast} />
      ) : (
        <div>
          <div className="mo-cf-chips" role="group" aria-label={t('cashForecast.horizons.label')}>
            {(['monthEnd', 'd30', 'd60', 'd90'] as const).map((h) => (
              <button
                key={h}
                type="button"
                className="mo-cf-chip"
                data-horizon={h}
                aria-pressed={horizon === h}
                onClick={() => setHorizon(h)}
              >
                {t(`cashForecast.horizons.${h}`)}
              </button>
            ))}
          </div>

          {forecast.isPending && <Loading rows={4} />}
          {forecast.isError && <ErrorState error={forecast.error} onRetry={() => void forecast.refetch()} />}

          {forecast.data && (
            <>
              {forecast.data.start.stale && (
                <div className="mo-cf-banner mo-cf-banner--warn" data-stale-bank="" role="status">
                  <span className="mo-cf-banner__text">{t('cashForecast.staleBanner')}</span>
                  <Link className="o-btn o-btn--secondary" to={bankTarget}>
                    {t('cashForecast.updateBankBtn')}
                  </Link>
                </div>
              )}

              {forecast.data.payrollExcludedBanner && (
                <div className="mo-cf-banner mo-cf-banner--info" data-payroll-excluded="" role="status">
                  <span>{t('cashForecast.payrollExcludedBanner')}</span>
                </div>
              )}

              {/* No VAT estimate in this forecast (no vat.view, or VAT not set up / not computable): say so,
                  so the balance is never read as "VAT already counted". */}
              {!forecast.data.vatIncluded && (
                <div className="mo-cf-banner mo-cf-banner--info" data-vat-excluded="" role="status">
                  <span>{t('cashForecast.vatExcludedBanner')}</span>
                </div>
              )}

              <section className="mo-cf-answer" data-answer={forecast.data.answer}>
                <div className="mo-cf-answer__head">
                  <AnswerIcon answer={forecast.data.answer} />
                  <h2 className="mo-cf-answer__title">{t(`cashForecast.answer.${forecast.data.answer}`)}</h2>
                </div>

                <div className="mo-cf-stat__label">{t('cashForecast.lowPointPrudent')}</div>
                <div className="mo-cf-answer__big" data-prudent-low="">
                  <Money centimes={forecast.data.lowPoint.prudent.balanceCentimes} />
                </div>
                <div className="mo-cf-stat__label">
                  {t('cashForecast.onDate', { date: formatDateValue(forecast.data.lowPoint.prudent.date) })}
                </div>

                <div className="mo-cf-answer__meta">
                  <div className="mo-cf-stat" data-agreed-low="">
                    <span className="mo-cf-stat__label">{t('cashForecast.lowPointAgreed')}</span>
                    <span className="mo-cf-stat__val">
                      <Money centimes={forecast.data.lowPoint.agreed.balanceCentimes} />
                    </span>
                    <span className="mo-cf-stat__label">
                      <bdi dir="ltr">{t('cashForecast.onDate', { date: formatDateValue(forecast.data.lowPoint.agreed.date) })}</bdi>
                    </span>
                  </div>

                  <div className="mo-cf-stat">
                    <span className="mo-cf-stat__label">{t('cashForecast.startBalance')}</span>
                    <span className="mo-cf-stat__val">
                      <Money centimes={forecast.data.start.totalCentimes} />
                    </span>
                    <span className="mo-cf-stat__label">
                      {t('cashForecast.cashPart')}
                      {SP}
                      <Money centimes={forecast.data.start.cashCentimes} />
                      {SP}
                      {t('cashForecast.bankPart')}
                      {SP}
                      {forecast.data.start.bankCentimes !== null ? (
                        <Money centimes={forecast.data.start.bankCentimes} />
                      ) : (
                        t('cashForecast.bankMissing')
                      )}
                      {forecast.data.start.bankAsOf && (
                        <>
                          {SP}
                          <bdi dir="ltr">
                            {t('cashForecast.bankAsOf', { date: formatDateValue(forecast.data.start.bankAsOf) })}
                          </bdi>
                        </>
                      )}
                    </span>
                  </div>
                </div>

                {forecast.data.chequesOutCount > 0 && (
                  <div className="mo-cf-cheque-warn" data-cheque-warning="" role="note">
                    {t('cashForecast.chequeWarning', {
                      count: forecast.data.chequesOutCount,
                      amount: formatMoney(forecast.data.chequesOutCentimes),
                    })}
                  </div>
                )}

                <p className="mo-cf-indicative">{t('cashForecast.indicative')}</p>
              </section>

              {weeks.length > 0 && (
                <section className="mo-cf-card">
                  <h2>{t('cashForecast.weeklyTitle')}</h2>
                  <div className="mo-cf-weeks">
                    {weeks.map((w) => {
                      const pct = Math.max(6, Math.round((Math.abs(w.minPrudent) / maxAbsWeek) * 100));
                      const neg = w.minPrudent < 0;
                      return (
                        <div key={w.index} className="mo-cf-week">
                          <span className="mo-cf-week__label">
                            {t('cashForecast.weekLabel', { n: w.index })}
                          </span>
                          <div className="mo-cf-week__track" aria-hidden="true">
                            <div
                              className="mo-cf-week__fill"
                              data-neg={neg || undefined}
                              style={{ inlineSize: `${pct}%` }}
                            />
                          </div>
                          <span className="mo-cf-week__val" data-neg={neg || undefined}>
                            <Money centimes={w.minPrudent} />
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              <section className="mo-cf-card">
                <h2>{t('cashForecast.movementsTitle')}</h2>
                {grouped.length === 0 ? (
                  <Empty title={t('cashForecast.movementsEmpty')} />
                ) : (
                  grouped.map((g) => (
                    <div key={g.date} className="mo-cf-day-group">
                      <h3 className="mo-cf-day-head">
                        <bdi dir="ltr">{formatDateValue(g.date)}</bdi>
                      </h3>
                      <ul className="mo-cf-list">
                        {g.items.map((line, idx) => {
                          const to = sourceLink(line);
                          const title = line.label ?? t(`cashForecast.kinds.${line.kind}`);
                          const content = (
                            <>
                              <div className="mo-cf-row__left">
                                <LinePictogram kind={line.kind} />
                                <div className="mo-cf-row__info">
                                  <span className="mo-cf-row__title">{title}</span>
                                  <span className="mo-cf-row__meta">
                                    <span>{t(`cashForecast.kinds.${line.kind}`)}</span>
                                    {line.docRef && <bdi dir="ltr">{line.docRef}</bdi>}
                                    <span className="mo-cf-badge">{t(`cashForecast.certainty.${line.certainty}`)}</span>
                                    {line.estimate && <span className="mo-cf-badge">{t('cashForecast.estimateBadge')}</span>}
                                  </span>
                                </div>
                              </div>
                              <span className="mo-cf-row__amt" data-dir={line.direction}>
                                <bdi dir="ltr">
                                  {line.direction === 'in' ? SIGN_IN : SIGN_OUT}
                                  {SP}
                                  <Money centimes={line.amountCentimes} />
                                </bdi>
                              </span>
                            </>
                          );
                          const key = `${line.refType}-${line.refId ?? 'none'}-${line.date}-${idx}`;
                          if (line.refType === 'cash_recurring_item' && canManageRecurring) {
                            return (
                              <li key={key}>
                                <button
                                  type="button"
                                  className="mo-cf-row mo-cf-row__btn"
                                  onClick={() => setTab('recurring')}
                                >
                                  {content}
                                </button>
                              </li>
                            );
                          }
                          if (to) {
                            return (
                              <li key={key}>
                                <Link className="mo-cf-row" to={to}>
                                  {content}
                                </Link>
                              </li>
                            );
                          }
                          return (
                            <li key={key} className="mo-cf-row">
                              {content}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ))
                )}
              </section>

              {uncertainLines.length > 0 && (
                <section className="mo-cf-card" data-uncertain-bucket="">
                  <h2>
                    {t('cashForecast.uncertainTitle')}
                    <InfoHint label={t('cashForecast.uncertainTitle')}>{t('cashForecast.uncertainHelp')}</InfoHint>
                  </h2>
                  <p className="mo-cf-stat__val">
                    <Money centimes={forecast.data.uncertainTotalCentimes} />
                  </p>
                  <ul className="mo-cf-list">
                    {uncertainLines.map((line, idx) => {
                      const to = sourceLink(line);
                      const key = `unc-${line.refId ?? idx}-${line.date}`;
                      const inner = (
                        <>
                          <div className="mo-cf-row__left">
                            <LinePictogram kind={line.kind} />
                            <div className="mo-cf-row__info">
                              <span className="mo-cf-row__title">{line.label ?? t(`cashForecast.kinds.${line.kind}`)}</span>
                              <span className="mo-cf-row__meta">
                                {line.docRef && <bdi dir="ltr">{line.docRef}</bdi>}
                                <bdi dir="ltr">{formatDateValue(line.date)}</bdi>
                              </span>
                            </div>
                          </div>
                          <span className="mo-cf-row__amt">
                            <Money centimes={line.amountCentimes} />
                          </span>
                        </>
                      );
                      return (
                        <li key={key}>
                          {to ? (
                            <Link className="mo-cf-row" to={to}>
                              {inner}
                            </Link>
                          ) : (
                            <div className="mo-cf-row">{inner}</div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
