// The answer. Enter = a new line, « Envoyer » or Ctrl+Enter sends. WhatsApp accepts an answer for 24 hours after the
// contact's last message: after that the box gives way to the two other means (a call, one's own WhatsApp).
import { waTextOk, WA_TEXT_MAX } from '@erp/contract';
import { useId, useImperativeHandle, useLayoutEffect, useRef, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { adminErrorKey } from '../api';
import { formatCount } from '../format';
import { useAdminSession } from '../session';
import { useDraft } from './drafts';
import { useT } from './i18n';
import { digits } from './model';

/** What the thread may ask of the box: the cursor after its last character. */
export interface BoxHandle {
  toEnd: () => void;
}

export function Composer({ handle, conversation, answersId, phone, reachable, until }: { handle: Ref<BoxHandle>; conversation: string; answersId: string | null; phone: string | null; reachable: boolean; until: string | null }) {
  const t = useT();
  const admin = useTranslation('admin').t;
  const { api } = useAdminSession();
  const { draft, setText, submit } = useDraft(conversation);
  const box = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(handle, () => ({
    toEnd: () => {
      const el = box.current;
      el?.focus();
      el?.setSelectionRange(el.value.length, el.value.length);
    },
  }), []);
  const id = useId();
  const long = draft.text.trim().length > WA_TEXT_MAX;
  const ready = waTextOk(draft.text) && !draft.sending;

  // the box grows with the text, up to the height the stylesheet allows
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.blockSize = 'auto';
    el.style.blockSize = `${el.scrollHeight + 2}px`;
  }, [draft.text, until]);

  if (until === null || answersId === null) {
    return (
      <div className="mo-wa-closed" role="region" aria-label={t('reply.label')}>
        <p>{t(reachable ? 'reply.closed' : 'reason.noAddress')}</p>
        {draft.text.trim() !== '' && (
          <p className="mo-wa-kept">
            <span>{t('reply.kept')}</span>
            <span className="mo-wa-text mo-wa-kept__text" dir="auto">
              {draft.text}
            </span>
          </p>
        )}
        {phone ? (
          <div className="mo-wa-closed__ways">
            <a className="o-btn o-btn--primary mo-wa-tap" href={`tel:${phone}`}>
              {t('reply.call')}
            </a>
            <a className="o-btn o-btn--secondary mo-wa-tap" href={`https://wa.me/${digits(phone)}`} target="_blank" rel="noopener noreferrer">
              {t('reply.mine')}
            </a>
          </div>
        ) : (
          reachable && <p>{t('reply.noPhone')}</p>
        )}
      </div>
    );
  }

  const go = () => {
    if (!ready) return;
    void submit(api, answersId, draft.text).then((ok) => ok && box.current?.focus());
  };
  return (
    <form
      className="mo-wa-reply"
      onSubmit={(e) => {
        e.preventDefault();
        go();
      }}
    >
      {(draft.error || long) && (
        <p className="mo-adm-alert mo-wa-reply__alert" role="alert">
          {long ? t('reply.tooLong', { n: formatCount(draft.text.trim().length), max: formatCount(WA_TEXT_MAX) }) : draft.error === 'unclear' ? t('reply.unclear') : admin(adminErrorKey(draft.error))}
        </p>
      )}
      <div className="mo-wa-reply__row">
        <textarea
          ref={box}
          className="mo-adm-reason mo-wa-reply__box"
          dir="auto"
          rows={1}
          aria-label={t('reply.label')}
          aria-describedby={id}
          placeholder={t('reply.placeholder')}
          value={draft.text}
          readOnly={draft.sending}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              go();
            }
          }}
        />
        <button type="submit" className="o-btn o-btn--primary mo-wa-tap" disabled={!ready}>
          {draft.sending ? t('reply.sending') : t('reply.send')}
        </button>
      </div>
      <p id={id} className="mo-wa-meta">
        {until}
      </p>
    </form>
  );
}
