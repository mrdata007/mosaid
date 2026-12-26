// Graph (plan W14; catalogue G-19, V-01-graph): the aggregate op drawn with Chart.js (MIT), its own lazy
// chunk (never in the first load). Bars by default, x = the group-by facet's dimension or the definition's
// default (Client), one measure (Total). Every value is the database's sum; sorting and the axis format
// are presentation only.
// The views catalogue first (i18n/index.ts): this engine's chunk loads it.
import '../../i18n/ns/views';
import type { OpInput } from '@erp/contract';
import {
  ArcElement,
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  Legend,
  LinearScale,
  LineController,
  LineElement,
  PieController,
  PointElement,
  Tooltip,
  type ChartConfiguration,
} from 'chart.js';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { activeFilters } from '../search/model';
import { formatMoney, formatNumber2 } from '../../i18n/format';
import { useAction } from '../../shell/ActionPage';
import { useMediaQuery } from '../../styles/useMediaQuery';
import { useLabel, type ViewProps } from '../../shell/context';
import { NotApplied } from '../analysis/NotApplied';
import { aggregateQuery } from '../analysis/query';
import { useDimensionLabel } from '../analysis/labels';
import type { AggregateViewDef, MeasureId } from '../analysis/types';
import { Dropdown } from '../Dropdown';
import { BarChartIcon, CheckIcon, LineChartIcon, PieChartIcon, SortAscIcon, SortDescIcon, StackIcon } from '../icons';
import { MeasuresMenu } from '../pivot/PivotView';
import { PageTitle } from '../../apps/page-title';
import { showStubs } from '../replica';
import { Empty, ErrorState, Loading } from '../states/states';
import { ViewControlPanel } from '../ViewControlPanel';
import { sliceColours } from './slices';
import '../pivot/pivot.css';
import './graph.css';

Chart.register(BarController, BarElement, LineController, LineElement, PointElement, PieController, ArcElement, CategoryScale, LinearScale, Legend, Tooltip);

type Mode = 'bar' | 'line' | 'pie';
interface Cell {
  rowKey: string | null;
  rowLabel: string | null;
  count: number;
  htCentimes: number;
  vatCentimes: number;
  ttcCentimes: number;
  toInvoiceHtCentimes?: number;
}

/** Axis ticks and tooltips: the money as everywhere, "12 000,00 DH". The replica keeps the reference's "14,00M" / "500,00k". */
export function tickLabel(measure: MeasureId, v: number): string {
  if (measure === 'count') return String(v);
  if (!showStubs()) return formatMoney(Math.round(v));
  const dh = v / 100;
  const abs = Math.abs(dh);
  if (abs >= 1e6) return `${formatNumber2(dh / 1e6)}M`;
  if (abs >= 1e3) return `${formatNumber2(dh / 1e3)}k`;
  return formatNumber2(dh);
}

/** Colours read from the CSS roles (brand-map.css), so no colour is written in this file. */
function cssVar(el: Element, name: string): string {
  return getComputedStyle(el).getPropertyValue(name).trim();
}

export function GraphView({ action }: ViewProps) {
  const def = action.graph;
  const { t } = useTranslation('shell');
  const label = useLabel();
  if (!def) return null;
  // a figure no op gives yet: the pilot build says "not built" (the replica build draws the chrome, no data)
  if (def.stub && !showStubs()) return <div className="o-content" data-screen-stub=""><PageTitle>{label(action.titleKey)}</PageTitle><Empty help={t('notBuilt')} /></div>;
  return <GraphScreen def={def} />;
}

function GraphScreen({ def }: { def: AggregateViewDef }) {
  const { t } = useTranslation('views');
  const a = useAction();
  const lbl = useLabel();
  const dimLabel = useDimensionLabel(def);
  const [mode, setMode] = useState<Mode>(def.graph?.mode ?? 'bar');
  const [stacked, setStacked] = useState(true);
  // undefined = nothing chosen yet: the screen's own order
  const [picked, setOrder] = useState<'asc' | 'desc' | null>();
  const [measure, setMeasure] = useState<MeasureId>(def.defaultMeasure);
  const dim = a.state.groupBy.map((g) => def.groupByDimension[g]).find((d) => d !== undefined) ?? def.defaultRows;
  // names come largest first; dates keep the calendar's order (the replica build keeps the server's)
  const order = picked !== undefined ? picked : (def.graph?.order ?? (showStubs() || /month|year|date/i.test(dim) ? null : 'desc'));
  const { unapplied, ...input } = aggregateQuery(def, a.state);
  const q = useOp(def.op, { rows: dim, cols: null, ...input } as OpInput<typeof def.op>, { keepPrevious: true, enabled: !def.stub });
  const answer = q.data as { cells: Cell[]; truncated: boolean } | undefined;
  const canvas = useRef<HTMLCanvasElement>(null);
  const phone = useMediaQuery('(width < 48em)');
  const measureLabel = lbl(def.measures.find((m) => m.id === measure)?.labelKey ?? def.measures[0]!.labelKey);
  const dimName = lbl(def.dimensions.find((d) => d.id === dim)!.labelKey);

  const cells = answer ? [...answer.cells] : [];
  const valueOf = (c: Cell) => c[measure] ?? 0;
  if (order) cells.sort((x, y) => (valueOf(x) - valueOf(y)) * (order === 'asc' ? 1 : -1));
  const labels = cells.map((c) => dimLabel(dim, c.rowKey, c.rowLabel));
  const values = cells.map(valueOf);
  const filters = activeFilters(def.search, a.state);
  const period = def.search.filters.find(f => f.id === 'date')?.options?.find(o => filters.includes('date:' + o.id));
  const single = dim === 'month' && values.length === 1 && mode === 'line';
  const bars = mode === 'bar' && (dim === 'salesperson' || dim === 'customer');
  const max = values.reduce((n, v) => Math.max(n, Math.abs(v)), 1);
  const amount = (v: number) => measure === 'count' ? <bdi>{v}</bdi> : <Money centimes={v} />;
  const dataKey = JSON.stringify([labels, values, mode, stacked, measure, dim]);
  // the canvas keeps the colours it was drawn with: drawn again when the theme changes
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme);
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(document.documentElement.dataset.theme));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const el = canvas.current;
    if (!el || values.length === 0) return;
    const color = cssVar(el, '--o-color-chart');
    const grid = cssVar(el, '--o-color-chart-grid');
    const text = cssVar(el, '--o-color-text');
    const font = { family: cssVar(el, '--o-font') };
    // a pie has a colour per slice (the legend names them), with a hairline of the page between two
    const paint =
      mode === 'pie'
        ? { backgroundColor: sliceColours(values.length, (name) => cssVar(el, name)), borderColor: cssVar(el, '--o-color-surface'), borderWidth: values.length > 200 ? 0 : 1 }
        : { backgroundColor: color, borderColor: color };
    const config: ChartConfiguration = {
      type: mode,
      data: { labels, datasets: [{ label: measureLabel, data: values, ...paint }] },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: {
          legend: { position: 'top', labels: { color: text, font } },
          tooltip: { callbacks: { label: (ctx) => t('analysis.chart.tooltip', { measure: measureLabel, value: tickLabel(measure, Number(ctx.raw)) }) } },
        },
        scales:
          mode === 'pie'
            ? {}
            : {
                x: { stacked, grid: { color: grid }, ticks: { color: text, font, maxRotation: 45, minRotation: 45, autoSkip: false }, title: { display: true, text: dimName, color: text, font } },
                y: { stacked, beginAtZero: true, grid: { color: grid }, ticks: { color: text, font, callback: (v) => tickLabel(measure, Number(v)) } },
              },
      },
    };
    const chart = new Chart(el, config);
    return () => chart.destroy();
    // the chart is rebuilt when what it shows changes (dataKey) or the theme does, not on every render
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [dataKey, theme]);

  let body;
  // stub: the chart area stays blank (no op, no number)
  if (def.stub) body = <div className="o-graph" data-stub="true" />;
  else if (q.isPending) body = <Loading rows={4} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (!values.length && a.app.id === 'achats' && period) body = (
    <div className="o-graph-summary">
      <strong>{t('emptyMonth', { period: period.label })}</strong>
      <button type="button" className="o-btn o-btn--secondary"
        onClick={() => a.setState({ ...a.state, filters: filters.filter(f => !f.startsWith('date:')), page: 1 })}>{t('resetMonth')}</button>
    </div>
  );
  else if (single) body = (
    <div className="o-graph-summary" aria-live="polite">
      <span>{t('analysis.chart.singleMonth', { measure: measureLabel, month: labels[0] })}</span>
      <strong>{amount(values[0]!)}</strong>
    </div>
  );
  else if (bars && values.length && values.every(v => v >= 0)) body = (
    <figure className="o-graph-bars" data-vertical={dim === 'salesperson' && values.length <= 6 || undefined}>
      <figcaption>{measureLabel}</figcaption>
      <ul>
        {values.map((v, i) => (
          <li key={i} style={{ '--share': v / max } as React.CSSProperties}>
            <bdi>{labels[i]}</bdi>
            <span aria-hidden="true" style={{ '--bar': (v / max * 100) + '%' } as React.CSSProperties} />
            <strong>{amount(v)}</strong>
          </li>
        ))}
      </ul>
    </figure>
  );
  else if (values.length === 0) body = <Empty title={t('analysis.chart.empty')} />;
  else
    body = (
      <div className="o-graph" aria-busy={q.isPlaceholderData || undefined}>
        <canvas ref={canvas} role="img" aria-label={t('analysis.chart.label')} />
      </div>
    );

  // chart options only where there is a chart to change (the replica stub keeps the reference's chrome)
  const hasChart = def.stub || (!single && values.length > 0);
  type Option = { on: boolean; label: string; short: string; icon: ReactNode; pick: () => void; radio?: true };
  const kind = (m: Mode, icon: ReactNode): Option => ({ on: mode === m, label: t(`analysis.chart.${m}`), short: t(`analysis.chart.short.${m}`), icon, pick: () => setMode(m), radio: true });
  const sort = (o: 'asc' | 'desc', icon: ReactNode): Option => ({ on: order === o, label: t(`analysis.chart.${o}`), short: t(`analysis.chart.short.${o}`), icon, pick: () => setOrder(order === o ? null : o) });
  // V-15: a pie has no stacked and no sort buttons
  const groups: Option[][] = [
    [kind('bar', <BarChartIcon />), kind('line', <LineChartIcon />), kind('pie', <PieChartIcon />)],
    ...(mode === 'pie' ? [] : [[{ on: stacked, label: t('analysis.chart.stacked'), short: t('analysis.chart.short.stacked'), icon: <StackIcon />, pick: () => setStacked(!stacked) }], [sort('desc', <SortDescIcon />), sort('asc', <SortAscIcon />)]]),
  ];

  return (
    <div className="o-view o-graph-view">
      <ViewControlPanel search={def.search} prefsKey={def.prefsKey} showNew={!showStubs()} />
      <div className="o-content o-analysis-content o-graph-content">
        <div className="o-analysis__toolbar">
          <MeasuresMenu def={def} measures={[measure]} multi={false} onChange={(m) => setMeasure(m[0] ?? def.defaultMeasure)} />
          {showStubs() && (
            <button type="button" className="o-btn o-btn--secondary" aria-disabled="true">
              {t('analysis.insertSheet')}
            </button>
          )}
          {hasChart && phone && (
            // on a phone: one worded menu instead of six icons on two rows
            <Dropdown buttonClassName="o-btn o-btn--secondary o-caret" menuClassName="o-menu" button={t('analysis.chart.options')}>
              {(close) =>
                groups.map((group, i) => (
                  <div key={i} role="group">
                    {i > 0 && <hr className="o-menu__sep" />}
                    {group.map((o) => (
                      <button key={o.label} type="button" role={o.radio ? 'menuitemradio' : 'menuitemcheckbox'} aria-checked={o.on} className="o-menu__item o-menu__item--check" onClick={() => { o.pick(); close(); }}>
                        {o.on && <CheckIcon className="o-menu__check" />}
                        {o.label}
                      </button>
                    ))}
                  </div>
                ))
              }
            </Dropdown>
          )}
          {hasChart && !phone && groups.map((group, i) => (
            <span key={i} className="o-analysis__group">
              {group.map((o) => (
                <button key={o.label} type="button" className="o-btn o-btn--secondary o-analysis__icon o-graph__icon" aria-pressed={o.on} aria-label={o.label} title={o.label} onClick={o.pick}>
                  {o.icon}
                  <span>{o.short}</span>
                </button>
              ))}
            </span>
          ))}
        </div>
        <NotApplied def={def.search} ids={unapplied} />
        {answer?.truncated && <p className="o-not-applied">{t('analysis.truncated')}</p>}
        {body}
      </div>
    </div>
  );
}
