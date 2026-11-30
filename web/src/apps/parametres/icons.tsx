// Our own line icons of the Paramètres sections (16-unit grid, currentColor, the views' icon style). Every
// sidebar row also says its word: the icon helps, it never replaces the text.
import { base, stroke, type P } from '../../views/icons-shell';

/** A key (Récupération du compte). */
export function KeyIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <circle {...stroke} cx="5" cy="8" r="2.8" />
      <path {...stroke} d="M7.8 8h6.4M11.6 8v2.4M14.2 8v1.8" />
    </svg>
  );
}

/** A globe (Ma langue). */
export function GlobeIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <circle {...stroke} cx="8" cy="8" r="6" />
      <path {...stroke} d="M2 8h12M8 2c1.8 1.7 2.7 3.7 2.7 6S9.8 12.3 8 14M8 2C6.2 3.7 5.3 5.7 5.3 8s.9 4.3 2.7 6" />
    </svg>
  );
}

/** A microphone (Voix). */
export function MicIcon({ className }: P) {
  return (
    <svg {...base} className={className}>
      <rect {...stroke} x="6" y="1.8" width="4" height="7.4" rx="2" />
      <path {...stroke} d="M3.8 7.8a4.2 4.2 0 0 0 8.4 0M8 12v2.2M5.8 14.2h4.4" />
    </svg>
  );
}
