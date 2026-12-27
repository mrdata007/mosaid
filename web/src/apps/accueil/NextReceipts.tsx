// G5 (UI review 2026-11-30, lead decision): what customers should pay next. Two reads of the existing
// receivables.aging (payments.view) at today + 7 and today + 30 (logic.upcomingReceipts); no new database function.
// 2026-12-17 (option A): one card of the money row - the 30-day amount, "30 jours" under it, the 7-day and later
// split behind the "i". Loading: a skeleton card; a failed read: the card says so with Réessayer; nothing due: no card
// (never a 0,00 DH card).
import { receivablesAging } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { Money } from '../../i18n/Money';
import { ClockIcon } from '../../views/icons';
import { Loading } from '../../views/states/states';
import { FitMoney } from './Fit';
import { HomeCard } from './HomeCard';
import { todayIso } from '../pointage/logic';
import { upcomingAsOf, upcomingReceipts } from './logic';

export function NextReceipts() {
  const { t } = useTranslation('accueil');
  const [asOf] = useState(() => upcomingAsOf(todayIso()));
  const at7 = useOp(receivablesAging, { asOf: asOf.week });
  const at30 = useOp(receivablesAging, { asOf: asOf.month });
  if (at7.isError || at30.isError)
    return (
      <li className="o-home-card" data-kind="figure" data-tile="next" data-next-receipts="">
        <span className="o-home-card__icon" aria-hidden="true">
          <ClockIcon />
        </span>
        <span className="o-home-card__title">{t('nextReceipts.label')}</span>
        <button
          type="button"
          className="o-btn o-btn--secondary o-home-card__retry"
          onClick={() => {
            void at7.refetch();
            void at30.refetch();
          }}
        >
          {t('retry')}
        </button>
      </li>
    );
  if (!at7.data || !at30.data)
    return (
      <li className="o-home-card" data-kind="figure" data-tile="next" data-next-receipts="" aria-busy="true">
        <Loading rows={2} />
      </li>
    );
  const u = upcomingReceipts(at7.data, at30.data);
  if (u.month + u.later === 0) return null;
  return (
    <HomeCard
      id="next"
      kind="figure"
      icon={<ClockIcon />}
      title={t('nextReceipts.label')}
      big={<FitMoney centimes={u.month} />}
      bigProps={{ 'data-next': 'month', 'data-next-receipts': '' }}
      sub={t('nextReceipts.short')}
      // no list shows just these invoices (not late, due within 30 days): a card, not a link
      to={null}
      hint={(['month', 'week', 'later'] as const).map((key) => (
        <p key={key} className="o-home-hint__line" data-next={key}>
          <span>{t(`nextReceipts.${key}`)}</span>
          <Money centimes={u[key]} />
        </p>
      ))}
    />
  );
}
