// Systray clock (audit L13): under each record type, the records behind the person's activities, each one a link
// to its screen (apps/record-links.ts) when the person may open it; otherwise its name as plain text. Loaded with
// the open menu only (lazy, ActivityMenu.tsx): the chatter ops stay out of the first load. Same pages and same
// cache as the activity view (views/activity/pages.ts).
// The views catalogue first (i18n/index.ts): the record type names this chunk reads.
import '../i18n/ns/views';
import { activitiesMine } from '@erp/contract';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { ApiFailure } from '../api/errors';
import { useApiClient } from '../api/query';
import { useRecordLink } from '../apps/useRecordLink';
import { loadAllMine, MINE_PAGE, type AllMine, type MineRow } from '../views/activity/pages';
import './activity-records.css';

/** Records shown per type; the rest is a count. */
export const RECORDS_PER_TYPE = 5;

export function useAllMine() {
  const client = useApiClient();
  return useQuery<AllMine, ApiFailure>({
    queryKey: [activitiesMine.name, { allPages: true }],
    staleTime: 60_000,
    queryFn: () => loadAllMine((offset) => client.callOp(activitiesMine, { filters: [], groupBy: null, search: null, sort: { field: 'due_date', dir: 'asc' }, offset, limit: MINE_PAGE })),
  });
}

/** The distinct records of one type, soonest activity first (the server's due-date order). */
export function recordsOf(rows: readonly MineRow[], recordType: string): { id: string; label: string | null; overdue: boolean }[] {
  const out = new Map<string, { id: string; label: string | null; overdue: boolean }>();
  for (const r of rows) {
    if (r.recordType !== recordType) continue;
    const seen = out.get(r.recordId);
    if (seen) seen.overdue ||= r.dueState === 'overdue';
    else out.set(r.recordId, { id: r.recordId, label: r.recordLabel, overdue: r.dueState === 'overdue' });
  }
  return [...out.values()];
}

function RecordRow({ type, rec, onOpen }: { type: string; rec: { id: string; label: string | null; overdue: boolean }; onOpen: () => void }) {
  const { t: tv } = useTranslation('views');
  const to = useRecordLink(type, rec.id);
  // no name: a record this person may not open; its type is all there is to say
  const text = <bdi>{rec.label ?? tv(`chatter.recordTypes.${type}` as 'chatter.recordTypes.quote')}</bdi>;
  if (!to)
    return (
      <span className="o-activity-menu__record" data-due={rec.overdue ? 'overdue' : undefined}>
        {text}
      </span>
    );
  return (
    <Link role="menuitem" className="o-activity-menu__record" to={to} data-due={rec.overdue ? 'overdue' : undefined} onClick={onOpen}>
      {text}
    </Link>
  );
}

export default function ActivityRecords({ recordType, onOpen }: { recordType: string; onOpen: () => void }) {
  const { t } = useTranslation('shell');
  const q = useAllMine();
  if (!q.data) return null; // loading or failed: the counts above stay; nothing more to say here
  const recs = recordsOf(q.data.rows, recordType);
  const more = recs.length - RECORDS_PER_TYPE;
  return (
    <div className="o-activity-menu__records">
      {recs.slice(0, RECORDS_PER_TYPE).map((r) => (
        <RecordRow key={r.id} type={recordType} rec={r} onOpen={onOpen} />
      ))}
      {more > 0 && <span className="o-activity-menu__more">{t('systray.moreRecords', { count: more })}</span>}
    </div>
  );
}
