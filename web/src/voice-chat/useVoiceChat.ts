// "Parler à Said" state for a screen (plan §3.6): when mounted inside <VoiceChatProvider> (the app
// shell), Accueil's card and the floating assistant panel share the SAME VoiceChatSession (never two
// at once). When rendered standalone (e.g. unit tests), falls back to a local session.
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useOp } from '../api/query';
import { useSession } from '../auth/session';
import { browserDeps } from './audio';
import { markNoticeSeen, noticeSeen, useOptionalVoiceChatContext, type AudioDeps } from './context';
import { showTalkButton, voiceChatStatus } from './ops';
import { IDLE, VoiceChatSession, type View } from './session';

export { markNoticeSeen, noticeSeen, type AudioDeps };

export function useVoiceChat(audio?: AudioDeps) {
  const shared = useOptionalVoiceChatContext();
  const local = useLocalVoiceChatDisabled(shared !== null, audio);
  if (shared) {
    return {
      shown: shared.shown,
      status: shared.status,
      view: shared.view,
      tap: () => shared.tap(audio),
      notice: shared.notice,
      acceptNotice: shared.acceptNotice,
      refuseNotice: shared.refuseNotice,
    };
  }
  return local;
}

function useLocalVoiceChatDisabled(disabled: boolean, audio?: AudioDeps) {
  const status = useOp(voiceChatStatus, {}, { enabled: !disabled });
  const { client, transport } = useSession();
  const qc = useQueryClient();
  const [view, setView] = useState<View>(IDLE);
  const [notice, setNotice] = useState(false);
  const session = useRef<VoiceChatSession | null>(null);
  const audioRef = useRef(audio);
  useEffect(() => {
    audioRef.current = audio;
  });

  useEffect(() => {
    if (disabled) return;
    const onHide = () => {
      if (document.visibilityState === 'hidden') session.current?.stop();
    };
    const onLeave = () => session.current?.stop();
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onLeave);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onLeave);
      session.current?.stop();
    };
  }, [disabled]);

  const go = useCallback(() => {
    const s = new VoiceChatSession(browserDeps(client, transport, audioRef.current), setView, () => {
      if (session.current === s) session.current = null;
      void qc.invalidateQueries({ queryKey: [voiceChatStatus.name] });
    });
    session.current = s;
    void s.begin();
  }, [client, transport, qc]);

  const tap = useCallback(() => {
    if (session.current?.active) {
      session.current.stop();
      return;
    }
    if (!noticeSeen()) {
      setNotice(true);
      return;
    }
    go();
  }, [go]);

  const acceptNotice = useCallback(() => {
    markNoticeSeen();
    setNotice(false);
    go();
  }, [go]);

  const refuseNotice = useCallback(() => setNotice(false), []);

  return { shown: showTalkButton(status.data), status: status.data, view, tap, notice, acceptNotice, refuseNotice };
}
