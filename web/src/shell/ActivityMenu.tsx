// Systray clock (catalogue G-03 "Activités", chatter design §9): the person's own planned activities per
// record type (activities.my_summary): a red counter (late + today) and a 350-wide dropdown, one row per
// record type with "N En retard · N Aujourd'hui · N Futur(e)(s)". The counts come from the database.
// Under each type, the records behind the activities open their screen (audit L13, ActivityRecords.tsx, lazy).
// The op's definition loads with the first query (activity-op.ts): the chatter ops stay out of the first load.
import { withArabic } from '../i18n';
import type { activitiesMySummary } from '@erp/contract';
import { lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { useLazyOp } from '../api/query';
import { Dropdown } from '../views/Dropdown';
import { ClockIcon } from '../views/icons-shell';
import { showStubs } from '../views/replica';
import { ErrorState, Loading } from '../views/states/states';

const loadSummary = () => import('./activity-op').then((m) => m.activitiesMySummary);
const ActivityRecords = lazy(() => withArabic(import('./ActivityRecords')));

export function useActivitySummary() {
  const q = useLazyOp<typeof activitiesMySummary>('activities.my_summary', loadSummary, {});
  const rows = q.data ?? [];
  const due = rows.reduce((n, r) => n + r.overdue + r.today, 0);
  return { q, rows, due };
}

export function ActivityMenuContent({ onClose }: { onClose: () => void }) {
  const { t: tv } = useTranslation('views');
  const { q, rows } = useActivitySummary();
  return (
    <>
      {q.isPending && <Loading rows={1} />}
      {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}
      {q.data && rows.length === 0 && <p className="o-activity-menu__empty">{tv('chatter.systray.none')}</p>}
      {rows.map((r) => (
        <div key={r.recordType}>
          <div className="o-activity-menu__group" role="menuitem" tabIndex={-1} data-menu-focus>
            <ClockIcon className="o-activity-menu__icon" />
            <div>
              <div className="o-activity-menu__title">{tv(`chatter.recordTypes.${r.recordType}`)}</div>
              <div className="o-activity-menu__counts">
                <span data-due={r.overdue > 0 ? 'overdue' : undefined}>{tv('chatter.systray.late', { count: r.overdue })}</span>
                <span>{tv('chatter.systray.today', { count: r.today })}</span>
                <span>{tv('chatter.systray.future', { count: r.planned })}</span>
              </div>
            </div>
          </div>
          <Suspense fallback={null}>
            <ActivityRecords recordType={r.recordType} onOpen={onClose} />
          </Suspense>
        </div>
      ))}
      {showStubs() && (
        <span role="menuitem" aria-disabled="true" className="o-menu__item o-activity-menu__footer">
          {tv('chatter.systray.requestDocument')}
        </span>
      )}
    </>
  );
}

export function ActivityMenu() {
  const { t } = useTranslation('shell');
  const { due } = useActivitySummary();
  return (
    <Dropdown
      label={t('systray.activities')}
      align="end"
      buttonClassName="o-navbar__item o-navbar__icon"
      menuClassName="o-menu o-activity-menu"
      button={
        <>
          <ClockIcon />
          <span className="design-hdr-label">{t('systray.activities')}</span>
          {due > 0 && <span className="o-systray-counter">{due}</span>}
        </>
      }
    >
      {(close) => <ActivityMenuContent onClose={close} />}
    </Dropdown>
  );
}
