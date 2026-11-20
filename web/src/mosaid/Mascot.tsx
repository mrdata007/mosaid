// The Mosaid mascot (design/mascot/mascot-sheet.html, Ali 2026-11-18): the logo "m" with two eyes in its
// arches; the speech-bubble tail is how it talks. Six states. Used only on the voice / photo button, the
// line that confirms what was done, the "didn't understand" prompt and first-run screens — never on
// documents a client receives, never next to amounts. Colours and motion live in mascot.css
// (motion stops under prefers-reduced-motion). Decorative by default: the label next to it carries the
// meaning; pass `label` when the mascot stands alone.
//
// Sound tells the two voice states apart: listening = waves coming IN towards the eyes "(((",
// speaking = waves going OUT of the bubble tail ")))".
import type { ReactNode } from 'react';
import './mascot.css';

export type MascotState = 'idle' | 'listening' | 'speaking' | 'working' | 'done' | 'confused';
export const MASCOT_STATES: readonly MascotState[] = ['idle', 'listening', 'speaking', 'working', 'done', 'confused'];

/** brand = indigo on light; onDark = indigo 300 on the ink navbar; onBrand = white on indigo. */
export type MascotTone = 'brand' | 'onDark' | 'onBrand';

/** A drawn mark, not words: the same in every language. */
const ASK_MARK = '?';

const BODY =
  'M0,52 L0,30 A30,30 0 0 1 50,7.6393 A30,30 0 0 1 100,30 L100,31 C100,65 92,69.4 69,71 C78,63.4 80,59 80,50 ' +
  'L80,30 A10,10 0 0 0 60,30 L60,52 A10,10 0 0 1 40,52 L40,30 A10,10 0 0 0 20,30 L20,52 A10,10 0 0 1 0,52 Z';

/** Where the pupils look, in drawing units (moved with a CSS transform so a state change glides). */
const LOOK: Record<MascotState, { x: number; y: number }> = {
  idle: { x: 1, y: 1 },
  listening: { x: 3, y: -2 },
  speaking: { x: 0, y: 1 },
  working: { x: 0, y: 3 },
  done: { x: 0, y: 0 },
  confused: { x: -1, y: -1 },
};

function Eyes({ s, small }: { s: MascotState; small: boolean }) {
  if (s === 'done') {
    return <path className="mo-mascot__smile" d="M23,13 q7,-9 14,0 M63,13 q7,-9 14,0" />;
  }
  const open = s === 'listening' ? 7.5 : 6.5;
  const left = s === 'confused' ? 5.5 : open;
  const right = s === 'confused' ? 7.5 : open;
  const look = LOOK[s];
  const blinks = s === 'idle' || s === 'speaking';
  return (
    <g className="mo-mascot__eyes">
      <g className={blinks ? 'mo-mascot__lidded mo-mascot__blink' : 'mo-mascot__lidded'}>
        <circle className="mo-mascot__white" cx="30" cy={s === 'confused' ? 11 : 10} r={left} />
        <circle className="mo-mascot__white" cx="70" cy={s === 'confused' ? 9 : 10} r={right} />
        {!small && (
          <g className="mo-mascot__look" style={{ transform: `translate(${look.x}px, ${look.y}px)` }}>
            <circle className="mo-mascot__pupil" cx="30" cy="10" r={left * 0.49} />
            <circle className="mo-mascot__pupil" cx="70" cy="10" r={right * 0.49} />
            <circle className="mo-mascot__shine" cx="28.4" cy="8.4" r="1.1" />
            <circle className="mo-mascot__shine" cx="68.4" cy="8.4" r="1.1" />
          </g>
        )}
      </g>
      {s === 'working' && <path className="mo-mascot__lid" d="M22,5 h16 M62,5 h16" />}
      {s === 'confused' && <path className="mo-mascot__lid" d="M60,-3 l18,-4" />}
    </g>
  );
}

function Extra({ s }: { s: MascotState }): ReactNode {
  switch (s) {
    case 'listening':
      return (
        <g className="mo-mascot__waves mo-mascot__waves--in">
          <path d="M126,10 q-11,21 0,42" />
          <path d="M118,16 q-8,15 0,30" />
          <path d="M111,22 q-5,9 0,18" />
        </g>
      );
    case 'speaking':
      return (
        <g className="mo-mascot__waves mo-mascot__waves--out">
          <path d="M98,58 q6,7 2,15" />
          <path d="M106,52 q9,11 3,25" />
          <path d="M114,46 q12,15 4,35" />
        </g>
      );
    case 'working':
      return (
        <g className="mo-mascot__dots">
          <circle cx="104" cy="66" r="4" />
          <circle cx="115" cy="66" r="4" />
          <circle cx="126" cy="66" r="4" />
        </g>
      );
    case 'done':
      return (
        <g className="mo-mascot__badge mo-mascot__badge--ok">
          <circle cx="112" cy="8" r="13" />
          <path d="M105.5,8.5 l4.5,4.5 l8.5,-9" />
        </g>
      );
    case 'confused':
      return (
        <g className="mo-mascot__badge mo-mascot__badge--ask">
          <circle cx="112" cy="8" r="13" />
          <text x="112" y="15" textAnchor="middle">{ASK_MARK}</text>
        </g>
      );
    default:
      return null;
  }
}

export interface MascotProps {
  s?: MascotState;
  tone?: MascotTone;
  /** Width in px. Under 32 px the pupils are left out; under 56 px the side marks (waves, dots, badge)
   *  too, and the drawing fills the width, so it still reads. */
  size?: number;
  /** Spoken name when the mascot stands alone; without it the svg is hidden from screen readers. */
  label?: string;
  className?: string;
}

export function Mascot({ s = 'idle', tone = 'brand', size = 72, label, className }: MascotProps) {
  const small = size < 32;
  const marks = size >= 56;
  const a11y = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true as const };
  return (
    <svg
      className={className ? `mo-mascot ${className}` : 'mo-mascot'}
      data-s={s}
      data-tone={tone}
      viewBox={marks ? '-6 -14 140 92' : '-2 -2 104 76'}
      width={size}
      focusable="false"
      {...a11y}
    >
      <g className="mo-mascot__figure">
        <path className="mo-mascot__body" d={BODY} />
        <Eyes s={s} small={small} />
      </g>
      {marks && <Extra s={s} />}
    </svg>
  );
}

export interface MascotLineProps {
  s: MascotState;
  /** The message, already translated by the caller ("Facture F-2027-0042 créée"). */
  children: ReactNode;
  tone?: MascotTone;
  className?: string;
}

/**
 * The mascot + one short message: the line that confirms what was done, or asks again calmly.
 * A polite live region, so screen readers announce the message when it changes; the mascot itself is
 * decorative (the message carries the meaning).
 */
export function MascotLine({ s, children, tone = 'brand', className }: MascotLineProps) {
  return (
    <p className={className ? `mo-mascot-line ${className}` : 'mo-mascot-line'} data-s={s} role="status" aria-live="polite">
      <Mascot s={s} tone={tone} size={60} />
      <span className="mo-mascot-line__text">{children}</span>
    </p>
  );
}
