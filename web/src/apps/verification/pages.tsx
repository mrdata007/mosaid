// À vérifier (M-CH-01: checks.waiting, oldest first, filters type / age / requester in the URL) and Historique
// (M-CH-07: the checks decided from this tab, each read again with checks.get; read only). ?c=<checkId> opens the
// review of one check (review.tsx) under the list it came from.
import { useQueries } from '@tanstack/react-query';
import { useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { opKey, useApiClient, useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { Shape } from '../../mosaid/Shape';
import { Breadcrumbs, useAction, type Crumb } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { ControlPanel } from '../../views/ControlPanel';
import { formatDateValue } from '../../views/list/widgets';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { AGE_FILTERS, ageDays, checksGetAny, checksWaitingAny, filterWaiting, parseFilters, readHistory, requesters, subjectOf, typesIn, type CheckDetail, type WaitingFilters, type WaitingRow } from './logic';
import { CheckReview, StatusBadge } from './review';
import './verification.css';

function useCrumbs(checkTitle: string | null): Crumb[] {
  const a = useAction();
  const label = useLabel();
  const [params] = useSearchParams();
  const title = label(a.action.titleKey);
  if (!checkTitle) return [{ label: title }];
  const back = new URLSearchParams(params);
  back.delete('c');
  const q = back.toString();
  return [{ label: title, to: `/a/${a.app.id}/${a.actionId}${q ? `?${q}` : ''}` }, { label: checkTitle }];
}

function SubjectCell({ type }: { type: string }) {
  const { t } = useTranslation('verification');
  const s = subjectOf(type);
  return (
    <span className="o-verif__type" data-subject={s} title={s === 'unknown' ? type : undefined}>
      <Shape s={s === 'unknown' ? 'warn' : 'info'} />
      {t(`subject.${s}`)}
    </span>
  );
}

function AgeCell({ requestedAt, now }: { requestedAt: string; now: Date }) {
  const { t } = useTranslation('verification');
  const d = ageDays(requestedAt, now);
  return (
    <span className="o-verif__age" data-old={d >= 7 || undefined}>
      {d === 0 ? t('age.today') : t('age.days', { count: d })}
    </span>
  );
}

const rowKey = (open: () => void) => (e: KeyboardEvent) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    open();
  }
};

function WaitingTable({ rows, now, onOpen }: { rows: WaitingRow[]; now: Date; onOpen: (id: string) => void }) {
  const { t } = useTranslation('verification');
  return (
    <div className="o-list__scroll o-verif__waiting" role="region" aria-label={t('waiting.title')} tabIndex={0}>
      <table className="o-list o-verif__list">
        <thead>
          <tr>
            <th className="o-list__head">{t('col.type')}</th>
            <th className="o-list__head">{t('col.subject')}</th>
            <th className="o-list__head">{t('col.requestedBy')}</th>
            <th className="o-list__head">{t('col.requestedAt')}</th>
            <th className="o-list__head">{t('col.age')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="o-list__row" tabIndex={0} data-check={r.id} onClick={() => onOpen(r.id)} onKeyDown={rowKey(() => onOpen(r.id))}>
              <td className="o-list__cell">
                <SubjectCell type={r.subjectType} />
                {r.requestedByName && <small className="o-verif__compact"><span>{t('col.requestedBy')}</span><bdi>{r.requestedByName}</bdi></small>}
              </td>
              <td className="o-list__cell">
                {r.partnerName && <bdi>{r.partnerName}</bdi>}
                {!r.partnerName && (r.subjectType === 'customer' || r.subjectType === 'supplier') && t('waiting.partnerHidden')}
                {r.bill && (
                  <span className="o-verif__bill">
                    <span>{[r.bill.supplierName, r.bill.supplierRef].filter(Boolean).join(' · ')}</span>
                    {r.bill.totalCentimes !== null && <Money centimes={r.bill.totalCentimes} />}
                  </span>
                )}
                <small className="o-verif__compact">
                  <time dir="ltr" dateTime={r.requestedAt}>{formatDateValue(r.requestedAt)}</time>
                  <AgeCell requestedAt={r.requestedAt} now={now} />
                </small>
              </td>
              <td className="o-list__cell">{r.requestedByName}</td>
              <td className="o-list__cell">
                <span dir="ltr">{formatDateValue(r.requestedAt)}</span>
              </td>
              <td className="o-list__cell">
                <AgeCell requestedAt={r.requestedAt} now={now} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Filters({ rows, f, onChange }: { rows: WaitingRow[]; f: WaitingFilters; onChange: (f: WaitingFilters) => void }) {
  const { t } = useTranslation('verification');
  const types = typesIn(rows);
  const people = requesters(rows);
  return (
    <div className="o-verif__filters" role="group" aria-label={t('filters.label')}>
      <select className="o-field__input" aria-label={t('filters.type')} value={f.type} onChange={(e) => onChange({ ...f, type: e.target.value })}>
        <option value="all">{t('filters.allTypes')}</option>
        {types.map((s) => (
          <option key={s} value={s}>
            {t(`subject.${s}`)}
          </option>
        ))}
      </select>
      <select className="o-field__input" aria-label={t('filters.age')} value={f.age} onChange={(e) => onChange({ ...f, age: e.target.value as WaitingFilters['age'] })}>
        {AGE_FILTERS.map((a) => (
          <option key={a} value={a}>
            {t(`filters.ages.${a}`)}
          </option>
        ))}
      </select>
      <select className="o-field__input" aria-label={t('filters.requester')} value={f.requester} onChange={(e) => onChange({ ...f, requester: e.target.value })}>
        <option value="all">{t('filters.allRequesters')}</option>
        {people.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Review screen of ?c=<id>, under the page's crumbs. */
function ReviewScreen({ checkId, asked }: { checkId: string; asked: WaitingRow | undefined }) {
  const { t } = useTranslation('verification');
  const q = useOp(checksGetAny, { checkId });
  const crumbs = useCrumbs(asked?.partnerName ?? (q.data ? t(`subject.${subjectOf(q.data.subjectType)}`) : t('review.back')));
  return (
    <div className="o-form-view o-verif">
      <ControlPanel start={<Breadcrumbs crumbs={crumbs} />} />
      <div className="o-content">
        <CheckReview checkId={checkId} asked={asked} />
      </div>
    </div>
  );
}

export function WaitingPage() {
  const { t } = useTranslation('verification');
  const [params, setParams] = useSearchParams();
  const [now] = useState(() => new Date());
  const q = useOp(checksWaitingAny, { includePartnerName: true });
  const f = parseFilters(params);
  const crumbs = useCrumbs(null);
  const open = params.get('c');
  const rows = filterWaiting(q.data ?? [], f, now);
  if (open) return <ReviewScreen checkId={open} asked={q.data?.find((r) => r.id === open)} />;

  const setFilters = (next: WaitingFilters) => {
    const p = new URLSearchParams(params);
    for (const [k, v, d] of [['type', next.type, 'all'], ['age', next.age, 'all'], ['by', next.requester, 'all']] as const) if (v === d) p.delete(k);
    else p.set(k, v);
    setParams(p, { replace: true });
  };
  const openCheck = (id: string) => {
    const p = new URLSearchParams(params);
    p.set('c', id);
    setParams(p);
  };

  let body;
  if (q.isPending) body = <Loading rows={6} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else if (q.data.length === 0) body = <Empty title={t('waiting.empty')} help={t('waiting.emptyHelp')} />;
  else if (rows.length === 0) body = <Empty title={t('waiting.noMatch')} />;
  else body = <WaitingTable rows={rows} now={now} onOpen={openCheck} />;

  return (
    <div className="o-list-view o-verif">
      <ControlPanel
        start={<Breadcrumbs crumbs={crumbs} />}
        middle={q.data && q.data.length > 0 ? <Filters rows={q.data} f={f} onChange={setFilters} /> : undefined}
        end={
          q.data && (
            <span className="o-verif__count" role="status">
              {t('waiting.count', { count: rows.length })}
            </span>
          )
        }
      />
      <div className="o-content">{body}</div>
    </div>
  );
}

export function HistoryPage() {
  const { t } = useTranslation('verification');
  const client = useApiClient();
  const [params, setParams] = useSearchParams();
  const [ids] = useState(() => readHistory());
  const crumbs = useCrumbs(null);
  const results = useQueries({ queries: ids.map((checkId) => ({ queryKey: opKey(checksGetAny, { checkId }), queryFn: () => client.callOp(checksGetAny, { checkId }) })) });
  const open = params.get('c');
  if (open) return <ReviewScreen checkId={open} asked={undefined} />;

  const pending = results.some((r) => r.isPending);
  const failed = results.find((r) => r.isError);
  const rows = results.map((r) => r.data).filter((d): d is CheckDetail => Boolean(d));
  let body;
  if (pending) body = <Loading rows={4} />;
  else if (failed) body = <ErrorState error={failed.error} onRetry={() => void failed.refetch()} />;
  else if (rows.length === 0) body = <Empty title={t('history.empty')} help={t('history.help')} />;
  else
    body = (
      <>
        <p className="o-verif__muted o-verif__help">{t('history.help')}</p>
        <div className="o-list__scroll">
          <table className="o-list o-verif__list">
            <thead>
              <tr>
                <th className="o-list__head">{t('col.type')}</th>
                <th className="o-list__head">{t('col.status')}</th>
                <th className="o-list__head">{t('col.requestedBy')}</th>
                <th className="o-list__head">{t('col.decidedBy')}</th>
                <th className="o-list__head">{t('col.decidedAt')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const openIt = () => {
                  const p = new URLSearchParams(params);
                  p.set('c', c.id);
                  setParams(p);
                };
                return (
                  <tr key={c.id} className="o-list__row" tabIndex={0} data-check={c.id} onClick={openIt} onKeyDown={rowKey(openIt)}>
                    <td className="o-list__cell">
                      <SubjectCell type={c.subjectType} />
                    </td>
                    <td className="o-list__cell">
                      <StatusBadge status={c.status} />
                      {c.selfApproved && (
                        <span className="o-badge o-verif__self" data-tone="warning">
                          <Shape s="warn" />
                          {t('history.self')}
                        </span>
                      )}
                    </td>
                    <td className="o-list__cell">{c.requestedByName}</td>
                    <td className="o-list__cell">{c.decidedByName}</td>
                    <td className="o-list__cell">{c.decidedAt && <span dir="ltr">{formatDateValue(c.decidedAt)}</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </>
    );

  return (
    <div className="o-list-view o-verif">
      <ControlPanel start={<Breadcrumbs crumbs={crumbs} />} />
      <div className="o-content">{body}</div>
    </div>
  );
}
