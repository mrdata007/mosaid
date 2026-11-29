// Floating Mosaid assistant panel (lazy-loaded on first open to keep the first-load bundle tiny).
// Lazy i18n catalogues MUST be the very first imports (checked by src/i18n/lazy-ns.test.ts).
import '../i18n/ns/assistant';
import '../i18n/ns/accueil';
import '../i18n/ns/views';

import { TextChatMessageAnswer, TEXT_CHAT_MAX_HISTORY, TEXT_CHAT_MAX_MESSAGE, type OpOutput, type textChatStatus } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { Fragment, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { request } from '../api/client';
import { ApiFailure } from '../api/errors';
import { useApiClient } from '../api/query';
import { pageKey, sendItem, UploadEvent } from '../apps/inbox/events';
import { fileProblem, linkedPath, UPLOAD_ACCEPT } from '../apps/inbox/logic';
import { useSession } from '../auth/session';
import { currentLanguage } from '../i18n';
import { formatMoney } from '../i18n/format';
import { Mascot, type MascotState } from '../mosaid/Mascot';
import { usePermissions } from '../shell/context';
import { CloseIcon, PaperclipIcon } from '../views/icons';
import { NoticeDialog } from '../voice-chat/NoticeDialog';
import { useOptionalVoiceChatContext } from '../voice-chat/context';
import type { Phase } from '../voice-chat/session';
import type { AssistantInboxItem, FloatingSide, ThreadItem } from './types';
import './panel.css';

const SP = ' ';
const COMMA = ', ';

const VOICE_MASCOT: Record<Phase, MascotState> = {
  idle: 'idle',
  connecting: 'working',
  listening: 'listening',
  thinking: 'working',
  speaking: 'speaking',
  ending: 'idle',
};

const AMOUNT_RE = /(\d[\d\s\u00a0\u202f]*(?:[.,]\d+)?\s*(?:DH|درهم))/gi;

/** Isolates dirham amounts in <bdi dir="ltr"> so RTL Arabic lines never scramble figures. */
function FormattedText({ text }: { text: string }): ReactNode {
  const parts = text.split(AMOUNT_RE);
  if (parts.length === 1) return text;
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <bdi key={idx} dir="ltr">
        {part}
      </bdi>
    ) : (
      <Fragment key={idx}>{part}</Fragment>
    ),
  );
}

function MicIcon() {
  return (
    <svg className="mo-asst-mode__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function WriteIcon() {
  return (
    <svg className="mo-asst-mode__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        d="M4 19.5V16L15.5 4.5a2.1 2.1 0 0 1 3 3L7 19H4Zm11-12 2.5 2.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function SwapIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        d="M7 7h10m0 0-3-3m3 3-3 3M17 17H7m0 0 3 3m-3-3 3-3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export interface AssistantPanelProps {
  side: FloatingSide;
  onSwapSide: () => void;
  onClose: () => void;
  conversationId: string;
  items: readonly ThreadItem[];
  onAddItem: (item: ThreadItem) => void;
  onUpdateItem: (id: string, patch: Partial<Extract<ThreadItem, { kind: 'file' }>>) => void;
  textStatus: OpOutput<typeof textChatStatus> | undefined;
  canUploadFile: boolean;
}

function inboxItemPath(id: string): string {
  return `/a/inbox/boite?item=${encodeURIComponent(id)}`;
}

function FileMessageCard({
  entry,
  granted,
  onNavigate,
}: {
  entry: Extract<ThreadItem, { kind: 'file' }>;
  granted: ReadonlySet<string>;
  onNavigate: () => void;
}) {
  const { t } = useTranslation('assistant');
  if (entry.uploading) {
    return (
      <div className="mo-asst-file-card">
        <span className="mo-asst-file-card__name">{t('fileMsg.uploading', { name: entry.fileName })}</span>
      </div>
    );
  }
  if (entry.errorCode) {
    return (
      <div className="mo-asst-file-card">
        <span className="mo-asst-file-card__name">{entry.fileName}</span>
        <p className="mo-asst-file-card__status" role="alert">
          {t(`fileMsg.${entry.errorCode}`)}
        </p>
      </div>
    );
  }

  const item: AssistantInboxItem | undefined = entry.item;
  const itemUrl = entry.itemId ? inboxItemPath(entry.itemId) : null;

  // Document reader off on server: explicit message + link to inbox item.
  if (entry.readerOff && (!item || item.status === 'received')) {
    return (
      <div className="mo-asst-file-card">
        <span className="mo-asst-file-card__name">{t('fileMsg.sent', { name: entry.fileName })}</span>
        <p className="mo-asst-file-card__status">{t('fileMsg.readerOff')}</p>
        {itemUrl && (
          <div className="mo-asst-msg__links">
            <Link className="mo-asst-link" to={itemUrl} onClick={onNavigate}>
              {t('fileMsg.openInbox')}
            </Link>
          </div>
        )}
      </div>
    );
  }

  if (!item || item.status === 'received') {
    return (
      <div className="mo-asst-file-card">
        <span className="mo-asst-file-card__name">{t('fileMsg.sent', { name: entry.fileName })}</span>
        <p className="mo-asst-file-card__status">{t('fileMsg.received')}</p>
        {itemUrl && (
          <div className="mo-asst-msg__links">
            <Link className="mo-asst-link" to={itemUrl} onClick={onNavigate}>
              {t('fileMsg.open')}
            </Link>
          </div>
        )}
      </div>
    );
  }

  if (item.status === 'reading') {
    return (
      <div className="mo-asst-file-card">
        <span className="mo-asst-file-card__name">{t('fileMsg.sent', { name: entry.fileName })}</span>
        <p className="mo-asst-file-card__status">{t('fileMsg.reading')}</p>
      </div>
    );
  }

  if (item.status === 'drafted') {
    const draftUrl =
      item.linkedId && granted.has('purchases.view')
        ? linkedPath(item.linkedType === 'receipt' ? 'receipt' : 'bill', item.linkedId)
        : itemUrl;
    return (
      <div className="mo-asst-file-card">
        <span className="mo-asst-file-card__name">{t('fileMsg.sent', { name: entry.fileName })}</span>
        {draftUrl && (
          <div className="mo-asst-msg__links">
            <Link className="mo-asst-link" to={draftUrl} onClick={onNavigate}>
              {t('fileMsg.draftReady')}
            </Link>
          </div>
        )}
      </div>
    );
  }

  if (item.status === 'proposed' || item.status === 'needs_check') {
    const partner = item.partnerName ?? item.readPartnerName;
    const classLabel = item.class ? t(`fileMsg.class.${item.class}`) : null;
    const hasReadDetails = item.full && (classLabel || partner || item.totalCentimes !== null);
    return (
      <div className="mo-asst-file-card">
        <span className="mo-asst-file-card__name">{t('fileMsg.sent', { name: entry.fileName })}</span>
        <p className="mo-asst-file-card__status">
          {hasReadDetails ? (
            <>
              {t('fileMsg.readLabel')}
              {classLabel && (
                <>
                  {SP}
                  {classLabel}
                </>
              )}
              {partner && (
                <>
                  {SP}
                  {partner}
                </>
              )}
              {item.totalCentimes !== null && (
                <>
                  {COMMA}
                  <bdi dir="ltr">{formatMoney(item.totalCentimes)}</bdi>
                </>
              )}
            </>
          ) : (
            t('fileMsg.needsCheck')
          )}
        </p>
        {itemUrl && (
          <div className="mo-asst-msg__links">
            <Link className="mo-asst-link" to={itemUrl} onClick={onNavigate}>
              {t('fileMsg.open')}
            </Link>
          </div>
        )}
      </div>
    );
  }

  const fallbackKey =
    item.status === 'done'
      ? 'fileMsg.done'
      : item.status === 'rejected'
        ? 'fileMsg.rejected'
        : 'fileMsg.failed';

  return (
    <div className="mo-asst-file-card">
      <span className="mo-asst-file-card__name">{t('fileMsg.sent', { name: entry.fileName })}</span>
      <p className="mo-asst-file-card__status">{t(fallbackKey)}</p>
      {itemUrl && (
        <div className="mo-asst-msg__links">
          <Link className="mo-asst-link" to={itemUrl} onClick={onNavigate}>
            {t('fileMsg.open')}
          </Link>
        </div>
      )}
    </div>
  );
}

const KNOWN_TEXT_ERRORS = [
  'text_chat_off',
  'forbidden_role',
  'ai_budget_exceeded',
  'rate_limited',
  'ai_busy',
  'account_read_only',
  'account_blocked',
  'no_session',
] as const;
type KnownTextError = (typeof KNOWN_TEXT_ERRORS)[number] | 'generic';

function textErrorKey(err: unknown): KnownTextError {
  if (err instanceof ApiFailure && (KNOWN_TEXT_ERRORS as readonly string[]).includes(err.code)) {
    return err.code as KnownTextError;
  }
  return 'generic';
}

export default function AssistantPanel({
  side,
  onSwapSide,
  onClose,
  conversationId,
  items,
  onAddItem,
  onUpdateItem,
  textStatus,
  canUploadFile,
}: AssistantPanelProps) {
  const { t } = useTranslation('assistant');
  const { t: tVoice } = useTranslation('accueil');
  const session = useSession();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const granted = usePermissions();
  const voice = useOptionalVoiceChatContext();

  const titleId = useId();
  const fileInputId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [disabledHint, setDisabledHint] = useState<string | null>(null);

  const voiceEnabled = Boolean(voice && voice.status?.available && voice.status?.on && voice.status?.isOwner);
  const textEnabled = Boolean(textStatus?.available && textStatus?.on && textStatus?.allowed && !textStatus?.budgetBlocked);
  const voicePhase: Phase = voice?.view.phase ?? 'idle';
  const voiceActive = voicePhase !== 'idle';

  const mascotState: MascotState = voiceActive ? VOICE_MASCOT[voicePhase] : sending ? 'working' : 'idle';

  // Move focus into panel on open.
  useEffect(() => {
    if (textEnabled) inputRef.current?.focus();
    else closeBtnRef.current?.focus();
  }, [textEnabled]);

  // Keep latest message scrolled into view.
  useEffect(() => {
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [items.length, sending]);

  // Close on Escape even when focus moved to body (e.g. after sending disables the Send button).
  useEffect(() => {
    const onWindowKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('.o-dialog')) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onWindowKey);
    return () => window.removeEventListener('keydown', onWindowKey);
  }, [onClose]);

  // Trap focus inside open panel and close on Escape (unless a nested modal dialog is open).
  function onKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (e.key === 'Escape') {
      if (document.querySelector('.o-dialog')) return;
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== 'Tab') return;
    if (document.querySelector('.o-dialog')) return;
    const focusables = panelRef.current?.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    if (!focusables || focusables.length === 0) return;
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  function handleTalkClick() {
    if (!voiceEnabled) {
      setDisabledHint(t('comingSoon'));
      return;
    }
    setDisabledHint(null);
    voice?.tap();
  }

  function handleWriteClick() {
    if (!textEnabled) {
      setDisabledHint(textStatus?.budgetBlocked ? t('budgetReached') : t('comingSoon'));
      return;
    }
    setDisabledHint(null);
    inputRef.current?.focus();
  }

  function handleFileClick() {
    if (!canUploadFile) {
      setDisabledHint(t('noFileRight'));
      return;
    }
    setDisabledHint(null);
    fileInputRef.current?.click();
  }

  async function handleFilePicked(files: FileList | null) {
    if (!files || files.length === 0 || !canUploadFile) return;
    const chosen = files[0]!;
    const msgId = `file-${crypto.randomUUID()}`;
    const problem = fileProblem(chosen);
    if (problem) {
      onAddItem({
        id: msgId,
        kind: 'file',
        fileName: chosen.name,
        errorCode: problem === 'too_large' ? 'tooLarge' : 'invalidFile',
      });
      return;
    }
    onAddItem({ id: msgId, kind: 'file', fileName: chosen.name, uploading: true });
    try {
      const event = new UploadEvent();
      const itemId = await sendItem(session.transport, client, [{ key: pageKey(chosen), file: chosen }], '', event);
      const readerOff = textStatus?.inboxReaderAvailable === false;
      onUpdateItem(msgId, { uploading: false, itemId, readerOff });
      void queryClient.invalidateQueries({ queryKey: ['inbox.list'] });
      void queryClient.invalidateQueries({ queryKey: ['inbox.counts'] });
    } catch (err) {
      const code = err instanceof ApiFailure && err.code === 'too_large' ? 'tooLarge' : err instanceof ApiFailure && err.code === 'invalid_file' ? 'invalidFile' : 'uploadError';
      onUpdateItem(msgId, { uploading: false, errorCode: code });
    }
  }

  async function handleSendText(e: FormEvent) {
    e.preventDefault();
    const message = draft.trim();
    if (!message || sending) return;
    if (!textEnabled) {
      setDisabledHint(textStatus?.budgetBlocked ? t('budgetReached') : t('comingSoon'));
      return;
    }
    setDisabledHint(null);
    setDraft('');
    onAddItem({ id: `u-${crypto.randomUUID()}`, kind: 'text', role: 'user', text: message });
    setSending(true);
    try {
      const history = items
        .filter((m): m is Extract<ThreadItem, { kind: 'text' }> => m.kind === 'text' && !m.isError)
        .slice(-TEXT_CHAT_MAX_HISTORY)
        // the server accepts at most 2000 characters per history item; a long reply must not block the next turn
        .map((m) => ({ role: m.role, text: m.text.slice(0, 2000) }));
      const answer = await request(
        () =>
          session.transport.post('/v1/text-chat/message', {
            conversationId,
            message,
            language: currentLanguage(),
            history,
          }),
        TextChatMessageAnswer,
        false,
      );
      onAddItem({
        id: `a-${crypto.randomUUID()}`,
        kind: 'text',
        role: 'assistant',
        text: answer.reply,
        links: answer.links,
      });
    } catch (err) {
      const code = textErrorKey(err);
      onAddItem({
        id: `e-${crypto.randomUUID()}`,
        kind: 'text',
        role: 'assistant',
        text: t(`error.${code}`),
        isError: true,
      });
    } finally {
      setSending(false);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }

  const handleLinkClick = () => {
    // On narrow phones, close the full-screen panel when opening a linked record.
    if (typeof window !== 'undefined' && window.matchMedia?.('(width < 48em)').matches) onClose();
  };

  const whyTextOff = !textEnabled
    ? textStatus?.budgetBlocked
      ? t('budgetReached')
      : t('comingSoon')
    : null;

  return (
    <section
      ref={panelRef}
      className="mo-asst-panel"
      data-side={side}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onKeyDown={onKeyDown}
    >
      <header className="mo-asst-panel__head">
        <div className="mo-asst-panel__brand">
          <Mascot s={mascotState} size={32} />
          <h2 id={titleId} className="mo-asst-panel__title">
            {t('title')}
          </h2>
        </div>
        <div className="mo-asst-panel__head-actions">
          <button
            type="button"
            className="mo-asst-panel__icon-btn"
            aria-label={t('swapSide')}
            title={t('swapSide')}
            onClick={onSwapSide}
          >
            <SwapIcon />
          </button>
          <button
            ref={closeBtnRef}
            type="button"
            className="mo-asst-panel__icon-btn"
            aria-label={t('close')}
            title={t('close')}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
      </header>

      <div className="mo-asst-modes" role="group" aria-label={t('modesLabel')}>
        <button
          type="button"
          className="mo-asst-mode"
          aria-pressed={voiceActive}
          aria-disabled={!voiceEnabled || undefined}
          onClick={handleTalkClick}
        >
          <MicIcon />
          <span>{t('talk')}</span>
        </button>
        <button
          type="button"
          className="mo-asst-mode"
          aria-disabled={!textEnabled || undefined}
          onClick={handleWriteClick}
        >
          <WriteIcon />
          <span>{t('write')}</span>
        </button>
        <button
          type="button"
          className="mo-asst-mode"
          disabled={!canUploadFile}
          onClick={handleFileClick}
        >
          <PaperclipIcon className="mo-asst-mode__icon" />
          <span>{t('file')}</span>
        </button>
        <input
          ref={fileInputRef}
          id={fileInputId}
          type="file"
          accept={UPLOAD_ACCEPT}
          className="mo-asst-sr"
          tabIndex={-1}
          aria-label={t('file')}
          onChange={(e) => {
            void handleFilePicked(e.target.files);
            e.target.value = '';
          }}
        />
      </div>

      {(!voiceEnabled || !textEnabled) && (
        <p className="mo-asst-mode-note" role="status">
          {disabledHint ?? whyTextOff ?? t('comingSoon')}
        </p>
      )}

      {voiceActive && voice && (
        <div className="mo-asst-voice-bar" role="status" aria-live="polite">
          <div className="mo-asst-voice-bar__meta">
            <span>{tVoice(`voice.${voicePhase}`)}</span>
            {voice.view.secondsLeft !== null && (
              <span>{tVoice('voice.countdown', { seconds: voice.view.secondsLeft })}</span>
            )}
            {voice.view.weak && <span>{tVoice('voice.weak')}</span>}
          </div>
          <button type="button" className="o-btn o-btn--secondary" onClick={() => voice.stop()}>
            {tVoice('voice.stop')}
          </button>
        </div>
      )}

      <div ref={threadRef} className="mo-asst-thread" role="log" aria-label={t('threadLabel')} aria-live="polite">
        {items.length === 0 && <p className="mo-asst-welcome">{t('welcome')}</p>}
        {items.map((item) => {
          if (item.kind === 'voice') {
            return (
              <div key={item.id} className="mo-asst-msg mo-asst-msg--voice">
                {item.text ?? t('voice.turnDone')}
              </div>
            );
          }
          if (item.kind === 'file') {
            return (
              <div
                key={item.id}
                className={item.errorCode ? 'mo-asst-msg mo-asst-msg--assistant mo-asst-msg--error' : 'mo-asst-msg mo-asst-msg--assistant'}
              >
                <FileMessageCard entry={item} granted={granted} onNavigate={handleLinkClick} />
              </div>
            );
          }
          const cls =
            item.role === 'user'
              ? 'mo-asst-msg mo-asst-msg--user'
              : item.isError
                ? 'mo-asst-msg mo-asst-msg--assistant mo-asst-msg--error'
                : 'mo-asst-msg mo-asst-msg--assistant';
          return (
            <div key={item.id} className={cls}>
              <p className="mo-asst-msg__text">
                <FormattedText text={item.text} />
              </p>
              {item.links && item.links.length > 0 && (
                <div className="mo-asst-msg__links">
                  {item.links.map((l) => (
                    <Link key={l.to} className="mo-asst-link" to={l.to} onClick={handleLinkClick}>
                      {l.label}
                    </Link>
                  ))}
                </div>
              )}
            </div>
          );
        })}
        {sending && (
          <div className="mo-asst-thinking" role="status">
            <Mascot s="working" size={24} />
            <span>{t('thinking')}</span>
          </div>
        )}
      </div>

      <form className="mo-asst-form" onSubmit={(e) => void handleSendText(e)}>
        <input
          ref={inputRef}
          type="text"
          className="mo-asst-input"
          value={draft}
          maxLength={TEXT_CHAT_MAX_MESSAGE}
          disabled={!textEnabled || sending}
          placeholder={textEnabled ? t('inputPlaceholder') : (whyTextOff ?? t('comingSoon'))}
          aria-label={t('inputLabel')}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button type="submit" className="o-btn o-btn--primary mo-asst-send" disabled={!textEnabled || sending || draft.trim() === ''}>
          {t('send')}
        </button>
      </form>

      {voice?.notice && (
        <NoticeDialog acceptLabel={tVoice('voice.noticeAccept')} onAccept={voice.acceptNotice} onCancel={voice.refuseNotice} />
      )}
    </section>
  );
}
