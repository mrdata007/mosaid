import '../i18n/ns/onboarding';
import { mePermissions } from '@erp/contract';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useOp } from '../api/query';
import { usePlan } from '../plan/context';
import { StarIcon } from '../views/icons';
import { showsGuideCard } from './eligibility';
import { AccueilSetupCard } from './setup/SetupCard';
import { useGuideStatus } from './useGuideStatus';
import './onboarding.css';

export function AccueilGuideCard() {
  const { t } = useTranslation('onboarding');
  const { query } = useGuideStatus();
  const status = query.data;
  if (query.isError || !status) return null;
  // the guide finished or put away: the owner still gets the way into « Tout activer en une fois »
  if (!showsGuideCard(status)) return <AccueilSetupCard />;
  return (
    <Link className="mo-onboarding__card" to="/premiers-pas">
      <span className="mo-onboarding__icon"><StarIcon /></span>
      <span className="mo-onboarding__card-text">
        <strong>{t('title')}</strong>
        <span>{t('progress', { count: status.done, total: status.total })}</span>
      </span>
      <progress className="mo-onboarding__progress" value={status.done} max={status.total} aria-label={t('progress', { count: status.done, total: status.total })} />
    </Link>
  );
}

export function LockedGuideLink() {
  const { t } = useTranslation('onboarding');
  const owner = usePlan()?.isOwner === true;
  const permissions = useOp(mePermissions, {}, { enabled: !owner });
  const eligible = owner || (!permissions.isError && permissions.data?.includes('users.manage') === true);
  const { query } = useGuideStatus({ enabled: eligible, observation: 'probe' });
  if (!eligible || query.isError || !query.data) return null;
  return <Link className="o-btn o-btn--secondary mo-onboarding__button" to="/premiers-pas">{t('title')}</Link>;
}
