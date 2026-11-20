// The counter of AlertsBadge (alerts-badge.tsx), in its own small chunk with the Marchés catalogue and the op.
import '../../i18n/ns/marches';
import { marchesRecoAlertsList } from '@erp/contract';
import { useOp } from '../../api/query';
import './reco.css';
import { mt } from './ui';

export function AlertsCounter() {
  const q = useOp(marchesRecoAlertsList, {});
  const n = q.data?.newTotal ?? 0;
  if (n === 0) return null;
  const words = mt('reco.alerts.badge', { count: n });
  return (
    <span className="o-mp-menu-badge" role="status" aria-label={words} title={words}>
      {n}
    </span>
  );
}
