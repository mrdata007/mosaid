// Pivot (plan W14; catalogue G-18, V-01-pivot): the action's aggregate op drawn as a table. One level per
// axis (the op groups by one row dimension and one column dimension). Every number is the database's:
// the cross cells (rows x cols), the row totals (rows only), the column totals (cols only) and the grand
// total each come from their own call; nothing is added up here.
// The views catalogue first (i18n/index.ts): this engine's chunk loads it.
import '../../i18n/ns/views';
import type { OpInput } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { formatNumber0 } from '../../i18n/format';
import { Money } from '../../i18n/Money';
import { useAction } from '../../shell/ActionPage';
import { useLabel, type ViewProps } from '../../shell/context';
import { NotApplied } from '../analysis/NotApplied';
import { aggregateQuery } from '../analysis/query';
import type { AggregateViewDef, MeasureDef, MeasureId } from '../analysis/types';
import { useDimensionLabel } from '../analysis/labels';
import { Dropdown } from '../Dropdown';
import { CheckIcon, DownloadIcon, ExpandIcon, PlusBoxIcon, SwapIcon } from '../icons';
import { PageTitle } from '../../apps/page-title';
import { showStubs } from '../replica';
import { Empty, ErrorState, Loading } from '../states/states';
import { ViewControlPanel } from '../ViewControlPanel';
import './pivot.css';

interface Cell {
  rowKey: string | null;
  rowLabel: string | null;
  colKey: string | null;
  colLabel: string | null;
  count: number;
  htCentimes: number;
  vatCentimes: number;
  ttcCentimes: number;
  toInvoiceHtCentimes?: number;
}
interface Answer {
  cells: Cell[];
  truncated: boolean;
  totals: Omit<Cell, 'rowKey' | 'rowLabel' | 'colKey' | 'colLabel'>;
}

export function PivotView({ action }: ViewProps) {
  const def = action.pivot;
  const { t } = useTranslation('shell');
  const label = useLabel();
  if (!def) return null;
  if (def.stub && !showStubs()) return <div className="o-content" data-screen-stub=""><PageTitle>{label(action.titleKey)}</PageTitle><Empty help={t('notBuilt')} /></div>;
  return <PivotScreen def={def} />;
}

/** A count is a plain number; every other measure is money in centimes, shown with its currency ("DH", like the graph total). */
function measureValue(m: MeasureId, v: number) {
  return m === 'count' ? formatNumber0(v) : <Money centimes={v} />;
}

type Input = Omit<ReturnType<typeof aggregateQuery>, 'unapplied'>;

/** One aggregate call; rows null = not needed (disabled); a stub definition never asks. */
function useAggregate(def: AggregateViewDef, rows: string | null, cols: string | null, input: Input, enabled = true) {
  return useOp(def.op, { rows: rows ?? def.defaultRows, cols, ...input } as OpInput<typeof def.op>, { enabled: enabled && rows !== null && !def.stub });
}

/** The dimension menu of a closed header (G-18: the Regrouper par options, then the custom group stub). */
function DimensionMenu({ def, label, onPick, exclude }: { def: AggregateViewDef; label: string; onPick: (dim: string) => void; exclude: string | null }) {
  const { t } = useTranslation('views');
  const lbl = useLabel();
  return (
    <Dropdown
      label={t('analysis.expand', { label })}
      buttonClassName="o-pivot__header-btn"
      menuClassName="o-menu"
      button={
        <>
          <PlusBoxIcon className="o-pivot__box" />
          {label}
        </>
      }
    >
      {(close) => (
        <>
          {def.dimensions
            .filter((d) => d.id !== exclude)
            .map((d) => (
              <button
                key={d.id}
                type="button"
                role="menuitem"
                className="o-menu__item"
                onClick={() => {
                  close();
                  onPick(d.id);
                }}
              >
                {lbl(d.labelKey)}
              </button>
            ))}
          {showStubs() && (
            <>
              <hr className="o-menu__sep" />
              <span role="menuitem" aria-disabled="true" className="o-menu__item">
                {t('analysis.customGroup')}
              </span>
            </>
          )}
        </>
      )}
    </Dropdown>
  );
}

export function MeasuresMenu({ def, measures, onChange, multi }: { def: AggregateViewDef; measures: MeasureId[]; onChange: (m: MeasureId[]) => void; multi: boolean }) {
  const { t } = useTranslation('views');
  const lbl = useLabel();
  const toggle = (id: MeasureId) => {
    if (!multi) return onChange([id]);
    const next = measures.includes(id) ? measures.filter((m) => m !== id) : [...measures, id];
    onChange(next.length ? live.filter((m) => next.includes(m.id)).map((m) => m.id) : measures);
  };
  const live = def.measures.flatMap((m) => (m.stub ? [] : [m]));
  // the reference's order; stubs (no figure in the database) inert, replica build only
  const money = def.measures.filter((m) => m.id !== 'count' && (!m.stub || showStubs()));
  const count = def.measures.find((m) => m.id === 'count');
  const item = (m: MeasureDef) =>
    m.stub ? (
      <span key={m.labelKey} role="menuitemcheckbox" aria-checked="false" aria-disabled="true" className="o-menu__item o-menu__item--check">
        {lbl(m.labelKey)}
      </span>
    ) : (
      <button key={m.id} type="button" role="menuitemcheckbox" aria-checked={measures.includes(m.id)} className="o-menu__item o-menu__item--check" onClick={() => toggle(m.id)}>
        {measures.includes(m.id) && <CheckIcon className="o-menu__check" />}
        {lbl(m.labelKey)}
      </button>
    );
  return (
    <Dropdown
      buttonClassName={`o-btn o-btn--${showStubs() ? 'primary' : 'secondary'} o-analysis__measures o-caret`}
      menuClassName="o-menu"
      button={t('analysis.measures')}
    >
      {() => (
        <>
          {money.map(item)}
          {count && (
            <>
              <hr className="o-menu__sep" />
              {item(count)}
            </>
          )}
        </>
      )}
    </Dropdown>
  );
}

function PivotScreen({ def }: { def: AggregateViewDef }) {
  const { t } = useTranslation('views');
  const a = useAction();
  const dimLabel = useDimensionLabel(def);
  const lbl = useLabel();
  const facetDim = a.state.groupBy.map((g) => def.groupByDimension[g]).find((d) => d !== undefined) ?? null;
  // local layout state: the rows dimension follows the group-by facet when there is one
  const [layout, setLayout] = useState<{ rows: string | null; cols: string | null; measures: MeasureId[]; facet: string | null }>({
    rows: facetDim ?? def.defaultRows,
    cols: null,
    measures: [def.defaultMeasure],
    facet: facetDim,
  });
  const cur = layout.facet === facetDim ? layout : { ...layout, rows: facetDim ?? def.defaultRows, facet: facetDim };
  const set = (p: Partial<typeof layout>) => setLayout({ ...cur, ...p });
  const { unapplied, ...input } = aggregateQuery(def, a.state);

  // every number from the database: rows-only sums (row totals), cols-only sums (column totals),
  // rows x cols (cross cells), and the grand total (the totals of any of them; the same query is shared)
  const rowDim = cur.rows;
  const colDim = cur.cols;
  const byRows = useAggregate(def, rowDim, null, input);
  const byCols = useAggregate(def, colDim, null, input);
  const crossQ = useAggregate(def, rowDim, colDim, input, rowDim !== null && colDim !== null);
  const grandQ = useAggregate(def, rowDim ?? colDim ?? def.defaultRows, null, input);
  // the calls in use (a disabled one is idle with no data and no error)
  const queries = [byRows, byCols, crossQ, grandQ].filter((q) => q.fetchStatus !== 'idle' || q.data !== undefined || q.error !== null);

  let table;
  const err = queries.find((q) => q.error)?.error;
  if (def.stub) table = null;
  else if (queries.some((q) => q.isPending && q.fetchStatus !== 'idle')) table = <Loading rows={4} />;
  else if (err) table = <ErrorState error={err} onRetry={() => void Promise.all(queries.map((q) => q.refetch()))} />;
  else {
    const grand = grandQ.data as Answer | undefined;
    if (!grand || grand.totals.count === 0) table = <Empty />;
    else {
      const ms = cur.measures;
      const rowsA = byRows.data as Answer | undefined;
      const colsA = byCols.data as Answer | undefined;
      const crossA = crossQ.data as Answer | undefined;
      const rowValues = rowDim && rowsA ? rowsA.cells : [];
      const colValues = colDim && colsA ? colsA.cells : [];
      const v = (c: Partial<Cell> | undefined, measure: MeasureId) => (c && typeof c[measure] === 'number' ? measureValue(measure, c[measure] as number) : '');
      const colGroups: { key: string | null; label: string; cell: (rowKey: string | null | undefined) => Partial<Cell> | undefined }[] = [
        ...colValues.map((c) => ({
          key: c.rowKey,
          label: dimLabel(colDim!, c.rowKey, c.rowLabel),
          // undefined row = the Total row: this column's total
          cell: (rk: string | null | undefined) => (rk === undefined ? c : crossA?.cells.find((x) => x.rowKey === rk && x.colKey === c.rowKey)),
        })),
        {
          key: '__total',
          label: t('analysis.total'),
          cell: (rk: string | null | undefined) => (rk === undefined ? grand.totals : rowsA?.cells.find((x) => x.rowKey === rk)),
        },
      ];
      const headerBtn = (open: boolean, onClose: () => void, onPick: (d: string) => void, exclude: string | null) =>
        open ? (
          <button type="button" className="o-pivot__header-btn" aria-expanded="true" aria-label={t('analysis.collapse', { label: t('analysis.total') })} onClick={onClose}>
            <PlusBoxIcon minus className="o-pivot__box" />
            {t('analysis.total')}
          </button>
        ) : (
          <DimensionMenu def={def} label={t('analysis.total')} exclude={exclude} onPick={onPick} />
        );
      table = (
        <table className="o-pivot">
          <thead>
            <tr>
              <th className="o-pivot__corner" rowSpan={colDim ? 3 : 2} />
              <th className="o-pivot__col-head" colSpan={colGroups.length * ms.length}>
                {headerBtn(colDim !== null, () => set({ cols: null }), (d) => set({ cols: d }), rowDim)}
              </th>
            </tr>
            {colDim && (
              <tr>
                {colGroups.map((g) => (
                  <th key={String(g.key)} className="o-pivot__col-head" colSpan={ms.length}>
                    <span className="o-pivot__header-btn o-pivot__header-btn--leaf">
                      {g.key !== '__total' && <PlusBoxIcon className="o-pivot__box" />}
                      {g.label}
                    </span>
                  </th>
                ))}
              </tr>
            )}
            <tr>
              {colGroups.map((g) =>
                ms.map((x) => (
                  <th key={`${String(g.key)}-${x}`} className="o-pivot__measure">
                    {lbl(def.measures.find((d) => d.id === x)!.labelKey)}
                  </th>
                )),
              )}
            </tr>
          </thead>
          <tbody>
            <tr>
              <th className="o-pivot__row-head" scope="row">
                {headerBtn(rowDim !== null, () => set({ rows: null }), (d) => set({ rows: d }), colDim)}
              </th>
              {colGroups.map((g) =>
                ms.map((x) => (
                  <td key={`${String(g.key)}-${x}`} className="o-pivot__cell">
                    {v(g.cell(undefined), x)}
                  </td>
                )),
              )}
            </tr>
            {rowValues.map((r) => (
              <tr key={String(r.rowKey)}>
                <th className="o-pivot__row-head o-pivot__row-head--child" scope="row">
                  <span className="o-pivot__header-btn o-pivot__header-btn--leaf">
                    <PlusBoxIcon className="o-pivot__box" />
                    {dimLabel(rowDim!, r.rowKey, r.rowLabel)}
                  </span>
                </th>
                {colGroups.map((g) =>
                  ms.map((x) => (
                    <td key={`${String(g.key)}-${x}`} className="o-pivot__cell">
                      {v(g.cell(r.rowKey), x)}
                    </td>
                  )),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      );
    }
  }

  return (
    <div className="o-view o-pivot-view">
      <ViewControlPanel search={def.search} prefsKey={def.prefsKey} showNew={!showStubs()} />
      <div className="o-content o-analysis-content">
        <div className="o-analysis__toolbar">
          <MeasuresMenu def={def} measures={cur.measures} multi onChange={(measures) => set({ measures })} />
          {showStubs() && (
            <button type="button" className="o-btn o-btn--secondary" aria-disabled="true">
              {t('analysis.insertSheet')}
            </button>
          )}
          <span className="o-analysis__group">
            <button type="button" className="o-btn o-btn--secondary o-analysis__icon" aria-label={t('analysis.flip')} title={t('analysis.flip')} onClick={() => set({ rows: cur.cols, cols: cur.rows })}>
              <SwapIcon />
            </button>
            <button
              type="button"
              className="o-btn o-btn--secondary o-analysis__icon"
              aria-label={t('analysis.expandAll')}
              title={t('analysis.expandAll')}
              onClick={() => set({ rows: cur.rows ?? (cur.cols === def.defaultRows ? (def.dimensions.find((d) => d.id !== cur.cols)?.id ?? null) : def.defaultRows) })}
            >
              <ExpandIcon />
            </button>
            {showStubs() && (
              <button type="button" className="o-btn o-btn--secondary o-analysis__icon" aria-disabled="true" aria-label={t('analysis.download')} title={t('analysis.download')}>
                <DownloadIcon />
              </button>
            )}
          </span>
        </div>
        <NotApplied def={def.search} ids={unapplied} />
        {[byRows, byCols, crossQ].some((q) => (q.data as Answer | undefined)?.truncated) && <p className="o-not-applied">{t('analysis.truncated')}</p>}
        <div className="o-pivot__scroll">{table}</div>
      </div>
    </div>
  );
}
