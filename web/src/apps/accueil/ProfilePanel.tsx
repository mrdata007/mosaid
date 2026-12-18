import { activitiesMine, type OpOutput } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { ClockIcon } from '../../views/icons';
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

/** 2026-12-17 (option A): my next activities on Accueil. The profile card left the page: the avatar menu opens the
 * profile. Shown to every office member (the old canSeeActivities rule, logic.wanted.activities). */
export function UpcomingPanel() {
  const { t } = useTranslation('accueil');
  const next = useOp(activitiesMine, {
    filters: ['today', 'planned'],
    groupBy: null,
    search: null,
    sort: { field: 'due_date', dir: 'asc' },
    offset: 0,
    limit: 3,
  });
  return (
    <section className="o-home-panel design-upcoming o-home-upcoming" aria-label={t('upcoming')}>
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
    </section>
  );
}
