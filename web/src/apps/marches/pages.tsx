// Marchés pages of W10b (Verdict MP1): M-MP-03 Échéances (tenders.calendar for one month, grouped by the server's
// Casablanca day; the hour is the server's wall-clock text) and "Pièces à renouveler" (vault.expiring: the company's
// papers expired or expiring, green / orange / red from the server's daysLeft, each opening Documents M-DO-31). The
// month shown is ?m=YYYY-MM, else the browser's month: it only picks the range asked, no time is converted.
import { tendersCalendar, vaultExpiring, type OpOutput } from '@erp/contract';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useOp } from '../../api/query';
import { Breadcrumbs, useAction } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { dateText } from '../../views/form/parse';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { byDay, localText, monthRange, parseMonth, shiftMonth, vaultTone } from './logic';
import { mk, mt } from './ui';

type Event = OpOutput<typeof tendersCalendar>[number];

function useTitle() {
  const a = useAction();
  const label = useLabel();
  return label(a.action.titleKey);
}

function eventLink(e: Event): string {
  return e.kind === 'guarantee_release' && e.guaranteeId ? `/a/marches/cautions/${e.guaranteeId}` : `/a/marches/appels-offres/${e.tenderId}`;
}

/** M-MP-03 Échéances: one month of deadlines, openings, site visits, questions and caution releases. */
export function EcheancesPage() {
  const label = useLabel();
  const title = useTitle();
  const [params, setParams] = useSearchParams();
  const [today] = useState(() => ({ year: new Date().getFullYear(), month: new Date().getMonth() + 1 }));
  const ym = parseMonth(params.get('m')) ?? today;
  const setYm = (next: { year: number; month: number }) => {
    const p = new URLSearchParams(params);
    p.set('m', `${next.year}-${String(next.month).padStart(2, '0')}`);
    setParams(p, { replace: true });
  };
  const range = monthRange(ym.year, ym.month);
  const q = useOp(tendersCalendar, range);
  let body;
  if (q.isPending) body = <Loading rows={5} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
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
    <div className="o-list-view o-mp-page">
      <ControlPanel
        start={<Breadcrumbs crumbs={[{ label: title }]} />}
        end={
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
          </div>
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
        <table className="o-list o-mp-vault" aria-label={title}>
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
              const tone = vaultTone(p);
              return (
                <tr key={p.documentId} className="o-list__row" data-tone={tone}>
                  <td className="o-list__cell">
                    <Link to={`/a/documents/documents?ws=${p.folderId}&doc=${p.documentId}`}>{p.name}</Link>
                  </td>
                  <td className="o-list__cell">{mt(`docType.${p.docType}`, { defaultValue: p.docType })}</td>
                  <td className="o-list__cell" dir="ltr">
                    {dateText(p.expiresOn)}
                  </td>
                  <td className="o-list__cell">
                    <span className="o-mp-chip" data-tone={tone}>
                      {p.expired ? mt('vault.expired', { count: Math.abs(p.daysLeft) }) : p.daysLeft === 0 ? mt('vault.today') : mt('vault.left', { count: p.daysLeft })}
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
    <div className="o-list-view o-mp-page">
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
