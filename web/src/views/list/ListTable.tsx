// The table (catalogue G-15): select-all, sortable headers, rows, group rows with count and server sums,
// optional-columns menu in the last header cell. No total is computed here: group sums are the server's.
import { useLayoutEffect, useMemo, useRef, useState, type ComponentType, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { formatMoney } from '../../i18n/format';
import { unitLabel } from '../../i18n/seed-label';
import { useMediaQuery } from '../../styles/useMediaQuery';
import { Money } from '../../i18n/Money';
import { useLabel } from '../../shell/context';
import { Dropdown } from '../Dropdown';
import { CaretDownIcon, ChevronIcon, SlidersIcon, SortAscIcon, SortDescIcon } from '../icons';
import { showStubs } from '../replica';
import type { LabelKey } from '../../apps/registry';
import { columnNeeds, columnPriority, fitColumns, isFigure, isReference, keepsWhole, type FitColumn, type Measure } from './fit';
import type { ColumnDef, GroupSum } from './types';
import { Cell, cellText, isReferenceColumn } from './widgets';
import { isLead, keepsPhoneLabel, phoneLine, speaksForItself } from './phone-label';
import './phone-cards.css';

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
  /** The active order, including the default, to display in a compact phone menu. */
  phoneSortMenu?: { field: string; dir: 'asc' | 'desc'; columns: ColumnDef<Row>[] };
  /** Priority of the selected fields on a labelled phone card. Other selected fields follow. */
  phoneOrder?: readonly string[];
  /** ListViewDef.phoneCompact: a labelled card of 2 or 3 lines. */
  phoneCompact?: boolean;
  /** Preserve the metadata of a document when the panel reduces the space for columns. */
  documentPanel?: boolean;
  columns: ColumnDef<Row>[];
  optional: ColumnDef<Row>[];
  shownOptional: ReadonlySet<string>;
  onToggleOptional: (id: string) => void;
  /** Optional columns the person ticked: they take their room before the others. */
  ticked?: ReadonlySet<string> | undefined;
  rows: Row[];
  rowId: (r: Row) => string;
  groups: ListGroupData[] | null;
  /** Loads and draws the rows of one open group (the op with groupKey). */
  GroupRows: ((props: { groupKey: string | null; render: (rows: Row[]) => ReactNode }) => ReactNode) | null;
  /** Sums of the whole filtered set, from the server (ListPage.totals); null = no footer row. */
  totals: { htCentimes: number | null; ttcCentimes: number | null; openCentimes?: number | null } | null;
  /** The footer sums only the confirmed / posted rows: its first cell says so (ListViewDef.totalsOnly). */
  totalsOnly?: 'confirmed' | 'posted' | undefined;
  expanded: ReadonlySet<string>;
  onToggleGroup: (key: string) => void;
  sort: { field: string; dir: 'asc' | 'desc' };
  onSort: (field: string) => void;
  selected: ReadonlySet<string>;
  onSelect: (id: string) => void;
  onSelectPage: () => void;
  onOpen: (id: string, row: Row) => void;
  openRowLabel?: LabelKey | undefined;
  /** Blank rows after the rows up to this many (Odoo pads its short configuration lists to 4). */
  minRows?: number | undefined;
  /** Optional inline expandable detail below a row (e.g. W3-D Stock per store). */
  rowExpand?: { labelKey: LabelKey; render: ComponentType<{ row: Row }> } | undefined;
  expandedRows?: ReadonlySet<string> | undefined;
  onToggleRow?: ((id: string) => void) | undefined;
}

const groupId = (key: string | null) => key ?? '\u0000none';

/** --o-list-font and twice --o-list-cell-pad-inline (odoo-metrics.css), for the estimate before the browser measures. */
const FONT_PX = 14;
const PAD_PX = 10;
/** Browser corrections per page and room (ListTable's second layout effect). */
const MAX_STEPS = 12;

/** Texts measured on a canvas in the list's font (px); undefined where there is no canvas (tests). */
function canvasMeasure(family: string, strong: string): Measure | undefined {
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return undefined;
  const cache = new Map<string, number>();
  return (text, px, bold) => {
    const font = `${bold ? strong : 'normal'} ${px}px ${family}`;
    const key = `${font}|${text}`;
    let w = cache.get(key);
    if (w === undefined) {
      ctx.font = font;
      w = Math.ceil(ctx.measureText(text).width);
      cache.set(key, w);
    }
    return w;
  };
}

export function ListTable<Row>(p: ListTableProps<Row>) {
  const { t } = useTranslation('views');
  const label = useLabel();
  const phone = useMediaQuery('(width < 48em)');
  const compact = useMediaQuery('(width <= 64em)');
  // Keep all selected columns, with the identity, state and total first on a narrow display.
  const priority = phone && !showStubs() ? p.phoneOrder : undefined;
  const rank = (c: ColumnDef<Row>) => {
    const index = priority?.indexOf(c.id) ?? -1;
    return index < 0 ? p.columns.length + (priority?.length ?? 0) : index;
  };
  const orderForScreen = (cols: ColumnDef<Row>[]) => priority ? [...cols].sort((a, b) => rank(a) - rank(b)) : phone && !showStubs() && cols.length
    ? [cols[0]!, ...cols.slice(1).filter(c => c.widget === 'badge' || c.emphasis),
       ...cols.slice(1).filter(c => c.widget !== 'badge' && !c.emphasis)]
    : cols;
  const ordered = orderForScreen(p.columns);
  // A-06: a grouped list keeps the same phone cards; its group rows are styled in phone-cards.css
  const cards = phone && !showStubs() && p.phoneCards;
  const narrow = compact && !cards && !showStubs();
  const firstColumn = ordered[0]?.id;
  const partner = narrow && (firstColumn === 'number' || firstColumn === 'date')
    ? ordered.find((column) => column.id === 'customer' || column.id === 'partner')
    : undefined;
  // Ali 2026-11-30: on a narrow screen the client is said once, under the number (its own column is left out),
  // and the columns marked narrowHide are left out, so the list does not scroll sideways
  // what is said under the record when its column goes: on a wider screen an amount, a status, a quantity, the main
  // name (priority 2 or less; dates, other words, people and icons simply go, so a row stays a few lines high: UI
  // audit MOS-UI-001); on a phone, where the row is the card, every column that went (dates, words, people, the
  // activity clock), only a star or a drag handle is not said
  const priorityOf = (c: ColumnDef<Row>, i: number) => (i > 0 && p.ticked?.has(c.id) ? 1 : columnPriority(c, i));
  const said = (c: ColumnDef<Row>, i: number) =>
    i > 0 && c.widget !== 'star' && c.widget !== 'handle' && (phone || (c.sayUnder && !compact) || (p.documentPanel && ['activity', 'date', 'avatar'].includes(c.widget)) || (priorityOf(c, i) <= 2 && c.widget !== 'activity'));
  const drawable = ordered.filter((c) => !c.hideEmpty || showStubs() || p.rows.length === 0 || p.rows.some((r) => c.value(r) !== null));
  const candidates = narrow ? drawable.filter((c) => c !== partner && !(c.narrowHide && c !== ordered[0])) : drawable;
  // G1: the columns that fit the room the table really has (views/list/fit.ts); money, the status and the name
  // stay longest. Not on the phone cards (one card per record) nor in the replica build (the reference's widths).
  const fitting = !cards && !showStubs();
  const tableRef = useRef<HTMLTableElement>(null);
  const [room, setRoom] = useState(0);
  const [measured, setMeasured] = useState(!fitting);
  // the list's own font, to measure texts as the browser draws them (known once laid out and the fonts loaded)
  const [font, setFont] = useState<{ family: string; strong: string; pad: number } | null>(null);
  const measure = useMemo(() => (font ? canvasMeasure(font.family, font.strong) : undefined), [font]);
  const groupsAndTotals = [...(p.groups ?? []), ...(p.totals ? [p.totals] : [])];
  const samples = useMemo(
    () =>
      fitting
        ? candidates.map((c) => {
            const texts = p.rows.map((r) => cellText(c, r, label));
            if (c.groupSum) for (const g of groupsAndTotals) {
              const v = g[c.groupSum];
              if (typeof v === 'number') texts.push(formatMoney(v));
            }
            return { header: label(c.labelKey), sorted: c.sort !== undefined && p.sort.field === c.sort, texts };
          })
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recomputed when the rows, columns or sums change
    [fitting, candidates.map((c) => c.id).join(), p.rows, p.groups, p.totals, label, p.sort.field],
  );
  // what this page and room are: the browser's corrections below hold for one basis only
  const basis = `${room}|${candidates.map((c) => c.id).join()}|${p.rows.map(p.rowId).join()}|${p.groups?.length ?? 0}`;
  const [seen, setSeen] = useState<{ basis: string; measured: Record<string, number>; pinned: string[]; extra: number; steps: number }>({ basis: '', measured: {}, pinned: [], extra: 0, steps: 0 });
  const fixes = seen.basis === basis ? seen : { basis, measured: {}, pinned: [], extra: 0, steps: 0 };
  const pad = PAD_PX;
  const fit = fitting
    ? fitColumns(
        candidates.map((c, i): FitColumn => {
          const needs = columnNeeds(c, samples[i]!, { fontPx: FONT_PX, pad, headPad: font?.pad, grow: c.grow === true, measured: fixes.measured[c.id], measure, identity: i === 0 });
          return { id: c.id, priority: priorityOf(c, i), min: needs.min, pref: needs.pref, defined: c.grow ? undefined : c.width, whole: keepsWhole(c.widget), order: p.columns.indexOf(c), piece: said(c, i) ? needs.piece : 0 };
        }),
        room,
        { restId: candidates.find((c) => c.grow)?.id ?? (partner ? candidates[0]?.id : undefined), extraHidden: fixes.extra, pinned: new Set(fixes.pinned) },
      )
    : null;
  const columns = fit ? candidates.filter((c) => fit.shown.includes(c.id)) : candidates;
  // Display preferences hide cells. The menu keeps every permitted sort, including the active one.
  const sortOptions = cards && p.phoneSortMenu ? orderForScreen(p.phoneSortMenu.columns).filter(c => c.sort) : [];
  const sortedColumn = sortOptions.find(c => c.sort === p.phoneSortMenu?.field);
  const ascending = p.phoneSortMenu?.dir === 'asc';
  const SortIcon = ascending ? SortAscIcon : SortDescIcon;
  // the columns that went are not lost: their values are said under the record, in the first column
  const under = fit ? candidates.filter((c, i) => !fit.shown.includes(c.id) && said(c, i)) : [];
  const drawn = `${basis}|${fit ? fit.shown.map((id) => `${id}:${fit.widths[id] ?? ''}`).join() : ''}`;

  // the room for the data columns: the table's box less the checkbox and optional-columns cells
  useLayoutEffect(() => {
    const table = tableRef.current;
    const box = table?.parentElement;
    if (!fitting || !table || !box) return;
    const measureRoom = () => {
      // what the checkbox and optional-columns cells need (their content and padding), not what they were given: the
      // phone's automatic layout hands them spare room, which is no less room for the data
      const need = (el: HTMLElement) => {
        const cs = getComputedStyle(el);
        const inner = el.firstElementChild as HTMLElement | null;
        return Math.min(el.offsetWidth, (inner?.offsetWidth ?? 0) + parseFloat(cs.paddingInlineStart) + parseFloat(cs.paddingInlineEnd) + parseFloat(cs.borderInlineStartWidth || '0') + parseFloat(cs.borderInlineEndWidth || '0'));
      };
      const fixed = [...table.querySelectorAll<HTMLElement>(':scope > thead > tr > :is(.o-list__check, .o-list__opt)')].reduce((s, el) => s + (phone ? need(el) : el.offsetWidth), 0);
      const next = box.clientWidth > 0 ? Math.floor(box.clientWidth - fixed) : 0;
      setRoom((r) => (Math.abs(r - next) < 1 ? r : next));
      if (box.clientWidth > 0 || typeof ResizeObserver === 'undefined') setMeasured(true);
    };
    measureRoom();
    const readFont = () => {
      const head = table.querySelector<HTMLElement>(':scope > thead > tr > th');
      // the cell padding as this look draws it: a column is never narrower than its header's words and this
      const cell = table.querySelector<HTMLElement>(':scope > thead > tr > th[data-col]:not([data-num])');
      const cs = cell && getComputedStyle(cell);
      const pad = (cs && parseFloat(cs.paddingInlineStart) + parseFloat(cs.paddingInlineEnd)) || PAD_PX;
      if (box.clientWidth > 0 && head) setFont({ family: getComputedStyle(table).fontFamily, strong: getComputedStyle(head).fontWeight, pad });
    };
    readFont();
    let live = true;
    void document.fonts?.ready.then(() => live && readFont());
    if (typeof ResizeObserver === 'undefined') return () => void (live = false);
    const ro = new ResizeObserver(measureRoom);
    ro.observe(box);
    return () => {
      live = false;
      ro.disconnect();
    };
  }, [fitting, phone]);

  // what the browser really drew: a kept-whole value wider than the estimate (its true width wins), a column drawn
  // narrower than its value (given its floor), a table still wider than its box (one more column goes)
  useLayoutEffect(() => {
    const table = tableRef.current;
    const box = table?.parentElement;
    // a few corrections per page and room at most (each one only ever widens or hides): never a render loop
    if (!fitting || !table || !box || room <= 0 || (seen.basis === basis && seen.steps >= MAX_STEPS)) return;
    const measured = { ...fixes.measured };
    const pinned = new Set(fixes.pinned);
    let changed = false;
    for (const c of columns) {
      let widest = 0;
      let drawn = Infinity;
      for (const td of table.querySelectorAll<HTMLElement>(`:scope > :is(tbody, tfoot) > tr > td[data-col="${CSS.escape(c.id)}"][data-whole]`)) {
        const value = td.firstElementChild as HTMLElement | null;
        if (!value) continue;
        // the widest piece that never breaks: the whole amount, or each part of a date with its time (the same
        // however the cell is drawn, so the fit cannot swing between two layouts)
        const pieces = value.querySelectorAll<HTMLElement>('.o-cell__part');
        const w = pieces.length ? Math.max(...[...pieces].map((el) => el.getBoundingClientRect().width)) : value.getBoundingClientRect().width;
        const cs = getComputedStyle(td);
        widest = Math.max(widest, Math.ceil(w + parseFloat(cs.paddingInlineStart) + parseFloat(cs.paddingInlineEnd)) + 1);
        drawn = Math.min(drawn, td.clientWidth);
      }
      if (widest > 0 && Math.abs((measured[c.id] ?? 0) - widest) > 1) {
        measured[c.id] = widest;
        changed = true;
      }
      if (widest > 0 && drawn + 1 < widest && !pinned.has(c.id)) {
        pinned.add(c.id);
        changed = true;
      }
    }
    const tooWide = table.offsetWidth > box.clientWidth + 1 && columns.some((c, i) => priorityOf(c, i) > 0);
    if (changed || tooWide || seen.basis !== basis) {
      setSeen({ basis, measured, pinned: [...pinned], extra: fixes.extra + (tooWide && !changed ? 1 : 0), steps: fixes.steps + 1 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs again whenever what is drawn changes (drawn)
  }, [drawn, seen]);
  const ids = p.rows.map(p.rowId);
  const all = ids.length > 0 && ids.every((id) => p.selected.has(id));
  const OptHead = p.optional.length > 0 || showStubs() ? 'th' : 'td';
  const isNum = (c: ColumnDef<Row>) => c.widget === 'money' || c.widget === 'number';
  const tabular = (c: ColumnDef<Row>) => c.tabular || c.widget === 'date' || isReferenceColumn(c) || (c.widget === 'text' && c.id === 'rate') || undefined;
  // group rows: the label spans up to the first column that carries a server sum
  const firstSum = columns.findIndex((c) => c.groupSum);
  const span = firstSum < 0 ? columns.length + 1 : firstSum + 1;
  const rest = firstSum < 0 ? [] : columns.slice(firstSum);
  // the flexible column may be a stub hidden in the pilot build (e.g. V-28 Catégorie): then the last column takes the rest
  // (the client's column left out on a narrow screen: the number, with the client under it, takes the rest)
  const growId = columns.some((c) => c.grow) ? null : partner ? (columns[0]?.id ?? null) : (columns.at(-1)?.id ?? null);

  // G1: names, words and status labels wrap (two lines at most) instead of an ellipsis; the whole text is the title
  const wraps = (c: ColumnDef<Row>) => c.widget === 'text' || c.widget === 'badge' || c.widget === 'avatar' || c.links !== undefined;

  // a date, a number or an amount is never broken, whatever widget says it
  const whole = (c: ColumnDef<Row>, r: Row) => keepsWhole(c.widget) || (c.widget === 'text' && [isFigure, isReference].some((one) => one(cellText(c, r, label))));

  const rowKey = (e: KeyboardEvent, id: string, r: Row) => {
    if (e.key === 'Enter' && e.target === e.currentTarget) p.onOpen(id, r);
  };

  const unit = priority && columns.some(c => c.widget === 'number') ? columns.find(c => c.id === 'unit') : undefined;
  const renderRow = (r: Row) => {
    const id = p.rowId(r);
    const sel = p.selected.has(id);
    const expand = !showStubs() ? p.rowExpand : undefined;
    const isExpanded = expand !== undefined && (p.expandedRows?.has(id) ?? false);
    const Detail = expand?.render;
    const openButton = p.openRowLabel && (
      <button type="button" className="o-list__open" onClick={e => { e.stopPropagation(); p.onOpen(id, r); }}>
        {label(p.openRowLabel)}
      </button>
    );
    const tr = (
      <tr key={id} className="o-list__row" data-labelled={priority ? true : undefined} data-compact={(priority && p.phoneCompact) || undefined} aria-selected={sel} tabIndex={0} onClick={() => p.onOpen(id, r)} onKeyDown={(e) => rowKey(e, id, r)}>
        <td className="o-list__check" onClick={(e) => e.stopPropagation()}>
          <label className="o-list__select"><input type="checkbox" className="o-check" aria-label={t('list.selectRow')} checked={sel} onChange={() => p.onSelect(id)} /></label>
        </td>
        {priority ? columns.map((c, ci) => {
          const value = c.value(r);
          if (c === unit || (ci && c.widget !== 'money' && (value == null || value === '' || (c.widget === 'activity' && value === 'none')))) return null;
          const withUnit = unit && c.widget === 'number' && value != null;
          const words = withUnit ? c.unitText?.(r) : null;
          const names = c.id === 'assignees' && typeof value === 'string' ? value.split(', ') : [];
          return (
            <td className="o-list__field" key={c.id} data-col={c.id} data-tabular={tabular(c)} data-danger={c.danger?.(r) || undefined} data-info={c.info?.(r) || undefined} data-strong={!ci || c.emphasis || undefined} data-lead={(p.phoneCompact && isLead(c, ci)) || undefined}>
              {!ci && expand && (
                <button type="button" className="o-list__expand" aria-expanded={isExpanded} aria-label={label(expand.labelKey)}
                  onClick={e => { e.stopPropagation(); p.onToggleRow?.(id); }}>
                  <ChevronIcon className={isExpanded ? 'o-list__caret o-list__caret--open' : 'o-list__caret'} />
                </button>
              )}
              {ci > 0 && <span className="o-list__term" data-quiet={(p.phoneCompact && speaksForItself(c, ci)) || undefined}>{label(c.labelKey)}</span>}
              <span className="o-list__value" dir={c.id === 'code' || (withUnit && !words) ? 'ltr' : undefined}>
                {value == null || value === '' ? '—' : names.length > 1 ? <bdi title={String(value)}>{t('remainingNames', { name: names[0], n: names.length - 1 })}</bdi> : words ? <bdi>{words}</bdi> : <Cell col={c} row={r} />}
                {withUnit && !words && `\u00a0${unitLabel(String(unit.value(r) ?? ''), value as string)}`}
              </span>
              {!ci && openButton}
              {c.phoneDetail && <c.phoneDetail row={r} />}
            </td>
          );
        }) : columns.map((c, ci) => (
          <td key={c.id} className="o-list__cell" data-col={c.id} data-tabular={tabular(c)} data-phone-label={cards && keepsPhoneLabel(c, ci, columns) ? label(c.phoneLabelKey ?? c.labelKey) : undefined} data-phone-line={cards ? phoneLine(c, ci, columns) : undefined} data-num={isNum(c) || undefined} data-whole={whole(c, r) || undefined} data-wrap={(wraps(c) && !whole(c, r)) || undefined} title={wraps(c) ? cellText(c, r, label) || undefined : undefined} data-strong={c.strong || undefined} data-emphasis={c.emphasis || undefined} data-info={c.info?.(r) || undefined} data-danger={c.danger?.(r) || undefined}>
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
            {!ci && openButton}
            {partner && c === columns[0] && <small className="o-list__partner"><bdi>{String(partner.value(r) ?? '')}</bdi></small>}
            {c === columns[0] && under.length > 0 && (
              <span className="o-list__under">
                {under.map((h) =>
                  (h.widget === 'activity' ? p.documentPanel && h.value(r) === 'none' : cellText(h, r, label) === '') ? null : (
                    <span key={h.id} className="o-list__under-item" data-col={h.id} data-tabular={tabular(h)} data-whole={whole(h, r) || undefined} data-info={h.info?.(r) || undefined} data-danger={h.danger?.(r) || undefined}>
                      {h.widget !== 'badge' && h.widget !== 'activity' && <span className="o-list__under-label">{label(h.labelKey)}</span>}
                      <Cell col={h} row={r} />
                    </span>
                  ),
                )}
              </span>
            )}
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
    <table ref={tableRef} className="o-list" data-phone-cards={cards || undefined} data-measuring={fitting && !measured ? '' : undefined}>
      <colgroup>
        <col className="o-list__col-check" />
        {columns.map((c) => {
          const fixed = fit ? fit.widths[c.id] : c.grow || c.id === growId ? undefined : c.width;
          // the phone's table lays itself out from the content: each column asks for its floor only (never cut, and
          // no reference desktop width that would push the next column off the screen)
          // (the column that takes the rest has none: the spare room goes to it, not to the checkbox column)
          const width = phone && !showStubs() ? c.phoneWidth ?? (fit && room > 0 ? (fixed === undefined ? undefined : fit.floors[c.id]) : fixed) : fixed;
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
            />{cards && !p.groups && <span>{t('list.selectAllShort')}</span>}</label>
          </th>
          {sortOptions.length > 0 ? (
            <th className="o-list__mobile-sort" colSpan={columns.length}
              aria-sort={sortedColumn ? (ascending ? 'ascending' : 'descending') : undefined}>
              <Dropdown
                button={<>{sortedColumn && <SortIcon />}<span>{t('list.sortBy')} {sortedColumn && label(sortedColumn.phoneLabelKey ?? sortedColumn.labelKey)}</span><CaretDownIcon /></>}
                buttonClassName="o-btn o-btn--secondary" menuClassName="o-menu">
                {close => sortOptions.map(c => (
                  <button key={c.id} type="button" role="menuitemradio" aria-checked={c === sortedColumn}
                    className="o-menu__item" title={t(c === sortedColumn && ascending ? 'list.sortDesc' : 'list.sortAsc')}
                    onClick={() => { p.onSort(c.sort!); close(); }}>
                    {label(c.labelKey)}{c === sortedColumn && <SortIcon />}
                  </button>
                ))}
              </Dropdown>
            </th>
          ) : columns.map((c) => {
            const sorted = c.sort && p.sort.field === c.sort ? p.sort.dir : null;
            return (
              <th
                key={c.id}
                className="o-list__head"
                data-col={c.id}
                data-tabular={tabular(c)}
                data-num={isNum(c) || undefined}
                aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined}
                // the phone's column that takes the rest has no width (the spare room goes to it): its floor holds here
                style={phone && fit && room > 0 && c.phoneWidth === undefined && fit.widths[c.id] === undefined ? { minInlineSize: fit.floors[c.id] } : undefined}
              >
                {c.sort ? (
                  <button type="button" className="o-list__sort" onClick={() => p.onSort(c.sort!)}>
                    <span className="o-list__label" title={label(c.labelKey)}>{label(c.labelKey)}</span>
                    {sorted && <CaretDownIcon className={sorted === 'asc' ? 'o-list__arrow o-list__arrow--up' : 'o-list__arrow'} />}
                  </button>
                ) : (
                  <span className="o-list__label" title={label(c.labelKey)}>{label(c.labelKey)}</span>
                )}
              </th>
            );
          })}
          {/* a column with nothing to choose has no header: a cell, not a header with nothing to read */}
          <OptHead className="o-list__opt">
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
                        {/* ticked, but neither a column nor under the record: say so */}
                        {p.shownOptional.has(c.id) && drawable.includes(c) && c !== partner && !columns.includes(c) && !under.includes(c)
                          ? <span>{label(c.labelKey)}<small className="o-list__opt-note">{t('list.columnTooNarrow')}</small></span>
                          : label(c.labelKey)}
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
          </OptHead>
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
                    <td key={c.id} className="o-list__cell" data-col={c.id} data-num={isNum(c) || undefined} data-whole={keepsWhole(c.widget) || undefined}>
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
      {/* UI sweep A (2026-12-11): a footer that only says 0,00 (nothing counted: drafts only) is not drawn */}
      {p.totals && firstSum >= 0 && [p.totals.htCentimes, p.totals.ttcCentimes, p.totals.openCentimes].some((v) => v !== null && v !== undefined && v !== 0) && (
        <tfoot>
          <tr>
            <td colSpan={span} className="o-list__foot-label">
              {p.totalsOnly && <span>{t(p.totalsOnly === 'confirmed' ? 'list.totalConfirmed' : 'list.totalPosted')}</span>}
            </td>
            {rest.map((c) => (
              <td key={c.id} className="o-list__cell" data-col={c.id} data-sum-label={cards && c.groupSum ? label(c.labelKey) : undefined} data-num={isNum(c) || undefined} data-whole={keepsWhole(c.widget) || undefined}>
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
