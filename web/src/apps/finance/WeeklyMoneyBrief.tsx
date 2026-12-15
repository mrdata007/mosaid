import { moneySetWeeklyEmail, moneyFinanceWeekly, moneyWeeklyEmail } from '@erp/contract';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { usePermissions } from '../../shell/context';
import { formatDateValue } from '../../views/list/widgets';
import { Loading } from '../../views/states/states';
import { planLockedToken } from '../registry';
import { DOT, weekRange } from './week';
import { FinanceCash } from './FinanceCash';
import { Retry, WeeklyFacts } from './WeeklyFacts';

function WeeklyEmail() {
  const { t } = useTranslation('accueil');
  const client = useApiClient();
  const preference = useOp(moneyWeeklyEmail, {}, { retry: false });
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saved, setSaved] = useState(false);
  const state = preference.data?.state;
  if (!state || state === 'unavailable' || preference.isError || preference.isPaused) return null;
  if (state === 'unverified') return (
    <p className="o-weekly-email">
      {t('weekly.email.unverified')} <Link to="/profil#email">{t('weekly.email.verify')}</Link>
    </p>
  );

  async function save(enabled: boolean) {
    if (saving || preference.isFetching) return;
    setSaving(true);
    setSaved(false);
    setFailed(false);
    try {
      await client.callOp(moneySetWeeklyEmail, { enabled });
    } catch {
      setFailed(true);
    } finally {
      // A lost response can still mean the server saved the preference. Always read it back.
      const latest = await preference.refetch();
      if (latest.data?.state === (enabled ? 'on' : 'off')) setSaved(true);
      else setFailed(true);
      setSaving(false);
    }
  }

  return (
    <div className="o-weekly-email" aria-busy={saving}>
      <label>
        <input type="checkbox" className="o-check" checked={state === 'on'} aria-disabled={saving || preference.isFetching}
          onChange={e => void save(e.currentTarget.checked)} />
        <span>{t('weekly.email.label')}<small>{t('weekly.email.hint')}</small></span>
      </label>
      {saving && <span role="status">{t('weekly.email.saving')}</span>}
      {!saving && !failed && saved && <span role="status">{t('weekly.email.saved')}</span>}
      {!saving && failed && <span role="alert">{t('weekly.email.error')}</span>}
    </div>
  );
}

function QuietWeek() {
  const { t, i18n } = useTranslation('accueil');
  const granted = usePermissions();
  const incoming = granted.has('payments.view');
  const outgoing = granted.has('supplier_payments.view');
  const portfolio = !granted.has(planLockedToken('pro'));
  const late = incoming && granted.has('sales.view');
  const groups: string[] = [];
  if (outgoing && granted.has('purchases.view')) groups.push(t('weekly.dueBills'));
  if (portfolio && incoming) groups.push(t('weekly.dueIncoming'));
  if (portfolio && outgoing) groups.push(t('weekly.dueOutgoing'));
  const list = new Intl.ListFormat(i18n.language === 'ar' ? 'ar-MA' : 'fr-MA').format(groups);
  if (!late && !groups.length) return <>{t('weekly.quiet')}</>;
  return <>{late && t('weekly.noLate')} {list && t('weekly.noDue', { groups: list })}</>;
}

export function WeeklyMoneyBrief({ owner }: { owner: boolean }) {
  const { t } = useTranslation('accueil');
  const grants = usePermissions();
  const { data, error, isFetching, isPaused, refetch } = useOp(moneyFinanceWeekly, {}, { retry: false });
  const [rejected, setRejected] = useState<string | null>(null);
  const [refreshed, setRefreshed] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const changed = useCallback((revision: string) => {
    setRejected(revision);
    void refetch();
  }, [refetch]);
  const refresh = async () => {
    setRefreshed(false);
    setRejected(null);
    const result = await refetch();
    if (result.isSuccess) setRefreshed(true);
  };
  useEffect(() => {
    if (refreshed && !isFetching && document.activeElement === document.body) {
      button.current?.focus({ preventScroll: true });
    }
  }, [isFetching, refreshed]);

  // Hide cached amounts while the server rechecks access, including on Back.
  if (isFetching) return <Loading rows={2} />;
  if (error?.status === 403 || data?.state === 'off') return <p role="status">{t('finance.unavailable')}</p>;
  if (error || isPaused) return <Retry refresh={refresh} />;
  if (!data) return null;
  if (data.facts.some(f => f.revision === rejected)) return <Retry refresh={refresh} />;
  const cash = grants.has('finance:cash') && grants.has('cash.view') && grants.has('payments.view') && grants.has('supplier_payments.view');
  return (
    <>
      <section className="o-weekly" aria-label={t('weekly.title')}>
        <header>
          <div>
            <h2>{t('weekly.title')}</h2>
            <bdi dir="ltr">{weekRange(data.monday)}</bdi>
            <small role="status">{refreshed && <>{t('weekly.refreshed')}{DOT}</>}{t('weekly.updated', { date: formatDateValue(data.today) })}</small>
          </div>
          <button ref={button} type="button" className="o-btn o-btn--secondary" onClick={refresh}>{t('weekly.refresh')}</button>
        </header>
        {data.state === 'learning' || data.state === 'quiet' ? (
          <p className="o-weekly-empty">
            {data.state === 'quiet' ? <QuietWeek /> : t('weekly.learning')}
            {data.state === 'learning' && grants.has('sales.view') && <Link to="/a/comptabilite/factures">{t('weekly.seeInvoices')}</Link>}
          </p>
        ) : (
          <WeeklyFacts facts={data.facts} today={data.today} changed={changed} />
        )}
        {data.state === 'ready' && <small className="o-weekly-source">{t('finance.source')}</small>}
        {owner && <WeeklyEmail />}
      </section>
      {cash && <FinanceCash today={data.today} />}
    </>
  );
}
