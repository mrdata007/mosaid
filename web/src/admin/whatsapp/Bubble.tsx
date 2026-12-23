// One message: the contact's at the start side, ours at the end side. Plain text only: nothing a contact writes becomes a
// link or a drawing. Under ours: where the message is, in words, and « Renvoyer » when it did not leave for sure.
import { AdminFailure, adminErrorKey } from '../api';
import { useTranslation } from 'react-i18next';
import { Shape } from '../../mosaid/Shape';
import { useAdminSession } from '../session';
import { useResend } from './drafts';
import { FileView } from './FileView';
import { useDates, useT } from './i18n';
import { boldParts, hasFile, locationText, reasonOf, statusKey, type WaMessage } from './model';

function Content({ m }: { m: WaMessage }) {
  const t = useT();
  const text = (s: string) => (
    <p className="mo-wa-text" dir="auto">
      {boldParts(s).map((p, i) => (p.bold ? <strong key={i}>{p.text}</strong> : p.text))}
    </p>
  );
  switch (m.kind) {
    case 'text':
      return text(m.body ?? '');
    case 'button':
      return text(t('kind.button', { text: m.body ?? '' }));
    case 'reaction':
      return text(m.body ? t('kind.reaction', { text: m.body }) : t('kind.reactionRemoved'));
    case 'location': {
      const l = locationText(m.body);
      return (
        <>
          <p className="mo-wa-text">{t('kind.location')}</p>
          {l.place && text(l.place)}
          {l.at && (
            <p className="mo-wa-text" dir="ltr">
              {l.at}
            </p>
          )}
        </>
      );
    }
    case 'contacts':
      return (
        <>
          <p className="mo-wa-text">{t('kind.contacts')}</p>
          {m.body && text(m.body)}
        </>
      );
    case 'video':
    case 'sticker':
      return (
        <>
          <p className="mo-wa-file-note">{t(m.kind === 'video' ? 'kind.videoHelp' : 'kind.stickerHelp')}</p>
          {m.body && text(m.body)}
        </>
      );
    case 'company_document':
      return <p className="mo-wa-file-note">{t(m.body === 'capture_off' ? 'kind.captureOff' : m.body === 'not_kept' ? 'kind.notKept' : 'kind.passed')}</p>;
    case 'other':
      return <p className="mo-wa-file-note">{t('kind.other')}</p>;
    default:
      return (
        <>
          {hasFile(m) && <FileView message={m} />}
          {m.body && text(m.body)}
        </>
      );
  }
}

/** Not sent, or not sure: said beside a shape, with the way to send it again. */
function Trouble({ m, conversation, answersId }: { m: WaMessage; conversation: string; answersId: string | null }) {
  const t = useT();
  const admin = useTranslation('admin').t;
  const { api, canWrite } = useAdminSession();
  const again = useResend(conversation, m.id);
  const failed = m.status === 'failed';
  return (
    <div className="mo-wa-trouble" data-tone={failed ? 'danger' : 'warn'}>
      <span>{failed ? reasonOf(m.errorCode, t) : t('status.unknownHelp')}</span>
      {again.error && (
        <span role="alert">{again.error === 'unclear' ? admin('error.network') : again.error instanceof AdminFailure ? admin(adminErrorKey(again.error)) : null}</span>
      )}
      {again.done ? (
        <span>{t('status.resent')}</span>
      ) : (
        answersId !== null &&
        canWrite &&
        m.direction === 'staff' &&
        m.body !== null && (
          <button type="button" className="o-btn o-btn--secondary mo-wa-tap" disabled={again.sending} onClick={() => void again.resend(api, answersId, m.body ?? '')}>
            {again.sending ? t('reply.sending') : t('status.resend')}
          </button>
        )
      )}
    </div>
  );
}

export function Bubble({ message: m, conversation, answersId }: { message: WaMessage; conversation: string; /** what an answer sent now is for; null = no answer possible */ answersId: string | null }) {
  const t = useT();
  const dates = useDates();
  if (m.kind === 'other' && m.body === 'number_changed') {
    return <li className="mo-wa-event">{t('kind.numberChanged')}</li>;
  }
  const ours = m.direction !== 'in';
  const trouble = m.status === 'failed' || m.status === 'unknown';
  return (
    <li className="mo-wa-line" data-side={ours ? 'ours' : 'theirs'}>
      <div className="mo-wa-bubble" data-by={m.direction}>
        {m.direction === 'bot' && <p className="mo-wa-auto">{t('thread.auto')}</p>}
        <Content m={m} />
        <p className="mo-wa-meta">
          {m.direction === 'staff' && m.staffName && (
            <span className="mo-wa-who" dir="auto">
              {m.staffName}
            </span>
          )}
          <time dateTime={m.at}>{dates.time(m.at)}</time>
          {ours && (
            <span className="mo-wa-status" data-status={m.status ?? undefined}>
              {trouble && <Shape s={m.status === 'failed' ? 'danger' : 'warn'} />}
              {t(statusKey(m.status))}
            </span>
          )}
        </p>
        {trouble && <Trouble m={m} conversation={conversation} answersId={answersId} />}
      </div>
    </li>
  );
}
