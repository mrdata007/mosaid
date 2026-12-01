// Reference days for tests: always the DATABASE's business day (app.today(), Africa/Casablanca), never the
// machine clock. new Date() is the laptop's local time (or UTC on CI) and disagrees with the database for about an
// hour around midnight, on month and year boundaries, and whenever the time-zone data differ.
import type { TestDb } from '../../src/testing.js';

/** The database's today as YYYY-MM-DD. */
export async function dbToday(t: Pick<TestDb, 'asAdmin'>): Promise<string> {
  return (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
}

/** Calendar shift of a YYYY-MM-DD day (pure date arithmetic, no clock). */
export function shiftDay(iso: string, delta: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + delta * 86_400_000).toISOString().slice(0, 10);
}

/** The database's current year and month. */
export async function dbYearMonth(t: Pick<TestDb, 'asAdmin'>): Promise<{ y: number; m: number }> {
  const d = await dbToday(t);
  return { y: Number(d.slice(0, 4)), m: Number(d.slice(5, 7)) };
}

/**
 * Waits (real time) until the database day is at least `marginSeconds` away from rolling over, so a test that
 * reads the day once and then writes with now() cannot straddle midnight. Returns the day to use.
 */
export async function dbTodayAwayFromMidnight(t: Pick<TestDb, 'asAdmin'>, marginSeconds = 40): Promise<string> {
  const left = async () =>
    Number(
      (
        await t.asAdmin((q) =>
          q<{ s: string }>(
            `SELECT extract(epoch FROM (date_trunc('day', now() AT TIME ZONE 'Africa/Casablanca') + interval '1 day') - (now() AT TIME ZONE 'Africa/Casablanca'))::text AS s`,
          ),
        )
      )[0]!.s,
    );
  const s = await left();
  if (s < marginSeconds) await new Promise((r) => setTimeout(r, (s + 1) * 1000));
  return dbToday(t);
}
