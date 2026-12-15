import { moneyFinanceWeeklyRows, type WeeklyMoneyFact, type WeeklyMoneyKey, type WeeklyMoneyRow } from '@erp/contract';
import { useQueries } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigationType, useSearchParams } from 'react-router';
import { ApiFailure } from '../../api/errors';
import { opKey, useApiClient, useOp } from '../../api/query';
import { formatBigIntMoney, formatNumber0 } from '../../i18n/format';
import { usePermissions } from '../../shell/context';
import { recallScroll, rememberScroll } from '../../shell/trail-steps';
import { formatDateValue } from '../../views/list/widgets';
import { Loading } from '../../views/states/states';
import { ReminderDraft } from './ReminderDraft';
import { daysUntil, DOT, recordLink } from './week';

const units = { late: 'clients', bills: 'documents', incoming: 'instruments', outgoing: 'issued' } as const;
const statuses = ['posted', 'confirmed', 'recorded', 'deposited', 'given'] as const;
type Changed = (revision: string) => void;

export function Retry({ refresh }: { refresh: () => void }) {
  const { t } = useTranslation('accueil');
  return (
    <div role="alert" className="o-finance-retry">
      <span>{t('weekly.error')}</span>
      <button className="o-btn o-btn--secondary" type="button" onClick={refresh}>{t('retry')}</button>
    </div>
  );
}

function Deadline({ today, date }: { today: string; date: string }) {
  const { t } = useTranslation('accueil');
  const days = daysUntil(today, date);
  const when = days === 0 ? t('weekly.today')
    : days < 0 ? t('weekly.overdue', { count: -days }) : t('weekly.inDays', { count: days });
  return <span className="o-weekly-when" data-urgent={days <= 0 || undefined}>{when}</span>;
}

function Proof({ fact, today, changed }: { fact: WeeklyMoneyFact; today: string; changed: Changed }) {
  const { t } = useTranslation('accueil');
  const granted = usePermissions();
  const location = useLocation();
  const [draft, setDraft] = useState<WeeklyMoneyRow | null>(null);
  const [pages, setPages] = useState<(string | null)[]>([null]);
  const cursor = pages.at(-1) ?? null;
  // Page one is shared with the priority list. Only fetch another page after an explicit request.
  const query = useOp(moneyFinanceWeeklyRows, { key: fact.key, revision: fact.revision, cursor }, { enabled: cursor !== null, retry: false });
  const stale = !query.isFetching && (query.data?.stale || query.error?.status === 403);
  useEffect(() => {
    if (stale && cursor !== null) changed(fact.revision);
  }, [stale, changed, fact.revision, cursor]);

  if (stale || query.isFetching) return <Loading rows={2} />;
  if (query.isError || query.isPaused) return <Retry refresh={() => void query.refetch()} />;
  if (!query.data) return <Loading rows={2} />;
  const { rows, nextCursor } = query.data;
  function savePosition(link: HTMLAnchorElement) {
    const panel = link.closest('.o-finance');
    if (panel) rememberScroll(location.key, 'o-finance', panel.scrollTop);
  }
  const canDraft = granted.has('finance:receivables') && granted.has('collection.view') && granted.has('collection.send');
  return (
    <div className="o-weekly-proof">
      <ul aria-label={t(`weekly.${fact.key}`)}>
        {rows.map(row => {
          const status = statuses.find(s => s === row.status);
          const href = recordLink(fact.key, row, granted);
          const name = <><strong><bdi>{row.reference || t('weekly.record')}</bdi></strong> <bdi>{row.party}</bdi></>;
          return (
            <li key={row.source + row.id}>
              <div>
                {href ? <Link to={href} state={{ from: location.pathname + location.search }} onClick={e => savePosition(e.currentTarget)}>{name}</Link> : name}
                <small>{t('weekly.due')} <bdi dir="ltr">{formatDateValue(row.dueDate)}</bdi>{DOT}{status ? t(`weekly.status.${status}`) : <bdi>{row.status}</bdi>}</small>
                <Deadline today={today} date={row.dueDate} />
              </div>
              <bdi dir="ltr">{formatBigIntMoney(row.centimes)}</bdi>
              {canDraft && href && row.source === 'invoice' && (
                <button type="button" className="o-weekly-draft" onClick={() => setDraft(row)}
                  aria-label={t('weekly.draft.forInvoice', { reference: row.reference })}>{t('weekly.draft.title')}</button>
              )}
            </li>
          );
        })}
      </ul>
      {pages.length > 1 && <button type="button" className="o-btn o-btn--secondary" onClick={() => setPages(pages.slice(0, -1))}>{t('weekly.previous')}</button>}
      {nextCursor && <button type="button" className="o-btn o-btn--secondary" onClick={() => setPages([...pages, nextCursor])}>{t('weekly.next')}</button>}
      {draft && canDraft && <ReminderDraft row={draft} close={() => setDraft(null)} />}
    </div>
  );
}

export function WeeklyFacts({ facts, today, changed }: { facts: WeeklyMoneyFact[]; today: string; changed: Changed }) {
  const { t } = useTranslation('accueil');
  const [params, setParams] = useSearchParams();
  const open = params.get('detail');
  const location = useLocation();
  const navigation = useNavigationType();
  const client = useApiClient();
  // The server returns only authorized groups, ordered by due date within each one.
  // Never infer a total from the first 50 rows or include a rejected revision.
  const pages = useQueries({ queries: facts.map(fact => {
    const input = { key: fact.key, revision: fact.revision, cursor: null };
    return {
      queryKey: opKey(moneyFinanceWeeklyRows, input),
      queryFn: ({ signal }: { signal: AbortSignal }) => client.callOp(moneyFinanceWeeklyRows, input, signal),
      retry: false,
    };
  }) });
  const invalid = pages.findIndex(p => !p.isFetching && (p.data?.stale || (p.error instanceof ApiFailure && p.error.status === 403)));
  const rejected = facts[invalid]?.revision;
  useEffect(() => { if (rejected) changed(rejected); }, [rejected, changed]);
  // The shell can restore a partially loaded screen before the priority list and its rows
  // have reached their final height. Restore the recorded position once those reads settle.
  const settled = !rejected && pages.every(p => !p.isFetching);
  useLayoutEffect(() => {
    if (!open || !settled || navigation !== 'POP') return;
    const top = recallScroll(location.key)['o-finance'];
    const panel = document.getElementById('weekly-' + open)?.closest('.o-finance');
    if (panel && top) {
      panel.scrollTop = top;
      rememberScroll(location.key, 'o-finance', 0);
    }
  }, [location.key, navigation, open, settled]);
  if (rejected) return <Loading rows={2} />;

  function select(key: WeeklyMoneyKey | null) {
    const next = new URLSearchParams(params);
    if (key) next.set('detail', key);
    else next.delete('detail');
    setParams(next, { replace: true, preventScrollReset: true });
  }
  function review(key: WeeklyMoneyKey) {
    select(key);
    requestAnimationFrame(() => {
      const trigger = document.getElementById('weekly-' + key);
      trigger?.focus({ preventScroll: true });
      trigger?.scrollIntoView?.({ block: 'start' });
    });
  }

  const groups = facts.map((fact, i) => {
    const p = pages[i]!;
    const data = !p.isFetching && !p.isPaused && p.isSuccess ? p.data : undefined;
    return { fact, first: data?.rows[0], size: data && !data.nextCursor ? data.rows.length : null };
  });
  const priorities = groups.flatMap(({ fact, first }) => first && first.dueDate <= today
    ? [{ key: fact.key, row: first }] : []).sort((a, b) => a.row.dueDate.localeCompare(b.row.dueDate));

  return (
    <>
      {priorities.length > 0 && (
        <div className="o-weekly-priorities">
          <h3>{t('weekly.priorities')}</h3>
          {priorities.map(({ key, row }) => (
            <button type="button" key={key} onClick={() => review(key)} aria-controls={'weekly-' + key}>
              <bdi>{row.reference || t(`weekly.${key}`)}</bdi>
              <Deadline today={today} date={row.dueDate} />
            </button>
          ))}
        </div>
      )}
      {groups.map(({ fact, first, size }) => (
        <div key={fact.key}>
          <button id={'weekly-' + fact.key} className="o-weekly-fact" type="button"
            aria-expanded={open === fact.key} onClick={() => select(open === fact.key ? null : fact.key)}>
            <span>
              {t(`weekly.${fact.key}`)}
              <small>
                {fact.key === 'late' && size !== null
                  ? <>{t('weekly.clientCount', { count: fact.count, number: formatNumber0(fact.count) })}{DOT}{t('weekly.invoiceCount', { count: size, number: formatNumber0(size) })}</>
                  : <>{t(`weekly.${units[fact.key]}`)}{DOT}{formatNumber0(fact.count)}</>}
                {first && <>{DOT}<bdi dir="ltr">{formatDateValue(first.dueDate)}</bdi></>}
              </small>
            </span>
            <strong><bdi dir="ltr">{formatBigIntMoney(fact.centimes)}</bdi></strong>
          </button>
          {open === fact.key && <Proof key={fact.revision} fact={fact} today={today} changed={changed} />}
        </div>
      ))}
    </>
  );
}
