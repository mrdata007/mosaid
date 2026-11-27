// Accueil tile "Cette semaine" (spec §10): owner only, shown only when FINANCE_AGENT is available,
// company switch is enabled, and a weekly letter exists (or shows a pause banner when paused).
// Hidden completely when flag is off or no letter exists (never shows zeros).
import { financeAgentStatus, financeAlertsCount, financeLettersLatest } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import '../comptabilite/finance/finance.css';

const SP = ' ';

export function FinanceWeekTile() {
  const { t, i18n } = useTranslation('accueil');
  const status = useOp(financeAgentStatus, {}, { retry: false });
  const active = Boolean(status.data?.available && status.data.enabled && status.data.isOwner);
  const latest = useOp(financeLettersLatest, {}, { enabled: active, retry: false });
  const alerts = useOp(financeAlertsCount, {}, { enabled: active, retry: false });

  if (!status.data?.available || !status.data.isOwner) return null;

  if (status.data.paused) {
    return (
      <section className="mo-fin-alert-banner" data-finance-paused="" role="status">
        <span>{t('financeWeek.paused')}</span>
        <Link className="o-btn o-btn--secondary" to="/a/comptabilite/reglages-finance">
          {t('financeWeek.openSettings')}
        </Link>
      </section>
    );
  }

  const letter = latest.data?.letter;
  if (!active || !letter) return null;

  const lang = i18n.language.startsWith('ar') ? 'ar' : 'fr';
  const rendered = letter.rendered[lang];
  const { cashFlow, lateCustomers, vat } = letter.sections;
  const alertCount = alerts.data?.count ?? letter.sections.openAlertsCount;

  return (
    <section className="mo-fin-week-tile" data-finance-week-tile="">
      <header className="mo-fin-week-tile__head">
        <h2>{t('financeWeek.title')}</h2>
        <span className="mo-fin-asof">{rendered.asOfLine}</span>
      </header>

      {!letter.notEnoughData && (
        <div className="mo-fin-week-tile__grid">
          {cashFlow && (
            <>
              <div className="mo-fin-week-tile__item">
                <span className="mo-fin-metric__label">{t('financeWeek.in')}</span>
                <span className="mo-fin-week-tile__val">
                  <Money centimes={cashFlow.inTotalCentimes} />
                </span>
              </div>
              <div className="mo-fin-week-tile__item">
                <span className="mo-fin-metric__label">{t('financeWeek.out')}</span>
                <span className="mo-fin-week-tile__val">
                  <Money centimes={cashFlow.outTotalCentimes} />
                </span>
              </div>
            </>
          )}
          {lateCustomers && (
            <div className="mo-fin-week-tile__item">
              <span className="mo-fin-metric__label">
                {lateCustomers.totalCount > 0
                  ? t('financeWeek.late', { count: lateCustomers.totalCount })
                  : t('financeWeek.lateNone')}
              </span>
              <span className="mo-fin-week-tile__val">
                <Money centimes={lateCustomers.totalCentimes} />
              </span>
            </div>
          )}
          {vat && (
            <div className="mo-fin-week-tile__item">
              <span className="mo-fin-metric__label">
                {vat.computed
                  ? vat.source === 'ledger_vat_return'
                    ? t('financeWeek.vatDeclared')
                    : t('financeWeek.vatLabel')
                  : t('financeWeek.vatNotComputed')}
              </span>
              {vat.computed ? (
                <span>
                  {t('financeWeek.vatCollected')}
                  {SP}
                  <Money centimes={vat.collectedCentimes ?? 0} />
                  {SP}
                  {t('financeWeek.vatDeductible')}
                  {SP}
                  <Money centimes={vat.deductibleCentimes ?? 0} />
                </span>
              ) : (
                <span className="mo-fin-asof">{rendered.lines.find((l) => l.includes('TVA') || l.includes('الضريبة')) ?? ''}</span>
              )}
            </div>
          )}
        </div>
      )}

      {letter.notEnoughData && <p>{rendered.lines[0]}</p>}

      <footer className="mo-fin-week-tile__foot">
        <Link className="o-btn o-btn--primary" to="/a/comptabilite/lettres-finance">
          {t('financeWeek.openLetter')}
        </Link>
        {alertCount > 0 && (
          <Link className="mo-fin-badge" data-severity="warning" data-finance-alert-badge="" to="/a/comptabilite/alertes-finance">
            {t('financeWeek.alerts', { count: alertCount })}
          </Link>
        )}
      </footer>
    </section>
  );
}
