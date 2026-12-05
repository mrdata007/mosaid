import { activitiesMine, type OpOutput } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { useSession } from '../../auth/session';
import { ClockIcon, PersonIcon } from '../../views/icons';
import { formatDateValue } from '../../views/list/widgets';
import { ErrorState, Loading } from '../../views/states/states';
import { activityTypeLabel } from '../../views/chatter/activity-type-label';
import { useRecordLink } from '../useRecordLink';

type Activity = OpOutput<typeof activitiesMine>['rows'][number];

function ActivityRow({ activity }: { activity: Activity }) {
  const to = useRecordLink(activity.recordType, activity.recordId);
  const content = (
    <>
      <ClockIcon />
      <span>
        <bdi>{activity.summary || activityTypeLabel(activity.typeName, activity.typeKey)}</bdi>
        <small>{activity.recordLabel}</small>
      </span>
      <time dateTime={activity.dueDate}>{formatDateValue(activity.dueDate)}</time>
    </>
  );
  return <li>{to ? <Link to={to}>{content}</Link> : <div>{content}</div>}</li>;
}

export function ProfilePanel({ canSeeActivities }: { canSeeActivities: boolean }) {
  const { t } = useTranslation('accueil');
  const { t: shell } = useTranslation('shell');
  const { displayName } = useSession();
  const next = useOp(
    activitiesMine,
    {
      filters: ['today', 'planned'],
      groupBy: null,
      search: null,
      sort: { field: 'due_date', dir: 'asc' },
      offset: 0,
      limit: 3,
    },
    { enabled: canSeeActivities },
  );
  return (
    <section className="design-panel design-profile" aria-label={shell('profile')}>
      <div className="design-profile-cover" aria-hidden="true" />
      <div className="design-profile-body">
        <span className="design-profile-avatar" aria-hidden="true">
          {displayName?.trim().charAt(0) || <PersonIcon />}
        </span>
        <h2>
          <bdi>{displayName || shell('profile')}</bdi>
        </h2>
        <Link className="design-profile-link" to="/profil">
          <PersonIcon />
          {shell('profile')}
        </Link>
        {canSeeActivities && (
          <div className="design-upcoming">
            <h3>{t('upcoming')}</h3>
            {next.isPending ? (
              <Loading rows={1} />
            ) : next.isError ? (
              <ErrorState error={next.error} onRetry={() => void next.refetch()} />
            ) : next.data.rows.length ? (
              <ul>
                {next.data.rows.map((activity) => (
                  <ActivityRow key={activity.id} activity={activity} />
                ))}
              </ul>
            ) : (
              <p>{t('nothingUpcoming')}</p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
