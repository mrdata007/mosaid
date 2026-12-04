// W5-3d Late-payer warning banner on sales forms (devis, commandes, factures new & form).
// Warns at warn_after_days (default 7) or any unsettled bounced cheque/LCN.
// NEVER blocks saving, confirming, or posting (credit_hold 0186 stays the only block).
// Uses customers.late_status (sales.view): receives colour, days, total, bounced flag ONLY (no invoice list).
import { customersLateStatus } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../../api/query';
import { Money } from '../../../i18n/Money';
import { usePermissions } from '../../../shell/context';
import '../../comptabilite/relances.css';

const NO_ID = '00000000-0000-4000-8000-000000000000';
const SP = ' ';

function BannerIcon({ red }: { red: boolean }) {
  return red ? (
    <svg className="mo-late-banner__icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="1.8" />
      <path d="M10 6v4.5M10 13.8v.4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  ) : (
    <svg className="mo-late-banner__icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M10 3L18 17H2L10 3Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
      <path d="M10 8v4M10 14.5v.4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

/** Warning-only late-payer banner for any sales form once a customer is chosen. */
export function LatePayerBanner({ customerId }: { customerId: string | null | undefined }) {
  const { t } = useTranslation('ventes');
  const granted = usePermissions();
  const enabled = Boolean(customerId) && granted.has('sales.view');
  const q = useOp(customersLateStatus, { customerId: customerId ?? NO_ID }, { enabled });

  if (!enabled || !q.data || !q.data.warn) return null;

  const { colour, oldestDaysLate, totalLateCentimes, bouncedUnsettled } = q.data;
  const isRed = colour === 'red';

  return (
    <div className="mo-late-banner" role="alert" data-testid="late-payer-banner" data-colour={colour}>
      <BannerIcon red={isRed} />
      <div className="mo-late-banner__body">
        <div>
          {oldestDaysLate > 0 && totalLateCentimes > 0 ? (
            <>
              {t('latePayer.latePrefix')}
              {SP}
              <bdi dir="ltr">{t('latePayer.days', { count: oldestDaysLate })}</bdi>
              {SP}
              {t('latePayer.amountSeparator')}
              {SP}
              <strong>
                <bdi dir="ltr">
                  <Money centimes={totalLateCentimes} />
                </bdi>
              </strong>
            </>
          ) : (
            t('latePayer.bouncedOnly')
          )}
        </div>
        {bouncedUnsettled && oldestDaysLate > 0 && <div>{t('latePayer.bouncedExtra')}</div>}
      </div>
    </div>
  );
}
