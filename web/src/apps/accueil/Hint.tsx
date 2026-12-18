// The page's small "i": the details of a card behind a native disclosure (Tab to reach it, Enter or Space to open,
// Escape to close and come back to the button), the same pattern and styles as the chart note (SalesPanel PlotNote,
// .o-accueil__info). One wrapper so the shared InfoHint can replace it here in one line once it lands on main.
import { useRef, type ReactNode } from 'react';

export function Hint({ label, children }: { label: string; children: ReactNode }) {
  const box = useRef<HTMLDetailsElement>(null);
  return (
    <details
      ref={box}
      className="o-accueil__info o-home-hint"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !box.current?.open) return;
        e.stopPropagation();
        box.current.open = false;
        box.current.querySelector('summary')?.focus();
      }}
    >
      <summary aria-label={label} title={label}>
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
          <circle cx="8" cy="8" r="6.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <rect x="7.25" y="7" width="1.5" height="4.5" rx="0.75" fill="currentColor" />
          <circle cx="8" cy="4.9" r="0.95" fill="currentColor" />
        </svg>
      </summary>
      <div role="note">{children}</div>
    </details>
  );
}
