// Floating Mosaid assistant window (lazy-loaded on first open to keep the first-load bundle tiny).
// A small NON-MODAL floating window above the round button: the page behind stays usable. Chat layout in the
// style of modern AI chats (plain answers with a small mascot mark, soft user bubbles, one rounded composer
// with the paperclip / microphone / send buttons), in Mosaid's colours, font and mascot.
// Lazy i18n catalogues MUST be the very first imports (checked by src/i18n/lazy-ns.test.ts).
import '../i18n/ns/assistant';
import '../i18n/ns/accueil';
import '../i18n/ns/views';

import { agentThreadsList, aiCreditsStatus, moneyDirectorAccess, TextChatMessageAnswer, TEXT_CHAT_MAX_HISTORY, TEXT_CHAT_MAX_MESSAGE, textChatStatus, type OpOutput } from '@erp/contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Fragment,
  lazy,
  Suspense,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { request } from '../api/client';
import { ApiFailure } from '../api/errors';
import { opKey, useApiClient, useOp } from '../api/query';
import { pageKey, sendItem, UploadEvent } from '../apps/inbox/events';
import { fileProblem, linkedPath, UPLOAD_ACCEPT } from '../apps/inbox/logic';
import { useSession } from '../auth/session';
import { currentLanguage, withArabic } from '../i18n';
import { formatMoney } from '../i18n/format';
import { Mascot, type MascotState } from '../mosaid/Mascot';
import { contactHref } from '../plan/contact';
import { usePlan } from '../plan/context';
import { CreditBalance } from '../plan/CreditMeter';
import { usePermissions } from '../shell/context';
import { ArrowRightIcon, BarChartIcon, ClockIcon, CloseIcon, InvoiceIcon, LayersIcon } from '../views/icons';
import { NoticeDialog } from '../voice-chat/NoticeDialog';
import { useOptionalVoiceChatContext } from '../voice-chat/context';
import type { Phase } from '../voice-chat/session';
import { pageContext } from './page-context';
import type { AssistantInboxItem, FloatingSide, ThreadItem } from './types';
import { useAiGate, useAiGateClosed } from '../terms/ai-gate';
import { sectionHref } from '../apps/parametres/sections';
import { MoneyCard } from './MoneyCard';
import { Today } from './Today';
import { UsageMeter } from './UsageMeter';
import { showsUsage, textBlock } from './text-reason';
import { formatResetDay, nextMonthStart, TEXT_STATUS_INPUT } from './usage';
import './panel.css';

const CreditLimit = lazy(() => withArabic(import('../plan/CreditLimit')));
const AgentPanel = lazy(() => withArabic(import('./AgentPanel')));
const SP = ' ';
const COMMA = ', ';
/** The composer grows from 1 to about 6 lines, then scrolls. */
const COMPOSER_MAX_PX = 6 * 24;
/** A visual viewport shorter than the layout one by more than this = the on-screen keyboard is open. */
const KEYBOARD_MIN_PX = 80;

const promptIcons = { debts: <InvoiceIcon />, late: <ClockIcon />, lowStock: <LayersIcon />, monthSales: <BarChartIcon />, futureCash: <BarChartIcon />, vat: <InvoiceIcon /> };
export const SUGGESTION_KEYS = ['debts', 'late', 'lowStock', 'monthSales'] as const;
/** Offered only to a person whose Finance pages show these figures (money.director_access): the cards read the same ones. */
const CARD_SUGGESTIONS = [['futureCash', 'cash'], ['vat', 'taxSocial']] as const;

const VOICE_MASCOT: Record<Phase, MascotState> = {
  idle: 'idle',
  connecting: 'working',
  listening: 'listening',
  thinking: 'working',
  speaking: 'speaking',
  ending: 'idle',
};

const AMOUNT_RE = /(\d[\d\s\u00a0\u202f]*(?:[.,]\d+)?\s*(?:DH|درهم))/gi;
/**
 * Arabic: an amount that ends a sentence also takes the sentence's period, which is then dropped. In a
 * right-to-left line that period would otherwise sit against the figures (".24 500,00 DH").
 */
const AMOUNT_RE_AR = /(\d[\d\s\u00a0\u202f]*(?:[.,]\d+)?\s*(?:DH|درهم))\.?(?=\s|$)/gi;

/** Isolates dirham amounts in <bdi dir="ltr"> so RTL Arabic lines never scramble figures. */
export function FormattedText({ text, rtl = false }: { text: string; rtl?: boolean }): ReactNode {
  const parts = text.split(rtl ? AMOUNT_RE_AR : AMOUNT_RE);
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

// ---- icons (24 px grid, our own drawings) ----------------------------------------------------------

const ICON = { viewBox: '0 0 24 24', 'aria-hidden': true, focusable: 'false' } as const;
const LINE = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

function ClipIcon() {
  return (
    <svg {...ICON} className="mo-asst-ico">
      <path {...LINE} d="M20 11.2 12.2 19a5 5 0 0 1-7.1-7.1l8.1-8.1a3.3 3.3 0 0 1 4.7 4.7l-8 8a1.7 1.7 0 0 1-2.4-2.4l7.3-7.3" />
    </svg>
  );
}

function MicIcon() {
  return (
    <svg {...ICON} className="mo-asst-ico">
      <rect {...LINE} x="9" y="3" width="6" height="11" rx="3" />
      <path {...LINE} d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg {...ICON} className="mo-asst-ico">
      <path {...LINE} strokeWidth={2.2} d="M12 19V5M6 11l6-6 6 6" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg {...ICON} className="mo-asst-ico mo-asst-ico--sm">
      <rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor" />
    </svg>
  );
}

function NewChatIcon() {
  return (
    <svg {...ICON} className="mo-asst-ico">
      <path {...LINE} d="M12 4H6.5A2.5 2.5 0 0 0 4 6.5v11A2.5 2.5 0 0 0 6.5 20h11a2.5 2.5 0 0 0 2.5-2.5V12" />
      <path {...LINE} d="M17.6 3.6a1.9 1.9 0 0 1 2.8 2.8L13 13.8l-3.6.8.8-3.6 7.4-7.4Z" />
    </svg>
  );
}

function SideIcon() {
  return (
    <svg {...ICON} className="mo-asst-ico">
      <path {...LINE} d="M7 8h11m0 0-3-3m3 3-3 3M17 16H6m0 0 3 3m-3-3 3-3" />
    </svg>
  );
}

function DocIcon({ image }: { image: boolean }) {
  return image ? (
    <svg {...ICON} className="mo-asst-ico">
      <rect {...LINE} x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <path {...LINE} d="m4 16 4.5-4.5 3.5 3.5 2.5-2.5L20 18" />
      <circle cx="15.5" cy="9" r="1.5" fill="currentColor" />
    </svg>
  ) : (
    <svg {...ICON} className="mo-asst-ico">
      <path {...LINE} d="M6.5 3h7l5 5v11.5A1.5 1.5 0 0 1 17 21H6.5A1.5 1.5 0 0 1 5 19.5v-15A1.5 1.5 0 0 1 6.5 3Z" />
      <path {...LINE} d="M13.5 3v5h5M8.5 13h7M8.5 16.5h5" />
    </svg>
  );
}

// ---- props -------------------------------------------------------------------------------------------

export interface AssistantPanelProps {
  id?: string;
  side: FloatingSide;
  /** True while the window plays its closing animation (the widget unmounts it right after). */
  closing?: boolean;
  onSwapSide: () => void;
  onClose: () => void;
  /** Empties the thread and starts a new conversation id. */
  onNewConversation: () => void;
  conversationId: string;
  items: readonly ThreadItem[];
  onAddItem: (item: ThreadItem) => void;
  onUpdateItem: (id: string, patch: Partial<Extract<ThreadItem, { kind: 'file' }>>) => void;
  textStatus: OpOutput<typeof textChatStatus> | undefined;
  /** text_chat.status could not be read (not: still loading). */
  textStatusFailed?: boolean;
  canUploadFile: boolean;
}

function inboxItemPath(id: string): string {
  return `/a/inbox/boite?item=${encodeURIComponent(id)}`;
}

const isImageName = (name: string) => /\.(jpe?g|png|webp|heic)$/i.test(name);

// ---- file card (inbox flow), on the user's side -----------------------------------------------------

function FileCardShell({
  name,
  error,
  status,
  link,
  onNavigate,
}: {
  name: string;
  error?: boolean;
  status: ReactNode;
  link?: { to: string; label: string } | null;
  onNavigate: () => void;
}) {
  return (
    <div className={error ? 'mo-asst-file-card mo-asst-file-card--error' : 'mo-asst-file-card'}>
      <span className="mo-asst-file-card__icon">
        <DocIcon image={isImageName(name)} />
      </span>
      <div className="mo-asst-file-card__body">
        <span className="mo-asst-file-card__name" title={name}>
          {name}
        </span>
        <p className="mo-asst-file-card__status" role={error ? 'alert' : undefined}>
          {status}
        </p>
        {link && (
          <div className="mo-asst-msg__links">
            <Link className="mo-asst-link" to={link.to} onClick={onNavigate}>
              {link.label}
              <ArrowRightIcon className="mo-asst-link__arrow" />
            </Link>
          </div>
        )}
      </div>
    </div>
  );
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
  const name = entry.fileName;
  if (entry.uploading) {
    return <FileCardShell name={name} status={t('fileMsg.sending')} onNavigate={onNavigate} />;
  }
  if (entry.errorCode) {
    return <FileCardShell name={name} error status={t(`fileMsg.${entry.errorCode}`)} onNavigate={onNavigate} />;
  }

  const item: AssistantInboxItem | undefined = entry.item;
  const itemUrl = entry.itemId ? inboxItemPath(entry.itemId) : null;

  // Document reader off on server: explicit message + link to inbox item.
  if (entry.readerOff && (!item || item.status === 'received')) {
    return (
      <FileCardShell
        name={name}
        status={t('fileMsg.readerOff')}
        link={itemUrl ? { to: itemUrl, label: t('fileMsg.openInbox') } : null}
        onNavigate={onNavigate}
      />
    );
  }

  if (!item || item.status === 'received') {
    return (
      <FileCardShell
        name={name}
        status={t('fileMsg.received')}
        link={itemUrl ? { to: itemUrl, label: t('fileMsg.open') } : null}
        onNavigate={onNavigate}
      />
    );
  }

  if (item.status === 'reading') {
    return <FileCardShell name={name} status={t('fileMsg.reading')} onNavigate={onNavigate} />;
  }

  if (item.status === 'drafted') {
    const draftUrl =
      item.linkedId && granted.has('purchases.view')
        ? linkedPath(item.linkedType === 'receipt' ? 'receipt' : 'bill', item.linkedId)
        : itemUrl;
    return (
      <FileCardShell
        name={name}
        status={t('fileMsg.received')}
        link={draftUrl ? { to: draftUrl, label: t('fileMsg.draftReady') } : null}
        onNavigate={onNavigate}
      />
    );
  }

  if (item.status === 'proposed' || item.status === 'needs_check') {
    const partner = item.partnerName ?? item.readPartnerName;
    const classLabel = item.class ? t(`fileMsg.class.${item.class}`) : null;
    const hasReadDetails = item.full && (classLabel || partner || item.totalCentimes !== null);
    return (
      <FileCardShell
        name={name}
        status={
          hasReadDetails ? (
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
          )
        }
        link={itemUrl ? { to: itemUrl, label: t('fileMsg.open') } : null}
        onNavigate={onNavigate}
      />
    );
  }

  const fallbackKey =
    item.status === 'done' ? 'fileMsg.done' : item.status === 'rejected' ? 'fileMsg.rejected' : 'fileMsg.failed';
  return (
    <FileCardShell
      name={name}
      status={t(fallbackKey)}
      link={itemUrl ? { to: itemUrl, label: t('fileMsg.open') } : null}
      onNavigate={onNavigate}
    />
  );
}

const KNOWN_TEXT_ERRORS = [
  'text_chat_off',
  'forbidden_role',
  'ai_budget_exceeded',
  'ai_data_not_accepted',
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

/** Enter sends on a computer; on a touch phone Enter makes a new line and the round button sends. */
function enterSends(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  return !window.matchMedia('(pointer: coarse)').matches;
}

/** Keeps the window above the phone's on-screen keyboard (visualViewport), so the composer stays visible. */
function useKeyboardInset(): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!vv) return;
    const update = () => {
      const gap = window.innerHeight - vv.height - vv.offsetTop;
      setInset(gap > KEYBOARD_MIN_PX ? Math.round(gap) : 0);
    };
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
    };
  }, []);
  return inset;
}

export default function AssistantPanel({
  id,
  side,
  closing = false,
  onSwapSide,
  onClose,
  onNewConversation,
  conversationId,
  items,
  onAddItem,
  onUpdateItem,
  textStatus,
  textStatusFailed = false,
  canUploadFile,
}: AssistantPanelProps) {
  const { t } = useTranslation('assistant');
  const { t: tVoice } = useTranslation('accueil');
  // 1131: while the owner has not accepted the AI data text, the pop-up first (Activer / Plus tard)
  const aiGate = useAiGate();
  const aiClosed = useAiGateClosed();
  const session = useSession();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const granted = usePermissions();
  const location = useLocation();
  const voice = useOptionalVoiceChatContext();
  const keyboard = useKeyboardInset();

  const titleId = useId();
  const fileInputId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [limitOpen, setLimitOpen] = useState(false);
  const canManage = usePlan()?.isOwner === true;
  const [disabledHint, setDisabledHint] = useState<string | null>(null);
  const [budgetHitAt, setBudgetHitAt] = useState<{ status: typeof textStatus } | null>(null);

  const budgetHit = budgetHitAt !== null && budgetHitAt.status === textStatus;
  // Exactly one true reason when writing is not possible (text-reason.ts: consent, off, role, budget, unavailable).
  const block = textBlock({ status: textStatus, failed: textStatusFailed, aiClosed, budgetHit });
  const budgetBlocked = block === 'budget';
  const voiceShown = Boolean(voice);
  const voiceEnabled = Boolean(voice && voice.status?.available && voice.status?.on && voice.status?.isOwner);
  // The AI text not accepted yet does not disable the composer: sending opens the existing accept pop-up (aiGate).
  const textEnabled = Boolean(textStatus?.available && textStatus?.on && textStatus?.allowed && !textStatus.budgetBlocked && !budgetHit);
  const voicePhase: Phase = voice?.view.phase ?? 'idle';
  const voiceActive = voicePhase !== 'idle';

  const [actions, setActions] = useState(false);
  // The private list doubles as the company's capability check. Older servers
  // and companies without the switch keep the existing chat interface.
  const agentEnabled = textEnabled && !aiClosed && !voiceActive;
  const listInput = { limit: 50 };
  const threads = useQuery({
    queryKey: opKey(agentThreadsList, listInput),
    queryFn: ({ signal }) => client.callOp(agentThreadsList, listInput, signal),
    enabled: agentEnabled,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const showActions = actions && agentEnabled && threads.isSuccess;

  const note = block ? null : disabledHint;
  const whatsappHref = contactHref();
  // 1521: the month's share of Mosaid IA, shown to every member who can write. A refused turn (budget hit)
  // reads 100 % at once, before the refreshed status arrives: the bar must match the wall people hit. It is never
  // drawn for another reason (AI text not accepted, switch off, role, unavailable): no false "100 %".
  const usage = textStatus?.usage;
  // The shell's own read, from the cache (shell/context.tsx); the window is drawn outside the part that holds it.
  const finance = useOp(moneyDirectorAccess, { includeTaxSocial: true }, { enabled: textEnabled && items.length === 0, retry: false }).data;
  const canReadCredits = Boolean(textStatus?.available && textStatus.on && textStatus.allowed) && showsUsage(block);
  const balance = useOp(aiCreditsStatus, {}, { enabled: canReadCredits, retry: false });
  const credits = canReadCredits ? balance.data : undefined;
  // On older servers the existing meter is the only balance available. A legacy budget refusal
  // also takes precedence over an out-of-date credit response.
  const showBalance = credits && (!budgetBlocked || credits.throttleState === 'exhausted');
  const showUsage = !showBalance && Boolean(usage) && canReadCredits;
  function refreshCredits() {
    if (canReadCredits) void queryClient.invalidateQueries({ queryKey: opKey(aiCreditsStatus, {}) });
  }
  const usagePct = budgetBlocked ? 100 : (usage?.usedPercent ?? 0);
  const usageLevel = budgetBlocked ? 'exhausted' : (usage?.level ?? 'ok');
  const resetDay = formatResetDay(usage?.resetsOn ?? nextMonthStart());

  // Move focus into the composer on open (or onto Close when writing is off).
  useEffect(() => {
    if (textEnabled) inputRef.current?.focus();
    else closeBtnRef.current?.focus();
  }, [textEnabled]);

  // Keep the latest message in view: always on a new message, and when something grows (a file card's
  // status, the composer) while the reader is already at the bottom.
  const stickRef = useRef(true);
  const lastCountRef = useRef(-1);
  useEffect(() => {
    const el = threadRef.current;
    if (!el) return;
    if (items.length === 0) el.scrollTop = 0; // the empty state reads from its top (mascot, greeting)
    else if (items.length !== lastCountRef.current || stickRef.current) el.scrollTop = el.scrollHeight;
    lastCountRef.current = items.length;
  }, [items, sending, voiceActive, draft]);

  // Auto-grow the composer from 1 to ~6 lines.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, COMPOSER_MAX_PX)}px`;
  }, [draft, voiceActive]);

  // Escape closes when focus is in the window (or nowhere): the page behind keeps its own Escape.
  useEffect(() => {
    const onWindowKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('.o-dialog')) return;
      const active = document.activeElement;
      const inside =
        !active || active === document.body || Boolean(panelRef.current?.contains(active)) || Boolean(active.closest('.mo-asst-root, .mo-asst-docked'));
      if (!inside) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onWindowKey);
    return () => window.removeEventListener('keydown', onWindowKey);
  }, [onClose]);

  function handleTalkClick() {
    if (!voiceEnabled) {
      if (!block) setDisabledHint(t('comingSoon'));
      return;
    }
    setDisabledHint(null);
    voice?.tap();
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
      const code =
        err instanceof ApiFailure && err.code === 'too_large'
          ? 'tooLarge'
          : err instanceof ApiFailure && err.code === 'invalid_file'
            ? 'invalidFile'
            : 'uploadError';
      onUpdateItem(msgId, { uploading: false, errorCode: code });
    }
  }

  function sendMessage(raw: string) {
    aiGate(() => void sendNow(raw));
  }

  async function sendNow(raw: string) {
    const message = raw.trim().slice(0, TEXT_CHAT_MAX_MESSAGE);
    if (!message || sending) return;
    if (!textEnabled) return;
    setDisabledHint(null);
    setDraft('');
    onAddItem({ id: `u-${crypto.randomUUID()}`, kind: 'text', role: 'user', text: message });
    setSending(true);
    let creditRefused = false;
    try {
      const history = items
        .filter((m): m is Extract<ThreadItem, { kind: 'text' }> => m.kind === 'text' && !m.isError)
        .slice(-TEXT_CHAT_MAX_HISTORY)
        // the server accepts at most 2000 characters per history item; a long reply must not block the next turn
        .map((m) => ({ role: m.role, text: m.text.slice(0, 2000) }));
      // The screen the user is on: route ids of a known screen only (never a title, page text or field values).
      const page = pageContext(location.pathname);
      const answer = await request(
        () =>
          session.transport.post('/v1/text-chat/message', {
            conversationId,
            message,
            language: currentLanguage(),
            history,
            cards: true,
            ...(page ? { page } : {}),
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
        ...(answer.cards ? { cards: answer.cards } : {}),
      });
    } catch (err) {
      if (err instanceof ApiFailure && err.status === 402 && err.code === 'AI_CREDITS_EXHAUSTED') {
        creditRefused = true;
        setLimitOpen(true);
        return;
      }
      const code = textErrorKey(err);
      if (code === 'ai_budget_exceeded') {
        setBudgetHitAt({ status: textStatus });
        void queryClient.invalidateQueries({ queryKey: opKey(textChatStatus, TEXT_STATUS_INPUT) });
      } else {
        onAddItem({
          id: `e-${crypto.randomUUID()}`,
          kind: 'text',
          role: 'assistant',
          text: t(`error.${code}`),
          isError: true,
        });
      }
    } finally {
      setSending(false);
      refreshCredits();
      if (!creditRefused) requestAnimationFrame(() => inputRef.current?.focus());
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void sendMessage(draft);
  }

  function onComposerKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    if (!enterSends()) return;
    e.preventDefault();
    void sendMessage(draft);
  }

  function handleNewConversation() {
    if (sending) return;
    setDraft('');
    setDisabledHint(null);
    onNewConversation();
    requestAnimationFrame(() => (textEnabled ? inputRef.current : closeBtnRef.current)?.focus());
  }

  const handleLinkClick = () => {
    // On narrow phones, close the window when opening a linked record so the record is fully visible.
    if (typeof window !== 'undefined' && window.matchMedia?.('(width < 48em)').matches) onClose();
  };

  const canSend = textEnabled && !sending && !voiceActive && draft.trim() !== '';
  const style = keyboard > 0 ? ({ '--mo-asst-kb': `${keyboard}px` } as CSSProperties) : undefined;

  return (
    <section
      ref={panelRef}
      id={id}
      className="mo-asst-panel"
      data-side={side}
      data-state={closing ? 'closing' : 'open'}
      data-kb={keyboard > 0 ? 'open' : undefined}
      style={style}
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
    >
      <header className="mo-asst-head">
        <h2 id={titleId} className="mo-asst-head__title">
          <bdi dir="ltr">{t('title')}</bdi>
        </h2>
        <div className="mo-asst-head__actions">
          <button
            type="button"
            className="mo-asst-icon-btn"
            aria-label={t('newChat')}
            title={t('newChat')}
            disabled={showActions || items.length === 0 || sending}
            onClick={handleNewConversation}
          >
            <NewChatIcon />
          </button>
          <button
            type="button"
            className="mo-asst-icon-btn mo-asst-icon-btn--quiet mo-asst-icon-btn--labelled"
            aria-label={t('swapSide')}
            title={t('swapSide')}
            onClick={onSwapSide}
          >
            <SideIcon />
            <span>{t('swapSideShort')}</span>
          </button>
          <button
            ref={closeBtnRef}
            type="button"
            className="mo-asst-icon-btn"
            aria-label={t('close')}
            title={t('close')}
            onClick={onClose}
          >
            <CloseIcon className="mo-asst-ico" />
          </button>
        </div>
      </header>

      {showBalance && (
        <div className="mo-asst-credits">
          <CreditBalance status={credits} canManage={canManage} onNavigate={onClose} />
        </div>
      )}
      {limitOpen && (
        <Suspense fallback={<p role="status">{t('thinking')}</p>}>
          <CreditLimit status={credits} canManage={canManage} pending={balance.isFetching} onClose={() => setLimitOpen(false)} />
        </Suspense>
      )}
      {showActions ? (
        <Suspense fallback={<p role="status">{t('thinking')}</p>}>
          <AgentPanel
            threads={threads.data}
            onCreditsExhausted={() => setLimitOpen(true)}
            onRefreshCredits={refreshCredits}
            onBack={() => {
              setActions(false);
              void queryClient.invalidateQueries({ queryKey: opKey(textChatStatus, TEXT_STATUS_INPUT) });
              requestAnimationFrame(() => inputRef.current?.focus());
            }}
            onLink={handleLinkClick}
          />
        </Suspense>
      ) : (
        <>
      <div
        ref={threadRef}
        className="mo-asst-thread"
        role="log"
        aria-label={t('threadLabel')}
        aria-live="polite"
        onScroll={(e) => {
          const el = e.currentTarget;
          stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        }}
      >
        {items.length === 0 && (
          <div className="mo-asst-empty">
            <Today onLink={handleLinkClick} />
            <Mascot s={voiceActive ? VOICE_MASCOT[voicePhase] : 'idle'} size={64} />
            <p className="mo-asst-empty__greeting">{t('greeting')}</p>
            <p className="mo-asst-empty__hint">{t('welcome')}</p>
            {textEnabled && (
              <div className="mo-asst-suggestions" role="group" aria-label={t('suggestionsLabel')}>
                {[...SUGGESTION_KEYS, ...CARD_SUGGESTIONS.filter(([, page]) => finance?.enabled && finance[page]).map(([k]) => k)].map((k) => (
                  <button
                    key={k}
                    type="button"
                    className="mo-asst-suggestion"
                    disabled={sending}
                    onClick={() => void sendMessage(t(`suggestions.${k}`))}
                  >
                    {promptIcons[k]}<span>{t(`suggestions.${k}`)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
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
              <div key={item.id} className="mo-asst-msg mo-asst-msg--file">
                <FileMessageCard entry={item} granted={granted} onNavigate={handleLinkClick} />
              </div>
            );
          }
          if (item.role === 'user') {
            return (
              <div key={item.id} className="mo-asst-msg mo-asst-msg--user">
                <p className="mo-asst-msg__text">{item.text}</p>
              </div>
            );
          }
          return (
            <div
              key={item.id}
              className={item.isError ? 'mo-asst-msg mo-asst-msg--assistant mo-asst-msg--error' : 'mo-asst-msg mo-asst-msg--assistant'}
            >
              <span className="mo-asst-msg__mark">
                <Mascot s={item.isError ? 'confused' : 'idle'} size={26} />
              </span>
              <div className="mo-asst-msg__body">
                <p className="mo-asst-msg__text">
                  <FormattedText text={item.text} rtl={currentLanguage() === 'ar'} />
                </p>
                {item.cards?.map((c, i) => <MoneyCard key={i} card={c} onLink={handleLinkClick} />)}
                {item.links && item.links.length > 0 && (
                  <div className="mo-asst-msg__links">
                    {item.links.map((l) => (
                      <Link key={l.to} className="mo-asst-link" to={l.to} onClick={handleLinkClick}>
                        {l.label}
                        <ArrowRightIcon className="mo-asst-link__arrow" />
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })}
        {sending && (
          <div className="mo-asst-msg mo-asst-msg--assistant mo-asst-thinking" role="status">
            <span className="mo-asst-msg__mark">
              <Mascot s="working" size={26} />
            </span>
            <span className="mo-asst-thinking__label">{t('thinking')}</span>
            <span className="mo-asst-dots" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
          </div>
        )}
      </div>

      <form className="mo-asst-dock" onSubmit={handleSubmit}>
        {showUsage && (
          <UsageMeter className="mo-asst-usage" percent={usagePct} level={usageLevel} label={t('usage.label')}>
            {usageLevel === 'exhausted' ? (
              <p>{t('usage.reset', { date: resetDay })}</p>
            ) : (
              <>
                <p>{t('usage.line', { percent: usagePct, date: resetDay })}</p>
                {usageLevel === 'near' && <p>{t('usage.near', { date: resetDay })}</p>}
              </>
            )}
          </UsageMeter>
        )}
        {budgetBlocked ? (
          <div className="mo-asst-budget" role="status" data-reason="budget">
            <p className="mo-asst-budget__text">{t('budgetReached')}</p>
            {!showUsage && !showBalance && <p className="mo-asst-budget__text">{t('usage.reset', { date: resetDay })}</p>}
            <div className="mo-asst-budget__actions">
              <Link className="mo-asst-budget__cta mo-asst-budget__cta--primary" to="/abonnement" onClick={handleLinkClick}>
                {t('budgetChoosePlan')}
              </Link>
              {whatsappHref && (
                <a
                  className="mo-asst-budget__cta mo-asst-budget__cta--wa"
                  href={whatsappHref}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t('budgetWhatsapp')}
                </a>
              )}
            </div>
          </div>
        ) : block ? (
          <div className="mo-asst-budget" role="status" data-reason={block}>
            <p className="mo-asst-budget__text">{t(`blocked.${block}`)}</p>
            {block === 'consent' && (
              <div className="mo-asst-budget__actions">
                <button type="button" className="mo-asst-budget__cta mo-asst-budget__cta--primary" onClick={() => aiGate(() => inputRef.current?.focus())}>
                  {t('blocked.consentAction')}
                </button>
              </div>
            )}
            {block === 'off' && textStatus?.allowed && (
              <div className="mo-asst-budget__actions">
                <Link className="mo-asst-budget__cta mo-asst-budget__cta--primary" to={sectionHref('voix')} onClick={handleLinkClick}>
                  {t('blocked.offAction')}
                </Link>
              </div>
            )}
          </div>
        ) : (
          note && (
            <p className="mo-asst-note" role="status">
              {note}
            </p>
          )
        )}
        <div className="mo-asst-composer" data-voice={voiceActive ? voicePhase : undefined}>
          {voiceActive && voice ? (
            <div className="mo-asst-voice" role="status" aria-live="polite">
              <span className="mo-asst-voice__wave" data-phase={voicePhase} aria-hidden="true">
                <span />
                <span />
                <span />
                <span />
              </span>
              <span className="mo-asst-voice__text">
                <span className="mo-asst-voice__phase">{tVoice(`voice.${voicePhase}`)}</span>
                {(voice.view.secondsLeft !== null || voice.view.weak) && (
                  <span className="mo-asst-voice__meta">
                    {voice.view.secondsLeft !== null && <span>{tVoice('voice.countdown', { seconds: voice.view.secondsLeft })}</span>}
                    {voice.view.weak && <span>{tVoice('voice.weak')}</span>}
                  </span>
                )}
              </span>
            </div>
          ) : (
            <textarea
              ref={inputRef}
              className="mo-asst-input"
              rows={1}
              value={draft}
              maxLength={TEXT_CHAT_MAX_MESSAGE}
              disabled={!textEnabled || sending}
              placeholder={textEnabled ? t('inputPlaceholder') : ''}
              aria-label={t('inputLabel')}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onComposerKeyDown}
            />
          )}
          <div className="mo-asst-composer__bar">
            <div className="mo-asst-composer__tools">
              <button
                type="button"
                className="mo-asst-tool"
                aria-label={t('file')}
                title={t('file')}
                disabled={!canUploadFile}
                onClick={handleFileClick}
              >
                <ClipIcon />
              </button>
              {agentEnabled && threads.isSuccess && (
                <button
                  type="button"
                  data-testid="agent-mode"
                  className="mo-asst-suggestion"
                  disabled={sending}
                  onClick={() => setActions(true)}
                >
                  {t('agent.mode')}
                </button>
              )}
              {voiceShown && (
                <button
                  type="button"
                  className="mo-asst-tool"
                  aria-label={t('talk')}
                  title={t('talk')}
                  aria-pressed={voiceActive}
                  aria-disabled={!voiceEnabled || undefined}
                  onClick={handleTalkClick}
                >
                  <MicIcon />
                </button>
              )}
            </div>
            {voiceActive && voice ? (
              <button type="button" className="mo-asst-stop" onClick={() => voice.stop()}>
                <StopIcon />
                <span>{tVoice('voice.stop')}</span>
              </button>
            ) : (
              <button type="submit" className="mo-asst-send" aria-label={t('send')} title={t('send')} disabled={!canSend}>
                <span>{t('send')}</span>
                <SendIcon />
              </button>
            )}
          </div>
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
      </form>
        </>
      )}

      {voice?.notice && (
        <NoticeDialog acceptLabel={tVoice('voice.noticeAccept')} onAccept={voice.acceptNotice} onCancel={voice.refuseNotice} />
      )}
    </section>
  );
}
