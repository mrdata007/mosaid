// Where a message is written: text, photos and PDF files. On a computer Enter sends and Shift+Enter starts a line; on a
// phone Enter starts a line and the button sends.
import { TEAM_CHAT_MAX_BODY, TEAM_CHAT_MAX_FILES } from '@erp/contract';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useMediaQuery } from '../../styles/useMediaQuery';
import { CloseIcon, PaperclipIcon } from '../../views/icons';
import { CAPTURE_ACCEPT, checkCaptureFileBeforeResize } from '../capture/logic';
import { SendIcon } from './icons';
import type { OutFile } from './outgoing';

export interface Draft {
  text: string;
  files: OutFile[];
}
export const EMPTY_DRAFT: Draft = { text: '', files: [] };

export function Composer({ draft, onDraft, onSend }: { draft: Draft; onDraft: (d: Draft) => void; onSend: (body: string, files: OutFile[]) => void }) {
  const { t } = useTranslation('messages');
  const mouse = useMediaQuery('(hover: hover) and (pointer: fine)');
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const body = draft.text.trim();
  const tooLong = body.length > TEAM_CHAT_MAX_BODY;
  const ready = !tooLong && (body !== '' || draft.files.length > 0);

  // the box grows with the text (the sheet caps it, then it scrolls)
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.blockSize = 'auto';
    el.style.blockSize = `${el.scrollHeight + 2}px`;
  }, [draft.text]);

  function add(list: Iterable<File>) {
    setProblem(null);
    const files = [...draft.files];
    for (const file of list) {
      const wrong = checkCaptureFileBeforeResize(file);
      if (wrong) setProblem(t(`files.${wrong}`, { name: file.name }));
      else if (files.length >= TEAM_CHAT_MAX_FILES) setProblem(t('files.tooMany'));
      else files.push({ fileId: crypto.randomUUID(), file });
    }
    onDraft({ ...draft, files });
  }

  function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!ready) return;
    setProblem(null);
    onSend(body, draft.files);
    box.current?.focus();
  }

  return (
    <form className="mo-msg-composer" onSubmit={submit}>
      {draft.files.length > 0 && (
        <ul className="mo-msg-composer__files">
          {draft.files.map((f) => (
            <li key={f.fileId}>
              <span dir="auto">{f.file.name}</span>
              <button type="button" aria-label={t('chat.removeFile', { name: f.file.name })} onClick={() => onDraft({ ...draft, files: draft.files.filter((x) => x !== f) })}>
                <CloseIcon />
              </button>
            </li>
          ))}
        </ul>
      )}
      {(problem || tooLong) && <p className="o-field__error" role="alert">{tooLong ? t('chat.tooLong', { count: TEAM_CHAT_MAX_BODY }) : problem}</p>}
      <div className="mo-msg-composer__row">
        <button type="button" className="mo-msg-icon" aria-label={t('chat.attach')} title={t('chat.attach')} onClick={() => picker.current?.click()}>
          <PaperclipIcon />
        </button>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          accept={CAPTURE_ACCEPT}
          data-testid="chat-files"
          onChange={(e) => {
            add(e.target.files ?? []);
            e.target.value = '';
          }}
        />
        <textarea
          ref={box}
          rows={1}
          dir="auto"
          value={draft.text}
          aria-label={t('chat.write')}
          placeholder={t('chat.write')}
          enterKeyHint={mouse ? 'send' : 'enter'}
          onChange={(e) => onDraft({ ...draft, text: e.target.value })}
          onPaste={(e) => {
            if (e.clipboardData.files.length === 0) return;
            e.preventDefault();
            add(e.clipboardData.files);
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || !mouse || e.nativeEvent.isComposing) return;
            e.preventDefault();
            submit();
          }}
        />
        <button type="submit" className="mo-msg-icon mo-msg-icon--send" disabled={!ready} aria-label={t('chat.send')} title={t('chat.send')}>
          <SendIcon />
        </button>
      </div>
      <p className="mo-msg-composer__notice">{t('noticeShort')}</p>
    </form>
  );
}
