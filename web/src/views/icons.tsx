// Our own line icons (drawn here, 16-unit grid, stroke = currentColor). No icon of the reference ERP is
// copied; the shapes follow common public conventions (grid, chevron, close, magnifier, ...).
import type { AppIcon } from '../apps/registry';

type P = { className?: string };
const base = { viewBox: '0 0 16 16', 'aria-hidden': true, focusable: false } as const;
const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

/** The Mosaid mark (the "m" with its speech-bubble tail, brand/logo), drawn in currentColor. */
export function MosaidMark({ className }: P) {
  return (
    <svg viewBox="0 0 100 72" aria-hidden="true" focusable="false" className={className}>
      <path
        fill="currentColor"
        d="M0 52V30a30 30 0 0 1 50-22.36A30 30 0 0 1 100 30v1c0 34-8 38.4-31 40 9-7.6 11-12 11-21V30a10 10 0 0 0-20 0v22a10 10 0 0 1-20 0V30a10 10 0 0 0-20 0v22a10 10 0 0 1-20 0z"
      />
    </svg>
  );
}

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

/** Generic tile icon for catalogued apps not built yet (replica build stubs). */
export function StubAppIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <rect {...stroke} x="2.5" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect {...stroke} x="9" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect {...stroke} x="2.5" y="9" width="4.5" height="4.5" rx="1" />
      <rect {...stroke} x="9" y="9" width="4.5" height="4.5" rx="1" />
    </svg>
  );
}

export function CalendarViewIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <rect {...stroke} x="2" y="3" width="12" height="11" rx="1" />
      <path {...stroke} d="M2 6.5h12M5 1.5v3M11 1.5v3" />
    </svg>
  );
}

export function PivotViewIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <rect {...stroke} x="2" y="2" width="12" height="12" rx="1" />
      <path {...stroke} d="M2 6h12M6 2v12" />
    </svg>
  );
}

export function GraphViewIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M2 14h12M3.5 11l3-4 3 2 4-5.5" />
    </svg>
  );
}

export function ClockIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <circle {...stroke} cx="8" cy="8" r="6" />
      <path {...stroke} d="M8 4.5V8l2.5 1.5" />
    </svg>
  );
}

export function ChatIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M2.5 3.5h11v7.5H7l-3 2.5V11H2.5z" />
    </svg>
  );
}

export function GearIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <circle {...stroke} cx="8" cy="8" r="2.2" />
      <path {...stroke} d="M8 1.8v1.8M8 12.4v1.8M1.8 8h1.8M12.4 8h1.8M3.6 3.6l1.3 1.3M11.1 11.1l1.3 1.3M3.6 12.4l1.3-1.3M11.1 4.9l1.3-1.3" />
    </svg>
  );
}

export function PrintIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M4.5 6V2.5h7V6M4.5 11.5h-2v-5h11v5h-2M4.5 9.5h7v4h-7z" />
    </svg>
  );
}

export function ExportIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M8 10.5V2.5M5 5.5l3-3 3 3M2.5 10v3.5h11V10" />
    </svg>
  );
}

export function CopyIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <rect {...stroke} x="5.5" y="5.5" width="8" height="8" rx="1" />
      <path {...stroke} d="M10.5 5.5v-3h-8v8h3" />
    </svg>
  );
}

export function TrashIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M2.5 4.5h11M6 4.5V2.5h4v2M4 4.5l.7 9h6.6l.7-9" />
    </svg>
  );
}

export function ViewIcon({ view, className }: P & { view: string }) {
  switch (view) {
    case 'kanban':
      return <KanbanViewIcon className={className} />;
    case 'calendar':
      return <CalendarViewIcon className={className} />;
    case 'pivot':
      return <PivotViewIcon className={className} />;
    case 'graph':
      return <GraphViewIcon className={className} />;
    case 'activity':
      return <ClockIcon className={className} />;
    default:
      return <ListViewIcon className={className} />;
  }
}

export function MenuIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M2.5 4h11M2.5 8h11M2.5 12h11" />
    </svg>
  );
}

export function SaveIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M4.5 12.5h7a3 3 0 0 0 .4-6A4 4 0 0 0 4.2 5.8 3.4 3.4 0 0 0 4.5 12.5z" />
      <path {...stroke} d="M8 7v4M6.4 9.4L8 11l1.6-1.6" />
    </svg>
  );
}

export function RefreshIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M3 8a5 5 0 1 0 1.6-3.7M3 2.5v3h3" />
    </svg>
  );
}
