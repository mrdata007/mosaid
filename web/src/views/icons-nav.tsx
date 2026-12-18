// The line icons of the first load (navbar menus, app header, not-found and plan pages), split out of icons.tsx
// (bundle budget, W10b-8): icons.tsx re-exports them, so its other icons load with the views only.
import { base, stroke, type P } from './icons-shell';

export function GridIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      {[2.5, 8, 13.5].flatMap((y) => [2.5, 8, 13.5].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.5" fill="currentColor" />))}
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

export function ListViewIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M5 4h9M5 8h9M5 12h9M2 4h.01M2 8h.01M2 12h.01" />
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

export function ArrowRightIcon({ className }: P) {
  return (
    <svg {...base} className={`mo-mirror ${className ?? ''}`}>
      <path {...stroke} d="M2.5 8h11M9.5 4l4 4-4 4" />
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

export function PersonIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <circle {...stroke} cx="8" cy="5.5" r="2.8" />
      <path {...stroke} d="M3 14v-1a5 5 0 0 1 10 0v1z" />
    </svg>
  );
}

export function BarChartIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path fill="currentColor" d="M2 14V8h3v6zM6.5 14V3h3v11zM11 14V6h3v8z" />
    </svg>
  );
}

export function StackIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path fill="currentColor" d="M2 14V9h4v5zM2 8V5h4v3zM10 14V7h4v7zM10 6V2h4v4z" />
    </svg>
  );
}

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

export function TruckIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M1.5 4h8v7h-8zM9.5 6.5h2.8l2.2 2.4V11h-5z" />
      <circle {...stroke} cx="4.5" cy="12" r="1.3" />
      <circle {...stroke} cx="11.5" cy="12" r="1.3" />
    </svg>
  );
}

export function InvoiceIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M3 1.8h6.5L12 4.3V9M3 1.8v12.4h5" />
      <path fill="currentColor" d="M13.2 9.3l1.5 1.5-4 4H9.2v-1.5z" />
    </svg>
  );
}

export function BuildingIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M3 14.5V2.5h7v12M10 6.5h3v8M1.5 14.5h13" />
      <path fill="currentColor" d="M5 4.5h1.2v1.2H5zM7 4.5h1.2v1.2H7zM5 7.5h1.2v1.2H5zM7 7.5h1.2v1.2H7zM5 10.5h1.2v1.2H5zM7 10.5h1.2v1.2H7z" />
    </svg>
  );
}

export function InOutIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M2 5h11M10.5 2.5L13 5l-2.5 2.5M14 11H3M5.5 8.5L3 11l2.5 2.5" />
    </svg>
  );
}

export function PhoneIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <rect {...stroke} x="4.5" y="1.5" width="7" height="13" rx="1.5" />
      <path {...stroke} d="M7 12h2" />
    </svg>
  );
}
