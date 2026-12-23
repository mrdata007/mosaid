// A6 (2026-12-21): tiny shared signal so OwnerNotices ("Qui a un rôle d'administrateur") waits
// until the first-login WelcomeDialog closes instead of stacking two pop-ups on top of each other.
import { useSyncExternalStore } from 'react';

let welcomeOpen = false;
const listeners = new Set<() => void>();

export function setWelcomeOpen(open: boolean): void {
  if (welcomeOpen === open) return;
  welcomeOpen = open;
  for (const listener of listeners) listener();
}

export function isWelcomeOpen(): boolean {
  return welcomeOpen;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useWelcomeOpen(): boolean {
  return useSyncExternalStore(subscribe, isWelcomeOpen, isWelcomeOpen);
}
