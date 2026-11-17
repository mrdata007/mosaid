// The five status shapes (DESIGN-SYSTEM / tokens v0.3): done = circle, watch = triangle,
// late = square, in progress = loop, draft = two-tone document. Colours live in shape.css.
// Decorative: the label next to it carries the meaning for screen readers.
import './shape.css';

export type Status = 'ok' | 'warn' | 'danger' | 'info' | 'draft';
export const STATUSES: readonly Status[] = ['ok', 'warn', 'danger', 'info', 'draft'];

function Paths({ s }: { s: Status }) {
  switch (s) {
    case 'ok':
      return <circle cx="8" cy="8" r="6" />;
    case 'warn':
      return <path d="M8 1.6 15 14.4H1z" />;
    case 'danger':
      return <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" />;
    case 'info':
      return (
        <>
          <path d="M13.6 8.6a5.6 5.6 0 0 1-9.9 3M2.4 7.4a5.6 5.6 0 0 1 9.9-3" />
          <path d="M12.6 1.4v3.2H9.4M3.4 14.6v-3.2h3.2" />
        </>
      );
    case 'draft':
      return (
        <>
          <path className="mo-shape__body" d="M3 1.2h6.2L13 5v9.8H3z" />
          <path className="mo-shape__lines" d="M9 1.4V5.2h3.8M5.6 8.4h4.8M5.6 11.2h4.8" />
        </>
      );
  }
}

export function Shape({ s, className }: { s: Status; className?: string }) {
  return (
    <svg className={className ? `mo-shape ${className}` : 'mo-shape'} data-s={s} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <Paths s={s} />
    </svg>
  );
}
