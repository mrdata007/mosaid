// "Installer Mosaid sur le téléphone": which phone and browser this is (to show the right steps first), whether the
// app already runs installed, the browser's own install prompt (Android / Chromium: beforeinstallprompt), and the
// remembered "Fermer" of the Accueil card. Pure browser checks, safe in jsdom.
import { useSyncExternalStore } from 'react';
import { isBooleanPref, readPref, writePref } from '../lib/prefs';
import { isStandalone } from './platform';

export type InstallDevice = 'ios-safari' | 'ios-other' | 'samsung' | 'android-chrome' | 'android-other' | 'desktop';
export type InstallTab = 'desktop' | 'iphone' | 'android' | 'samsung';

export const INSTALL_PATH = '/installer';


interface NavInfo {
  userAgent: string;
  platform?: string;
  maxTouchPoints?: number;
}

const navInfo = (): NavInfo =>
  typeof navigator === 'undefined' ? { userAgent: '' } : { userAgent: navigator.userAgent ?? '', platform: navigator.platform, maxTouchPoints: navigator.maxTouchPoints };

function isIosDevice({ userAgent, platform, maxTouchPoints }: NavInfo): boolean {
  if (/Android/i.test(userAgent)) return false;
  if (/iPhone|iPad|iPod/i.test(userAgent)) return true;
  return platform === 'MacIntel' && (maxTouchPoints ?? 0) > 1; // iPadOS asks for the desktop site
}

export function detectInstallDevice(nav: NavInfo = navInfo()): InstallDevice {
  const ua = nav.userAgent;
  if (isIosDevice(nav)) {
    // Chrome, Firefox, Edge, Opera, the Google app and in-app browsers cannot add to the home screen on iOS
    return /CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|GSA\/|FBAN|FBAV|Instagram|Line\//i.test(ua) ? 'ios-other' : 'ios-safari';
  }
  if (/Android/i.test(ua)) {
    if (/SamsungBrowser/i.test(ua)) return 'samsung';
    if (/Chrome\//i.test(ua) && !/EdgA|OPR\/|Firefox|DuckDuckGo|Vivaldi/i.test(ua)) return 'android-chrome';
    return 'android-other';
  }
  return 'desktop';
}

/** The steps shown first for this device (the person can switch to the others). */
export function installTabFor(device: InstallDevice): InstallTab {
  if (device === 'ios-safari' || device === 'ios-other') return 'iphone';
  if (device === 'samsung') return 'samsung';
  if (device === 'desktop') return 'desktop';
  return 'android';
}

/** A phone (not a tablet, not a computer): the Accueil card is for phones only. */
export function isPhone(nav: NavInfo = navInfo()): boolean {
  const ua = nav.userAgent;
  return /iPhone|iPod/i.test(ua) || (/Android/i.test(ua) && /Mobile/i.test(ua));
}

export function isCardDismissed(): boolean {
  return readPref(`install.card.noticeSeen`, false, isBooleanPref);
}

export function dismissCard(): void {
  writePref(`install.card.noticeSeen`, true);
}

/** The Accueil card: on a phone, not already installed, not closed before. */
export function showsInstallCard(): boolean {
  return isPhone() && !isStandalone() && !isCardDismissed();
}

// --- the browser's install prompt -------------------------------------------------------------------------------

export interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: InstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

/** Registered once at start-up (main.tsx): the event can fire before the guide page is opened. */
export function captureInstallPrompt(target: Pick<Window, 'addEventListener'> = window): void {
  target.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // keep it for our own button
    deferred = e as InstallPromptEvent;
    notify();
  });
  target.addEventListener('appinstalled', () => {
    deferred = null;
    installed = true;
    notify();
  });
}

export function resetInstallPromptForTests(): void {
  deferred = null;
  installed = false;
  notify();
}

export async function runInstallPrompt(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const event = deferred;
  if (!event) return 'unavailable';
  deferred = null; // one use only
  notify();
  try {
    await event.prompt();
    const choice = await event.userChoice;
    if (choice.outcome === 'accepted') {
      installed = true;
      notify();
    }
    return choice.outcome;
  } catch {
    return 'unavailable';
  }
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useInstallPrompt(): { canPrompt: boolean; installed: boolean; prompt: () => Promise<'accepted' | 'dismissed' | 'unavailable'> } {
  const canPrompt = useSyncExternalStore(subscribe, () => deferred !== null, () => false);
  const done = useSyncExternalStore(subscribe, () => installed, () => false);
  return { canPrompt, installed: done, prompt: runInstallPrompt };
}
