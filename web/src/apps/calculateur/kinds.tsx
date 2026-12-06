// Calculateur — one picture per line kind (architecture §7: acier, main-d'œuvre, grue, camion, sous-traitant), drawn inline
// in the current colour (theme and dark mode follow), always next to the kind's word or its accessible name: never alone.
import type { ReactNode } from 'react';

export type LineKind = 'material' | 'labour' | 'machine' | 'subcontract' | 'transport' | 'other' | 'percent';

const PATHS: Record<LineKind, ReactNode> = {
  // a steel I-beam
  material: <path d="M5 4h14M5 20h14M12 4v16M8 4v2M16 4v2M8 18v2M16 18v2" />,
  // a worker with a helmet
  labour: (
    <>
      <path d="M7 10a5 5 0 0 1 10 0z" />
      <path d="M6 10h12" />
      <circle cx="12" cy="13.5" r="2.5" />
      <path d="M6 21c0-3 2.7-5 6-5s6 2 6 5" />
    </>
  ),
  // a crane
  machine: <path d="M5 21V5h2v16M3 21h8M6 5l13 3M7 9l12-1M19 8v5M17.5 13h3v2.5h-3z" />,
  // two hands (a partner doing part of the job)
  subcontract: <path d="M2 12l4-4 3 1 3-2 3 2 3-1 4 4M6 8v6l4 4 2-1 2 1 4-4V8M10 13l2 2 2-2" />,
  // a truck
  transport: (
    <>
      <path d="M2 6h12v10H2zM14 9h4l4 3v4h-8" />
      <circle cx="6.5" cy="18" r="2" />
      <circle cx="17.5" cy="18" r="2" />
    </>
  ),
  // a box with three dots
  other: (
    <>
      <rect x="4" y="5" width="16" height="14" rx="2" />
      <path d="M8.5 12h.01M12 12h.01M15.5 12h.01" />
    </>
  ),
  // a percent sign
  percent: (
    <>
      <circle cx="7" cy="7" r="2.5" />
      <circle cx="17" cy="17" r="2.5" />
      <path d="M19 5L5 19" />
    </>
  ),
};

/** The picture of a line kind (decorative: the word or the button's name says the kind). */
export function KindIcon({ kind, className }: { kind: string; className?: string }) {
  const k = (Object.hasOwn(PATHS, kind) ? kind : 'other') as LineKind;
  return (
    <svg className={className ?? 'o-calc-kind__icon'} viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" data-kind={k}>
      {PATHS[k]}
    </svg>
  );
}

/** A send arrow (« À chiffrer »). */
export function SendIcon() {
  return (
    <svg className="o-calc-btn-icon mo-mirror" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 11l18-8-8 18-2-8z" />
    </svg>
  );
}
