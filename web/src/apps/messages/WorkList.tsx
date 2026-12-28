// Messages › Notes (database 1631): the documents where a colleague named the person, or wrote while they follow. A line opens
// the document at its notes; the notes themselves live there (views/chatter).
// The views catalogue first (i18n/index.ts): the record type names this chunk reads.
import '../../i18n/ns/views';
import { teamChatWork, type TeamChatWorkRowValue } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useOp } from '../../api/query';
import { PencilIcon } from '../../views/icons';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { useRecordLink } from '../useRecordLink';
import { listTime } from './logic';
import { Count } from './parts';

function Line({ row, now }: { row: TeamChatWorkRowValue; now: number }) {
  const { t } = useTranslation('messages');
  const { t: tv } = useTranslation('views');
  const to = useRecordLink(row.recordType, row.recordId);
  const type = tv(`chatter.recordTypes.${row.recordType}`);
  const inside = (
    <>
      <span className="mo-msg-face" data-group="" aria-hidden="true">{row.named ? '@' : <PencilIcon />}</span>
      <span className="mo-msg-row__name" data-record=""><span>{type}</span>{row.label && <> <bdi>{row.label}</bdi></>}</span>
      <time className="mo-msg-row__time" dateTime={row.lastAt} dir="ltr">{listTime(row.lastAt, new Date(now))}</time>
      <span className="mo-msg-row__last" dir="auto">{t('list.from', { name: row.authorName, text: row.body })}</span>
      <Count n={row.unread} />
      {row.named && <span className="design-sr">{t('work.named')}</span>}
    </>
  );
  const unread = row.unread > 0 || undefined;
  // no screen of theirs shows it: the line still says who wrote
  return to ? <Link className="mo-msg-row" to={`${to}#notes`} data-unread={unread}>{inside}</Link> : <div className="mo-msg-row" data-unread={unread}>{inside}</div>;
}

export function WorkList() {
  const { t } = useTranslation('messages');
  const q = useOp(teamChatWork, {});
  if (q.isPending) return <Loading rows={5} />;
  if (!q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.length === 0) return <Empty icon={<PencilIcon />} title={t('work.empty')} help={t('work.emptyHelp')} />;
  return <ul>{q.data.map((r) => <li key={`${r.recordType}:${r.recordId}`}><Line row={r} now={q.dataUpdatedAt} /></li>)}</ul>;
}
