// The activity clock of a list row / kanban card (catalogue V-01 "Activités", G-16; verdict W12-W14 §5 a):
// coloured from the row's activityState, the server's worst planned activity of anyone on the record
// (Africa/Casablanca day). Odoo's colours: overdue = danger, today = warning, planned = success, none = muted.
// The popover (V-01-actpop) is not built yet: the clock shows the state only.
import type { ActivityState, z } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { ClockIcon } from '../icons';
import './activity-clock.css';

export type ActivityStateValue = z.output<typeof ActivityState>;

const STATES: readonly string[] = ['none', 'overdue', 'today', 'planned'];

/** A value that is not one of the four states draws nothing (never a guessed colour). */
export function ActivityClock({ state, className, written }: { state: unknown; className?: string; written?: boolean }) {
  const { t } = useTranslation('views');
  if (typeof state !== 'string' || !STATES.includes(state)) return null;
  const s = state as ActivityStateValue;
  const label = t(`activityState.${s}`);
  return (
    <><span className={className ? `o-activity-clock ${className}` : 'o-activity-clock'} data-state={s} role="img" aria-label={label} title={label}>
      <ClockIcon />
    </span>{/* short words beside the clock: the whole sentence (the clock's name) was cut in a column */}
    {written && s !== 'none' && <span className="o-activity-text">{t(`activityView.due.${s}`)}</span>}</>
  );
}
