// Activity view (plan W14; catalogue G-20, V-01-activity): records x activity types. Rows = the records
// of this action that carry the person's planned activities (activities.mine: there is no op giving every
// person's activities for a set of records yet, see the W14 report); columns = the company's activity
// types (activity_types.list). A cell shows the due state and date of the first activity of that type;
// a row opens its record. On a phone each record is a block, a line per planned activity (2026-12-22: the
// columns were a few pixels wide there). "+ Planifier une activité" (record picker) and the column toggle are stubs.
// activities.mine is read page after page (audit B4: it has no type filter); past 2000 the screen says it is cut.
// The views catalogue first (i18n/index.ts): this engine's chunk loads it.
import '../../i18n/ns/views';
import { activitiesMine, activityTypesList } from '@erp/contract';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { useAction } from '../../shell/ActionPage';
import type { ViewProps } from '../../shell/context';
import { NotApplied, unappliedFacets } from '../analysis/NotApplied';
import type { ActivityViewDef } from '../analysis/types';
import { PlusIcon, SlidersIcon } from '../icons';
import { ClockIcon } from '../icons-shell';
import { activityTypeLabel } from '../chatter/activity-type-label';
import { formatDateValue } from '../list/widgets';
import { showStubs } from '../replica';
import { Empty, ErrorState, Loading } from '../states/states';
import { ViewControlPanel } from '../ViewControlPanel';
import { loadAllMine, MINE_PAGE, type AllMine, type MineRow as Mine } from './pages';
import './activity.css';

const DUE_ORDER = { overdue: 0, today: 1, planned: 2 } as const;

export function ActivityView({ action }: ViewProps) {
  const def = action.activity;
  if (!def) return null;
  return <ActivityScreen def={def} />;
}

function ActivityScreen({ def }: { def: ActivityViewDef }) {
  const { t } = useTranslation('views');
  const a = useAction();
  const types = useOp(activityTypesList, {});
  const client = useApiClient();
  // B4: every page of the person's activities (no type filter on the server), then this view's type below
  const mine = useQuery<AllMine, ApiFailure>({
    queryKey: [activitiesMine.name, { allPages: true }],
    queryFn: () => loadAllMine((offset) => client.callOp(activitiesMine, { filters: [], groupBy: null, search: null, sort: { field: 'due_date', dir: 'asc' }, offset, limit: MINE_PAGE })),
  });
  // no search facet reaches activities.mine: every one is said "not applied"
  const unapplied = unappliedFacets(def.search, a.state, { filters: [], search: false, groupBy: false });

  let table;
  let cutAt: number | null = null;
  let none = false;
  const err = types.error ?? mine.error;
  if (types.isPending || mine.isPending) table = <Loading rows={3} />;
  else if (err) table = <ErrorState error={err} onRetry={() => void Promise.all([types.refetch(), mine.refetch()])} />;
  else {
    const cols = types.data!.filter((x) => x.active).sort((x, y) => x.sort - y.sort);
    const acts = mine.data!.rows.filter((x: Mine) => x.recordType === def.recordType);
    const records = [...new Map(acts.map((x) => [x.recordId, x.recordLabel])).entries()];
    const ids = records.map(([id]) => id);
    cutAt = mine.data!.cut ? mine.data!.read : null;
    // no record: the normal build says so; the replica build keeps the empty table, as the reference does
    none = records.length === 0 && !showStubs();
    if (none)
      table = (
        <Empty
          icon={<ClockIcon />}
          title={t('activityView.emptyTitle')}
          help={t('activityView.emptyHelp')}
          // a way back, not the next step: quiet beside "Nouveau"
          secondary={{ label: t('activityView.openList'), onClick: () => a.setState({ ...a.state, view: 'list' }) }}
        />
      );
    else table = (
      // wide screens: the table, sideways inside its own box when the types need more room, the record's name kept in view
      // (styles/table-fit.css); phone: a block per record, a line per planned activity (customer-layout.css, data-mobile-rows).
      // Those blocks are not table boxes: the roles keep the table for screen readers.
      <div className="mo-tfit" data-sticky-first="" tabIndex={0} role="region" aria-label={t('list.activity')}>
        <table className="o-activity" role="table" data-mobile-rows="activity">
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader" className="o-activity__first" scope="col" aria-label={t('activityView.record')} />
              {cols.map((c) => (
                <th key={c.id} role="columnheader" className="o-activity__type" scope="col">
                  {activityTypeLabel(c.name, c.key)}
                </th>
              ))}
              {showStubs() && (
                <th role="columnheader" className="o-activity__toggle" scope="col">
                  <button type="button" className="o-list__opt-btn" aria-disabled="true" aria-label={t('activityView.columns')}>
                    <SlidersIcon filled />
                  </button>
                </th>
              )}
            </tr>
          </thead>
          <tbody role="rowgroup">
            {records.map(([id, label]) => (
              <tr key={id} role="row" className="o-activity__row" onClick={() => a.openRecord(id, ids)}>
                <th role="rowheader" scope="row" className="o-activity__record" data-rank="1">
                  <button type="button" className="o-link" onClick={(e) => { e.stopPropagation(); a.openRecord(id, ids); }}>
                    {/* no name: a record this person may not open; its type is all there is to say */}
                    <bdi>{label ?? t(`chatter.recordTypes.${def.recordType}` as 'chatter.recordTypes.quote')}</bdi>
                  </button>
                </th>
                {cols.map((c) => {
                  const here = acts.filter((x) => x.recordId === id && x.activityTypeId === c.id).sort((x, y) => DUE_ORDER[x.dueState] - DUE_ORDER[y.dueState] || x.dueDate.localeCompare(y.dueDate));
                  const first = here[0];
                  return (
                    <td key={c.id} role="cell" className="o-activity__cell" data-rank="2" data-caption={activityTypeLabel(c.name, c.key)} data-due={first?.dueState}>
                      {first && (
                        <span className="o-activity__chip" title={first.summary}>
                          {t(`activityView.due.${first.dueState}`)}
                          <span dir="ltr">{formatDateValue(first.dueDate)}</span>
                          {here.length > 1 && <span>{here.length}</span>}
                        </span>
                      )}
                    </td>
                  );
                })}
                {showStubs() && <td role="cell" data-rank="2" />}
              </tr>
            ))}
          </tbody>
          {showStubs() && (
            <tfoot role="rowgroup">
              <tr role="row">
                <td role="cell" className="o-activity__foot" colSpan={cols.length + 2}>
                  <button type="button" className="o-activity__plan" aria-disabled="true">
                    <PlusIcon className="o-activity__plus" />
                    {t('activityView.plan')}
                  </button>
                </td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    );
  }

  return (
    <div className="o-view o-activity-view">
      <ViewControlPanel search={def.search} prefsKey={def.prefsKey} showNew={!showStubs()} />
      <div className="o-content o-activity-content">
        {table}
        {cutAt !== null && <p className="o-not-applied o-activity__note">{t('activityView.truncated', { count: cutAt })}</p>}
        {!none && <p className="o-not-applied o-activity__note">{t('activityView.mine')}</p>}
        <NotApplied def={def.search} ids={unapplied} />
      </div>
    </div>
  );
}
