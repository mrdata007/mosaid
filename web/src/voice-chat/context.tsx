// Shared Mosaid IA voice session across the app shell (Accueil card + floating assistant panel):
// ensures there is NEVER more than one VoiceChatSession active at once, and emits completed
// voice-turn events so the assistant thread can show short text lines once a turn finishes.
// Voice engine modules (audio.ts / session.ts) load lazily on first tap to protect the first-load bundle budget.
import { withArabic } from '../i18n';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useOp } from '../api/query';
import { useSession } from '../auth/session';
import { readPref, writePref } from '../lib/prefs';
import { showTalkButton, voiceChatStatus, VOICE_CHAT_NOTICE_VERSION, type VoiceChatStatus } from './ops';
import type { SessionDeps, View } from './session';

const IDLE_VIEW: View = { phase: 'idle', secondsLeft: null, weak: false, message: null };
const isString = (v: unknown): v is string => typeof v === 'string';

export function noticeSeen(): boolean {
  return readPref<string | null>(`voiceChat.noticeSeen`, null, isString) === VOICE_CHAT_NOTICE_VERSION;
}

export function markNoticeSeen(): void {
  writePref(`voiceChat.noticeSeen`, VOICE_CHAT_NOTICE_VERSION);
}

/** Test seam: replaces the browser mic / playback (jsdom has no audio). */
export type AudioDeps = Partial<Pick<SessionDeps, 'openMic' | 'openPlayback' | 'stopClips'>>;

export interface VoiceTurnEvent {
  id: number;
  kind: 'turn' | 'ended';
  message: string | null;
}

export interface SharedVoiceChatValue {
  shown: boolean;
  status: VoiceChatStatus | undefined;
  view: View;
  tap: (audioOverride?: AudioDeps) => void;
  stop: () => void;
  notice: boolean;
  acceptNotice: () => void;
  refuseNotice: () => void;
  events: readonly VoiceTurnEvent[];
}

const VoiceChatContext = createContext<SharedVoiceChatValue | null>(null);

export function useOptionalVoiceChatContext(): SharedVoiceChatValue | null {
  return useContext(VoiceChatContext);
}

export function VoiceChatProvider({ children, audio, enabled = true }: { children: ReactNode; audio?: AudioDeps; enabled?: boolean }) {
  const { client, transport, shared } = useSession();
  const status = useOp(voiceChatStatus, {}, { enabled: enabled && !shared, retry: false });
  const qc = useQueryClient();
  const [view, setView] = useState<View>(IDLE_VIEW);
  const [notice, setNotice] = useState(false);
  const [events, setEvents] = useState<VoiceTurnEvent[]>([]);
  const session = useRef<{ active: boolean; stop: () => void } | null>(null);
  const starting = useRef(false);
  const nextEventId = useRef(1);
  const audioRef = useRef<AudioDeps | undefined>(audio);
  const pendingAudio = useRef<AudioDeps | undefined>(undefined);
  useEffect(() => {
    audioRef.current = audio;
  }, [audio]);

  const stop = useCallback(() => {
    starting.current = false;
    session.current?.stop();
  }, []);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') stop();
    };
    window.addEventListener('pagehide', stop);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', stop);
      stop();
    };
  }, [stop]);

  const pushEvent = useCallback((kind: 'turn' | 'ended', message: string | null) => {
    const id = nextEventId.current++;
    setEvents((prev) => [...prev.slice(-24), { id, kind, message }]);
  }, []);

  const go = useCallback(
    (audioOverride?: AudioDeps) => {
      if (session.current?.active || starting.current) return;
      starting.current = true;
      const chosenAudio = audioOverride ?? pendingAudio.current ?? audioRef.current;
      pendingAudio.current = undefined;
      void Promise.all([withArabic(import('./audio')), withArabic(import('./session'))])
        .then(([{ browserDeps }, { VoiceChatSession }]) => {
          if (!starting.current) return;
          const s = new VoiceChatSession(
            browserDeps(client, transport, chosenAudio),
            setView,
            (message) => {
              if (session.current === s) session.current = null;
              starting.current = false;
              pushEvent('ended', message ?? null);
              void qc.invalidateQueries({ queryKey: [voiceChatStatus.name] });
            },
            () => pushEvent('turn', null),
          );
          session.current = s;
          starting.current = false;
          void s.begin();
        })
        .catch(() => {
          starting.current = false;
        });
    },
    [client, transport, qc, pushEvent],
  );

  const tap = useCallback(
    (audioOverride?: AudioDeps) => {
      if (session.current?.active || starting.current) {
        stop();
        return;
      }
      if (!noticeSeen()) {
        pendingAudio.current = audioOverride;
        setNotice(true);
        return;
      }
      go(audioOverride);
    },
    [go, stop],
  );

  const acceptNotice = useCallback(() => {
    markNoticeSeen();
    setNotice(false);
    go();
  }, [go]);

  const refuseNotice = useCallback(() => {
    pendingAudio.current = undefined;
    setNotice(false);
  }, []);

  const value = useMemo<SharedVoiceChatValue>(
    () => ({
      shown: showTalkButton(status.data),
      status: status.data,
      view,
      tap,
      stop,
      notice,
      acceptNotice,
      refuseNotice,
      events,
    }),
    [status.data, view, tap, stop, notice, acceptNotice, refuseNotice, events],
  );

  return <VoiceChatContext.Provider value={value}>{children}</VoiceChatContext.Provider>;
}
