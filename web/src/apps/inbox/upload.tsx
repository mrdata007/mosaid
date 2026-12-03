// "Téléverser" (slice S1): pick 1-10 pages (photos or PDF, 5 MB each), an optional note, Envoyer. Each page goes as
// raw bytes (POST /v1/files?kind=inbox, its own file id), then inbox.upload makes ONE item of all the pages with the
// dialog's clientEventId (events.ts: one id per dialog, kept across "Réessayer"). A page refused before sending (type,
// size) is marked at once and never leaves; a page refused by the server is marked with the reason in French.
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient } from '../../api/query';
import { useSession } from '../../auth/session';
import { useAiGate } from '../../terms/ai-gate';
import { Dialog } from '../../views/dialog/Dialog';
import { useToast } from '../../views/states/states';
import { PagesFailed, pageKey, sendItem, UploadEvent, type ChosenPage, type PageState } from './events';
import { fileProblem, inboxCode, INBOX_CODES, tooManyPages, UPLOAD_ACCEPT, type InboxCode } from './logic';
import { sentKey, UploadReaderStatus, useReaderAvailable } from './reader-status';

const ERR = new Set<string>(INBOX_CODES);

export function UploadDialog({ onClose, onSent }: { onClose: () => void; onSent: (itemId: string) => void }) {
  const { t } = useTranslation('inbox');
  const client = useApiClient();
  const session = useSession();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [event] = useState(() => new UploadEvent());
  const [pages, setPages] = useState<ChosenPage[]>([]);
  const [states, setStates] = useState<Record<string, PageState>>({});
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<InboxCode | 'noFile' | 'tooMany' | null>(null);
  const sending = useRef(false);
  const aiGate = useAiGate();
  const input = useRef<HTMLInputElement>(null);
  const noteId = useId();
  const inputId = useId();
  // FW2 (MOS-UX-009): "it will be read" only when the server's reader is on
  const readerOn = useReaderAvailable();

  function add(files: FileList | null) {
    if (!files?.length) return;
    const next = [...pages];
    for (const file of files) {
      const key = pageKey(file);
      if (!next.some((p) => p.key === key)) next.push({ key, file });
    }
    setPages(next);
    setError(tooManyPages(next.length) ? 'tooMany' : null);
    // refused here before any byte leaves: shown at once
    const marks: Record<string, PageState> = {};
    for (const p of next) {
      const problem = fileProblem(p.file);
      if (problem) marks[p.key] = { state: 'failed', code: problem };
    }
    setStates((s) => ({ ...Object.fromEntries(Object.entries(s).filter(([k]) => next.some((p) => p.key === k) && !marks[k])), ...marks }));
  }

  function remove(key: string) {
    const next = pages.filter((p) => p.key !== key);
    setPages(next);
    setStates((s) => Object.fromEntries(Object.entries(s).filter(([k]) => k !== key)));
    setError(tooManyPages(next.length) ? 'tooMany' : null);
  }

  async function send() {
    if (sending.current) return;
    if (pages.length === 0) return setError('noFile');
    if (tooManyPages(pages.length)) return setError('tooMany');
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      const itemId = await sendItem(session.transport, client, pages, note, event, (key, s) => setStates((x) => ({ ...x, [key]: s })));
      await queryClient.invalidateQueries();
      toast.success(t(sentKey(readerOn)));
      onSent(itemId);
    } catch (e) {
      if (!(e instanceof PagesFailed)) setError(inboxCode(e));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const failedPages = Object.values(states).some((s) => s.state === 'failed');
  const sendLabel = error || failedPages ? t('upload.retry') : t('upload.send');
  const pageText = (s: PageState | undefined) => {
    if (!s) return null;
    if (s.state === 'sending') return t('upload.sending');
    if (s.state === 'sent') return null;
    if (s.code === 'too_large') return t('upload.fileTooLarge');
    if (s.code === 'invalid_file') return t('upload.fileInvalid');
    return ERR.has(s.code) ? t(`errors.${s.code}`) : t('upload.fileFailed');
  };

  return (
    <Dialog
      title={t('upload.title')}
      onClose={onClose}
      buttons={[
        { label: sendLabel, primary: true, disabled: busy, onClick: () => aiGate(() => void send(), { later: () => void send() }) },
        { label: t('upload.cancel'), disabled: busy, onClick: onClose },
      ]}
    >
      <div className="o-inbox-upload">
        <p className="o-dialog__text">{t('upload.help')}</p>
        <UploadReaderStatus />
        <div className="o-inbox-upload__pick">
          <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => input.current?.click()}>
            {t('upload.choose')}
          </button>
          <input ref={input} id={inputId} type="file" multiple accept={UPLOAD_ACCEPT} className="o-inbox__sr" tabIndex={-1} aria-label={t('upload.choose')} onChange={(e) => (add(e.target.files), (e.target.value = ''))} />
        </div>
        {pages.length > 0 && (
          <ol className="o-inbox-upload__pages" aria-label={t('upload.files')}>
            {pages.map((p) => {
              const s = states[p.key];
              const text = pageText(s);
              return (
                <li key={p.key} className="o-inbox-upload__page" data-state={s?.state ?? 'waiting'}>
                  <span className="o-inbox-upload__name">{p.file.name}</span>
                  {text && (
                    <span className="o-inbox-upload__state" role={s?.state === 'failed' ? 'alert' : 'status'}>
                      {text}
                    </span>
                  )}
                  <button type="button" className="o-btn o-btn--link" disabled={busy} aria-label={t('upload.remove', { name: p.file.name })} onClick={() => remove(p.key)}>
                    {t('upload.removeShort')}
                  </button>
                </li>
              );
            })}
          </ol>
        )}
        <div className="o-field">
          <label className="o-field__label" htmlFor={noteId}>
            {t('upload.note')}
          </label>
          <div className="o-field__value">
            <textarea id={noteId} className="o-field__input o-inbox-upload__note" rows={2} maxLength={2000} value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>
        {busy && (
          <p className="o-inbox__muted" role="status">
            {t('upload.sending')}
          </p>
        )}
        {error && (
          <p className="o-inbox__refusal" role="alert">
            {error === 'noFile' ? t('upload.noFile') : error === 'tooMany' ? t('upload.tooMany') : t(`errors.${error}`)}
          </p>
        )}
      </div>
    </Dialog>
  );
}
