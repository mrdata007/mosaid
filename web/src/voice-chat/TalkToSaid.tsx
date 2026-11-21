// The "Parler à Said" mic button (plan §3.6), on Accueil. Absent unless voice_chat.status says available + on
// + owner. Mic icon (never the speaker's), the mascot shows the state; states: idle / connecting / listening /
// Said cherche… / Said parle / ending countdown. Tap again = stop.
import { Mascot, type MascotState } from '../mosaid/Mascot';
import { NoticeDialog } from './NoticeDialog';
import type { Phase } from './session';
import { S } from './strings';
import { useVoiceChat, type AudioDeps } from './useVoiceChat';
import './voice-chat.css';

const LABEL: Record<Phase, string> = {
  idle: S.label,
  connecting: S.connecting,
  listening: S.listening,
  thinking: S.thinking,
  speaking: S.speaking,
  ending: S.ending,
};

const MASCOT: Record<Phase, MascotState> = {
  idle: 'idle',
  connecting: 'working',
  listening: 'listening',
  thinking: 'working',
  speaking: 'speaking',
  ending: 'idle',
};

function MicIcon() {
  return (
    <svg className="mo-talk__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" fill="none" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export function TalkToSaid({ audio }: { audio?: AudioDeps }) {
  const v = useVoiceChat(audio);
  if (!v.shown) return null;
  const { phase, secondsLeft, weak, message } = v.view;
  const active = phase !== 'idle';
  return (
    <div className="mo-talk" data-phase={phase}>
      <Mascot s={MASCOT[phase]} size={40} />
      <button type="button" className="o-btn o-btn--primary mo-talk__btn" aria-pressed={active} title={active ? S.stop : S.label} onClick={v.tap}>
        <MicIcon />
        <span className="mo-talk__label" aria-live="polite">
          {LABEL[phase]}
        </span>
      </button>
      {secondsLeft !== null && (
        <span className="mo-talk__countdown" role="timer" aria-live="polite">
          {S.countdown(secondsLeft)}
        </span>
      )}
      {weak && (
        <span className="mo-talk__weak" role="status">
          {S.weak}
        </span>
      )}
      {message && !active && (
        <p className="mo-talk__msg" role="alert">
          {message}
        </p>
      )}
      {v.notice && <NoticeDialog acceptLabel={S.noticeAccept} onAccept={v.acceptNotice} onCancel={v.refuseNotice} />}
    </div>
  );
}
