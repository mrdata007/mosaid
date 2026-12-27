// Bureau directory & filter bars for Chantiers (cards + list share the same action state).
import type { chantiersList } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { Shape } from '../../mosaid/Shape';
import { useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { CalendarViewIcon, PersonIcon } from '../../views/icons';
import { formatDateValue } from '../../views/list/widgets';
import type { RowOf } from '../../views/list/types';
import { ProgressBar } from '../../views/ProgressBar';
import { activeFilters, toggleFilter, toggleGroupBy } from '../../views/search/model';
import { StatusTabs } from '../../views/StatusTabs';
import { grants } from '../permissions';
import '../../views/bureau/bureau.css';
import { ck, formatBp } from './logic';
import { RequestLink } from './panels';

type ChantierRow = RowOf<typeof chantiersList>;

const STATUS_TONE = { draft: 'neutral', accepted: 'info', closed: 'success', cancelled: 'danger' } as const;
const STATUS_SHAPE = { draft: 'draft', accepted: 'info', closed: 'ok', cancelled: 'danger' } as const;

function PinIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M8 14s4.5-4 4.5-7.5a4.5 4.5 0 1 0-9 0C3.5 10 8 14 8 14z" />
      <circle cx="8" cy="6.5" r="1.5" />
    </svg>
  );
}

/** One-tap Bureau filter chips shared between Chantiers cards and rows. */
export function ChantiersFilters() {
  const a = useAction();
  const { t } = useTranslation('chantiers');
  const label = useLabel();
  const search = a.action.list!.search;
  const active = activeFilters(search, a.state);
  const tabs = [
    ...(['active', 'ongoing', 'draft', 'closed'] as const).map((id) => ({ id, label: label(ck(`filters.${id}`)), filters: [id] })),
    { id: 'archived', label: label(ck('filters.archived')), filters: ['archived'] },
    { id: 'all', label: t('directory.all'), filters: [] },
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
        {label(ck('filters.mine'))}
      </button>
      <button
        type="button"
        className="o-bureau-filterbar__toggle"
        data-end=""
        aria-pressed={a.state.groupBy.includes('city')}
        onClick={() => a.setState({ ...a.state, ...toggleGroupBy(search, a.state, 'city'), page: 1 })}
      >
        {t('directory.byCity')}
      </button>
    </div>
  );
}

/** Bureau site card: reference, progress KPI, location, chief, pending requests and 1-tap material shortcut. */
export function SiteCard({ row, initials, onOpen }: {
  row: ChantierRow;
  initials: string;
  onOpen: () => void;
}) {
  const { t } = useTranslation('chantiers');
  const label = useLabel();
  const granted = usePermissions();
  const closed = row.projectStatus === 'closed' || row.projectStatus === 'cancelled';
  const canRequest = !closed && !row.archived && grants(granted, ['site_requests.draft']);
  const progressText = formatBp(row.progressBp);
  const code = `${row.year}-${String(row.number).padStart(4, '0')}`;
  const tone = STATUS_TONE[row.projectStatus];
  const shape = STATUS_SHAPE[row.projectStatus];
  return (
    <article className="o-kanban__card o-cw-site-card" aria-label={row.name}>
      <button type="button" className="o-cw-site-card__open" onClick={onOpen}>
        <span className="o-cw-site-card__head">
          <bdi className="o-cw-site-card__avatar" aria-hidden="true">{initials}</bdi>
          <span className="o-cw-site-card__identity">
            <span className="o-kanban__title" title={row.name}><bdi>{row.name}</bdi></span>
            <span className="o-cw-site-card__code"><bdi dir="ltr">{code}</bdi></span>
          </span>
          <span className="o-badge o-kanban__badge" data-tone={tone} data-s={shape}>
            <Shape s={shape} />
            {label(ck(`projectStatus.${row.projectStatus}`))}
          </span>
        </span>
        <span className="o-cw-site-card__progress">
          <span className="o-cw-site-card__progress-head">
            <span className="o-cw-site-card__progress-label">{label(ck('progress.label'))}</span>
            {row.progressBp !== null ? (
              <strong className="o-cw-site-card__pct" dir="ltr">{progressText}</strong>
            ) : (
              <span className="o-cw-site-card__none">{label(ck('progress.none'))}</span>
            )}
          </span>
          {row.progressBp !== null && (
            <ProgressBar value={row.progressBp} max={10000} label={t('kanban.progress', { value: progressText })} />
          )}
        </span>
        <span className="o-cw-site-card__meta">
          {row.city && (
            <span className="o-cw-site-card__fact">
              <PinIcon />
              <span>{row.city}</span>
            </span>
          )}
          {row.siteChiefName && (
            <span className="o-cw-site-card__fact">
              <PersonIcon />
              <bdi>{row.siteChiefName}</bdi>
            </span>
          )}
          {row.memberCount > 0 && (
            <span className="o-cw-site-card__fact">
              <bdi>{t('directory.members', { count: row.memberCount })}</bdi>
            </span>
          )}
          {row.plannedStart && (
            <span className="o-cw-site-card__fact">
              <CalendarViewIcon />
              <bdi dir="ltr">{formatDateValue(row.plannedStart)}</bdi>
            </span>
          )}
          {row.openRequests > 0 && (
            <span className="o-cw-site-card__requests">
              {t('kanban.requests', { count: row.openRequests })}
            </span>
          )}
        </span>
      </button>
      {canRequest && (
        <div className="o-cw-site-card__foot">
          <RequestLink rec={row} siteName={row.name} />
        </div>
      )}
    </article>
  );
}

/** One-tap Bureau status filter chips for the material requests list. */
export function RequestsFilters() {
  const a = useAction();
  const { t } = useTranslation('chantiers');
  const label = useLabel();
  const search = a.action.list!.search;
  const active = activeFilters(search, a.state);
  const tabs = [
    { id: 'all', label: t('directory.allRequests'), filters: [] },
    ...(['demande', 'commande', 'transfere', 'refuse'] as const).map((s) => ({
      id: s,
      label: label(ck(`filters.${s}`)),
      filters: [s],
    })),
  ];
  return (
    <div className="o-bureau-filterbar">
      <StatusTabs def={search} tabs={tabs} label={t('directory.requestsFilters')} />
      <button
        type="button"
        className="o-bureau-filterbar__toggle"
        data-end=""
        aria-pressed={active.includes('mine')}
        onClick={() => a.setState({ ...a.state, ...toggleFilter(search, a.state, 'mine'), page: 1 })}
      >
        {label(ck('filters.mineRequests'))}
      </button>
    </div>
  );
}
