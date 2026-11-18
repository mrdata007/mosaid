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

/** `filled`: two bars with solid knobs (the activity view's column toggle, V-01-devis-activity polish). */
export function SlidersIcon({ className, filled }: P & { filled?: boolean }) {
  if (filled)
    return (
      <svg {...base} className={className}>
        <path {...stroke} strokeWidth={2} d="M2 5h12M2 11h12" />
        <rect x="8.5" y="2.2" width="3.4" height="5.6" rx="0.9" fill="currentColor" />
        <rect x="4" y="8.2" width="3.4" height="5.6" rx="0.9" fill="currentColor" />
      </svg>
    );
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
    case 'documents':
      return (
        <svg {...base} className={className}>
          <path {...stroke} d="M1.8 4h4.4l1.5 1.6h6.5v8H1.8zM1.8 4V2.6h4" />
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

/** Arrow to the inline end ("→ Attributs" links of the settings page, V-20). */
export function ArrowRightIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M2.5 8h11M9.5 4l4 4-4 4" />
    </svg>
  );
}

/** Padlock (the order's "Verrouillé" pill, the lock page). */
export function LockIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <rect {...stroke} x="3" y="7" width="10" height="7" rx="1.2" />
      <path {...stroke} d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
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
    // solid cog with a round hole, as the reference's glyph (V-03 / V-04 control panel); our own drawing
    <svg {...base} className={className}>
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M12.99 5.95L15.06 6.57L15.06 9.43L12.99 10.05L12.98 10.08L14.00 11.98L11.98 14.00L10.08 12.98L10.05 12.99L9.43 15.06L6.57 15.06L5.95 12.99L5.92 12.98L4.02 14.00L2.00 11.98L3.02 10.08L3.01 10.05L0.94 9.43L0.94 6.57L3.01 5.95L3.02 5.92L2.00 4.02L4.02 2.00L5.92 3.02L5.95 3.01L6.57 0.94L9.43 0.94L10.05 3.01L10.08 3.02L11.98 2.00L14.00 4.02L12.98 5.92ZM8 5.6A2.4 2.4 0 1 0 8 10.4A2.4 2.4 0 1 0 8 5.6Z"
      />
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
    // solid cloud with the upward arrow cut out, as the reference's save glyph (V-04); our own drawing
    <svg {...base} className={className}>
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M4.5 13h7a3.3 3.3 0 0 0 .5-6.6A4.3 4.3 0 0 0 3.8 5.6 3.7 3.7 0 0 0 4.5 13zM8 6.2L5.4 8.9h1.8V11.6h1.6V8.9h1.8z"
      />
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

export function PaperclipIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M13 7.5l-5.2 5.2a3 3 0 0 1-4.3-4.2l5.6-5.6a2 2 0 0 1 2.9 2.8L6.4 11.3a1 1 0 0 1-1.4-1.4L10 4.9" />
    </svg>
  );
}

export function PencilIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path fill="currentColor" d="M11 2.5l2.5 2.5-7.5 7.5H3.5V10z" />
    </svg>
  );
}

/** A person outline (followers count, catalogue V-03-chatter). */
export function PersonIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <circle {...stroke} cx="8" cy="5.5" r="2.8" />
      <path {...stroke} d="M3 14v-1a5 5 0 0 1 10 0v1z" />
    </svg>
  );
}

/** Joined bars, the bar chart button (catalogue G-19); our own drawing. */
export function BarChartIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path fill="currentColor" d="M2 14V8h3v6zM6.5 14V3h3v11zM11 14V6h3v8z" />
    </svg>
  );
}

export function LineChartIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M2 13l4-5 3 3 5-7" />
    </svg>
  );
}

export function PieChartIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path fill="currentColor" d="M7.2 2.05A6 6 0 1 0 13.95 8.8H7.2z" />
      <path fill="currentColor" d="M8.8 1.2v6h6a6 6 0 0 0-6-6z" />
    </svg>
  );
}

/** Stacked bars (graph "Empilé"). */
export function StackIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path fill="currentColor" d="M2 14V9h4v5zM2 8V5h4v3zM10 14V7h4v7zM10 6V2h4v4z" />
    </svg>
  );
}

/** Sort descending / ascending (graph order buttons). */
export function SortDescIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path fill="currentColor" d="M2 3h12v2H2zM2 7h9v2H2zM2 11h6v2H2z" />
    </svg>
  );
}

export function SortAscIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path fill="currentColor" d="M2 3h6v2H2zM2 7h9v2H2zM2 11h12v2H2z" />
    </svg>
  );
}

/** Swap axes (pivot "Inverser les axes"). */
export function SwapIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M3 5h10l-2.5-2.5M13 11H3l2.5 2.5" />
    </svg>
  );
}

/** Expand all (pivot "Tout déplier"). */
export function ExpandIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />
    </svg>
  );
}

/** Download (pivot "Télécharger le xlsx"). */
export function DownloadIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M8 2.5v8M4.5 7L8 10.5 11.5 7M2.5 13.5h11" />
    </svg>
  );
}

/** Plus / minus in a box (pivot header open / closed). */
export function PlusBoxIcon({ className, minus }: P & { minus?: boolean }) {
  return (
    <svg {...base} className={className}>
      {minus ? (
        <>
          <rect {...stroke} x="2.5" y="2.5" width="11" height="11" rx="1" />
          <path {...stroke} d="M5.5 8h5" />
        </>
      ) : (
        // closed: a filled square with the plus cut out (as the reference's closed header)
        <path fill="currentColor" fillRule="evenodd" d="M3 2h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zm4.25 2.5v2.75H4.5v1.5h2.75v2.75h1.5V8.75h2.75v-1.5H8.75V4.5z" />
      )}
    </svg>
  );
}

/** Sidebar toggle (calendar). */
export function SidebarIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <rect {...stroke} x="2" y="3" width="12" height="10" rx="1" />
      <path {...stroke} d="M10 3v10" />
    </svg>
  );
}

export function SmileIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <circle {...stroke} cx="8" cy="8" r="6" />
      <path {...stroke} d="M5.6 9.6a3 3 0 0 0 4.8 0M6 6.4h0.01M10 6.4h0.01" />
    </svg>
  );
}

/** A delivery truck (smart button "Livraison", catalogue V-03); our own drawing. */
export function TruckIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M1.5 4h8v7h-8zM9.5 6.5h2.8l2.2 2.4V11h-5z" />
      <circle {...stroke} cx="4.5" cy="12" r="1.3" />
      <circle {...stroke} cx="11.5" cy="12" r="1.3" />
    </svg>
  );
}

/** A sheet with a pencil (smart button "Factures", catalogue V-03-invoiced); our own drawing. */
export function InvoiceIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M3 1.8h6.5L12 4.3V9M3 1.8v12.4h5" />
      <path fill="currentColor" d="M13.2 9.3l1.5 1.5-4 4H9.2v-1.5z" />
    </svg>
  );
}

/** A bold plus ("+ Planifier une activité", V-01-devis-activity); our own drawing. */
export function PlusIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} strokeWidth={3} strokeLinecap="butt" d="M8 2v12M2 8h12" />
    </svg>
  );
}

/** A price tag (smart button / card counter "Ventes", contacts.md K-10); our own drawing. */
export function SalesIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M8.6 1.8h5.6v5.6L7.6 14 2 8.4z" />
      <circle fill="currentColor" cx="11.4" cy="4.6" r="1.1" />
    </svg>
  );
}

/** A building (a company's card placeholder, catalogue V-07; never a photo). Our own drawing. */
export function BuildingIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M3 14.5V2.5h7v12M10 6.5h3v8M1.5 14.5h13" />
      <path fill="currentColor" d="M5 4.5h1.2v1.2H5zM7 4.5h1.2v1.2H7zM5 7.5h1.2v1.2H5zM7 7.5h1.2v1.2H7zM5 10.5h1.2v1.2H5zM7 10.5h1.2v1.2H7z" />
    </svg>
  );
}

/** A picture frame (a product without a photo, catalogue V-10 / V-11 placeholder box). Our own drawing. */
export function PictureIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M1.8 3h12.4v10H1.8zM1.8 11l3.6-3.6 2.8 2.8 2-2 4 4" />
      <circle fill="currentColor" cx="10.8" cy="5.6" r="1.1" />
    </svg>
  );
}

/** A camera with a plus (the empty picture box of a record, catalogue V-11). Our own drawing. */
export function CameraPlusIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M1.8 4.6h2.6L5.6 3h3.6l1.2 1.6h1.6v3M8 12.6H1.8v-8" />
      <circle {...stroke} cx="7.2" cy="8.4" r="2.2" />
      <path {...stroke} d="M12 9.4v4.4M9.8 11.6h4.4" />
    </svg>
  );
}

/** Two opposite arrows (smart button "Entrée / Sortie", catalogue V-11). Our own drawing. */
export function InOutIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M2 5h11M10.5 2.5L13 5l-2.5 2.5M14 11H3M5.5 8.5L3 11l2.5 2.5" />
    </svg>
  );
}

/** A flask (smart button "Nomenclature", catalogue V-11). Our own drawing. */
export function FlaskIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M6 1.8h4M6.8 1.8v4.4L2.6 13.4a.8.8 0 0 0 .7 1.2h9.4a.8.8 0 0 0 .7-1.2L9.2 6.2V1.8" />
    </svg>
  );
}

/** A document with a folded corner and "PDF" band (e-mail attachment card, V-03-email); our own drawing. */
export function PdfFileIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M3.5 1.8h6l3 3v9.4h-9z" />
      <path {...stroke} d="M9.5 1.8v3h3" />
      <path fill="currentColor" d="M2 8.5h10v4H2z" />
    </svg>
  );
}

/** A cloud with an up arrow ("Enregistrer le modèle", V-03-email); our own drawing. */
export function CloudUpIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M4.5 12.5H4a3 3 0 0 1-.4-6 4 4 0 0 1 7.8-.6A3.2 3.2 0 0 1 12 12.5h-.5M8 13.8V8.5M6 10.3l2-2 2 2" />
    </svg>
  );
}
