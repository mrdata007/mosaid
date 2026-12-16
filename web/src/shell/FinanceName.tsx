import { FINANCE, FINANCE_BETA_KEY } from '../apps/finance/app';
import { useLabel } from './context';

export function financeLabel(label: ReturnType<typeof useLabel>) {
  return `${label(FINANCE.nameKey)}, ${label(FINANCE_BETA_KEY)}`;
}

export function FinanceName() {
  const label = useLabel();
  return <span className="o-finance-name">
    <span className="o-sr-only">{financeLabel(label)}</span>
    <bdi dir="ltr" aria-hidden="true">{label(FINANCE.nameKey)}</bdi>
    <span className="o-badge o-finance-beta" data-s="info" aria-hidden="true">{label(FINANCE_BETA_KEY)}</span>
  </span>;
}
