import { moneySetWeeklyEmail, moneyFinanceWeekly, moneyWeeklyEmail, moneyFinanceWeeklyRows, type WeeklyMoneyFact, type WeeklyMoneyKey } from '@erp/contract';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient, useOp } from '../../api/query';
import { formatBigIntMoney, formatNumber0 } from '../../i18n/format';
import { formatDateValue } from '../../views/list/widgets';
import { Loading } from '../../views/states/states';
import { addDays } from '../pointage/logic';

const SP = ' ';
const DOT = ' · ';
const DASH = ' – ';
const units = { late: 'clients', bills: 'documents', incoming: 'instruments', outgoing: 'issued' } as const;
const statuses = ['posted', 'confirmed', 'recorded', 'deposited', 'given'] as const;

function Retry({ refresh }: { refresh: () => void }) {
  const { t } = useTranslation('accueil');
  return (
    <div role="alert" className="o-finance-retry">
      <span>{t('weekly.error')}</span>
      <button className="o-btn o-btn--secondary" type="button" onClick={refresh}>{t('retry')}</button>
    </div>
  );
}

function Proof({ fact, changed }: { fact: WeeklyMoneyFact; changed: (revision: string) => void }) {
  const { t } = useTranslation('accueil');
  const [pages, setPages] = useState<(string | null)[]>([null]);
  const query = useOp(moneyFinanceWeeklyRows, { key: fact.key, revision: fact.revision, cursor: pages.at(-1) ?? null }, { retry: false });
  const stale = !query.isFetching && (query.data?.stale || query.error?.status === 403);
  useEffect(() => {
    if (stale) changed(fact.revision);
  }, [stale, changed, fact.revision]);

  if (stale || query.isFetching) return <Loading rows={2} />;
  if (query.isError || query.isPaused) return <Retry refresh={() => void query.refetch()} />;
  if (!query.data) return <Loading rows={2} />;
  const { rows, nextCursor } = query.data;
  return (
    <div className="o-weekly-proof">
      <ul aria-label={t(`weekly.${fact.key}`)}>
        {rows.map(row => {
          const status = statuses.find(s => s === row.status);
          return (
            <li key={row.source + row.id}>
              <div>
                <strong><bdi>{row.reference}</bdi></strong>{SP}<bdi>{row.party}</bdi>
                <small>{t('weekly.due')} <bdi dir="ltr">{formatDateValue(row.dueDate)}</bdi>{DOT}{status ? t(`weekly.status.${status}`) : <bdi>{row.status}</bdi>}</small>
              </div>
              <bdi dir="ltr">{formatBigIntMoney(row.centimes)}</bdi>
            </li>
          );
        })}
      </ul>
      {pages.length > 1 && <button type="button" className="o-btn o-btn--secondary" onClick={() => setPages(pages.slice(0, -1))}>{t('weekly.previous')}</button>}
      {nextCursor && <button type="button" className="o-btn o-btn--secondary" onClick={() => setPages([...pages, nextCursor])}>{t('weekly.next')}</button>}
    </div>
  );
}

function WeeklyEmail() {
  const { t } = useTranslation('accueil');
  const client = useApiClient();
  const preference = useOp(moneyWeeklyEmail, {}, { retry: false });
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const state = preference.data?.state;
  if (!state || state === 'unavailable' || preference.isError || preference.isPaused) return null;
  if (state === 'unverified') return <p className="o-weekly-email">{t('weekly.email.unverified')}</p>;

  async function save(enabled: boolean) {
    setSaving(true);
    setFailed(false);
    try {
      await client.callOp(moneySetWeeklyEmail, { enabled });
    } catch {
      setFailed(true);
    } finally {
      // A lost response can still mean the server saved the preference. Always read it back.
      await preference.refetch();
      setSaving(false);
    }
  }

  return (
    <div className="o-weekly-email" aria-busy={saving}>
      <label>
        <input type="checkbox" className="o-check" checked={state === 'on'} disabled={saving || preference.isFetching}
          onChange={e => void save(e.currentTarget.checked)} />
        <span>{t('weekly.email.label')}<small>{t('weekly.email.hint')}</small></span>
      </label>
      {saving && <span role="status">{t('weekly.email.saving')}</span>}
      {!saving && failed && <span role="alert">{t('weekly.email.error')}</span>}
    </div>
  );
}

export function WeeklyMoneyBrief({ owner }: { owner: boolean }) {
  const { t } = useTranslation('accueil');
  const { data, error, isFetching, isPaused, refetch } = useOp(moneyFinanceWeekly, {}, { retry: false });
  const [open, setOpen] = useState<WeeklyMoneyKey | null>(null);
  const [rejected, setRejected] = useState<string | null>(null);
  // Re-fetch both reads from page one. Stop on a repeated rejected revision instead of looping.
  const changed = useCallback((revision: string) => {
    setRejected(revision);
    void refetch();
  }, [refetch]);
  const refresh = () => {
    setRejected(null);
    void refetch();
  };
  // Never flash cached amounts during a permission check, including on re-entry to Finance.
  if (isFetching) return <Loading rows={2} />;
  if (error?.status === 403 || data?.state === 'off') return <p role="status">{t('finance.unavailable')}</p>;
  if (error || isPaused) return <Retry refresh={refresh} />;
  if (!data) return null;
  if (data.facts.some(f => f.key === open && f.revision === rejected)) return <Retry refresh={refresh} />;
  return (
    <section className="o-weekly" aria-label={t('weekly.title')}>
      <header>
        <div>
          <h2>{t('weekly.title')}</h2>
          <bdi dir="ltr">{formatDateValue(data.monday)}{DASH}{formatDateValue(addDays(data.monday, 6))}</bdi>
          <small>{t('weekly.updated', { date: formatDateValue(data.today) })}</small>
        </div>
        <button type="button" className="o-btn o-btn--secondary" onClick={refresh}>{t('weekly.refresh')}</button>
      </header>
      {data.state === 'learning' || data.state === 'quiet' ? <p>{t(`weekly.${data.state}`)}</p> : data.facts.map(fact => (
        <div key={fact.key}>
          <button className="o-weekly-fact" type="button" aria-expanded={open === fact.key} onClick={() => setOpen(open === fact.key ? null : fact.key)}>
            <span>{t(`weekly.${fact.key}`)}<small>{t(`weekly.${units[fact.key]}`)}{DOT}{formatNumber0(fact.count)}</small></span>
            <strong><bdi dir="ltr">{formatBigIntMoney(fact.centimes)}</bdi></strong>
          </button>
          {open === fact.key && <Proof key={fact.revision} fact={fact} changed={changed} />}
        </div>
      ))}
      {owner && <WeeklyEmail />}
    </section>
  );
}
