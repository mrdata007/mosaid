// One message: the contact's at the start side, ours at the end side. Plain text only: nothing a contact writes becomes a
// link or a drawing. Under ours: where the message is, in words, and « Reprendre le texte » when it did not leave for sure.
import { Shape } from '../../mosaid/Shape';
import { useAdminSession } from '../session';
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

/** Not sent, or not sure: said beside a shape, with the way to take the text back into the box. */
function Trouble({ m, onTakeBack }: { m: WaMessage; onTakeBack: ((text: string) => void) | null }) {
  const t = useT();
  const { canWrite } = useAdminSession();
  const failed = m.status === 'failed';
  const text = m.direction === 'staff' && canWrite ? m.body : null;
  return (
    <div className="mo-wa-trouble" data-tone={failed ? 'danger' : 'warn'}>
      <span>{failed ? reasonOf(m.errorCode, t) : t('status.unknownHelp')}</span>
      {onTakeBack !== null && text !== null && (
        <button type="button" className="o-btn o-btn--secondary mo-wa-tap" onClick={() => onTakeBack(text)}>
          {t('status.takeBack')}
        </button>
      )}
    </div>
  );
}

export function Bubble({ message: m, onTakeBack }: { message: WaMessage; /** null = there is no box to put a text into */ onTakeBack: ((text: string) => void) | null }) {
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
        {trouble && <Trouble m={m} onTakeBack={onTakeBack} />}
      </div>
    </li>
  );
}
