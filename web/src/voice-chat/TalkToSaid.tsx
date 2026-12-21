// The "Parler à Mosaid IA" mic button (plan §3.6), on Accueil. Absent unless voice_chat.status says available + on
// + owner. Mic icon (never the speaker's), the mascot shows the state; states: idle / connecting / listening /
// Mosaid IA cherche… / Mosaid IA parle / ending countdown. Tap again = stop.
import { createPortal } from 'react-dom';
import '../i18n/ns/accueil';
import '../i18n/ns/views';
import { Mascot, type MascotState } from '../mosaid/Mascot';
import { NoticeDialog } from './NoticeDialog';
import type { Phase } from './session';
import { useTranslation } from 'react-i18next';
import { useAiGate } from '../terms/ai-gate';
import { useVoiceChat, type AudioDeps } from './useVoiceChat';
import './voice-chat.css';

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

export function TalkToSaid({ audio, card = false, primary = true }: { audio?: AudioDeps; card?: boolean; primary?: boolean }) {
  const { t } = useTranslation('accueil');
  const v = useVoiceChat(audio);
  const aiGate = useAiGate();
  if (!v.shown) return null;  const { phase, secondsLeft, weak, message } = v.view;
  const active = phase !== 'idle';
  return (
    <div className={card ? 'mo-talk design-panel design-said' : 'mo-talk'} data-phase={phase}>
      {card && <h2>{t('voice.title')}</h2>}
      <Mascot s={MASCOT[phase]} size={40} />
      <button
        type="button"
        className={`o-btn o-btn--${primary ? 'primary' : 'secondary'} mo-talk__btn`}
        aria-pressed={active}
        title={active ? t('voice.stop') : t('voice.idle')}
        onClick={() => (active ? v.tap() : aiGate(v.tap))}
      >
        <MicIcon />
        <span className="mo-talk__label" aria-live="polite">
          {t(`voice.${phase}`)}
        </span>
      </button>
      {secondsLeft !== null && (
        <span className="mo-talk__countdown" role="timer" aria-live="polite">
          {t('voice.countdown', { seconds: secondsLeft })}
        </span>
      )}
      {weak && (
        <span className="mo-talk__weak" role="status">
          {t('voice.weak')}
        </span>
      )}
      {message && !active && (
        <p className="mo-talk__msg" role="alert">
          {message}
        </p>
      )}
      {v.notice && createPortal(<NoticeDialog acceptLabel={t('voice.noticeAccept')} onAccept={v.acceptNotice} onCancel={v.refuseNotice} />, document.body)}
    </div>
  );
}
