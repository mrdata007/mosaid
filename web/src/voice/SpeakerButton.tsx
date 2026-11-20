// The speaker button (voice design §0, §6.4, §6.5): one big button, tap = say the pieces aloud in the
// company voice and the user's language, tap while speaking = stop. Nothing plays without a tap.
// Pack not reachable: crossed-out orange speaker, disabled, the title says why. Voice off on the server
// (voice.status available: false, §6.5): no speaker at all. Never throws.
import type { SpeechLang } from '@erp/contract';
import { useEffect, useRef } from 'react';
import type { VoiceKey } from './pack';
import type { SpeechPiece } from './script';
import { useSpeak } from './useVoice';
import './speaker.css';

export interface SpeakerButtonProps {
  pieces: SpeechPiece[];
  /** aria-label (what the tap says aloud, e.g. "Écouter le montant"). */
  label: string;
  /** Speak in this voice / language instead of the company voice and the user's language. */
  voice?: VoiceKey;
  language?: SpeechLang;
  className?: string;
  /** Called with the clip index while speaking, -1 when silent (to highlight the figure being said). */
  onIndex?: (index: number) => void;
}

const OFF_TITLE = 'Voix indisponible : les sons ne sont pas encore sur cet appareil. Réessayez une fois connecté.';

function SpeakerIcon({ off, on }: { off: boolean; on: boolean }) {
  return (
    <svg className="mo-speaker__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path className="mo-speaker__body" d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" />
      {!off && <path className="mo-speaker__wave" d="M15 9.2a4 4 0 0 1 0 5.6" />}
      {!off && on && <path className="mo-speaker__wave" d="M17.6 6.8a7.4 7.4 0 0 1 0 10.4" />}
      {off && <path className="mo-speaker__cross" d="M15.5 9.5l5 5m0-5l-5 5" />}
    </svg>
  );
}

export function SpeakerButton({ pieces, label, voice, language, className, onIndex }: SpeakerButtonProps) {
  const opts: { voice?: VoiceKey; language?: SpeechLang } = {};
  if (voice) opts.voice = voice;
  if (language) opts.language = language;
  const { speak, stop, speaking, index, available, hidden } = useSpeak(opts);
  const off = available === false;
  const state = off ? 'off' : speaking ? 'speaking' : available === null ? 'loading' : 'idle';

  // Tell the parent which clip is playing (it highlights the figure being said, §6.4).
  const report = useRef(onIndex);
  useEffect(() => { report.current = onIndex; });
  useEffect(() => {
    try { report.current?.(index); } catch { /* the parent's problem, not the speaker's */ }
  }, [index]);

  if (hidden) return null;

  const onClick = () => {
    if (off) return;
    if (speaking) { stop(); return; }
    void speak(pieces).catch(() => {});
  };

  return (
    <button
      type="button"
      className={['mo-speaker', className].filter(Boolean).join(' ')}
      aria-label={label}
      aria-pressed={speaking}
      data-state={state}
      disabled={off}
      title={off ? OFF_TITLE : label}
      onClick={onClick}
    >
      <SpeakerIcon off={off} on={speaking} />
    </button>
  );
}
