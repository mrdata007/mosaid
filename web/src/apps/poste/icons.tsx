// Our own line icons of the Poste de travail buttons (16-unit grid, currentColor, the views' icon style). Every
// button also says its word: the icon helps, it never replaces the text.
import { base, stroke, type P } from '../../views/icons-shell';

export function PlayIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path fill="currentColor" d="M5 3.2v9.6a.6.6 0 0 0 .9.5l7.6-4.8a.6.6 0 0 0 0-1L5.9 2.7a.6.6 0 0 0-.9.5z" />
    </svg>
  );
}

export function PauseIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <rect x="3.5" y="3" width="3" height="10" rx=".6" fill="currentColor" />
      <rect x="9.5" y="3" width="3" height="10" rx=".6" fill="currentColor" />
    </svg>
  );
}

export function DoneIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} strokeWidth={2.2} d="M2.5 8.5l3.5 3.5 7.5-8" />
    </svg>
  );
}

export function ResumeIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M13 8a5 5 0 1 1-1.5-3.6" />
      <path fill="currentColor" d="M13.6 1.8v4.1H9.5z" />
    </svg>
  );
}

export function BoxIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M2.5 5L8 2.5 13.5 5v6L8 13.5 2.5 11z" />
      <path {...stroke} d="M2.5 5L8 7.5 13.5 5M8 7.5v6" />
    </svg>
  );
}

export function BackIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M13 8H3.5M7.5 4L3.5 8l4 4" />
    </svg>
  );
}

export function EraseIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M5.5 3.5h8v9h-8L1.8 8z" />
      <path {...stroke} d="M8 6l3 4M11 6l-3 4" />
    </svg>
  );
}

export function SwapPersonIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <circle {...stroke} cx="6" cy="5" r="2.5" />
      <path {...stroke} d="M1.5 13.5c.5-2.5 2.3-4 4.5-4s4 1.5 4.5 4" />
      <path {...stroke} d="M11.5 3.5h3M13 2v3" />
    </svg>
  );
}

export function ReturnIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <path {...stroke} d="M3 6.5h7a3.5 3.5 0 0 1 0 7H6" />
      <path {...stroke} d="M6 3.5l-3 3 3 3" />
    </svg>
  );
}
