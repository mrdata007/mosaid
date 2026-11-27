// Spec R12 / acceptance 8: Morocco is UTC+0 since 2026-09-20. A runtime whose time-zone data is older shows wrong
// times and wrong J-n; the worker refuses to start unless Casablanca's offset on 2026-12-01 is 0 here AND in the
// database (notice_reader.tz_ok()). The Python service has the same check (services/procurement-intelligence).

/** Casablanca's UTC offset in minutes at `at`, as this runtime's time-zone data says. */
export function casablancaOffsetMinutes(at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Casablanca', timeZoneName: 'longOffset' }).formatToParts(at);
  const name = parts.find((p) => p.type === 'timeZoneName')?.value ?? '';
  const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(name);
  if (!m) return 0; // "GMT" alone = +00:00
  const v = Number(m[2]) * 60 + Number(m[3] ?? 0);
  return m[1] === '-' ? -v : v;
}

/** True when this runtime knows the 2026-09-20 change (offset 0 on 2026-12-01 at noon UTC). */
export function nodeTzOk(offset: (at: Date) => number = casablancaOffsetMinutes): boolean {
  return offset(new Date('2026-12-01T12:00:00Z')) === 0;
}
