// Morocco's clock, the same on every phone, PC and server (web and api both read it here).
//
// Morocco left UTC+1 for good on 2026-09-20 (IANA tz 2026c). A device with older time-zone data still adds the hour:
// from 23:00 to midnight it takes tomorrow for today, and the server refuses the date (invalid_date). Since the change
// Morocco's clock IS UTC, so a later moment never asks the device about Africa/Casablanca. An earlier one still does:
// old and new data agree on the past (UTC+1, UTC+0 in Ramadan). If Morocco ever changes its clock again, change it here.

/** 2026-09-20 01:00 UTC, when 02:00 (UTC+1) became 01:00 (UTC+0). */
const ON_UTC_SINCE = Date.UTC(2026, 8, 20, 1);

/** Intl.DateTimeFormat on Morocco's clock: `moroccoFormat('fr-MA', { dateStyle: 'long' })(date)`. Keep it to reuse it. */
export function moroccoFormat(locale: string, options: Omit<Intl.DateTimeFormatOptions, 'timeZone'>): (at: Date) => string {
  const made: { [timeZone: string]: Intl.DateTimeFormat } = {};
  return (at) => {
    const timeZone = at.getTime() < ON_UTC_SINCE ? 'Africa/Casablanca' : 'UTC';
    return (made[timeZone] ??= new Intl.DateTimeFormat(locale, { ...options, timeZone })).format(at);
  };
}

const pastDay = moroccoFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' });

/** Morocco's calendar day at a moment, YYYY-MM-DD: today when none is given (the database's app.today()). */
export function moroccoDay(at: Date = new Date()): string {
  return at.getTime() < ON_UTC_SINCE ? pastDay(at) : at.toISOString().slice(0, 10);
}
