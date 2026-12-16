import type { CashProjection, CashProjectionLine } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { formatBigIntMoney } from '../../i18n/format';
import { formatDateValue } from '../../views/list/widgets';

const separator = ' · ';
const space = ' ';

export function Amount({ value }: { value: string }) {
  return <bdi dir="ltr" className="cash-weeks-amount" data-negative={value.startsWith('-')}>{formatBigIntMoney(value)}</bdi>;
}

export function Proof({ rows }: { rows: CashProjectionLine[] }) {
  const { t } = useTranslation('accueil');
  return (
    <ul>
      {rows.map((r, i) => (
        <li key={i}>
          <span>
            {t(r.direction === 'in' ? 'cashWeeks.income' : 'cashWeeks.expense')}{separator}{t(`cashWeeks.kind.${r.kind}`)}
            {r.reference && <>{space}<bdi>{r.reference}</bdi></>}{r.label && <>{space}<bdi>{r.label}</bdi></>}
            {r.due && <small>{t('cashWeeks.due')}{space}<bdi dir="ltr">{formatDateValue(r.due)}</bdi></small>}
            {r.estimate && <small>{t('cashWeeks.estimate')}</small>}
          </span>
          <Amount value={r.centimes} />
        </li>
      ))}
    </ul>
  );
}

export function Opening({ opening }: { opening: NonNullable<CashProjection['opening']> }) {
  const { t } = useTranslation('accueil');
  return (
    <details>
      <summary>{t('cashWeeks.opening')}{space}<Amount value={opening.centimes} /></summary>
      <ul>{opening.rows.map((r, i) => (
        <li key={i}>
          <span>{t(r.kind === 'cash' ? 'cashWeeks.cash' : 'cashWeeks.account')}{space}<bdi>{r.label}</bdi>{separator}<bdi dir="ltr">{formatDateValue(r.date)}</bdi></span>
          <Amount value={r.centimes} />
        </li>
      ))}</ul>
    </details>
  );
}
