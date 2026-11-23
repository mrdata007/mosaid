import { ordersAggregate } from '@erp/contract';
import { Chart, BarController, BarElement, CategoryScale, LinearScale, LineController, LineElement, PointElement, Tooltip } from 'chart.js';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { formatNumber0 } from '../../i18n/format';
import { ErrorState, Loading } from '../../views/states/states';

Chart.register(BarController, BarElement, CategoryScale, LinearScale, LineController, LineElement, PointElement, Tooltip);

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
  const q = useOp(ordersAggregate, {
    rows: 'month',
    cols: null,
    filters: [],
    search: null,
    dateFrom: start.toISOString().slice(0, 10),
    dateTo: today,
  });
  const canvas = useRef<HTMLCanvasElement>(null);
  const locale = i18n.language === 'ar' ? 'ar-MA' : 'fr-MA';
  const rows = q.data?.cells;
  const total = t('salesHt');
  const remaining = t('unbilled');
  useEffect(() => {
    const el = canvas.current;
    if (!el || !rows?.length || !el.getContext('2d')) return;
    const byMonth = new Map(rows.map((row) => [row.rowKey, row]));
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
            data: periods.map((date) => (byMonth.get(date.toISOString().slice(0, 7))?.htCentimes ?? 0) / 100),
            pointRadius: 3,
            borderWidth: 2,
          },
          {
            type: 'bar',
            backgroundColor: palette.getPropertyValue('--design-bar').trim(),
            label: remaining,
            data: periods.map((date) => (byMonth.get(date.toISOString().slice(0, 7))?.toInvoiceHtCentimes ?? 0) / 100),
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
              {t('months', { n })}
            </button>
          ))}
        </div>
      </header>
      {q.isPending ? (
        <Loading rows={2} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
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
                <tr key={r.rowKey}>
                  <th>{r.rowLabel ?? r.rowKey}</th>
                  <td>{r.htCentimes === undefined ? '—' : <Money centimes={r.htCentimes} />}</td>
                  <td>{r.toInvoiceHtCentimes === undefined ? '—' : <Money centimes={r.toInvoiceHtCentimes} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
