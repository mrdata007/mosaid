import { accountingDashboard, cashForecastGet, meCompany, type CashForecast } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { formatBigIntMoney } from '../../i18n/format';
import { usePermissions } from '../../shell/context';
import { formatDateValue } from '../../views/list/widgets';
import { Loading } from '../../views/states/states';
import { addDays } from '../pointage/logic';
import { planLockedToken } from '../registry';
import { weekRange } from './week';

function Amount({ value }: { value: number | bigint }) {
  return <bdi dir="ltr">{formatBigIntMoney(BigInt(value))}</bdi>;
}

// The server includes day zero as well as the end date. Use exactly seven calendar days.
// Never derive cash from the four weekly lists or include uncertain receipts.
export function nextWeek(forecast: CashForecast, today: string) {
  if (forecast.asOf !== today) return null;
  const days = forecast.days.filter(day => day.date >= today && day.date <= addDays(today, 6));
  if (days.length !== 7 || days.some((day, index) => day.date !== addDays(today, index))) return null;
  return {
    days,
    incoming: days.reduce((n, day) => n + BigInt(day.agreedInCentimes), 0n),
    outgoing: days.reduce((n, day) => n + BigInt(day.agreedOutCentimes), 0n),
  };
}

function Outlook({ forecast, today }: { forecast: CashForecast; today: string }) {
  const { t } = useTranslation('accueil');
  const week = nextWeek(forecast, today);
  if (!week) return <p role="status">{t('weekly.cash.unavailable')}</p>;
  return (
    <div className="o-finance-outlook">
      <div className="o-finance-subhead">
        <h3>{t('weekly.cash.outlook')}</h3>
        <bdi dir="ltr">{weekRange(today)}</bdi>
      </div>
      <dl>
        <div><dt>{t('weekly.cash.incoming')}</dt><dd><Amount value={week.incoming} /></dd></div>
        <div><dt>{t('weekly.cash.outgoing')}</dt><dd><Amount value={week.outgoing} /></dd></div>
      </dl>
      <small>
        {[
          t('weekly.cash.estimate'),
          forecast.uncertainCount > 0 && t('weekly.cash.excluded'),
          !forecast.vatIncluded && t('weekly.cash.vat'),
          forecast.payrollExcludedBanner && t('weekly.cash.payroll'),
        ].filter(Boolean).join(' ')}
      </small>
      {week.incoming || week.outgoing ? (
        <details>
          <summary>{t('weekly.cash.details')}</summary>
          <table>
            <thead><tr><th scope="col">{t('weekly.date')}</th><th scope="col">{t('weekly.cash.incoming')}</th><th scope="col">{t('weekly.cash.outgoing')}</th></tr></thead>
            <tbody>
              {week.days.map(day => (
                <tr key={day.date}>
                  <th scope="row"><bdi dir="ltr">{formatDateValue(day.date)}</bdi></th>
                  <td><Amount value={day.agreedInCentimes} /></td>
                  <td><Amount value={day.agreedOutCentimes} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ) : <small>{t('weekly.cash.noActivity')}</small>}
      <Link to="/a/comptabilite/tresorerie-previsionnelle">{t('weekly.cash.open')}</Link>
    </div>
  );
}

export function FinanceCash({ today }: { today: string }) {
  const { t } = useTranslation('accueil');
  // 2026-12-18: the forecast is sold in Pro and Marchés only. On Atelier the panel shows the plain cash and bank
  // figures, never calls cash_forecast.get and never mentions the forecast.
  const sold = !usePermissions().has(planLockedToken('pro'));
  const company = useOp(meCompany, {}, { retry: false });
  const known = company.isSuccess && !company.isFetching && !company.isPaused;
  const enabled = sold && company.data?.cashForecast === true;
  const forecast = useOp(cashForecastGet, { days: 7 }, { enabled: known && enabled, retry: false });
  const dashboard = useOp(accountingDashboard, {}, { enabled: known && !enabled, retry: false });
  const response = enabled ? forecast : dashboard;
  if (company.error?.status === 403 || response.error?.status === 403) return null;
  const failed = company.isError || company.isPaused ? company : response.isError || response.isPaused ? response : null;
  if (failed) return (
    <div role="alert" className="o-finance-retry">{t('weekly.cash.failed')}
      <button className="o-btn o-btn--secondary" onClick={() => void failed.refetch()} type="button">{t('retry')}</button>
    </div>
  );
  if (!known || response.isFetching || !response.data) return <Loading rows={2} />;
  const cash = enabled ? forecast.data?.start : dashboard.data?.cash;
  if (!cash) return null;
  const asOf = enabled ? forecast.data?.asOf : today;
  return (
    <section className="o-finance-cash" aria-label={t('weekly.cash.title')}>
      <h2>{t('weekly.cash.title')}</h2>
      <dl>
        <div>
          <dt>{t('weekly.cash.cash')}</dt>
          <dd><Amount value={cash.cashCentimes} /></dd>
          {asOf && <dd><small>{t('weekly.cash.asOf', { date: formatDateValue(asOf) })}</small></dd>}
        </div>
        <div>
          <dt>{t('weekly.cash.bank')}</dt>
          {cash.bankCentimes === null ? <dd><small>{t('weekly.cash.bankMissing')}</small></dd> : (
            <>
              <dd><Amount value={cash.bankCentimes} /></dd>
              <dd><small>{cash.bankAsOf ? t('weekly.cash.asOf', { date: formatDateValue(cash.bankAsOf) }) : t('weekly.cash.undated')}</small></dd>
              {enabled && forecast.data?.start.stale && <dd className="o-finance-stale">{t('weekly.cash.stale')}</dd>}
            </>
          )}
        </div>
      </dl>
      {enabled && forecast.data ? <Outlook forecast={forecast.data} today={today} /> : (
        <>
          {sold && <small>{t('weekly.cash.disabled')}</small>}
          <Link to="/a/comptabilite/tableau-de-bord">{t('weekly.cash.review')}</Link>
        </>
      )}
    </section>
  );
}
