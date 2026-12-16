// G5 (UI review 2026-11-30, lead decision): the side card that repeated "Créances clients" and the late amount now says
// what customers should pay next: due in the next 7 days, in the next 30 days, and later. Two reads of the existing
// receivables.aging (payments.view) at today + 7 and today + 30 (logic.upcomingReceipts); no new database function.
// Loading: a skeleton in the card; a failed read: the error state with Réessayer; nothing due: one short line.
import { receivablesAging } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { ErrorState, Loading } from '../../views/states/states';
import { FitMoney } from './Fit';
import { todayIso } from '../pointage/logic';
import { upcomingAsOf, upcomingReceipts } from './logic';

export function NextReceipts({ to }: { to: string | null }) {
  const { t } = useTranslation('accueil');
  const [asOf] = useState(() => upcomingAsOf(todayIso()));
  const at7 = useOp(receivablesAging, { asOf: asOf.week });
  const at30 = useOp(receivablesAging, { asOf: asOf.month });
  const failed = at7.isError ? at7 : at30.isError ? at30 : null;
  const body = () => {
    if (failed) return <ErrorState error={failed.error} onRetry={() => { void at7.refetch(); void at30.refetch(); }} />;
    if (!at7.data || !at30.data) return <Loading rows={2} />;
    const u = upcomingReceipts(at7.data, at30.data);
    if (u.month + u.later === 0) return <p className="o-accueil__next-none">{t('nextReceipts.none')}</p>;
    const max = Math.max(1, u.month + u.later);
    return (
      <>
        <strong className="o-accueil__fitbox" data-next="month">
          <FitMoney centimes={u.month} />
        </strong>
        <p>{t('nextReceipts.month')}</p>
        <div>
          {(['week', 'later'] as const).map((key) => (
            <div className="design-track" key={key} data-next={key}>
              <label>
                <span>{t(`nextReceipts.${key}`)}</span>
                <Money centimes={u[key]} />
                <progress max={max} value={u[key]} />
              </label>
            </div>
          ))}
        </div>
        {to && (
          <Link className="o-accueil__next-link" to={to}>
            {t('nextReceipts.open')}
          </Link>
        )}
      </>
    );
  };
  return (
    <section className="design-panel design-summary o-accueil__next" data-next-receipts="">
      <h2>{t('nextReceipts.title')}</h2>
      {body()}
    </section>
  );
}
