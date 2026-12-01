// G9 (UI review 2026-11-30): Échéances as a month calendar, from the SAME tenders.calendar answer as the list (one
// month, the page's ?m=). Weeks start on Monday; the grid mirrors in RTL (CSS grid follows the direction, the
// arrows follow the eye). Each day shows its deadlines (reference, short type, urgency words in their colour);
// more than fit -> "+N", which opens the day's list. Arrows move between days, Enter opens the day. Under 48em
// (phone) the grid becomes an agenda: the days that have deadlines, one under the other, no sideways scroll.
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useLabel } from '../../shell/context';
import { useMediaQuery } from '../../styles/useMediaQuery';
import { fitChips } from '../../views/calendar/dates';
import { Dialog } from '../../views/dialog/Dialog';
import { Empty } from '../../views/states/states';
import type { LabelKey } from '../registry';
import { eventLink, focusStart, monthOf, monthWeeks, moveDay, urgency, type CalendarEvent } from './echeances-calendar';
import { byDay, localText, monthRange } from './logic';
import { mk, mt } from './ui';
import './echeances-calendar.css';

/** Deadline lines a month cell holds before "+N" (the last line then becomes "+N"). */
const CELL_LINES = 3;

const noon = (day: string) => new Date(`${day}T12:00:00Z`);
const weekdayFmt = (lang: string, weekday: 'short' | 'long') => new Intl.DateTimeFormat(lang === 'ar' ? 'ar-MA' : 'fr-MA', { weekday, timeZone: 'UTC' });

/** "mercredi 16 décembre 2026": the weekday from Intl in the active language, the month from the Marchés catalogue. */
export function dayName(day: string, lang: string): string {
  return mt('echeances.dayName', {
    weekday: weekdayFmt(lang, 'long').format(noon(day)),
    day: Number(day.slice(8)),
    month: mt(`echeances.months.${Number(day.slice(5, 7))}`),
    year: day.slice(0, 4),
  });
}

/** The urgency in words, in its colour (never colour alone). */
export function UrgencyChip({ day, today }: { day: string; today: string }) {
  const u = urgency(day, today);
  const words = u.key === 'passed' ? mt('echeances.passed') : u.key === 'today' ? mt('chip.today') : mt('chip.days', { count: u.n });
  return (
    <span className="o-mp-chip o-mp-cal__urgency" data-tone={u.tone}>
      {words}
    </span>
  );
}

function KindChip({ e }: { e: CalendarEvent }) {
  return (
    <span className="o-mp-cal__kind" data-kind={e.kind} title={mt(`calendarKind.${e.kind}`)}>
      {mt(`echeances.kindShort.${e.kind}`)}
    </span>
  );
}

const eventKey = (e: CalendarEvent, i: number) => `${e.kind}-${e.tenderId}-${e.guaranteeId ?? ''}-${i}`;

/** One deadline in full (the day's list and the agenda): type, urgency, hour, reference (opens the same page as the list), buyer, stage. */
function EventItem({ e, today }: { e: CalendarEvent; today: string }) {
  return (
    <li className="o-mp-cal-item" data-kind={e.kind}>
      <div className="o-mp-cal-item__top">
        <span className="o-mp-cal-item__kind">{mt(`calendarKind.${e.kind}`)}</span>
        <UrgencyChip day={e.day} today={today} />
        {e.local && (
          <span className="o-mp-cal-item__time" dir="ltr">
            {localText(e.local).slice(11)}
          </span>
        )}
      </div>
      <Link className="o-mp-event__ref" to={eventLink(e)}>
        {e.reference}
      </Link>
      <span className="o-mp-cal-item__sub o-mp-muted">
        <span>{e.buyerName}</span>
        <span>{mt(`stage.${e.stage}`)}</span>
      </span>
    </li>
  );
}

export function EcheancesCalendar({
  year,
  month,
  events,
  today,
  busy,
  onMonth,
}: {
  year: number;
  month: number;
  events: readonly CalendarEvent[];
  today: string;
  busy: boolean;
  onMonth: (ym: { year: number; month: number }) => void;
}) {
  const phone = useMediaQuery('(width < 48em)');
  // only the shown month's rows (a placeholder answer of the month before never lands in this grid)
  const { from, to } = monthRange(year, month);
  const shown = events.filter((e) => e.day >= from && e.day <= to);
  return phone ? <Agenda year={year} month={month} events={shown} today={today} busy={busy} /> : <MonthGrid year={year} month={month} events={shown} today={today} busy={busy} onMonth={onMonth} />;
}

function monthTitle(year: number, month: number) {
  return mt('echeances.gridLabel', { month: mt(`echeances.months.${month}`), year });
}

/** Phone: the days of the month that have deadlines, one under the other. */
function Agenda({ year, month, events, today, busy }: { year: number; month: number; events: readonly CalendarEvent[]; today: string; busy: boolean }) {
  const label = useLabel();
  const { i18n } = useTranslation('marches');
  if (events.length === 0 && !busy) return <Empty title={label(mk('echeances.empty'))} help={label(mk('echeances.emptyHelp'))} />;
  return (
    <ol className="o-mp-agenda" aria-label={monthTitle(year, month)} aria-busy={busy || undefined}>
      {byDay(events).map((d) => (
        <li key={d.day} className="o-mp-agenda__day" data-today={d.day === today || undefined}>
          <h2 className="o-mp-agenda__title">
            {dayName(d.day, i18n.language)}
            {d.day === today && <span className="o-mp-agenda__today">{mt('echeances.today')}</span>}
          </h2>
          <ul className="o-mp-cal-list">
            {d.rows.map((e, i) => (
              <EventItem key={eventKey(e, i)} e={e} today={today} />
            ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}

function MonthGrid({
  year,
  month,
  events,
  today,
  busy,
  onMonth,
}: {
  year: number;
  month: number;
  events: readonly CalendarEvent[];
  today: string;
  busy: boolean;
  onMonth: (ym: { year: number; month: number }) => void;
}) {
  const label = useLabel();
  const { i18n } = useTranslation('marches');
  const lang = i18n.language;
  const weeks = monthWeeks(year, month);
  const { from, to } = monthRange(year, month);
  const days = new Map(byDay(events).map((d) => [d.day, d.rows]));
  const [focus, setFocus] = useState<string | null>(null);
  const active = focus && focus >= from && focus <= to ? focus : focusStart(year, month, today);
  const [open, setOpen] = useState<string | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const wantFocus = useRef(false);
  const hintId = useId();

  // after an arrow key (even into another month), the keyboard focus follows the active day
  // (into another month: once that month is drawn, i.e. the active day is the one asked)
  useEffect(() => {
    if (!wantFocus.current || active !== focus) return;
    wantFocus.current = false;
    gridRef.current?.querySelector<HTMLElement>(`[data-day="${active}"]`)?.focus();
  }, [active, focus]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      if ((e.target as HTMLElement).dataset.day !== active) return;
      e.preventDefault();
      if ((days.get(active)?.length ?? 0) > 0) setOpen(active);
      return;
    }
    // the page's direction (html dir, set with the language): in RTL the grid is mirrored
    const rtl = e.currentTarget.closest('[dir]')?.getAttribute('dir') === 'rtl';
    const next = moveDay(active, e.key, rtl);
    if (!next) return;
    e.preventDefault();
    wantFocus.current = true;
    setFocus(next);
    if (next < from || next > to) onMonth(monthOf(next));
  };

  const short = weekdayFmt(lang, 'short');
  const long = weekdayFmt(lang, 'long');
  const title = monthTitle(year, month);
  return (
    <>
      {events.length === 0 && !busy && (
        <p className="o-mp-muted o-mp-cal__empty" role="status">
          {label(mk('echeances.empty'))}
        </p>
      )}
      <p id={hintId} className="o-mp-cal__hidden">
        {mt('echeances.keysHint')}
      </p>
      <div ref={gridRef} className="o-mp-cal" role="grid" aria-label={title} aria-describedby={hintId} aria-busy={busy || undefined} onKeyDown={onKey}>
        <div className="o-mp-cal__row o-mp-cal__head" role="row">
          {weeks[0]!.map((d) => (
            <div key={d.day} className="o-mp-cal__wd" role="columnheader" aria-label={long.format(noon(d.day))}>
              {short.format(noon(d.day))}
            </div>
          ))}
        </div>
        {weeks.map((w) => (
          <div key={w[0]!.day} className="o-mp-cal__row" role="row">
            {w.map(({ day, inMonth }) => {
              const rows = inMonth ? (days.get(day) ?? []) : [];
              const fit = fitChips(rows.length, CELL_LINES);
              const isToday = day === today;
              return (
                <div
                  key={day}
                  className="o-mp-cal__cell"
                  role="gridcell"
                  data-day={inMonth ? day : undefined}
                  data-out={!inMonth || undefined}
                  data-today={isToday || undefined}
                  aria-current={isToday ? 'date' : undefined}
                  aria-label={inMonth ? mt('echeances.dayCount', { date: dayName(day, lang), count: rows.length }) : undefined}
                  aria-hidden={inMonth ? undefined : true}
                  tabIndex={inMonth ? (day === active ? 0 : -1) : undefined}
                  onFocus={() => inMonth && day !== active && setFocus(day)}
                >
                  <span className="o-mp-cal__no" aria-hidden="true">
                    {Number(day.slice(8))}
                  </span>
                  {rows.length > 0 && (
                    <ul className="o-mp-cal__events">
                      {rows.slice(0, fit.shown).map((e, i) => (
                        <li key={eventKey(e, i)}>
                          <Link
                            className="o-mp-cal__ev"
                            data-tone={urgency(e.day, today).tone}
                            to={eventLink(e)}
                            tabIndex={-1}
                            title={`${mt(`calendarKind.${e.kind}`)} · ${e.buyerName}${e.local ? ` · ${localText(e.local).slice(11)}` : ''}`}
                          >
                            <span className="o-mp-cal__ref">{e.reference}</span>
                            <span className="o-mp-cal__meta">
                              <KindChip e={e} />
                              <UrgencyChip day={e.day} today={today} />
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                  {fit.more > 0 && (
                    <button type="button" className="o-mp-cal__more" tabIndex={-1} aria-label={mt('echeances.moreLabel', { date: dayName(day, lang), count: rows.length })} onClick={() => setOpen(day)}>
                      <bdi dir="ltr">{mt('echeances.more', { count: fit.more })}</bdi>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {open && (
        <Dialog title={dayName(open, lang)} onClose={() => setOpen(null)} buttons={[{ label: label('views:dialog.close' as LabelKey), onClick: () => setOpen(null) }]}>
          <ul className="o-mp-cal-list" aria-label={dayName(open, lang)}>
            {(days.get(open) ?? []).map((e, i) => (
              <EventItem key={eventKey(e, i)} e={e} today={today} />
            ))}
          </ul>
        </Dialog>
      )}
    </>
  );
}
