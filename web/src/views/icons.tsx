// Our own line icons (drawn here, 16-unit grid, stroke = currentColor). No icon of the reference ERP is
// copied; the shapes follow common public conventions (grid, chevron, close, magnifier, ...).
import type { AppIcon } from '../apps/registry';

type P = { className?: string };
const base = { viewBox: '0 0 16 16', 'aria-hidden': true, focusable: false } as const;
const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

export function GridIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      {[2.5, 8, 13.5].flatMap((y) => [2.5, 8, 13.5].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.5" fill="currentColor" />))}
    </svg>
  );
}

export function CloseIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

export function ChevronIcon({ className }: P) {
  return (
    <svg {...base} className={`mo-mirror ${className ?? ''}`}>
      <path {...stroke} d="M6 3.5l4.5 4.5L6 12.5" />
    </svg>
  );
}

export function CaretDownIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path fill="currentColor" d="M4 6h8l-4 5z" />
    </svg>
  );
}

export function SearchIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <circle {...stroke} cx="7" cy="7" r="4.5" />
      <path {...stroke} d="M10.5 10.5L14 14" />
    </svg>
  );
}

export function FilterIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path fill="currentColor" d="M2 3h12l-4.6 5.4V13l-2.8 1.2V8.4z" />
    </svg>
  );
}

export function LayersIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M8 2l6 3-6 3-6-3zM2 8l6 3 6-3M2 11l6 3 6-3" />
    </svg>
  );
}

export function StarIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z" />
    </svg>
  );
}

export function CheckIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M3.5 8.5l3 3 6-7" />
    </svg>
  );
}

export function SlidersIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M2 4h12M2 8h12M2 12h12" />
      <circle cx="5" cy="4" r="1.6" fill="currentColor" />
      <circle cx="11" cy="8" r="1.6" fill="currentColor" />
      <circle cx="7" cy="12" r="1.6" fill="currentColor" />
    </svg>
  );
}

export function ListViewIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M5 4h9M5 8h9M5 12h9M2 4h.01M2 8h.01M2 12h.01" />
    </svg>
  );
}

export function KanbanViewIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <rect {...stroke} x="2" y="2.5" width="5" height="11" rx="1" />
      <rect {...stroke} x="9" y="2.5" width="5" height="7" rx="1" />
    </svg>
  );
}

export function AppGlyph({ icon, className }: P & { icon: AppIcon }) {
  switch (icon) {
    case 'sales':
      return (
        <svg {...base} className={className}>
          <path {...stroke} d="M2 2.5h6.2l5.8 5.8-5.7 5.7L2.5 8.2z" />
          <circle cx="5.3" cy="5.6" r="1.2" fill="currentColor" />
        </svg>
      );
    case 'purchases':
      return (
        <svg {...base} className={className}>
          <path {...stroke} d="M1.5 2.5h2l1.6 7.5h7.4l1.5-5.5H4.2" />
          <circle cx="6" cy="13" r="1.1" fill="currentColor" />
          <circle cx="11.5" cy="13" r="1.1" fill="currentColor" />
        </svg>
      );
    case 'stock':
      return (
        <svg {...base} className={className}>
          <path {...stroke} d="M2 5l6-3 6 3v6.5l-6 3-6-3zM2 5l6 3 6-3M8 8v6.5" />
        </svg>
      );
    case 'settings':
      return (
        <svg {...base} className={className}>
          <circle {...stroke} cx="8" cy="8" r="2.4" />
          <path {...stroke} d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" />
        </svg>
      );
  }
}
