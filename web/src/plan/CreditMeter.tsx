import type { AiCreditStatus, AiUsageLevel } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { UsageMeter } from '../assistant/UsageMeter';
import { formatNumber0 } from '../i18n/format';
import { CloseIcon } from '../views/icons-shell';
import './credits.css';

type Options = { showPacks: boolean; showUpgrades: boolean; onNavigate?: () => void };

function CreditWarning({ showPacks, showUpgrades, onNavigate }: Options) {
  const { t } = useTranslation('plan');
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  return (
    <div className="mo-credits__warning">
      <p role="status">{t('credits.warning')}</p>
      <button type="button" aria-label={t('credits.dismiss')} onClick={() => setHidden(true)}>
        <CloseIcon />
      </button>
      {(showPacks || showUpgrades) && (
        <div className="mo-credits__actions">
          {showPacks && <Link to="/abonnement#recharges" onClick={onNavigate}>{t('pricing.viewPacks')}</Link>}
          {showUpgrades && <Link to="/abonnement#formules" onClick={onNavigate}>{t('credits.upgrades')}</Link>}
        </div>
      )}
    </div>
  );
}

/** The API can signal a warning before the visible credit count reaches the threshold. */
export function CreditBalance({ status, onNavigate, canManage }: {
  status: AiCreditStatus;
  canManage: boolean;
  onNavigate?: () => void;
}) {
  return (
    <CreditMeter
      usedCredits={status.usedCredits}
      totalCredits={status.totalCredits}
      pctUsed={status.pctUsed}
      level={status.throttleState === 'warning_80' ? 'near' : status.throttleState}
      showPacks={canManage && status.topupPacks.length > 0}
      showUpgrades={canManage && status.upgradeOptions.length > 0}
      onNavigate={onNavigate}
    />
  );
}

/** Usage and its percentage both come from the service. The percentage may reflect a separate limit. */
export function CreditMeter({ usedCredits, totalCredits, pctUsed, level, ...options }: Options & {
  usedCredits: number;
  totalCredits: number;
  pctUsed: number;
  level: AiUsageLevel;
}) {
  const { t } = useTranslation('plan');
  const counts = `${formatNumber0(usedCredits)} / ${formatNumber0(totalCredits)}`;
  // no credits at all, or a separate spending limit reached while credits are left
  const closed = totalCredits <= 0 || (level === 'exhausted' && usedCredits < totalCredits);
  return (
    <div className="mo-credits">
      {totalCredits > 0 && (
        <div className="mo-credits__summary">
          <span>{t('credits.label')}</span>
          <bdi dir="ltr"><strong>{counts}</strong></bdi>
        </div>
      )}
      {/* 100 % "used up" beside credits that are left would contradict the count: say what closes the AI instead */}
      {closed
        ? <p role="status">{t(totalCredits <= 0 ? 'credits.none' : usedCredits === 0 ? 'credits.off' : 'credits.limit')}</p>
        : <UsageMeter percent={pctUsed} level={level} label={t('credits.label')} />}
      {level === 'near' && <CreditWarning {...options} />}
      {level === 'exhausted' && !closed && <p role="status">{t('credits.exhausted')}</p>}
    </div>
  );
}
