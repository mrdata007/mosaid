// Bureau directory, project cards and filter bars for Projets (cards + list share the same action state).
import type { projectsList } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Shape } from '../../mosaid/Shape';
import { useAction } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { BuildingIcon, CloseIcon, PersonIcon } from '../../views/icons';
import type { RowOf } from '../../views/list/types';
import { ProgressBar } from '../../views/ProgressBar';
import { activeFilters, toggleFilter, toggleGroupBy } from '../../views/search/model';
import { StatusTabs } from '../../views/StatusTabs';
import '../../views/bureau/bureau.css';
import { boardPath, formatMinutes, healthKey, statusKey } from './logic';
import { HealthDot, pk } from './ui';

type ProjectRow = RowOf<typeof projectsList>;

const STATUS_TONE = { draft: 'neutral', accepted: 'info', closed: 'success', cancelled: 'danger' } as const;
const STATUS_SHAPE = { draft: 'draft', accepted: 'info', closed: 'ok', cancelled: 'danger' } as const;

/** One-tap Bureau filter chips shared between Projets cards and rows. */
export function ProjectsFilters() {
  const a = useAction();
  const { t } = useTranslation('projet');
  const label = useLabel();
  const search = a.action.list!.search;
  const active = activeFilters(search, a.state);
  const tabs = [
    { id: 'all', label: t('directory.all'), filters: [] },
    { id: 'open', label: label(pk('filters.open')), filters: ['open'] },
    { id: 'draft', label: label(statusKey('draft')), filters: ['draft'] },
    { id: 'accepted', label: label(statusKey('accepted')), filters: ['accepted'] },
    { id: 'closed', label: label(statusKey('closed')), filters: ['closed'] },
    { id: 'cancelled', label: label(statusKey('cancelled')), filters: ['cancelled'] },
  ];
  return (
    <div className="o-bureau-filterbar">
      <StatusTabs def={search} tabs={tabs} label={t('directory.filters')} />
      <button
        type="button"
        className="o-bureau-filterbar__toggle"
        aria-pressed={active.includes('mine')}
        onClick={() => a.setState({ ...a.state, ...toggleFilter(search, a.state, 'mine'), page: 1 })}
      >
        {label(pk('filters.mine'))}
      </button>
      <button
        type="button"
        className="o-bureau-filterbar__toggle"
        aria-pressed={active.includes('archived')}
        onClick={() => a.setState({ ...a.state, ...toggleFilter(search, a.state, 'archived'), page: 1 })}
      >
        {label(pk('filters.archived'))}
      </button>
      <button
        type="button"
        className="o-bureau-filterbar__toggle"
        data-end=""
        aria-pressed={a.state.groupBy.includes('status')}
        onClick={() => a.setState({ ...a.state, ...toggleGroupBy(search, a.state, 'status'), page: 1 })}
      >
        {t('directory.byStatus')}
      </button>
    </div>
  );
}

/** Bureau project card: reference, lifecycle status, health & hours KPI, client, manager, and 1-tap board/sheet links. */
export function ProjectCard({ row, initials, onOpen }: {
  row: ProjectRow;
  initials: string;
  onOpen: () => void;
}) {
  const { t } = useTranslation('projet');
  const label = useLabel();
  const code = `${row.year}-${String(row.number).padStart(4, '0')}`;
  const tone = STATUS_TONE[row.status];
  const shape = STATUS_SHAPE[row.status];
  const spent = formatMinutes(row.spentMinutes);
  const allocated = row.allocatedMinutes !== null && row.allocatedMinutes > 0 ? formatMinutes(row.allocatedMinutes) : null;
  const pct = row.allocatedMinutes !== null && row.allocatedMinutes > 0
    ? Math.min(100, Math.round((row.spentMinutes / row.allocatedMinutes) * 100))
    : null;
  return (
    <article className="o-kanban__card o-pj-project-card" aria-label={row.name}>
      <button type="button" className="o-pj-project-card__open" onClick={onOpen}>
        <span className="o-pj-project-card__head">
          <bdi className="o-pj-project-card__avatar" aria-hidden="true">{initials}</bdi>
          <span className="o-pj-project-card__identity">
            <span className="o-kanban__title" title={row.name}><bdi>{row.name}</bdi></span>
            <span className="o-pj-project-card__code"><bdi dir="ltr">{code}</bdi></span>
          </span>
          <span className="o-badge o-kanban__badge" data-tone={tone} data-s={shape}>
            <Shape s={shape} />
            {row.filingState === 'removed' ? t('filing.deleted') : label(statusKey(row.status))}
          </span>
        </span>
        <span className="o-pj-project-card__kpi">
          <span className="o-pj-project-card__kpi-row">
            <span className="o-pj-project-card__kpi-label">{t('directory.hours')}</span>
            <strong className="o-pj-project-card__hours" dir="ltr">
              {allocated ? `${spent} / ${allocated}` : spent}
            </strong>
          </span>
          {pct !== null && (
            <ProgressBar value={pct} max={100} label={`${t('directory.hours')} ${pct}%`} />
          )}
          {row.health && (
            <span className="o-pj-project-card__health">
              <HealthDot health={row.health} />
              <span>{label(healthKey(row.health))}</span>
            </span>
          )}
        </span>
        {(row.customerName || row.managerName) && (
          <span className="o-pj-project-card__meta">
            {row.customerName && (
              <span className="o-pj-project-card__fact">
                <BuildingIcon />
                <bdi>{row.customerName}</bdi>
              </span>
            )}
            {row.managerName && (
              <span className="o-pj-project-card__fact">
                <PersonIcon />
                <bdi>{row.managerName}</bdi>
              </span>
            )}
          </span>
        )}
      </button>
      <div className="o-pj-project-card__foot">
        {row.filingState !== 'removed' && (
          <Link to={boardPath(row.id)}>
            {t('smart.tasks')} <bdi dir="ltr">{row.openTaskCount}</bdi>
          </Link>
        )}
        <Link to={`/a/projet/projets/${row.id}`}>
          {t('directory.sheet')}
        </Link>
      </div>
    </article>
  );
}

/** One-tap Bureau filter chips for Toutes les tâches and Mes tâches. */
export function TasksFilters() {
  const a = useAction();
  const { t } = useTranslation('projet');
  const label = useLabel();
  const search = a.action.list!.search;
  const active = activeFilters(search, a.state);
  const tabs = [
    { id: 'open', label: label(pk('filters.openTasks')), filters: ['open'] },
    { id: 'closed', label: label(pk('filters.closedTasks')), filters: ['closed'] },
    { id: 'all', label: t('directory.allTasks'), filters: [] },
  ];
  return (
    <div className="o-bureau-filterbar" data-bureau="filters">
      <StatusTabs def={search} tabs={tabs} label={t('directory.tasksFilters')} />
      <button
        type="button"
        className="o-bureau-filterbar__toggle"
        aria-pressed={active.includes('high')}
        onClick={() => a.setState({ ...a.state, ...toggleFilter(search, a.state, 'high'), page: 1 })}
      >
        {label(pk('filters.high'))}
      </button>
      <button
        type="button"
        className="o-bureau-filterbar__toggle"
        aria-pressed={active.includes('late')}
        onClick={() => a.setState({ ...a.state, ...toggleFilter(search, a.state, 'late'), page: 1 })}
      >
        {label(pk('filters.late'))}
      </button>
      <button
        type="button"
        className="o-bureau-filterbar__toggle"
        data-end=""
        aria-pressed={active.includes('mine')}
        onClick={() => a.setState({ ...a.state, ...toggleFilter(search, a.state, 'mine'), page: 1 })}
      >
        {label(pk('filters.myTasks'))}
      </button>
      {(active.length > 0 || a.state.search.length > 0) &&
        <button type="button" className="o-bureau-filterbar__toggle" data-clear=""
          aria-label={label('views:list.clearSearch')} title={label('views:list.clearSearch')}
          onClick={() => a.setState({ ...a.state, filters: [], search: [], groupBy: [], page: 1 })}><CloseIcon /></button>}
    </div>
  );
}
