import { invoicesAggregate, ordersAggregate, type OpOutput } from '@erp/contract';
import { Chart, BarController, BarElement, CategoryScale, LinearScale, LineController, LineElement, PointElement, Tooltip } from 'chart.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { formatNumber0 } from '../../i18n/format';
import { ErrorState, Loading } from '../../views/states/states';

Chart.register(BarController, BarElement, CategoryScale, LinearScale, LineController, LineElement, PointElement, Tooltip);

type Cell = OpOutput<typeof invoicesAggregate>['cells'][number];
export interface SalesMonth {
  month: string;
  /** Posted invoices minus posted credit notes, HT, by invoice month (openings left out). */
  salesHt: number;
  /** Ordered / delivered HT never invoiced, by order month; a posted credit note does not re-open it. */
  unbilledHt: number;
}

/**
 * BTP-008 / EPI-008: the two series of the panel, by month. "Ventes HT" = invoices.aggregate posted only (credit
 * notes count negative, imported opening balances are not sales of a month); "Reste à facturer" = orders.aggregate
 * notInvoicedHtCentimes (a credit note on a fully invoiced order leaves nothing to bill).
 */
export function salesMonths(invoiced: readonly Cell[], ordered: readonly Cell[]): SalesMonth[] {
  const by = new Map<string, SalesMonth>();
  const at = (k: string) => {
    let m = by.get(k);
    if (!m) by.set(k, (m = { month: k, salesHt: 0, unbilledHt: 0 }));
    return m;
  };
  for (const c of invoiced) if (c.rowKey) at(c.rowKey).salesHt += c.htCentimes;
  for (const c of ordered) if (c.rowKey) at(c.rowKey).unbilledHt += c.notInvoicedHtCentimes ?? 0;
  return [...by.values()].filter((m) => m.salesHt !== 0 || m.unbilledHt !== 0).sort((a, b) => a.month.localeCompare(b.month));
}

/** A small "i" in a circle (the chart note's info button). */
function InfoIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <circle cx="8" cy="8" r="6.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <rect x="7.25" y="7" width="1.5" height="4.5" rx="0.75" fill="currentColor" />
      <circle cx="8" cy="4.9" r="0.95" fill="currentColor" />
    </svg>
  );
}

/**
 * G5 (UI review 2026-11-30): the chart note in one short sentence; the full explanation behind an info button
 * (a native disclosure: Tab to reach it, Enter or Space to open, Escape to close and come back to the button).
 */
export function PlotNote() {
  const { t } = useTranslation('accueil');
  const box = useRef<HTMLDetailsElement>(null);
  const more = t('salesNoteMore');
  return (
    <div className="design-plot-note o-accueil__note">
      <span>{t('salesNoteShort')}</span>
      <details
        ref={box}
        className="o-accueil__info"
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || !box.current?.open) return;
          e.stopPropagation();
          box.current.open = false;
          box.current.querySelector('summary')?.focus();
        }}
      >
        <summary aria-label={more} title={more}>
          <InfoIcon />
        </summary>
        <p role="note">{t('salesNote')}</p>
      </details>
    </div>
  );
}

export function SalesPanel() {
  const { t, i18n } = useTranslation('accueil');
  const [months, setMonths] = useState(12);
  const [now] = useState(() => new Date());
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Casablanca',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const start = new Date(today);
  start.setUTCDate(1);
  start.setUTCMonth(start.getUTCMonth() - months + 1);
  const period = { rows: 'month' as const, cols: null, search: null, dateFrom: start.toISOString().slice(0, 10), dateTo: today };
  const sales = useOp(invoicesAggregate, { ...period, filters: ['posted'] });
  const orders = useOp(ordersAggregate, { ...period, filters: [] });
  const canvas = useRef<HTMLCanvasElement>(null);
  const locale = i18n.language === 'ar' ? 'ar-MA' : 'fr-MA';
  const rows = useMemo(() => (sales.data && orders.data ? salesMonths(sales.data.cells, orders.data.cells) : undefined), [sales.data, orders.data]);
  const pending = sales.isPending || orders.isPending;
  const failed = sales.isError ? sales : orders.isError ? orders : null;
  const total = t('salesHt');
  const remaining = t('unbilled');
  useEffect(() => {
    const el = canvas.current;
    if (!el || !rows?.length || !el.getContext('2d')) return;
    const byMonth = new Map(rows.map((row) => [row.month, row]));
    const periods = Array.from({ length: months }, (_, i) => {
      const date = new Date(today);
      date.setUTCDate(1);
      date.setUTCMonth(date.getUTCMonth() - months + i + 1);
      return date;
    });
    const fmt = new Intl.DateTimeFormat(locale, { month: 'short', year: '2-digit', timeZone: 'UTC' });
    const palette = getComputedStyle(el);
    const chart = new Chart(el, {
      type: 'bar',
      data: {
        labels: periods.map((date) => fmt.format(date)),
        datasets: [
          {
            type: 'line',
            borderColor: palette.getPropertyValue('--design-accent').trim(),
            backgroundColor: palette.getPropertyValue('--design-accent').trim(),
            tension: 0.32,
            label: total,
            data: periods.map((date) => (byMonth.get(date.toISOString().slice(0, 7))?.salesHt ?? 0) / 100),
            pointRadius: 3,
            borderWidth: 2,
          },
          {
            type: 'bar',
            backgroundColor: palette.getPropertyValue('--design-bar').trim(),
            label: remaining,
            data: periods.map((date) => (byMonth.get(date.toISOString().slice(0, 7))?.unbilledHt ?? 0) / 100),
            maxBarThickness: 36,
          },
        ],
      },
      options: {
        animation: false,
        maintainAspectRatio: false,
        responsive: true,
        locale,
        scales: { y: { beginAtZero: true, ticks: { callback: (value) => (typeof value === 'number' ? formatNumber0(value) : value) } }, x: { grid: { display: false } } },
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: (item) => `${item.dataset.label ?? ''} ${formatNumber0(item.parsed.y ?? 0)}` } } },
      },
    });
    // Canvas series and axis labels follow the same theme tokens as HTML.
    const paint = () => {
      const css = getComputedStyle(el);
      chart.options.color = css.color;
      chart.data.datasets[0]!.borderColor = css.getPropertyValue('--design-accent').trim();
      chart.data.datasets[0]!.backgroundColor = css.getPropertyValue('--design-accent').trim();
      chart.data.datasets[1]!.backgroundColor = css.getPropertyValue('--design-bar').trim();
      for (const scale of Object.values(chart.options.scales ?? {})) {
        if (scale?.ticks) scale.ticks.color = css.color;
        if (scale?.grid) scale.grid.color = css.getPropertyValue('--design-rule').trim();
      }
      chart.update('none');
    };
    paint();
    const observer = new MutationObserver(paint);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    mq?.addEventListener('change', paint);
    return () => {
      mq?.removeEventListener('change', paint);
      observer.disconnect();
      chart.destroy();
    };
  }, [rows, locale, total, remaining, months, today]);
  return (
    <section className="design-panel design-plot">
      <header>
        <h2>{t('salesHt')}</h2>
        <div className="design-ranges">
          {[3, 6, 12].map((n) => (
            <button type="button" key={n} aria-pressed={n === months} onClick={() => setMonths(n)}>
              {t('months', { count: n })}
            </button>
          ))}
        </div>
      </header>
      {pending ? (
        <Loading rows={2} />
      ) : failed ? (
        <ErrorState error={failed.error} onRetry={() => { void sales.refetch(); void orders.refetch(); }} />
      ) : !rows?.length ? (
        <p>{t('noSales')}</p>
      ) : (
        <div className="design-chart">
          <div className="design-chart-key">
            <span>{total}</span>
            <span>{remaining}</span>
          </div>
          <div className="design-canvas">
            <canvas ref={canvas} role="img" aria-label={total + ' / ' + remaining} />
          </div>
          <table className="design-sr">
            <caption>{total}</caption>
            <thead>
              <tr>
                <th>{t('month')}</th>
                <th>{total}</th>
                <th>{remaining}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.month}>
                  <th>{r.month}</th>
                  {/* a month with only one of the two series: the other cell is a dash, not "0,00" */}
                  <td>{r.salesHt === 0 ? '—' : <Money centimes={r.salesHt} />}</td>
                  <td>{r.unbilledHt === 0 ? '—' : <Money centimes={r.unbilledHt} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!pending && !failed && <PlotNote />}
    </section>
  );
}
