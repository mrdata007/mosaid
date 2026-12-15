import { FINANCE, FINANCE_BETA_KEY } from '../apps/finance/app';
import { useLabel } from './context';

export function FinanceName() {
  const label = useLabel();
  return <>
    <bdi dir="ltr">{label(FINANCE.nameKey)}</bdi>
    <span className="o-menu__badge o-badge o-finance-beta" data-s="info">{label(FINANCE_BETA_KEY)}</span>
  </>;
}
