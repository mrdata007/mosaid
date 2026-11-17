// Step events sent late (device time more than 12 h before the server) or closing an interval
// longer than 12 h wait for the office / owner (0011). Fixtures that replay old, fixed dates
// accept them through the real function, the way the office would.
import type { TestDb, UserCtx } from '../../src/testing.js';

/** Accepts every step event still waiting for a decision (past_event / long_interval). Returns how many. */
export async function acceptPendingSteps(t: TestDb, office: UserCtx, runId?: string): Promise<number> {
  const pending = await t.asUser(office, (q) =>
    q<{ id: string }>(
      `SELECT id::text FROM step_events
        WHERE needs_check AND check_reason IN ('past_event', 'long_interval')
          AND ($1::uuid IS NULL OR run_id = $1::uuid)
        ORDER BY device_at, id`,
      [runId ?? null],
    ),
  );
  for (const p of pending) {
    await t.asUser(office, (q) => q('SELECT app.decide_step_event($1, true)', [p.id]));
  }
  return pending.length;
}
