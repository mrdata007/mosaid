// A runtime whose time-zone data is older than tz 2026c: after 2026-09-20 it still puts Morocco at UTC+1 (a phone or PC
// without the update, Node 24.13). Shared by the contract, web and api tests, so it needs no test library.

/** Swaps Intl.DateTimeFormat for the old one; the answer puts the real one back. */
export function oldMoroccoZoneData(): () => void {
  const real = Intl.DateTimeFormat;
  class Old extends real {
    constructor(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
      super(locales, options?.timeZone === 'Africa/Casablanca' ? { ...options, timeZone: 'Etc/GMT-1' } : options);
    }
  }
  Intl.DateTimeFormat = Old as typeof Intl.DateTimeFormat;
  return () => {
    Intl.DateTimeFormat = real;
  };
}
