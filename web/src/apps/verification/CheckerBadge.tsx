// Systray counter of the Checker (M-CH-08): the number of waiting checks, a link to À vérifier. Drawn only for a
// person holding text.check; one checks.waiting call (the list's own query, shared cache); nothing on a failure.
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { usePermissions } from '../../shell/context';
import { CheckIcon } from '../../views/icons';
import { checksWaitingAny } from './logic';

function Counter() {
  const { t } = useTranslation('verification');
  const q = useOp(checksWaitingAny, {});
  const n = q.data?.length ?? 0;
  if (n === 0) return null;
  return (
    <Link className="o-navbar__item o-navbar__icon" to="/a/verification/attente" aria-label={t('systray.label', { count: n })} title={t('systray.label', { count: n })}>
      <CheckIcon />
      <span className="o-systray-counter">{n}</span>
    </Link>
  );
}

export function CheckerBadge() {
  const granted = usePermissions();
  return granted.has('text.check') ? <Counter /> : null;
}
