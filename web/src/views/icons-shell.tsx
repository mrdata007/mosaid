// The icons of the first load (navbar, app grid, plan strip, sign-in), apart from views/icons.tsx so the many view
// icons load with the views (bundle budget, W10b-8). views/icons.tsx re-exports these: import from either.
import type { AppIcon } from '../apps/registry';

export type P = { className?: string };
export const base = { viewBox: '0 0 16 16', 'aria-hidden': true, focusable: false } as const;
export const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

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

export function ClockIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <circle {...stroke} cx="8" cy="8" r="6" />
      <path {...stroke} d="M8 4.5V8l2.5 1.5" />
    </svg>
  );
}

/** Bell (0156: the systray notices of the owner and the admins). */
export function BellIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M4 11.5V7.5a4 4 0 0 1 8 0v4l1 1H3z" />
      <path {...stroke} d="M6.5 14a1.5 1.5 0 0 0 3 0" />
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

/** An eye (sign-in: show the password). */
export function EyeIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z" />
      <circle {...stroke} cx="8" cy="8" r="2" />
    </svg>
  );
}

/** The same eye struck through (sign-in: the password is shown, press to hide it). */
export function EyeOffIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z" />
      <circle {...stroke} cx="8" cy="8" r="2" />
      <path {...stroke} d="M2.5 2.5l11 11" />
    </svg>
  );
}

// Sign-in side panel: the module drawings of mosaid.ma (landing/index.html symbols), same 24 grid and round line.
const line24 = { viewBox: '0 0 24 24', 'aria-hidden': true, focusable: false } as const;
const lineStroke = { ...stroke, strokeWidth: 1.8 } as const;

export function LedgerIcon({ className }: P) {
  return (
    <svg {...line24} className={className}>
      <path {...lineStroke} d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z" />
      <path {...lineStroke} d="M4 19V5M8 7h7M8 11h7" />
    </svg>
  );
}

export function BoxIcon({ className }: P) {
  return (
    <svg {...line24} className={className}>
      <path {...lineStroke} d="M3 7.5 12 3l9 4.5v9L12 21l-9-4.5z" />
      <path {...lineStroke} d="M3 7.5 12 12l9-4.5M12 12v9" />
    </svg>
  );
}

export function TableIcon({ className }: P) {
  return (
    <svg {...line24} className={className}>
      <rect {...lineStroke} x="3.5" y="4.5" width="17" height="15" rx="2" />
      <path {...lineStroke} d="M3.5 9.5h17M3.5 14.5h17M9.5 4.5v15" />
    </svg>
  );
}

export function ColumnsIcon({ className }: P) {
  return (
    <svg {...line24} className={className}>
      <path {...lineStroke} d="M3 9 12 4l9 5M5 9v8M9.5 9v8M14.5 9v8M19 9v8M3 20h18" />
    </svg>
  );
}

export function HelmetIcon({ className }: P) {
  return (
    <svg {...line24} className={className}>
      <path {...lineStroke} d="M4 16a8 8 0 0 1 16 0" />
      <path {...lineStroke} d="M2.5 16h19v2.5h-19zM10 8.5V6h4v2.5" />
    </svg>
  );
}

export function GearIcon({ className }: P) {
  return (
    <svg {...line24} className={className}>
      <circle {...lineStroke} cx="12" cy="12" r="3.2" />
      <path {...lineStroke} d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" />
    </svg>
  );
}

export function PhoneIcon({ className }: P) {
  return (
    <svg {...line24} className={className}>
      <rect {...lineStroke} x="7" y="2.5" width="10" height="19" rx="2.5" />
      <path {...lineStroke} d="M11 18.5h2" />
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

export function MenuIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M2.5 4h11M2.5 8h11M2.5 12h11" />
    </svg>
  );
}
