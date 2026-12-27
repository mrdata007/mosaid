// Calendar (plan W14; catalogue G-17, V-01-calendar): our own month / week / day / year grid (no library:
// quotes are dated, not timed, so no time grid is needed; see the W14 report for FullCalendar). Records come
// from the action's period op (quotes.calendar, <= 92 days a call; the year is four quarter calls). Toolbar:
// ‹ › · Mois ▾ (Jour, Semaine, Mois, Année, Afficher les week-ends) · Aujourd'hui · title; sidebar with a
// mini month. No Nouveau, no pager on this action (as the reference).
// The views catalogue first (i18n/index.ts): this engine's chunk loads it.
import '../../i18n/ns/views';
import type { OpInput } from '@erp/contract';
import { useLayoutEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { LOCALE } from '../../i18n';
import { Shape } from '../../mosaid/Shape';
import { showStubs } from '../replica';
import { useAction } from '../../shell/ActionPage';
import { useLabel, type ViewProps } from '../../shell/context';
import { NotApplied, unappliedFacets } from '../analysis/NotApplied';
import type { CalendarViewDef } from '../analysis/types';
import { dayKey } from '../chatter/time';
import { Dropdown } from '../Dropdown';
import { CheckIcon, ChevronIcon, SidebarIcon } from '../icons';
import { filtersInForce, searchOf } from '../search/model';
import { ErrorState, Loading } from '../states/states';
import { ViewControlPanel } from '../ViewControlPanel';
import { addDays, chipLines, fitChips, isoWeek, monthGrid, periods, startOfMonth, startOfWeek, step, type Scale } from './dates';
import '../pivot/pivot.css';
import './calendar.css';

// oxlint-disable-next-line typescript/no-explicit-any -- row type checked where the definition is written
type AnyCal = CalendarViewDef<any>;

// the month and weekday names follow the screen's language (UI audit round 2, H4); Western digits in both
const formats = (locale: string) => {
  const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { ...o, timeZone: 'UTC' });
  return {
    monthYear: fmt({ month: 'long', year: 'numeric' }),
    dayTitle: fmt({ day: 'numeric', month: 'long', year: 'numeric' }),
    weekdayShort: fmt({ weekday: 'short' }),
    weekdayNarrow: fmt({ weekday: 'narrow' }),
  };
};
const BY_LANGUAGE = { fr: formats(LOCALE), ar: formats('ar-MA') };
const useFormats = () => BY_LANGUAGE[useTranslation().i18n.language === 'ar' ? 'ar' : 'fr'];
const noon = (iso: string) => new Date(`${iso}T12:00:00Z`);

export function CalendarView({ action }: ViewProps) {
  const def = action.calendar;
  if (!def) return null;
  return <CalendarScreen def={def} />;
}

function CalendarScreen({ def }: { def: AnyCal }) {
  const { t } = useTranslation('views');
  const a = useAction();
  const label = useLabel();
  const phone = usePhone();
  const { monthYear, dayTitle, weekdayShort } = useFormats();
  // phone: the day whose records are listed under the grid
  // today's date once per screen (Casablanca); the clock does not move while the calendar is open
  const [today] = useState(() => dayKey(new Date().toISOString()));
  const [scale, setScale] = useState<Scale>('month');
  const [day, setDay] = useState(today);
  const [weekends, setWeekends] = useState(true);
  const [sidebar, setSidebar] = useState(true);
  // phone: the day whose records are listed under the grid
  const [picked, setPicked] = useState(today);

  // the op takes the list's filters and search (0057, same condition as the list); a group-by cannot be drawn
  const filters = filtersInForce(def.search, a.state).filter((f) => def.opFilters.includes(f));
  const search = searchOf(def.search, a.state);
  const unapplied = unappliedFacets(def.search, a.state, { filters: def.opFilters, search: true, groupBy: false });
  const input = (p: { from: string; to: string }) => (def.input ? def.input(p) : { dateFrom: p.from, dateTo: p.to, filters, search }) as OpInput<typeof def.op>;

  const ps = periods(scale, day);
  const q0 = useOp(def.op, input(ps[0]!), { keepPrevious: true });
  const q1 = useOp(def.op, input(ps[1] ?? ps[0]!), { enabled: ps.length > 1 });
  const q2 = useOp(def.op, input(ps[2] ?? ps[0]!), { enabled: ps.length > 2 });
  const q3 = useOp(def.op, input(ps[3] ?? ps[0]!), { enabled: ps.length > 3 });
  const qs = [q0, q1, q2, q3].slice(0, ps.length);
  const err = qs.find((q) => q.error)?.error;
  const answers = qs.map((q) => (q.data === undefined ? null : def.rows(q.data)));
  const rows = answers.flatMap((x) => x?.rows ?? []);
  const truncated = answers.some((x) => x?.truncated);
  const byDay = new Map<string, unknown[]>();
  for (const r of rows) byDay.set(def.date(r), [...(byDay.get(def.date(r)) ?? []), r]);

  const title = scale === 'day' ? dayTitle.format(noon(day)) : scale === 'year' ? day.slice(0, 4) : monthYear.format(noon(scale === 'week' ? startOfWeek(day) : day));
  const open = (r: unknown) => a.openRecord(def.rowId(r), rows.map((x) => def.rowId(x)));
  const pending = qs.some((q) => q.isPending);

  // month cells never grow (F1): as many chips as fit in the cell, then "+n de plus"
  const [gridEl, setGridEl] = useState<HTMLDivElement | null>(null);
  const lines = useChipLines(gridEl, scale === 'month');
  // the clamped box lives inside the button: a button's own children would each take a line
  const named = (content: React.ReactNode) => (showStubs() ? content : <span className="o-cal__label">{content}</span>);
  const chips = (d: string, all: boolean) => {
    const list = byDay.get(d) ?? [];
    const fit = all ? { shown: list.length, more: 0 } : fitChips(list.length, lines);
    const shown = list.slice(0, fit.shown);
    return (
      <>
        {shown.map((r) => (
          <button key={def.rowId(r)} type="button" className="o-cal__event" data-tone={def.tone(r)} onClick={() => open(r)}>
            {named(
              <>
                {def.status(r).s && <Shape s={def.status(r).s!} />}
                <span className="o-sr-only">{label(def.status(r).labelKey)} </span>
                {def.label(r)}
              </>,
            )}
          </button>
        ))}
        {fit.more > 0 && (
          <button type="button" className="o-cal__more" onClick={() => (setDay(d), setScale('day'))}>
            {t('calendar.more', { count: fit.more })}
          </button>
        )}
      </>
    );
  };
  const dayNumber = (d: string, muted: boolean) => (
    <span className="o-cal__day-no" data-today={d === today || undefined} data-muted={muted || undefined}>
      {Number(d.slice(8))}
    </span>
  );
  const shownDays = (week: string[]) => (weekends ? week : week.slice(0, 5));
  // one row per status among the records drawn (the key, and a phone day's marks)
  const statuses = (list: unknown[]) => [...new Map(list.map((r) => [def.status(r).labelKey, r])).values()];
  const swatch = (r: unknown) => (
    <span key={def.status(r).labelKey} className="o-cal__swatch" data-tone={def.tone(r)}>
      {def.status(r).s && <Shape s={def.status(r).s!} />}
    </span>
  );
  // a phone column is too narrow for names: each day is one button (count and status marks), its records below
  const compact = phone && (scale === 'month' || scale === 'week');
  const summary = (d: string) => {
    const list = byDay.get(d) ?? [];
    if (list.length === 0) return null;
    const marks = statuses(list);
    return (
      <button
        type="button"
        className="o-cal__summary"
        aria-pressed={picked === d}
        aria-label={`${dayTitle.format(noon(d))} : ${list.length} (${marks.map((r) => label(def.status(r).labelKey)).join(', ')})`}
        onClick={() => setPicked(d)}
      >
        <span className="o-cal__count">{list.length}</span>
        <span className="o-cal__marks">{marks.map(swatch)}</span>
      </button>
    );
  };

  let grid;
  if (err) grid = <ErrorState error={err} onRetry={() => void Promise.all(qs.map((q) => q.refetch()))} />;
  else if (pending && answers.every((x) => x === null)) grid = <Loading rows={5} />;
  else if (scale === 'year') {
    const y = day.slice(0, 4);
    grid = (
      <div className="o-cal__year">
        {Array.from({ length: 12 }, (_, m) => {
          const first = `${y}-${String(m + 1).padStart(2, '0')}-01`;
          return <MiniMonth key={first} month={first} today={today} selected={null} marked={byDay} onPick={(d) => (setDay(d), setScale('day'))} />;
        })}
      </div>
    );
  } else {
    const weeks = scale === 'month' ? monthGrid(day) : [Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(day), i))];
    const cols = scale === 'day' ? [day] : null;
    const head = cols ?? shownDays(weeks[0]!);
    grid = (
      <div ref={setGridEl} className="o-cal__grid" data-scale={scale} data-cols={head.length} data-compact={compact || undefined}>
        <div className="o-cal__head" role="row">
          {head.map((d) => (
            <div key={d} className="o-cal__day-head" role="columnheader">
              {weekdayShort.format(noon(d)).toUpperCase()}
            </div>
          ))}
        </div>
        {(cols ? [cols] : weeks.map(shownDays)).map((w) => (
          <div key={w[0]} className="o-cal__week" role="row">
            {w.map((d, i) => (
              <div key={d} className="o-cal__cell" role="gridcell" aria-label={dayTitle.format(noon(d))}>
                {i === 0 && scale !== 'day' && (
                  <span className="o-cal__week-no" title={t('calendar.weekNo', { n: isoWeek(d) })}>
                    {isoWeek(d)}
                  </span>
                )}
                {dayNumber(d, scale === 'month' && d.slice(0, 7) !== day.slice(0, 7))}
                {compact ? summary(d) : <div className="o-cal__events">{chips(d, scale !== 'month')}</div>}
              </div>
            ))}
          </div>
        ))}
      </div>
    );
  }

  const drawn = scale === 'year' || err ? [] : statuses(scale === 'day' ? (byDay.get(day) ?? []) : rows);
  const inGrid = compact && !err && (scale === 'month' ? monthGrid(day).flat() : Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(day), i))).includes(picked);
  const pickedRows = inGrid ? (byDay.get(picked) ?? []) : [];

  const key = drawn.length > 0 && (
    <ul className="o-cal__key" aria-label={t('calendar.key')}>
      {drawn.map((r) => (
        <li key={def.status(r).labelKey}>
          {swatch(r)}
          {label(def.status(r).labelKey)}
        </li>
      ))}
    </ul>
  );

  return (
    <div className="o-view o-calendar-view">
      <ViewControlPanel search={def.search} prefsKey={def.prefsKey} showNew={!showStubs()} />
      <div className="o-cal__toolbar">
        <span className="o-analysis__group o-cal__nav">
          <button type="button" className="o-btn o-btn--secondary o-cal__arrow" aria-label={t('calendar.prev')} title={t('calendar.prev')} onClick={() => setDay(step(scale, day, -1))}>
            <ChevronIcon className="o-pager__prev" />
          </button>
          <button type="button" className="o-btn o-btn--secondary o-cal__arrow" aria-label={t('calendar.next')} title={t('calendar.next')} onClick={() => setDay(step(scale, day, 1))}>
            <ChevronIcon />
          </button>
        </span>
        <Dropdown
          label={t('calendar.scale')}
          buttonClassName="o-btn o-btn--secondary o-cal__scale o-caret"
          menuClassName="o-menu"
          button={t(`calendar.scales.${scale}`)}
        >
          {(close) => (
            <>
              {(['day', 'week', 'month', 'year'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  role="menuitemradio"
                  aria-checked={scale === s}
                  className="o-menu__item"
                  onClick={() => {
                    close();
                    setScale(s);
                  }}
                >
                  {t(`calendar.scales.${s}`)}
                </button>
              ))}
              <hr className="o-menu__sep" />
              <button type="button" role="menuitemcheckbox" aria-checked={weekends} className="o-menu__item o-menu__item--check" onClick={() => setWeekends(!weekends)}>
                {weekends && <CheckIcon className="o-menu__check" />}
                {t('calendar.weekends')}
              </button>
            </>
          )}
        </Dropdown>
        <button type="button" className="o-btn o-btn--secondary o-cal__today" onClick={() => setDay(today)}>
          {t('calendar.today')}
        </button>
        <h2 className="o-cal__title">{title}</h2>
        {/* in the toolbar, so the grid keeps its place (G-17) */}
        <NotApplied def={def.search} ids={unapplied} />
        {truncated && <p className="o-not-applied">{t('calendar.truncated')}</p>}
        {/* wider than a phone: in the toolbar too, a row under the grid left no room for a chip in a month cell (631px high) */}
        {!phone && key}
        <button type="button" className="o-cal__sidebar-btn" aria-pressed={sidebar} aria-label={t('calendar.sidebar')} title={t('calendar.sidebar')} onClick={() => setSidebar(!sidebar)}>
          <SidebarIcon />
        </button>
      </div>
      <div className="o-content o-cal">
        <div className="o-cal__main" aria-busy={pending || undefined}>
          {grid}
          {phone && key}
          {compact && !err && !pending && (
            <section className="o-cal__list" aria-live="polite">
              {pickedRows.length === 0 ? (
                drawn.length > 0 && <p>{t('calendar.pickDay')}</p>
              ) : (
                <>
                  <h3>{dayTitle.format(noon(picked))}</h3>
                  {pickedRows.map((r) => (
                    <button key={def.rowId(r)} type="button" className="o-cal__row" onClick={() => open(r)}>
                      {swatch(r)}
                      <span className="o-cal__row-label">{def.label(r)}</span>
                      <span className="o-cal__row-status">{label(def.status(r).labelKey)}</span>
                    </button>
                  ))}
                </>
              )}
            </section>
          )}
        </div>
        {sidebar && (
          <aside className="o-cal__sidebar">
            <MiniMonth month={startOfMonth(day)} today={today} selected={day} marked={null} onPick={setDay} withNav onMonth={(m) => setDay(m)} />
          </aside>
        )}
      </div>
    </div>
  );
}

/** Under 48em (as calendar.css). */
function usePhone(): boolean {
  const [query] = useState(() => (typeof window.matchMedia === 'function' ? window.matchMedia('(width < 48em)') : null));
  const [phone, setPhone] = useState(query?.matches ?? false);
  useLayoutEffect(() => {
    const on = () => setPhone(query?.matches ?? false);
    query?.addEventListener('change', on);
    return () => query?.removeEventListener('change', on);
  }, [query]);
  return phone;
}

/** Chip lines that fit in one month cell, measured on the first cell and kept up to date on resize. */
function useChipLines(el: HTMLDivElement | null, on: boolean): number | null {
  const [lines, setLines] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!on || !el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const box = el.querySelector<HTMLElement>('.o-cal__events');
      if (!box) return;
      const css = getComputedStyle(el);
      const chip = parseFloat(css.getPropertyValue('--o-cal-chip-h'));
      const gap = parseFloat(css.getPropertyValue('--o-cal-chip-gap')) || 0;
      setLines(chipLines(box.clientHeight, chip, gap));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el, on]);
  return on ? lines : null;
}

/** A small month (sidebar and year view): weekday letters, days, today circled; ‹ › on the sidebar one. */
function MiniMonth({
  month,
  today,
  selected,
  marked,
  onPick,
  withNav,
  onMonth,
}: {
  month: string;
  today: string;
  selected: string | null;
  marked: Map<string, unknown[]> | null;
  onPick: (d: string) => void;
  withNav?: boolean;
  onMonth?: (m: string) => void;
}) {
  const { t } = useTranslation('views');
  const { monthYear, weekdayNarrow } = useFormats();
  const weeks = monthGrid(month);
  return (
    <div className="o-cal__mini">
      <div className="o-cal__mini-head">
        <span className="o-cal__mini-title">{monthYear.format(noon(month))}</span>
        {withNav && onMonth && (
          <span className="o-cal__mini-nav">
            <button type="button" className="o-cal__mini-arrow" aria-label={t('calendar.prev')} onClick={() => onMonth(step('month', month, -1))}>
              <ChevronIcon className="o-pager__prev" />
            </button>
            <button type="button" className="o-cal__mini-arrow" aria-label={t('calendar.next')} onClick={() => onMonth(step('month', month, 1))}>
              <ChevronIcon />
            </button>
          </span>
        )}
      </div>
      <div className="o-cal__mini-grid">
        {weeks[0]!.map((d) => (
          <span key={`h${d}`} className="o-cal__mini-wd">
            {weekdayNarrow.format(noon(d)).toUpperCase()}
          </span>
        ))}
        {weeks.flat().map((d) => (
          <button
            key={d}
            type="button"
            className="o-cal__mini-day"
            data-today={d === today || undefined}
            data-selected={d === selected || undefined}
            data-muted={d.slice(0, 7) !== month.slice(0, 7) || undefined}
            data-marked={(marked?.get(d)?.length ?? 0) > 0 || undefined}
            onClick={() => onPick(d)}
          >
            {Number(d.slice(8))}
          </button>
        ))}
      </div>
    </div>
  );
}
