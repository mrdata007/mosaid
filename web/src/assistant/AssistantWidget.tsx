// Floating Mosaid assistant launcher (mounted once inside Shell <Frame />):
//   - Visible on every signed-in app page, hidden on auth screens, shop/shared devices, printing,
//     and whenever the user has none of the 3 rights (voice owner/admin, text owner/admin, inbox.submit).
//   - At desktop width the top bar's « Mosaid IA » button is the only launcher. Without that bar:
//   - Closed state is a tiny round Mosaid logo with gentle idle animation + unread dot on document change.
//   - Draggable horizontally to snap to the other side (bottom-right in FR, bottom-left in AR by default).
//   - Open panel (AssistantPanel.tsx) is lazy-loaded on first open so first-load bundle stays lean. It is a
//     small non-modal floating window above the button (the page behind stays usable); the button stays
//     visible and toggles it (aria-expanded), and the window plays a short close animation before unmounting.
import { withArabic } from '../i18n';
import { textChatStatus } from '@erp/contract';
import { TEXT_STATUS_INPUT } from './usage';
import { lazy, Suspense, useCallback, useEffect, useId, useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { ChatIcon } from '../views/icons-shell';
import { useTranslation } from 'react-i18next';
import { useMatch } from 'react-router';
import { useApiClient, useOp } from '../api/query';
import { useSession } from '../auth/session';
import { useMediaQuery } from '../styles/useMediaQuery';
import { readPref, writePref } from '../lib/prefs';
import { Mascot, type MascotState } from '../mosaid/Mascot';
import { usePermissions } from '../shell/context';
import { useOptionalVoiceChatContext } from '../voice-chat/context';
import type { Phase } from '../voice-chat/session';
import type { FloatingSide, ThreadItem } from './types';
import './fab.css';

const AssistantPanel = lazy(() => withArabic(import('./AssistantPanel')));

const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const POLL_MS = 3000;
const DRAG_THRESHOLD_PX = 8;
const SNAP_THRESHOLD_PX = 48;
/** Length of the window's closing animation (panel.css mo-asst-out); 0 when the user asks for less motion. */
const CLOSE_MS = 160;

function closeDelay(): number {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 0;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : CLOSE_MS;
}

const VOICE_MASCOT: Record<Phase, MascotState> = {
  idle: 'idle',
  connecting: 'working',
  listening: 'listening',
  thinking: 'working',
  speaking: 'speaking',
  ending: 'idle',
};

/** `slot` = the top bar's place for the launcher, once the bar is drawn. */
export function AssistantWidget({ slot = null }: { slot?: HTMLElement | null }) {
  const { t } = useTranslation('shell');
  const session = useSession();
  const client = useApiClient();
  const granted = usePermissions();
  const posteMatch = useMatch('/a/poste/*');
  const voice = useOptionalVoiceChatContext();

  const hiddenByMode = session.shared || Boolean(posteMatch);
  const textStatusQuery = useOp(textChatStatus, TEXT_STATUS_INPUT, { enabled: !hiddenByMode, retry: false });
  const textStatus = textStatusQuery.data;

  const canUploadFile = granted.has('inbox.submit');
  const canUseVoice = voice?.status?.isOwner === true;
  const canUseText = textStatus?.allowed === true;
  const hasAnyRight = canUploadFile || canUseVoice || canUseText;

  const wide = useMediaQuery('(width >= 48em)');

  const header = hasAnyRight && !hiddenByMode ? slot : null;

  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [side, setSide] = useState<FloatingSide>(() => (readPref<boolean>(`assistant.start`, false, isBool) ? 'start' : 'end'));
  const [conversationId, setConversationId] = useState(() => crypto.randomUUID());
  const [items, setItems] = useState<ThreadItem[]>([]);
  const [hasUnread, setHasUnread] = useState(false);
  const [dragDx, setDragDx] = useState<number | null>(null);

  const opener = useRef<HTMLButtonElement | null>(null);
  const fabRef = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<number | null>(null);
  const panelId = useId();
  const seenVoiceEventId = useRef(0);
  const dragRef = useRef<{ id: number; startX: number; moved: boolean } | null>(null);
  const suppressClickRef = useRef(false);
  const lastDocStatuses = useRef(new Map<string, string>());

  const swapSide = useCallback(() => {
    setSide((prev) => {
      const next: FloatingSide = prev === 'end' ? 'start' : 'end';
      writePref(`assistant.start`, next === 'start');
      return next;
    });
  }, []);

  const addItem = useCallback((item: ThreadItem) => {
    setItems((prev) => [...prev, item]);
  }, []);

  const newConversation = useCallback(() => {
    setItems([]);
    setConversationId(crypto.randomUUID());
  }, []);

  useEffect(
    () => () => {
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    },
    [],
  );

  const updateItem = useCallback((id: string, patch: Partial<Extract<ThreadItem, { kind: 'file' }>>) => {
    setItems((prev) =>
      prev.map((m) => (m.id === id && m.kind === 'file' ? { ...m, ...patch } : m)),
    );
  }, []);

  // Append completed voice turns / ended voice sessions as short lines in the unified thread.
  useEffect(() => {
    const events = voice?.events ?? [];
    for (const ev of events) {
      if (ev.id <= seenVoiceEventId.current) continue;
      seenVoiceEventId.current = ev.id;
      if (ev.message || ev.kind === 'turn') {
        addItem({ id: `voice-${ev.id}`, kind: 'voice', text: ev.message });
      }
    }
  }, [voice?.events, addItem]);

  // Poll inbox.get for uploaded documents that are not yet settled (when server document reader is on).
  const pendingFileIds = items
    .filter(
      (m): m is Extract<ThreadItem, { kind: 'file' }> =>
        m.kind === 'file' &&
        Boolean(m.itemId) &&
        !m.uploading &&
        !m.errorCode &&
        !m.readerOff &&
        (!m.item || m.item.status === 'received' || m.item.status === 'reading'),
    )
    .map((m) => ({ msgId: m.id, itemId: m.itemId! }));

  const pendingKey = pendingFileIds.map((x) => x.itemId).join(',');

  useEffect(() => {
    if (pendingFileIds.length === 0) return;
    let cancelled = false;
    const poll = async () => {
      for (const entry of pendingFileIds) {
        if (cancelled) return;
        try {
          const { inboxGet } = await import('./document-status-op');
          if (cancelled) return;
          const snap = await client.callOp(inboxGet, { id: entry.itemId });
          if (cancelled) return;
          const prevStatus = lastDocStatuses.current.get(entry.itemId);
          if (prevStatus !== undefined && prevStatus !== snap.status && !open) {
            setHasUnread(true);
          }
          lastDocStatuses.current.set(entry.itemId, snap.status);
          updateItem(entry.msgId, { item: snap });
        } catch {
          /* ignore transient poll error; next tick retries */
        }
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pendingKey tracks the exact pending ids
  }, [pendingKey, client, open, updateItem]);

  // a tap on an alert (PhoneAlerts.tsx)
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener('mosaid:assistant', show);
    return () => window.removeEventListener('mosaid:assistant', show);
  }, []);

  if (hiddenByMode || !hasAnyRight) return null;

  const openPanel = () => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    setClosing(false);
    setHasUnread(false);
    setOpen(true);
  };

  const closePanel = () => {
    const finish = () => {
      closeTimer.current = null;
      setClosing(false);
      setOpen(false);
      requestAnimationFrame(() => (opener.current?.isConnected ? opener.current : fabRef.current)?.focus());
    };
    const delay = closeDelay();
    if (delay === 0) {
      finish();
      return;
    }
    setClosing(true);
    if (closeTimer.current === null) closeTimer.current = window.setTimeout(finish, delay);
  };

  // Drag horizontally to snap the floating logo to the opposite side; small movement is a tap.
  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    dragRef.current = { id: e.pointerId, startX: e.clientX, moved: false };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.startX;
    if (!d.moved && Math.abs(dx) >= DRAG_THRESHOLD_PX) d.moved = true;
    if (d.moved) setDragDx(dx);
  };

  const finishDrag = (e: PointerEvent<HTMLButtonElement>, cancelled: boolean) => {
    const d = dragRef.current;
    if (!d || d.id !== e.pointerId) return;
    dragRef.current = null;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    const dx = e.clientX - d.startX;
    setDragDx(null);
    if (cancelled) return;
    if (!d.moved) return;
    suppressClickRef.current = true;
    const rtl = typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
    // In LTR: side='end' is right, dragging left (dx < -SNAP) snaps to 'start'.
    // In RTL: side='end' is left, dragging right (dx > SNAP) snaps to 'start'.
    const toStart = rtl ? dx > SNAP_THRESHOLD_PX : dx < -SNAP_THRESHOLD_PX;
    const toEnd = rtl ? dx < -SNAP_THRESHOLD_PX : dx > SNAP_THRESHOLD_PX;
    if (side === 'end' && toStart) {
      setSide('start');
      writePref(`assistant.start`, true);
    } else if (side === 'start' && toEnd) {
      setSide('end');
      writePref(`assistant.start`, false);
    }
  };

  const togglePanel = (button: HTMLButtonElement) => {
    if (open && !closing) closePanel();
    else {
      opener.current = button;
      openPanel();
    }
  };

  const onFabClick = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if (fabRef.current) togglePanel(fabRef.current);
  };

  const voicePhase: Phase = voice?.view.phase ?? 'idle';
  const mascotState: MascotState = VOICE_MASCOT[voicePhase];

  // One launcher: at desktop width the top bar's button is the only one (the floating one is not shown, fab.css).
  // The wrapper then drops `mo-asst-root`, the class the screens' styles keep room beside for the floating button.
  const docked = wide && header !== null;

  return (
    <div className={docked ? 'mo-asst-docked' : 'mo-asst-root'} data-side={side}>
      {header && createPortal(
        <button type="button" className="o-assistant-shortcut" aria-expanded={open && !closing}
          aria-controls={open ? panelId : undefined} onClick={event => togglePanel(event.currentTarget)}
          aria-label={hasUnread ? t('assistant.unread') : undefined}
          data-active={voicePhase !== 'idle' ? 'true' : undefined}>
          <ChatIcon />
          <bdi>{t('assistant.name')}</bdi>
          {hasUnread && <span className="mo-asst-fab__dot" aria-hidden="true" />}
        </button>,
        header,
      )}
      <button
        ref={fabRef}
        type="button"
        className="mo-asst-fab"
        aria-label={hasUnread ? t('assistant.unread') : t('assistant.open')}
        aria-expanded={open && !closing}
        aria-controls={open ? panelId : undefined}
        data-open={open && !closing ? 'true' : undefined}
        data-active={voicePhase !== 'idle' ? 'true' : undefined}
        data-dragging={dragDx !== null ? 'true' : undefined}
        style={dragDx !== null ? { transform: `translateX(${dragDx}px)` } : undefined}
        onClick={onFabClick}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => finishDrag(e, false)}
        onPointerCancel={(e) => finishDrag(e, true)}
      >
        <span className="mo-asst-fab__mascot">
          <Mascot s={mascotState} size={36} />
        </span>
        {hasUnread && <span className="mo-asst-fab__dot" aria-hidden="true" />}
      </button>
      {open && (
        <Suspense fallback={null}>
          <AssistantPanel
            id={panelId}
            side={side}
            closing={closing}
            onSwapSide={swapSide}
            onClose={closePanel}
            onNewConversation={newConversation}
            conversationId={conversationId}
            items={items}
            onAddItem={addItem}
            onUpdateItem={updateItem}
            textStatus={textStatus}
            textStatusFailed={textStatusQuery.isError}
            canUploadFile={canUploadFile}
          />
        </Suspense>
      )}
    </div>
  );
}
