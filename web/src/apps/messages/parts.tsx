// Pieces shared by the Messages screen and the monitoring screen: the round initial, a chat's name, one message, the thread.
import type { TeamChatMessageValue, TeamChatPersonValue } from '@erp/contract';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { dayKey, dayLabel, initial } from '../../views/chatter/time';
import { PaperclipIcon, PdfFileIcon } from '../../views/icons';
import { fileUrl, follows, textParts, timeOf } from './logic';

/** The first letter of the name (no photo of a person, DECISIONS 2026-11-18). */
export function Face({ name, group }: { name: string; group?: boolean }) {
  return <span className="mo-msg-face" data-group={group || undefined} aria-hidden="true">{initial(name)}</span>;
}

export function chatName(chat: { kind: 'direct' | 'group'; title: string | null; person?: TeamChatPersonValue | null; people?: readonly TeamChatPersonValue[] }): string {
  if (chat.kind === 'group') return chat.title ?? '';
  return chat.person?.displayName ?? (chat.people ?? []).map((p) => p.displayName).join(' · ');
}

function Body({ text }: { text: string }) {
  return (
    <p className="mo-msg-item__text" dir="auto">
      {textParts(text).map((p, i) => p.href
        ? <a key={i} href={p.href} target="_blank" rel="noopener noreferrer nofollow" dir="ltr">{p.text}</a>
        : p.text)}
    </p>
  );
}

function File({ file }: { file: TeamChatMessageValue['files'][number] }) {
  const { t } = useTranslation('messages');
  // a photo that does not load (connection, too many asked at once) stays a line one can open
  const [broken, setBroken] = useState(false);
  if (file.mime.startsWith('image/') && !broken) {
    return (
      <a className="mo-msg-photo" href={fileUrl(file.fileId)} target="_blank" rel="noopener" aria-label={t('chat.photo', { name: file.name })}>
        <img src={fileUrl(file.fileId)} alt={''} loading="lazy" onError={() => setBroken(true)} />
      </a>
    );
  }
  return (
    <a className="mo-msg-file" href={fileUrl(file.fileId)} target="_blank" rel="noopener" aria-label={t('chat.file', { name: file.name })}>
      {file.mime === 'application/pdf' ? <PdfFileIcon /> : <PaperclipIcon />}
      <span dir="auto">{file.name}</span>
    </a>
  );
}

/** `watched`: the monitoring screen, where a deleted message keeps its text. */
function Item({ m, mine, repeated, direct, actions, watched }: { m: TeamChatMessageValue; mine: boolean; repeated: boolean; direct?: boolean; actions?: ReactNode; watched?: boolean }) {
  const { t } = useTranslation('messages');
  const hidden = m.deleted && !watched;
  return (
    <li className="mo-msg-item" data-mine={mine || undefined} data-repeated={repeated || undefined}>
      <div className="mo-msg-item__bubble" data-deleted={m.deleted || undefined}>
        <span className={repeated || mine || direct ? 'design-sr' : 'mo-msg-item__author'}><bdi>{mine ? t('chat.you') : m.authorName}</bdi></span>
        {hidden ? <p className="mo-msg-item__gone">{t('chat.deleted')}</p> : (
          <>
            {m.deleted && <p className="mo-msg-item__gone">{t('monitor.deletedBy')}</p>}
            {m.body && <Body text={m.body} />}
            {m.files.length > 0 && <div className="mo-msg-files">{m.files.map((f) => <File key={f.fileId} file={f} />)}</div>}
          </>
        )}
        <span className="mo-msg-item__foot">
          {actions}
          <time dateTime={m.at} dir="ltr">{timeOf(m.at)}</time>
        </span>
      </div>
    </li>
  );
}

/** Oldest at the top. `direct`: two people, the head already names the other one. `items` come newest first, as the server sends them. */
export function Thread({ items, me, direct, watched, actionsOf }: { items: readonly TeamChatMessageValue[]; me: string | null; direct?: boolean; watched?: boolean; actionsOf?: (m: TeamChatMessageValue) => ReactNode }) {
  const ordered = items.toReversed();
  return (
    <>
      {ordered.map((m, i) => {
        const { newDay, sameAuthor } = follows(ordered[i - 1], m);
        return [
          newDay && <li key={`day-${dayKey(m.at)}`} className="mo-msg-day"><span>{dayLabel(m.at)}</span></li>,
          <Item key={m.id} m={m} mine={m.authorId === me} repeated={sameAuthor} direct={direct} watched={watched} actions={actionsOf?.(m)} />,
        ];
      })}
    </>
  );
}

/** Unread, as a number in a circle and in words. */
export function Count({ n }: { n: number }) {
  const { t } = useTranslation('messages');
  if (n === 0) return null;
  return (
    <span className="mo-msg-row__count">
      <span aria-hidden="true" dir="ltr">{n > 99 ? '99+' : n}</span>
      <span className="design-sr">{t('list.unread', { count: n })}</span>
    </span>
  );
}
