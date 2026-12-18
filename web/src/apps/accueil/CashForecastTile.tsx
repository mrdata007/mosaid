// Accueil owner tile (W5-2e, spec 2026-12-03-w5-architecture.md §2.3):
// 30-day prudent low point (red when short), respecting company switch companies.cash_forecast.
// Hidden completely when switch is off or user is not owner / lacks payments.view.
import { cashForecastGet, meCompany, type CashForecast } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { usePermissions } from '../../shell/context';
import { planLockedToken } from '../registry';
import { formatDateValue } from '../../views/list/widgets';
import '../comptabilite/cash-forecast/cash-forecast.css';

function TileStatusIcon({ answer }: { answer: CashForecast['answer'] }) {
  if (answer === 'ok') {
    return (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
        <circle cx="12" cy="12" r="10" />
        <path d="M8 12.5l2.5 2.5L16 9.5" />
      </svg>
    );
  }
  if (answer === 'tight') {
    return (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
        <path d="M12 3L2 20h20L12 3z" />
        <path d="M12 9v5" />
        <circle cx="12" cy="17" r="0.8" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
      <circle cx="12" cy="12" r="10" />
      <path d="M9 9l6 6M15 9l-6 6" />
    </svg>
  );
}

export function CashForecastTile() {
  const { t } = useTranslation('accueil');
  const granted = usePermissions();
  const company = useOp(meCompany, {}, { retry: false });
  const active = Boolean(
    // 2026-12-18: the forecast is sold in Pro and Marchés only (absent on Atelier, no call)
    !granted.has(planLockedToken('pro')) &&
    company.data?.isOwner &&
    company.data.cashForecast === true &&
    granted.has('payments.view') &&
    granted.has('cash.view') &&
    granted.has('supplier_payments.view'),
  );
  const forecast = useOp(cashForecastGet, { days: 30 }, { enabled: active, retry: false });

  if (!active || !forecast.data) return null;

  const { answer, lowPoint, start } = forecast.data;

  return (
    <section className="mo-cf-home-tile" data-cash-forecast-tile="" data-answer={answer}>
      <header className="mo-cf-home-tile__head">
        <h2>
          <TileStatusIcon answer={answer} />
          <span>{t('cashForecast.title')}</span>
        </h2>
        <span className="mo-cf-badge">{t(`cashForecast.status.${answer}`)}</span>
      </header>

      <div className="mo-cf-stat__label">{t('cashForecast.lowPoint')}</div>
      <div className="mo-cf-home-tile__big">
        <Money centimes={lowPoint.prudent.balanceCentimes} />
      </div>
      <div className="mo-cf-stat__label">
        <bdi dir="ltr">{t('cashForecast.lowPointOn', { date: formatDateValue(lowPoint.prudent.date) })}</bdi>
      </div>

      {start.stale && (
        <div className="mo-cf-cheque-warn" role="status">
          {t('cashForecast.staleBank')}
        </div>
      )}

      <footer className="mo-cf-home-tile__foot">
        <span className="mo-cf-stat__label">{t('cashForecast.indicative')}</span>
        <Link className="o-btn o-btn--primary" to="/a/comptabilite/tresorerie-previsionnelle">
          {t('cashForecast.open')}
        </Link>
      </footer>
    </section>
  );
}
