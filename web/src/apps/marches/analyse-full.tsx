// Marchés › Analyse, the full picture (1626): Vue d'ensemble, Marché public, Acheteurs et concurrents, Contrats.
// Number first, then a drawing, then the detail. Every figure comes from the server (marches_reco.overview / market /
// contracts); nothing is added up here. A rate the server left out (under 5 decided) is said "trop peu pour un taux".
// Bars keep the one chart colour; green / orange / red are for a status only, always with its word. Amounts TTC.
import {
  marchesRecoContracts,
  marchesRecoMarket,
  marchesRecoOverview,
  RECO_REGIONS,
  type OpOutput,
} from '@erp/contract';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { CURRENCY_LABEL, formatMoney, formatNumber0, isolated } from '../../i18n/format';
import { useLabel } from '../../shell/context';
import { monthLabel } from '../../views/analysis/labels';
import { dateText } from '../../views/form/parse';
import { InfoLabel } from '../../views/info/InfoHint';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import '../../views/status-tabs.css';
import { cutName, gapText, type AnalysePeriod } from './analyse-logic';
import { mk, mt } from './ui';

const ft = (s: string, v?: Record<string, unknown>) => mt(`analyse.full.${s}`, v);
type Overview = OpOutput<typeof marchesRecoOverview>;
type Market = OpOutput<typeof marchesRecoMarket>;
type Contracts = OpOutput<typeof marchesRecoContracts>;

const num = formatNumber0;
/** An amount inside an Arabic sentence keeps its own left-to-right order. */
export const ltr = (s: string) => (i18n.language === 'ar' ? `\u2066${s}\u2069` : s);
export const money = (centimes: number) => ltr(formatMoney(centimes));
/** The big figures: whole dirhams, the unit may go to the next line on a phone (the number never breaks). */
export const dirhams = (centimes: number) => ltr(`${num(Math.round(centimes / 100))} ${CURRENCY_LABEL}`);
const NONE = '—';
const rateText = (n: number | null) => (n === null ? mt('analyse.rate.few') : mt('analyse.rate.pct', { pct: n }));
const daysText = (n: number | null) => (n === null ? NONE : ft('days', { count: n, n: num(n) }));
const natureName = (k: string) => (k === 'inconnue' ? ft('unknown') : mt(`nature.${k}`));

// ---- pieces -------------------------------------------------------------------------------------------------

export function Card({ title, info, children, wide }: { title: string; info?: string; children: ReactNode; wide?: boolean }) {
  return (
    <section className="o-mp-full__card" data-wide={wide || undefined} aria-label={title}>
      <h3 className="o-mp-analyse__cut-title">{info ? <InfoLabel text={title} info={info} /> : title}</h3>
      {children}
    </section>
  );
}

interface TileProps {
  label: string;
  value: ReactNode;
  /** Second line: what the number is about. */
  note?: ReactNode;
  /** The same figure in the period just before: an arrow and the old value. */
  before?: { text: string; dir: -1 | 0 | 1 } | null;
  tone?: 'red' | 'orange';
}
export function Tile({ label, value, note, before, tone }: TileProps) {
  return (
    <li className="o-mp-full__tile" data-tone={tone}>
      <span className="o-mp-full__tile-label">{label}</span>
      <strong className="o-mp-full__tile-value">{value}</strong>
      {note && <span className="o-mp-full__tile-note">{note}</span>}
      {before && (
        <span className="o-mp-full__tile-note">
          <span aria-hidden="true">{before.dir > 0 ? '▲ ' : before.dir < 0 ? '▼ ' : '= '}</span>
          {ft('before', { value: before.text })}
        </span>
      )}
    </li>
  );
}
export const Tiles = ({ children, label }: { children: ReactNode; label: string }) => (
  <ul className="o-mp-full__tiles" aria-label={label}>
    {children}
  </ul>
);
const compare = (now: number | null, was: number | null, text: (n: number) => string): TileProps['before'] =>
  now === null || was === null ? null : { text: text(was), dir: Math.sign(now - was) as -1 | 0 | 1 };

export interface Bar {
  key: string;
  name: string;
  value: number;
  text: string;
  note?: string;
}
/** Named bars, one under the other: the name, the figure, then a bar on the same scale for all. */
export function Bars({ bars, label, max }: { bars: Bar[]; label: string; max?: number }) {
  if (bars.length === 0) return <p className="o-mp-muted">{ft('nothing')}</p>;
  const top = Math.max(1, max ?? 0, ...bars.map((b) => b.value));
  return (
    <ul className="o-mp-full__bars" aria-label={label}>
      {bars.map((b) => (
        <li key={b.key}>
          <span className="o-mp-full__bar-name">{b.name}</span>
          <strong className="o-mp-full__bar-text">{b.text}</strong>
          <span className="o-mp-full__bar" aria-hidden="true">
            <span style={{ inlineSize: `${(b.value / top) * 100}%` }} />
          </span>
          {b.note && <span className="o-mp-full__tile-note">{b.note}</span>}
        </li>
      ))}
    </ul>
  );
}

export interface Column {
  key: string;
  /** Under the column. */
  short: string;
  /** Said above the chart when the column is chosen. */
  title: string;
  value: number;
  text: string;
}
/** Columns over time. A tap (or the keyboard) on a column writes its exact figure above; the last one to start with. */
export function Columns({ columns, label, start = 'last' }: { columns: Column[]; label: string; start?: 'first' | 'last' }) {
  const [picked, setPicked] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const n = columns.length;
  useEffect(() => {
    // the newest month is the one to see: on a phone the row starts scrolled to its end (negative in Arabic)
    const el = box.current;
    if (el && start === 'last') el.scrollLeft = getComputedStyle(el).direction === 'rtl' ? -el.scrollWidth : el.scrollWidth;
  }, [n, start]);
  const on = columns.find((c) => c.key === picked) ?? (start === 'last' ? columns.at(-1) : columns[0]);
  if (!on) return <p className="o-mp-muted">{ft('nothing')}</p>;
  const top = Math.max(1, ...columns.map((c) => c.value));
  return (
    <div className="o-mp-full__chart">
      <p className="o-mp-full__readout" aria-live="polite">
        {on.title} <strong>{on.text}</strong>
      </p>
      <div className="o-mp-full__columns" ref={box} role="group" aria-label={label}>
        {columns.map((c) => (
          <button key={c.key} type="button" className="o-mp-full__column" aria-pressed={c.key === on.key} aria-label={ft('point', { name: c.title, value: c.text })} onClick={() => setPicked(c.key)}>
            <span className="o-mp-full__column-area">
              <span data-zero={c.value === 0 || undefined} style={{ blockSize: `${(c.value / top) * 100}%` }} />
            </span>
            <bdi className="o-mp-full__column-name">{c.short}</bdi>
          </button>
        ))}
      </div>
    </div>
  );
}

/** One chart, several figures to choose from. */
function MonthChart<K extends string>({ title, info, measures, months }: { title: string; info?: string; measures: readonly { key: K; money?: boolean; label?: string }[]; months: readonly ({ month: string } & Record<K, number>)[] }) {
  const [m, setM] = useState(measures[0]!);
  const text = (v: number) => (m.money ? money(v) : num(v));
  return (
    <Card title={title} info={info} wide>
      <div className="o-status-tabs o-mp-full__picks" role="group" aria-label={ft('measure.label')}>
        {measures.map((x) => (
          <button key={x.key} type="button" className="o-status-tabs__chip" aria-pressed={x.key === m.key} onClick={() => setM(x)}>
            {x.label ?? ft(`measure.${x.key}`)}
          </button>
        ))}
      </div>
      <Columns
        label={title}
        columns={months.map((r) => ({ key: r.month, short: `${r.month.slice(5)}/${r.month.slice(2, 4)}`, title: monthLabel(r.month), value: r[m.key], text: text(r[m.key]) }))}
      />
    </Card>
  );
}

export interface Col<R> {
  key: string;
  head: string;
  num?: boolean;
  /** The record's name or number, and the one amount that leads. */
  strong?: boolean;
  cell: (r: R) => ReactNode;
}
/** Lines shown before "Voir les autres". */
const FIRST_ROWS = 8;
/** A table; on a phone each line is a card (first column on top, the others labelled under it). */
export function Table<R>({ title, cols, rows, id, first = FIRST_ROWS }: { title: string; cols: Col<R>[]; rows: readonly R[]; id: (r: R) => string; first?: number }) {
  const [all, setAll] = useState(false);
  if (rows.length === 0) return <p className="o-mp-muted">{ft('nothing')}</p>;
  const shown = all ? rows : rows.slice(0, first);
  return (
    <>
    <div className="o-list__scroll o-mp-full__scroll" tabIndex={0} role="region" aria-label={title}>
      <table className="o-list o-mp-full__table" role="table" aria-label={title}>
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c.key} className={`o-list__head${c.num ? ' o-mp-num' : ''}`}>
                {c.head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={id(r)} className="o-list__row" role="row">
              {cols.map((c, i) => (
                <td key={c.key} className={`o-list__cell${c.num ? ' o-mp-num' : ''}`} data-strong={c.strong || undefined} role="cell" data-label={i === 0 ? undefined : c.head}>
                  {c.cell(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    {shown.length < rows.length && (
      <button type="button" className="o-btn o-btn--link o-mp-full__more" onClick={() => setAll(true)}>
        {ft('more', { n: num(rows.length - shown.length) })}
      </button>
    )}
    </>
  );
}

const Source = ({ text }: { text: string }) => {
  const label = useLabel();
  return (
    <p className="o-mp-reco__standing">
      <InfoLabel text={label(mk('analyse.standingLabel'))} info={text} />
    </p>
  );
};
const Span = ({ from, to }: { from: string; to: string }) => <p className="o-mp-muted">{ft('span', { from: dateText(from), to: dateText(to) })}</p>;

type Activity = Overview['natures'][number];
const activityCols = <R extends Activity>(first: Col<R>, extra: Col<R>[] = []): Col<R>[] => [
  { ...first, strong: true },
  { key: 'followed', head: ft('measure.followed'), num: true, cell: (r) => num(r.followed) },
  { key: 'submitted', head: ft('measure.submitted'), num: true, cell: (r) => num(r.submitted) },
  { key: 'won', head: ft('measure.won'), num: true, cell: (r) => num(r.won) },
  { key: 'lost', head: ft('measure.lost'), num: true, cell: (r) => num(r.lost) },
  { key: 'rate', head: ft('rate'), num: true, cell: (r) => isolated(rateText(r.ratePct)) },
  { key: 'wonCentimes', head: ft('measure.wonCentimes'), num: true, strong: true, cell: (r) => money(r.wonCentimes) },
  ...extra,
];

// ---- Vue d'ensemble -----------------------------------------------------------------------------------------

export function OverviewTab({ period }: { period: AnalysePeriod }) {
  const q = useOp(marchesRecoOverview, period, { keepPrevious: true });
  if (q.isPending) return <Loading rows={6} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const v = q.data;
  const { current: c, previous: p, open: o, cautions: g, funnel: f, speed: s } = v;
  if (c.followed + c.submitted + c.won + c.lost + p.won + p.lost + o.preparing + o.waiting + g.blockedCount === 0) return <Empty title={ft('emptyOverview')} />;
  return (
    <div className="o-mp-full">
      <Span from={v.from} to={v.to} />
      <Tiles label={ft('results')}>
        <Tile label={ft('rate')} value={isolated(rateText(c.ratePct))} note={ft('wonOf', { won: num(c.won), total: num(c.won + c.lost) })} before={compare(c.ratePct, p.ratePct, (v) => isolated(rateText(v)))} />
        <Tile label={ft('measure.wonCentimes')} value={dirhams(c.wonCentimes)} before={compare(c.wonCentimes, p.wonCentimes, dirhams)} />
        <Tile label={ft('lostMoney')} value={dirhams(c.lostCentimes)} before={compare(c.lostCentimes, p.lostCentimes, dirhams)} />
        <Tile label={ft('measure.submitted')} value={num(c.submitted)} before={compare(c.submitted, p.submitted, num)} />
        <Tile label={ft('measure.followed')} value={num(c.followed)} before={compare(c.followed, p.followed, num)} />
      </Tiles>
      {c.unknownAmounts > 0 && <p className="o-mp-muted">{ft('unknownAmounts', { n: num(c.unknownAmounts) })}</p>}

      <Card title={ft('today')} wide>
        <Tiles label={ft('today')}>
          <Tile label={ft('preparing')} value={num(o.preparing)} note={ft('estimated', { value: dirhams(o.preparingEstimateCentimes) })} />
          <Tile label={ft('waiting')} value={num(o.waiting)} note={ft('offered', { value: dirhams(o.waitingBidCentimes) })} />
          <Tile label={ft('blocked')} value={dirhams(g.blockedCentimes)} note={ft('cautionCount', { n: num(g.blockedCount) })} />
          {g.overdueCount > 0 && <Tile tone="red" label={ft('overdue')} value={dirhams(g.overdueCentimes)} note={ft('cautionCount', { n: num(g.overdueCount) })} />}
          {g.toSetUpCentimes > 0 && <Tile label={ft('toSetUp')} value={dirhams(g.toSetUpCentimes)} />}
        </Tiles>
      </Card>

      <MonthChart title={ft('perMonth')} months={v.months} measures={[{ key: 'submitted' }, { key: 'won' }, { key: 'lost' }, { key: 'wonCentimes', money: true }, { key: 'followed' }]} />

      <Card title={ft('funnel.title')} info={ft('funnel.info')}>
        <Bars
          label={ft('funnel.title')}
          max={f.followed}
          bars={(['followed', 'go', 'submitted', 'won'] as const).map((k) => ({ key: k, name: ft(`funnel.${k}`), value: f[k], text: num(f[k]) }))}
        />
        <p className="o-mp-muted">{ft('funnel.out', { lost: num(f.lost), noGo: num(f.noGo), cancelled: num(f.cancelled) })}</p>
      </Card>
      <Card title={ft('weeks.title')} info={ft('weeks.info')}>
        <Columns start="first" label={ft('weeks.title')} columns={v.weeks.map((w) => ({ key: w.from, short: dateText(w.from).slice(0, 5), title: ft('weeks.of', { date: dateText(w.from) }), value: w.count, text: num(w.count) }))} />
      </Card>

      <Card title={ft('speed.title')} info={ft('speed.info')} wide>
        <Tiles label={ft('speed.title')}>
          <Tile label={ft('speed.toFile')} value={daysText(s.toFileDays)} />
          <Tile label={ft('speed.beforeDeadline')} value={daysText(s.beforeDeadlineDays)} />
          <Tile label={ft('speed.toResult')} value={daysText(s.toResultDays)} />
        </Tiles>
      </Card>

      <Card title={ft('byNature')} wide>
        <Table title={ft('byNature')} rows={v.natures} id={(r) => r.key} cols={activityCols({ key: 'key', head: mt('analyse.history.col.nature'), cell: (r) => natureName(r.key) })} />
      </Card>
      <Card title={ft('team.title')} info={ft('team.info')} wide>
        <Table
          title={ft('team.title')}
          rows={v.team}
          id={(r) => r.key}
          cols={activityCols<Overview['team'][number]>({ key: 'key', head: ft('team.person'), cell: (r) => r.key || ft('team.nobody') }, [{ key: 'openNow', head: ft('team.openNow'), num: true, cell: (r) => num(r.openNow) }])}
        />
      </Card>

      <Card title={ft('cautions.byKind')}>
        <Bars label={ft('cautions.byKind')} bars={g.kinds.map((x) => ({ key: x.key, name: mt(`guaranteeKind.${x.key}`), value: x.centimes, text: money(x.centimes), note: ft('cautionCount', { n: num(x.count) }) }))} />
      </Card>
      <Card title={ft('cautions.byBank')}>
        <Bars label={ft('cautions.byBank')} bars={g.banks.map((x) => ({ key: x.key, name: x.key || ft('cautions.noBank'), value: x.centimes, text: money(x.centimes), note: ft('cautionCount', { n: num(x.count) }) }))} />
      </Card>

      <Card title={ft('last.title')} wide>
        <ResultsTable rows={v.results} />
      </Card>
      <Source text={ft('sourceOverview')} />
    </div>
  );
}

function ResultsTable({ rows }: { rows: Overview['results'] }) {
  // TTC is said on top of the page: only an amount HT is marked
  const price = (c: number | null, basis: Overview['results'][number]['basis']) => (c === null ? NONE : basis === 'ht' ? `${money(c)} ${mt('analyse.price.basis.ht')}` : money(c));
  return (
    <Table
      title={ft('last.title')}
      rows={rows}
      id={(r) => `${r.source}-${r.id}`}
      cols={[
        {
          key: 'object',
          strong: true,
          head: mt('analyse.history.col.object'),
          cell: (r) => (r.source === 'tender' ? <Link to={`/a/marches/appels-offres/${r.id}`}>{r.object}</Link> : r.object),
        },
        { key: 'result', head: mt('analyse.history.col.result'), cell: (r) => <span className="o-mp-chip" data-tone={r.result === 'gagne' ? 'green' : 'grey'}>{mt(`analyse.history.result.${r.result}`)}</span> },
        { key: 'date', head: mt('analyse.history.col.date'), cell: (r) => <bdi dir="ltr">{dateText(r.decidedOn)}</bdi> },
        { key: 'buyer', head: mt('analyse.history.col.buyer'), cell: (r) => r.buyerName },
        { key: 'ours', head: mt('analyse.history.col.ours'), num: true, strong: true, cell: (r) => price(r.ourCentimes, r.basis) },
        { key: 'winner', head: ft('last.winnerPrice'), num: true, cell: (r) => price(r.winnerCentimes, r.basis) },
        { key: 'gap', head: mt('analyse.price.col.gap'), num: true, cell: (r) => (r.gapPct === null ? NONE : gapText(r.gapPct)) },
        { key: 'rank', head: ft('last.rank'), num: true, cell: (r) => (r.ourRank === null ? NONE : num(r.ourRank)) },
        { key: 'who', head: ft('last.winner'), cell: (r) => r.winnerName ?? NONE },
        { key: 'why', head: ft('last.why'), cell: (r) => r.lostReason ?? NONE },
      ]}
    />
  );
}

// ---- Acheteurs et concurrents -------------------------------------------------------------------------------

const GAPS = ['under', 'to2', 'to5', 'to10', 'to20', 'over20'] as const;

export function BuyersTab({ period }: { period: AnalysePeriod }) {
  const q = useOp(marchesRecoOverview, period, { keepPrevious: true });
  if (q.isPending) return <Loading rows={6} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const v = q.data;
  if (v.buyers.length === 0) return <Empty title={ft('emptyBuyers')} />;
  const compared = GAPS.some((k) => v.gaps[k] > 0);
  return (
    <div className="o-mp-full">
      <Span from={v.from} to={v.to} />
      <Card title={ft('gaps.title')} info={ft('gaps.info')}>
        {compared ? <Bars label={ft('gaps.title')} bars={GAPS.map((k) => ({ key: k, name: ft(`gaps.${k}`), value: v.gaps[k], text: num(v.gaps[k]) }))} /> : <p className="o-mp-muted">{ft('gaps.none')}</p>}
        {v.second > 0 && <p>{ft('gaps.second', { n: num(v.second) })}</p>}
      </Card>
      <Card title={ft('rivals.top')}>
        <Bars label={ft('rivals.top')} bars={v.rivals.slice(0, 6).map((r) => ({ key: r.name, name: r.name, value: r.count, text: num(r.count) }))} />
      </Card>
      <Card title={ft('rivals.title')} info={ft('rivals.info')} wide>
        <Table
          title={ft('rivals.title')}
          rows={v.rivals}
          id={(r) => r.name}
          cols={[
            { key: 'name', strong: true, head: ft('rivals.name'), cell: (r) => r.name },
            { key: 'count', head: ft('rivals.count'), num: true, cell: (r) => num(r.count) },
            { key: 'total', head: ft('rivals.total'), num: true, strong: true, cell: (r) => money(r.totalCentimes) },
            { key: 'gap', head: ft('rivals.gap'), num: true, cell: (r) => (r.medianGapPct === null ? NONE : gapText(r.medianGapPct)) },
            { key: 'last', head: ft('lastOn'), cell: (r) => <bdi dir="ltr">{dateText(r.lastOn)}</bdi> },
          ]}
        />
      </Card>
      <Card title={ft('buyers.title')} wide>
        {v.buyersTotal > v.buyers.length && <p className="o-mp-muted">{ft('shown', { n: num(v.buyers.length), total: num(v.buyersTotal) })}</p>}
        <Table
          title={ft('buyers.title')}
          rows={v.buyers}
          id={(r) => r.key}
          cols={activityCols<Overview['buyers'][number]>({ key: 'key', head: mt('analyse.history.col.buyer'), cell: (r) => r.key }, [{ key: 'last', head: ft('lastOn'), cell: (r) => <bdi dir="ltr">{dateText(r.lastOn)}</bdi> }])}
        />
      </Card>
      <Source text={ft('sourceOverview')} />
    </div>
  );
}

// ---- Marché public ------------------------------------------------------------------------------------------

type MarketCut = Market['natures'][number];
// read at render: the names follow the screen's language, like the Zones picker's
const regionName = (code: string) => {
  const r = RECO_REGIONS.find((x) => x.code === code);
  return r ? mt(`configRegion.${r.code}`, { defaultValue: r.name }) : ft('market.noRegion');
};
const cutBars = (cuts: readonly MarketCut[], name: (k: string) => string): Bar[] =>
  cuts.map((c) => ({ key: c.key, name: name(c.key), value: c.count, text: num(c.count), note: ft('market.cutNote', { open: num(c.open), followed: num(c.followed) }) }));

export function MarketTab({ period }: { period: AnalysePeriod }) {
  const q = useOp(marchesRecoMarket, period, { keepPrevious: true });
  if (q.isPending) return <Loading rows={6} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const v = q.data;
  if (v.total === 0) return <Empty title={ft('emptyMarket')} />;
  return (
    <div className="o-mp-full">
      <Span from={v.from} to={v.to} />
      <Tiles label={ft('market.title')}>
        <Tile label={ft('market.total')} value={num(v.total)} note={ft('market.estimate', { value: dirhams(v.estimateCentimes) })} />
        <Tile label={ft('market.open')} value={num(v.open)} note={ft('market.closingWeek', { n: num(v.closingWeek) })} />
        <Tile label={ft('market.followed')} value={num(v.followed)} />
        <Tile label={ft('market.median')} value={v.medianEstimateCentimes === null ? NONE : dirhams(v.medianEstimateCentimes)} />
        <Tile label={ft('market.daysToBid')} value={daysText(v.medianDaysToBid)} />
      </Tiles>
      {v.withoutEstimate > 0 && <p className="o-mp-muted">{ft('market.withoutEstimate', { n: num(v.withoutEstimate) })}</p>}
      <MonthChart title={ft('market.perMonth')} months={v.months} measures={[{ key: 'count' }, { key: 'estimateCentimes', money: true }, { key: 'followed', label: ft('market.followed') }]} />
      <Card title={ft('market.regions')} info={ft('market.regionsInfo')}>
        <Bars label={ft('market.regions')} bars={cutBars(v.regions, regionName)} />
      </Card>
      <Card title={ft('market.bands')}>
        <Bars label={ft('market.bands')} bars={cutBars(v.bands, (k) => (k === 'inconnue' ? mt('analyse.key.bandUnknown') : mt(`reco.band.${k}`)))} />
      </Card>
      <Card title={ft('market.natures')}>
        <Bars label={ft('market.natures')} bars={cutBars(v.natures, natureName)} />
      </Card>
      <Card title={ft('market.procedures')}>
        <Bars label={ft('market.procedures')} bars={cutBars(v.procedures, (k) => cutName('procedure', k))} />
      </Card>
      <Card title={ft('market.buyers')} wide>
        {v.buyersTotal > v.buyers.length && <p className="o-mp-muted">{ft('shown', { n: num(v.buyers.length), total: num(v.buyersTotal) })}</p>}
        <Table
          title={ft('market.buyers')}
          rows={v.buyers}
          id={(r) => r.key}
          cols={[
            { key: 'key', strong: true, head: mt('analyse.history.col.buyer'), cell: (r) => r.key },
            { key: 'count', head: ft('measure.count'), num: true, cell: (r) => num(r.count) },
            { key: 'open', head: ft('market.open'), num: true, cell: (r) => num(r.open) },
            { key: 'followed', head: ft('market.followed'), num: true, cell: (r) => num(r.followed) },
            { key: 'est', head: ft('measure.estimateCentimes'), num: true, strong: true, cell: (r) => money(r.estimateCentimes) },
          ]}
        />
      </Card>
      <Source text={ft('sourceMarket')} />
    </div>
  );
}

// ---- Contrats -----------------------------------------------------------------------------------------------

const billedPct = (r: { currentCentimes: number; billedCentimes: number }) => (r.currentCentimes > 0 ? Math.round((100 * r.billedCentimes) / r.currentCentimes) : 0);

export function ContractsTab() {
  const q = useOp(marchesRecoContracts, {});
  if (q.isPending) return <Loading rows={6} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const v: Contracts = q.data;
  if (v.total === 0) return <Empty title={ft('emptyContracts')} />;
  const p = v.payments;
  return (
    <div className="o-mp-full">
      <Tiles label={ft('contracts.title')}>
        <Tile label={ft('contracts.running')} value={num(v.running)} note={ft('contracts.outOf', { n: num(v.total) })} />
        <Tile label={ft('contracts.value')} value={dirhams(v.runningCentimes)} />
        <Tile label={ft('contracts.billed')} value={dirhams(v.runningBilledCentimes)} note={mt('analyse.rate.pct', { pct: billedPct({ currentCentimes: v.runningCentimes, billedCentimes: v.runningBilledCentimes }) })} />
        <Tile label={ft('contracts.amendments')} value={dirhams(v.amendmentsCentimes)} />
        <Tile tone={v.lateCount > 0 ? 'red' : undefined} label={ft('contracts.late')} value={num(v.lateCount)} note={v.lateCount > 0 ? ft('worst', { count: v.worstLateDays, n: num(v.worstLateDays) }) : null} />
      </Tiles>
      <Card title={ft('payments.title')} wide>
        <Tiles label={ft('payments.title')}>
          <Tile label={ft('payments.waiting')} value={dirhams(p.waitingCentimes)} note={ft('payments.count', { n: num(p.waitingCount) })} />
          <Tile tone={p.lateCount > 0 ? 'red' : undefined} label={ft('payments.late')} value={dirhams(p.lateCentimes)} note={p.lateCount > 0 ? ft('worst', { count: p.worstLateDays, n: num(p.worstLateDays) }) : null} />
          <Tile label={ft('payments.interest')} value={dirhams(p.interestCentimes)} />
          <Tile label={ft('payments.days')} value={daysText(p.medianDaysToPay)} />
        </Tiles>
      </Card>
      <Card title={ft('contracts.statuses')}>
        <Bars label={ft('contracts.statuses')} bars={v.statuses.map((s) => ({ key: s.key, name: mt(`contractStatus.${s.key}`), value: s.count, text: num(s.count), note: money(s.centimes) }))} />
      </Card>
      <Card title={ft('contracts.progress')} info={ft('contracts.progressInfo')}>
        <Bars label={ft('contracts.progress')} max={100} bars={v.rows.slice(0, 8).map((r) => ({ key: r.id, name: `${r.number} · ${r.object}`, value: Math.min(100, billedPct(r)), text: mt('analyse.rate.pct', { pct: billedPct(r) }) }))} />
      </Card>
      <Card title={ft('contracts.list')} wide>
        {v.total > v.rows.length && <p className="o-mp-muted">{ft('shown', { n: num(v.rows.length), total: num(v.total) })}</p>}
        <Table
          title={ft('contracts.list')}
          rows={v.rows}
          id={(r) => r.id}
          cols={[
            { key: 'number', strong: true, head: ft('contracts.number'), cell: (r) => <Link to={`/a/marches/contrats/${r.id}`}>{r.number}</Link> },
            { key: 'object', head: mt('analyse.history.col.object'), cell: (r) => r.object },
            { key: 'customer', head: ft('contracts.customer'), cell: (r) => r.customerName },
            { key: 'status', head: ft('contracts.status'), cell: (r) => mt(`contractStatus.${r.status}`) },
            { key: 'initial', head: ft('contracts.initial'), num: true, cell: (r) => money(r.initialCentimes) },
            { key: 'current', head: ft('contracts.current'), num: true, strong: true, cell: (r) => money(r.currentCentimes) },
            { key: 'billed', head: ft('contracts.billed'), num: true, cell: (r) => money(r.billedCentimes) },
            { key: 'end', head: ft('contracts.end'), cell: (r) => (r.plannedEnd ? <bdi dir="ltr">{dateText(r.plannedEnd)}</bdi> : NONE) },
            { key: 'late', head: ft('contracts.lateDays'), num: true, cell: (r) => (r.daysLate > 0 ? <span className="o-mp-chip" data-tone="red">{daysText(r.daysLate)}</span> : NONE) },
          ]}
        />
      </Card>
      <Source text={ft('sourceContracts')} />
    </div>
  );
}
