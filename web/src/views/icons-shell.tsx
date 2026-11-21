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

export function AppGlyph({ icon, appId, className }: P & { icon: AppIcon; appId?: string }) {
  switch (appId) {
    case 'accueil':
      return (
        <svg {...base} className={className}>
          <rect {...stroke} x="2" y="2" width="5" height="5" rx="1.2" />
          <rect {...stroke} x="9" y="2" width="5" height="3.5" rx="1.2" />
          <rect {...stroke} x="9" y="7.5" width="5" height="6.5" rx="1.2" />
          <rect {...stroke} x="2" y="9" width="5" height="5" rx="1.2" />
        </svg>
      );
    case 'crm':
      return (
        <svg {...base} className={className}>
          <circle {...stroke} cx="8" cy="8" r="5.8" />
          <circle {...stroke} cx="8" cy="8" r="2.6" />
          <circle cx="8" cy="8" r="0.9" fill="currentColor" />
        </svg>
      );
    case 'projet':
      return (
        <svg {...base} className={className}>
          <rect {...stroke} x="2" y="2.5" width="12" height="11" rx="1.5" />
          <path {...stroke} d="M6 2.5v11M10 2.5v7.5" />
        </svg>
      );
    case 'marches':
      return (
        <svg {...base} className={className}>
          <path {...stroke} d="M3.5 2h6l3 3v9h-9z" />
          <path {...stroke} d="M9.5 2v3h3M5.8 8.2h4.4M5.8 11h2.8" />
          <circle {...stroke} cx="10.8" cy="11.2" r="1.4" />
        </svg>
      );
    case 'chantiers':
      return (
        <svg {...base} className={className}>
          <path {...stroke} d="M2 13.5h12M3.5 13.5V6l4.5-3.5L12.5 6v7.5" />
          <path {...stroke} d="M6.5 13.5V9.5h3v4" />
        </svg>
      );
    case 'employes':
      return (
        <svg {...base} className={className}>
          <circle {...stroke} cx="6.2" cy="5.2" r="2.2" />
          <path {...stroke} d="M2 13.2a4.2 4.2 0 0 1 8.4 0" />
          <circle {...stroke} cx="11.6" cy="5.8" r="1.6" />
          <path {...stroke} d="M11 9.5a3 3 0 0 1 3 3.2" />
        </svg>
      );
    case 'pointage':
      return (
        <svg {...base} className={className}>
          <circle {...stroke} cx="8" cy="8.2" r="5.6" />
          <path {...stroke} d="M8 5.2v3l2 1.4M6 1.8h4" />
        </svg>
      );
    case 'verification':
      return (
        <svg {...base} className={className}>
          <path {...stroke} d="M8 1.8l5 2v4.2c0 3.2-2.1 5.4-5 6.3-2.9-.9-5-3.1-5-6.3V3.8z" />
          <path {...stroke} d="M5.8 8.2l1.6 1.6 3-3.2" />
        </svg>
      );
    case 'inbox':
      return (
        <svg {...base} className={className}>
          <rect {...stroke} x="2" y="3" width="12" height="10" rx="1.6" />
          <path {...stroke} d="M2.5 4.2L8 8.4l5.5-4.2" />
        </svg>
      );
    case 'fabrication':
      return (
        <svg {...base} className={className}>
          <path {...stroke} d="M2 13.5V7l4 2.5V7l4 2.5V5.5h4v8z" />
        </svg>
      );
    case 'poste':
      return (
        <svg {...base} className={className}>
          <rect {...stroke} x="2" y="2.5" width="12" height="8.5" rx="1.4" />
          <path {...stroke} d="M5.5 13.5h5M8 11v2.5" />
        </svg>
      );
  }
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

export function KpiCashIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <rect {...stroke} x="2" y="3.5" width="12" height="9" rx="1.6" />
      <circle {...stroke} cx="8" cy="8" r="2" />
      <path {...stroke} d="M4.2 6v4M11.8 6v4" />
    </svg>
  );
}

export function KpiInvoiceIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M3.5 2h9v12l-2.2-1.4L8 14l-2.3-1.4L3.5 14z" />
      <path {...stroke} d="M5.8 5.5h4.4M5.8 8.3h3.2" />
    </svg>
  );
}

export function KpiBillIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M2 5.5h12v7a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12.5z" />
      <path {...stroke} d="M2 5.5l1.5-3h9l1.5 3M6 8.8h4" />
    </svg>
  );
}

export function ArrowUpIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M8 12.5V3.5M4 7.5L8 3.5l4 4" />
    </svg>
  );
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

/** 3x3 app grid icon for the always-reachable Home button in the top bar. */
export function HomeGridIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <rect x="2" y="2" width="3" height="3" rx="0.8" fill="currentColor" />
      <rect x="6.5" y="2" width="3" height="3" rx="0.8" fill="currentColor" />
      <rect x="11" y="2" width="3" height="3" rx="0.8" fill="currentColor" />
      <rect x="2" y="6.5" width="3" height="3" rx="0.8" fill="currentColor" />
      <rect x="6.5" y="6.5" width="3" height="3" rx="0.8" fill="currentColor" />
      <rect x="11" y="6.5" width="3" height="3" rx="0.8" fill="currentColor" />
      <rect x="2" y="11" width="3" height="3" rx="0.8" fill="currentColor" />
      <rect x="6.5" y="11" width="3" height="3" rx="0.8" fill="currentColor" />
      <rect x="11" y="11" width="3" height="3" rx="0.8" fill="currentColor" />
    </svg>
  );
}

/** Back arrow (flips automatically in RTL via .mo-mirror). */
export function BackArrowIcon({ className }: P) {
  return (
    <svg {...base} className={`mo-mirror ${className ?? ''}`}>
      <path {...stroke} d="M13 8H3.5M7.5 3.5L3 8l4.5 4.5" />
    </svg>
  );
}

/** Search magnifier for the top bar and home quick-search bar. */
export function SearchShellIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <circle {...stroke} cx="7.2" cy="7.2" r="4.6" />
      <path {...stroke} d="M10.8 10.8L14 14" />
    </svg>
  );
}

/** Plus icon for primary "+ Nouveau" actions (low-literacy friendly). */
export function PlusIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M8 3v10M3 8h10" />
    </svg>
  );
}

/** Checkmark icon for primary confirm/save actions. */
export function CheckIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M3 8.5l3.2 3.2L13 4.5" />
    </svg>
  );
}

export function SunIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <circle {...stroke} cx="8" cy="8" r="3" />
      <path {...stroke} d="M8 1.8v1.5M8 12.7v1.5M1.8 8h1.5M12.7 8h1.5M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1" />
    </svg>
  );
}

export function MoonIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M13 9.8A5.5 5.5 0 0 1 6.2 3a5.5 5.5 0 1 0 6.8 6.8z" />
    </svg>
  );
}

