// The table (catalogue G-15): select-all, sortable headers, rows, group rows with count and server sums,
// optional-columns menu in the last header cell. No total is computed here: group sums are the server's.
import type { ComponentType, KeyboardEvent, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useMediaQuery } from '../../styles/useMediaQuery';
import { Money } from '../../i18n/Money';
import { useLabel } from '../../shell/context';
import { Dropdown } from '../Dropdown';
import { CaretDownIcon, ChevronIcon, SlidersIcon } from '../icons';
import { showStubs } from '../replica';
import type { LabelKey } from '../../apps/registry';
import type { ColumnDef, GroupSum } from './types';
import { Cell } from './widgets';

export interface ListGroupData {
  key: string | null;
  label: string | null;
  count: number;
  htCentimes: number | null;
  ttcCentimes: number | null;
  openCentimes?: number | null;
}

export interface ListTableProps<Row> {
  phoneCards?: boolean;
  columns: ColumnDef<Row>[];
  optional: ColumnDef<Row>[];
  shownOptional: ReadonlySet<string>;
  onToggleOptional: (id: string) => void;
  rows: Row[];
  rowId: (r: Row) => string;
  groups: ListGroupData[] | null;
  /** Loads and draws the rows of one open group (the op with groupKey). */
  GroupRows: ((props: { groupKey: string | null; render: (rows: Row[]) => ReactNode }) => ReactNode) | null;
  /** Sums of the whole filtered set, from the server (ListPage.totals); null = no footer row. */
  totals: { htCentimes: number | null; ttcCentimes: number | null; openCentimes?: number | null } | null;
  expanded: ReadonlySet<string>;
  onToggleGroup: (key: string) => void;
  sort: { field: string; dir: 'asc' | 'desc' };
  onSort: (field: string) => void;
  selected: ReadonlySet<string>;
  onSelect: (id: string) => void;
  onSelectPage: () => void;
  onOpen: (id: string, row: Row) => void;
  /** Blank rows after the rows up to this many (Odoo pads its short configuration lists to 4). */
  minRows?: number | undefined;
  /** Optional inline expandable detail below a row (e.g. W3-D Stock per store). */
  rowExpand?: { labelKey: LabelKey; render: ComponentType<{ row: Row }> } | undefined;
  expandedRows?: ReadonlySet<string> | undefined;
  onToggleRow?: ((id: string) => void) | undefined;
}

const groupId = (key: string | null) => key ?? '\u0000none';

export function ListTable<Row>(p: ListTableProps<Row>) {
  const { t } = useTranslation('views');
  const label = useLabel();
  const phone = useMediaQuery('(width < 48em)');
  const compact = useMediaQuery('(width <= 64em)');
  // Keep all selected columns, with the identity, state and total first on a narrow display.
  const ordered = phone && !showStubs() && p.columns.length
    ? [p.columns[0]!, ...p.columns.slice(1).filter(c => c.widget === 'badge' || c.emphasis),
       ...p.columns.slice(1).filter(c => c.widget !== 'badge' && !c.emphasis)]
    : p.columns;
  const cards = phone && !showStubs() && p.phoneCards && !p.groups;
  const narrow = compact && !cards && !showStubs();
  const firstColumn = ordered[0]?.id;
  const partner = narrow && (firstColumn === 'number' || firstColumn === 'date')
    ? ordered.find((column) => column.id === 'customer' || column.id === 'partner')
    : undefined;
  // Ali 2026-11-30: on a narrow screen the client is said once, under the number (its own column is left out),
  // and the columns marked narrowHide are left out, so the list does not scroll sideways
  const columns = narrow ? ordered.filter((c) => c !== partner && !(c.narrowHide && c !== ordered[0])) : ordered;
  const ids = p.rows.map(p.rowId);
  const all = ids.length > 0 && ids.every((id) => p.selected.has(id));
  const isNum = (c: ColumnDef<Row>) => c.widget === 'money' || c.widget === 'number';
  // group rows: the label spans up to the first column that carries a server sum
  const firstSum = columns.findIndex((c) => c.groupSum);
  const span = firstSum < 0 ? columns.length + 1 : firstSum + 1;
  const rest = firstSum < 0 ? [] : columns.slice(firstSum);
  // the flexible column may be a stub hidden in the pilot build (e.g. V-28 Catégorie): then the last column takes the rest
  // (the client's column left out on a narrow screen: the number, with the client under it, takes the rest)
  const growId = columns.some((c) => c.grow) ? null : partner ? (columns[0]?.id ?? null) : (columns.at(-1)?.id ?? null);

  const rowKey = (e: KeyboardEvent, id: string, r: Row) => {
    if (e.key === 'Enter' && e.target === e.currentTarget) p.onOpen(id, r);
  };

  const renderRow = (r: Row) => {
    const id = p.rowId(r);
    const sel = p.selected.has(id);
    const expand = !showStubs() ? p.rowExpand : undefined;
    const isExpanded = expand !== undefined && (p.expandedRows?.has(id) ?? false);
    const Detail = expand?.render;
    const tr = (
      <tr key={id} className="o-list__row" aria-selected={sel} tabIndex={0} onClick={() => p.onOpen(id, r)} onKeyDown={(e) => rowKey(e, id, r)}>
        <td className="o-list__check" onClick={(e) => e.stopPropagation()}>
          <label className="o-list__select"><input type="checkbox" className="o-check" aria-label={t('list.selectRow')} checked={sel} onChange={() => p.onSelect(id)} /></label>
        </td>
        {columns.map((c) => (
          <td key={c.id} className="o-list__cell" data-col={c.id} data-phone-label={cards ? label(c.labelKey) : undefined} data-num={isNum(c) || undefined} data-strong={c.strong || undefined} data-emphasis={c.emphasis || undefined} data-info={c.info?.(r) || undefined} data-danger={c.danger?.(r) || undefined}>
            {expand && c === columns[0] ? (
              <span className="o-list__expand-wrap">
                <button
                  type="button"
                  className="o-list__expand"
                  aria-expanded={isExpanded}
                  aria-label={label(expand.labelKey)}
                  onClick={(e) => {
                    e.stopPropagation();
                    p.onToggleRow?.(id);
                  }}
                >
                  <ChevronIcon className={isExpanded ? 'o-list__caret o-list__caret--open' : 'o-list__caret'} />
                </button>
                <span className="o-list__expand-cell">
                  <Cell col={c} row={r} />
                </span>
              </span>
            ) : (
              <Cell col={c} row={r} />
            )}
            {partner && c === columns[0] && <small className="o-list__partner"><bdi>{String(partner.value(r) ?? '')}</bdi></small>}
            {phone && !showStubs() && c.phoneDetail && <c.phoneDetail row={r} />}
          </td>
        ))}
        <td className="o-list__opt" />
      </tr>
    );
    if (!isExpanded || !Detail) return tr;
    return [
      tr,
      <tr key={`${id}-detail`} className="o-list__detail">
        <td colSpan={columns.length + 2}>
          <Detail row={r} />
        </td>
      </tr>,
    ];
  };

  const sum = (g: { htCentimes: number | null; ttcCentimes: number | null; openCentimes?: number | null }, key: GroupSum | undefined) => {
    const v = key ? g[key] : null;
    return typeof v === 'number' ? <Money centimes={v} /> : null;
  };

  return (
    <table className="o-list" data-phone-cards={cards || undefined}>
      <colgroup>
        <col className="o-list__col-check" />
        {columns.map((c) => {
          const fixed = c.grow || c.id === growId ? undefined : c.width;
          const width = phone && !showStubs() ? c.phoneWidth ?? fixed : fixed;
          return <col key={c.id} style={{ width }} />;
        })}
        <col className="o-list__col-opt" />
      </colgroup>
      <thead>
        <tr>
          <th className="o-list__check">
            <label className="o-list__select"><input
              type="checkbox"
              className="o-check"
              aria-label={t('list.selectAll')}
              // as the reference: unchecked until every row of the page is ticked (no "partly" state)
              checked={all}
              onChange={p.onSelectPage}
            /></label>
          </th>
          {columns.map((c) => {
            const sorted = c.sort && p.sort.field === c.sort ? p.sort.dir : null;
            return (
              <th
                key={c.id}
                className="o-list__head"
                data-col={c.id}
                data-num={isNum(c) || undefined}
                aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined}
              >
                {c.sort ? (
                  <button type="button" className="o-list__sort" onClick={() => p.onSort(c.sort!)}>
                    {label(c.labelKey)}
                    {sorted && <CaretDownIcon className={sorted === 'asc' ? 'o-list__arrow o-list__arrow--up' : 'o-list__arrow'} />}
                  </button>
                ) : (
                  label(c.labelKey)
                )}
              </th>
            );
          })}
          <th className="o-list__opt">
            {(p.optional.length > 0 || showStubs()) && (
              <Dropdown label={t('list.optionalColumns')} button={<SlidersIcon />} buttonClassName="o-list__opt-btn" menuClassName="o-menu o-list__opt-menu" align="end">
                {() => (
                  <>
                    {p.optional.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={p.shownOptional.has(c.id)}
                        className="o-menu__item"
                        onClick={() => p.onToggleOptional(c.id)}
                      >
                        {/* V-01-optcols: a checkbox per column, as the reference (not a tick mark) */}
                        <input type="checkbox" className="o-check o-list__opt-check" checked={p.shownOptional.has(c.id)} readOnly tabIndex={-1} aria-hidden="true" />
                        {label(c.labelKey)}
                      </button>
                    ))}
                    {showStubs() && (
                      <button type="button" role="menuitem" aria-disabled="true" className="o-menu__item">
                        {t('list.addCustomField')}
                      </button>
                    )}
                  </>
                )}
              </Dropdown>
            )}
          </th>
        </tr>
      </thead>
      <tbody>
        {p.groups && p.GroupRows
          ? p.groups.flatMap((g) => {
              const open = p.expanded.has(groupId(g.key));
              const head = (
                <tr key={`g-${groupId(g.key)}`} className="o-list__group">
                  <th scope="row" colSpan={span} className="o-list__group-head">
                    <button type="button" aria-expanded={open} className="o-list__group-btn" onClick={() => p.onToggleGroup(groupId(g.key))}>
                      <ChevronIcon className={open ? 'o-list__caret o-list__caret--open' : 'o-list__caret'} />
                      {t('list.groupRow', { label: g.label ?? t('list.noGroup'), count: g.count })}
                    </button>
                  </th>
                  {rest.map((c) => (
                    <td key={c.id} className="o-list__cell" data-num={isNum(c) || undefined}>
                      {sum(g, c.groupSum)}
                    </td>
                  ))}
                  <td className="o-list__opt" />
                </tr>
              );
              const GroupRows = p.GroupRows!;
              return [head, open ? <GroupRows key={`r-${groupId(g.key)}`} groupKey={g.key} render={(rows) => rows.map(renderRow)} /> : null];
            })
          : p.rows.map(renderRow)}
        {!p.groups &&
          Array.from({ length: Math.max(0, (p.minRows ?? 0) - p.rows.length) }, (_, i) => (
            <tr key={`blank-${i}`} className="o-list__blank" aria-hidden="true">
              <td colSpan={columns.length + 2} />
            </tr>
          ))}
      </tbody>
      {p.totals && firstSum >= 0 && (
        <tfoot>
          <tr>
            <td colSpan={span} />
            {rest.map((c) => (
              <td key={c.id} className="o-list__cell" data-col={c.id} data-num={isNum(c) || undefined}>
                {sum(p.totals!, c.groupSum)}
              </td>
            ))}
            <td className="o-list__opt" />
          </tr>
        </tfoot>
      )}
    </table>
  );
}
