// "Parler à Said" state for a screen (plan §3.6): voice_chat.status decides if the mic button shows; a tap
// shows the notice once per device, then runs one VoiceChatSession. Tab hidden or page left = stop.
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useOp } from '../api/query';
import { useSession } from '../auth/session';
import { readPref, writePref } from '../lib/prefs';
import { browserDeps } from './audio';
import { showTalkButton, voiceChatStatus, VOICE_CHAT_NOTICE_VERSION } from './ops';
import { IDLE, VoiceChatSession, type SessionDeps, type View } from './session';

const isString = (v: unknown): v is string => typeof v === 'string';

/** The notice of this version was accepted on this device (storage off = never: shown each time). */
export function noticeSeen(): boolean {
  return readPref<string | null>(`voiceChat.noticeSeen`, null, isString) === VOICE_CHAT_NOTICE_VERSION;
}

export function markNoticeSeen(): void {
  writePref(`voiceChat.noticeSeen`, VOICE_CHAT_NOTICE_VERSION);
}

/** Test seam: replaces the browser mic / playback (jsdom has no audio). */
export type AudioDeps = Partial<Pick<SessionDeps, 'openMic' | 'openPlayback' | 'stopClips'>>;

export function useVoiceChat(audio?: AudioDeps) {
  const status = useOp(voiceChatStatus, {});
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
    const onHide = () => {
      if (document.visibilityState === 'hidden') session.current?.stop();
    };
    const onLeave = () => session.current?.stop();
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onLeave);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onLeave);
      session.current?.stop(); // leaving the screen ends the conversation
    };
  }, []);

  const go = useCallback(() => {
    const s = new VoiceChatSession(browserDeps(client, transport, audioRef.current), setView, () => {
      if (session.current === s) session.current = null;
      void qc.invalidateQueries({ queryKey: [voiceChatStatus.name] }); // minutes left changed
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
