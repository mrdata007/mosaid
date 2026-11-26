// The Checker's systray counter itself (CheckerBadge.tsx): its own small chunk with the Vérification catalogue and
// the checks.count op, so neither is in the first load (bundle budget, W10b-8).
import '../../i18n/ns/verification';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { CheckIcon } from '../../views/icons';
import { checksCount } from '@erp/contract';

export function Counter() {
  const { t } = useTranslation('verification');
  const q = useOp(checksCount, {});
  const n = q.data?.waiting ?? 0;
  if (n === 0) return null;
  return (
    <Link className="o-navbar__item o-navbar__icon" to="/a/verification/attente" aria-label={t('systray.label', { count: n })} title={t('systray.label', { count: n })}>
      <CheckIcon />
      <span className="o-systray-counter" dir="ltr">{n}</span>
      <span className="design-review-label"><bdi dir="ltr">{n}</bdi> {t('systray.short')}</span>
    </Link>
  );
}
