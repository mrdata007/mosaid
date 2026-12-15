// Marchés pages of W10b (Verdict MP1): M-MP-03 Échéances (tenders.calendar for one month, grouped by the server's
// Casablanca day; the hour is the server's wall-clock text) and "Pièces à renouveler" (vault.expiring: the company's
// papers expired or expiring, relative to the Casablanca calendar day, each opening Documents M-DO-31). The
// month shown is ?m=YYYY-MM, else today's Casablanca month: it only picks the range asked, no time is converted.
// G9: the same month also as a calendar (List / Calendrier, kept in this browser; the list stays the default).
import { daysFromToday } from '../../lib/calendarDay';
import { tendersCalendar, vaultExpiring } from '@erp/contract';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useOp } from '../../api/query';
import { readPref, writePref } from '../../lib/prefs';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { showStubs } from '../../views/replica';
import { dayKey } from '../../views/chatter/time';
import { dateText } from '../../views/form/parse';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { ViewSwitcher } from '../../views/ViewSwitcher';
import { eventLink, isEcheancesView, monthOf, type EcheancesView } from './echeances-calendar';
import { EcheancesCalendar } from './echeances-view';
import { byDay, localText, monthRange, parseMonth, shiftMonth, vaultTone } from './logic';
import { mk, mt } from './ui';

function useTitle() {
  const a = useAction();
  const label = useLabel();
  return label(a.action.titleKey);
}

/** M-MP-03 Échéances: one month of deadlines, openings, site visits, questions and caution releases. */
export function EcheancesPage() {
  const label = useLabel();
  const title = useTitle();
  const [params, setParams] = useSearchParams();
  // today's Casablanca day, once per screen (urgency words and the Aujourd'hui button)
  const [today] = useState(() => dayKey(new Date().toISOString()));
  const ym = parseMonth(params.get('m')) ?? monthOf(today);
  const setYm = (next: { year: number; month: number }) => {
    const p = new URLSearchParams(params);
    p.set('m', `${next.year}-${String(next.month).padStart(2, '0')}`);
    setParams(p, { replace: true });
  };
  const [view, setViewState] = useState<EcheancesView>(() => readPref(`marches.echeances.start`, 'list', isEcheancesView));
  const setView = (v: EcheancesView) => {
    setViewState(v);
    writePref(`marches.echeances.start`, v);
  };
  const range = monthRange(ym.year, ym.month);
  // the same op and input as the list; the calendar keeps the last month on screen while the next one loads
  const q = useOp(tendersCalendar, range, { keepPrevious: view === 'calendar' });
  let body;
  if (q.isPending) body = <Loading rows={5} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (view === 'calendar') body = <EcheancesCalendar year={ym.year} month={ym.month} events={q.data} today={today} busy={q.isPlaceholderData} onMonth={setYm} />;
  else if (q.data.length === 0) body = <Empty title={label(mk('echeances.empty'))} help={label(mk('echeances.emptyHelp'))} />;
  else
    body = (
      <div className="o-mp-days">
        {byDay(q.data).map((d) => (
          <section key={d.day} className="o-mp-day" aria-label={dateText(d.day)}>
            <h2 className="o-mp-day__title" dir="ltr">
              {dateText(d.day)}
            </h2>
            <ul className="o-mp-day__list">
              {d.rows.map((e, i) => (
                <li key={`${e.kind}-${e.tenderId}-${e.guaranteeId ?? ''}-${i}`} className="o-mp-event" data-kind={e.kind}>
                  <span className="o-mp-event__time" dir="ltr">
                    {e.local ? localText(e.local).slice(11) : ''}
                  </span>
                  <span className="o-mp-event__kind">{mt(`calendarKind.${e.kind}`)}</span>
                  <Link className="o-mp-event__ref" to={eventLink(e)}>
                    {e.reference}
                  </Link>
                  <span className="o-mp-event__buyer o-mp-muted">{e.buyerName}</span>
                  <span className="o-mp-event__stage o-mp-muted">{mt(`stage.${e.stage}`)}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    );
  return (
    <div className="o-list-view o-mp-page o-mp-echeances" data-bureau={showStubs() ? undefined : 'page'}>
      <ControlPanel
        start={<Breadcrumbs crumbs={[{ label: title }]} />}
        end={
          <>
            <div className="o-mp-month" role="group" aria-label={label(mk('echeances.month'))}>
              <button type="button" className="o-btn o-btn--secondary" aria-label={label(mk('echeances.prev'))} onClick={() => setYm(shiftMonth(ym.year, ym.month, -1))}>
                {label(mk('echeances.prevSign'))}
              </button>
              <span className="o-mp-month__name" role="status">
                {mt('echeances.monthName', { month: mt(`echeances.months.${ym.month}`), year: ym.year })}
              </span>
              <button type="button" className="o-btn o-btn--secondary" aria-label={label(mk('echeances.next'))} onClick={() => setYm(shiftMonth(ym.year, ym.month, 1))}>
                {label(mk('echeances.nextSign'))}
              </button>
              <button type="button" className="o-btn o-btn--secondary" onClick={() => setYm(monthOf(today))}>
                {label(mk('echeances.today'))}
              </button>
            </div>
            {/* List / Calendrier after the month (their own row on a phone) */}
            <ViewSwitcher views={['list', 'calendar']} order={['list', 'calendar']} active={view} onChange={(v) => setView(v === 'calendar' ? 'calendar' : 'list')} />
          </>
        }
      />
      <div className="o-content">{body}</div>
    </div>
  );
}

const WITHIN = [30, 60, 90, 180] as const;

/** Pièces à renouveler: the company's papers expired or expiring (vault.expiring, Drive rules on the server). */
export function PiecesPage() {
  const label = useLabel();
  const title = useTitle();
  const [within, setWithin] = useState<number>(60);
  const q = useOp(vaultExpiring, { withinDays: within });
  let body;
  if (q.isPending) body = <Loading rows={5} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.length === 0) body = <Empty title={label(mk('vault.empty'))} help={mt('vault.emptyHelp', { days: within })} />;
  else
    body = (
      <div className="o-list__scroll">
        <table data-mobile-rows="vault" className="o-list o-mp-vault" aria-label={title}>
          <thead>
            <tr>
              <th className="o-list__head">{label(mk('vault.name'))}</th>
              <th className="o-list__head">{label(mk('vault.docType'))}</th>
              <th className="o-list__head">{label(mk('vault.expiresOn'))}</th>
              <th className="o-list__head">{label(mk('vault.state'))}</th>
            </tr>
          </thead>
          <tbody>
            {q.data.map((p) => {
              const days = daysFromToday(p.expiresOn) ?? p.daysLeft;
              const tone = vaultTone({ daysLeft: days, expired: days < 0 });
              return (
                <tr key={p.documentId} className="o-list__row" data-tone={tone}>
                  <td data-rank="1" data-caption={label(mk('vault.name'))} className="o-list__cell">
                    <Link to={`/a/documents/documents?ws=${p.folderId}&doc=${p.documentId}`}>{p.name}</Link>
                  </td>
                  <td data-rank="4" data-caption={label(mk('vault.docType'))} className="o-list__cell">{mt(`docType.${p.docType}`, { defaultValue: p.docType })}</td>
                  <td data-rank="2" data-caption={label(mk('vault.expiresOn'))} className="o-list__cell" dir="ltr">
                    {dateText(p.expiresOn)}
                  </td>
                  <td data-rank="3" data-caption={label(mk('vault.state'))} className="o-list__cell">
                    <span className="o-mp-chip" data-tone={tone}>
                      {days < 0 ? mt('vault.expired', { count: Math.abs(days) }) : days === 0 ? mt('vault.today') : mt('vault.left', { count: days })}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  return (
    <div className="o-list-view o-mp-page" data-bureau={showStubs() ? undefined : 'page'}>
      <ControlPanel
        start={<Breadcrumbs crumbs={[{ label: title }]} />}
        end={
          <label className="o-mp-within">
            <span>{label(mk('vault.within'))}</span>
            <select className="o-field__input" value={within} onChange={(e) => setWithin(Number(e.target.value))}>
              {WITHIN.map((d) => (
                <option key={d} value={d}>
                  {mt('vault.days', { count: d })}
                </option>
              ))}
            </select>
          </label>
        }
      />
      <div className="o-content">{body}</div>
    </div>
  );
}
