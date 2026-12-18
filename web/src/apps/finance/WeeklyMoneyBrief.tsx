import { moneySetWeeklyEmail, moneyFinanceWeekly, moneyWeeklyEmail, type OpOutput } from '@erp/contract';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApiClient, useOp } from '../../api/query';
import { usePermissions } from '../../shell/context';
import { formatDateValue } from '../../views/list/widgets';
import { Loading } from '../../views/states/states';
import { InfoHint } from '../../views/info/InfoHint';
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

function LearningWeek({ progress }: { progress: OpOutput<typeof moneyFinanceWeekly>['progress'] }) {
  const { t } = useTranslation('accueil');
  const grants = usePermissions();
  if (!progress) return <p className="o-weekly-empty">{t('weekly.progressUnavailable')}</p>;
  const { invoices, instruments } = progress;
  if (invoices === null && instruments === null) {
    return <p className="o-weekly-empty">{t('weekly.requestAccess')}</p>;
  }
  return (
    <div className="o-weekly-empty">
      <p>{invoices !== null && instruments !== null ? t('weekly.learningEither') : t('weekly.learning')}</p>
      <dl className="o-weekly-progress">
        {invoices !== null && <>
          <dt>
            {t('weekly.postedInvoices')}
            <InfoHint label={t('weekly.postedInvoices')}>{t('weekly.openingBalances')}</InfoHint>
          </dt>
          <dd>{t('weekly.progress', { current: invoices, threshold: 5 })}</dd>
        </>}
        {instruments !== null && <>
          <dt>{t('weekly.recordedInstruments')}</dt>
          <dd>{t('weekly.progress', { current: instruments, threshold: 2 })}</dd>
        </>}
      </dl>
      {invoices !== null && grants.has('sales.view')
        ? <Link to="/a/comptabilite/factures?f=draft">{t('weekly.seeInvoices')}</Link>
        : instruments !== null && grants.has('payments.view') && !grants.has(planLockedToken('pro'))
          && <Link to="/a/comptabilite/portefeuille">{t('weekly.seePortfolio')}</Link>}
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
  const { data, error, isFetching, isPaused, refetch } = useOp(moneyFinanceWeekly, { includeProgress: true }, { retry: false });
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
        {data.state === 'learning' ? (
          <LearningWeek progress={data.progress} />
        ) : data.state === 'quiet' ? (
          <p className="o-weekly-empty"><QuietWeek /></p>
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
