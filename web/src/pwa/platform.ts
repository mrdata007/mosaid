// Runtime platform and display-mode detection for the installable web app (PWA).
// Pure browser feature/UA checks; safe in SSR/jsdom.

interface StandaloneNavigator extends Navigator {
  standalone?: boolean;
}

/** True when running as an installed standalone web app (Android/desktop PWA or iOS Home Screen). */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches) {
    return true;
  }
  const nav = window.navigator as StandaloneNavigator | undefined;
  return nav?.standalone === true;
}

/** True on iPhone, iPad (including desktop-class iPadOS Safari), or iPod. */
export function isIos(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent ?? '';
  if (/Android/i.test(ua)) return false;
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  return navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1;
}
