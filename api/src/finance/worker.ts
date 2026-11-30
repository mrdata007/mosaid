// Finance agent V1 scheduled worker (spec §5, §6, §8, §11; audit SHOULD 4-6).
// V1 is TEMPLATE-ONLY: NO model client, NO outbound HTTP request.
// Runs under PostgreSQL role app_auth calling ONLY finance.* SECURITY DEFINER functions.
// Refuses to start (error 'tz_stale') if Node OR PostgreSQL does not report Africa/Casablanca as UTC+0.

import type { DbPool } from '../db.js';
import { inAiTransaction } from '../executor.js';
import { nodeTzOk } from '../notice-reader/tz.js';

export type FinanceAgentMode = 'off' | 'test' | 'on';

export interface FinanceWorkerRunSummary {
  refused: string | null;
  kind: 'letter' | 'alerts' | 'both';
  processed: number;
  ok: number;
  paused: number;
  failed: number;
}

export interface FinanceWorkerDeps {
  pool: DbPool;
  mode: FinanceAgentMode;
  kind: 'letter' | 'alerts' | 'both';
  limit?: number;
  /** Override for tests only (default: checks Node's Africa/Casablanca offset on 2026-12-01). */
  checkNodeTz?: () => boolean;
  log?: (line: string) => void;
}

/** Verifies BOTH Node and PostgreSQL agree that Africa/Casablanca is UTC+0 (since 2026-09-20). */
export async function checkFinanceTz(pool: DbPool, checkNodeTz: () => boolean = nodeTzOk): Promise<boolean> {
  if (!checkNodeTz()) return false;
  const rows = await inAiTransaction(pool, async (conn) => {
    await conn.query('SET LOCAL ROLE app_auth');
    return conn.query<{ ok: boolean }>('SELECT finance.tz_ok() AS ok');
  });
  return rows[0]?.ok === true;
}

/** Executes due weekly letters and/or nightly alerts using SQL functions only (zero network, zero model). */
export async function runFinanceWorker(deps: FinanceWorkerDeps): Promise<FinanceWorkerRunSummary> {
  const summary: FinanceWorkerRunSummary = {
    refused: null,
    kind: deps.kind,
    processed: 0,
    ok: 0,
    paused: 0,
    failed: 0,
  };
  if (deps.mode === 'off') {
    deps.log?.('finance_agent: mode=off, nothing to run');
    return summary;
  }
  const tzOk = await checkFinanceTz(deps.pool, deps.checkNodeTz ?? nodeTzOk);
  if (!tzOk) {
    summary.refused = 'tz_stale';
    deps.log?.('finance_agent: refused (tz_stale)');
    return summary;
  }

  const kinds: ('letter' | 'alerts')[] = deps.kind === 'both' ? ['letter', 'alerts'] : [deps.kind];
  const limit = deps.limit ?? 50;

  for (const k of kinds) {
    const due = await inAiTransaction(deps.pool, async (conn) => {
      await conn.query('SET LOCAL ROLE app_auth');
      return conn.query<{ company_id: string; period_key: string }>(
        'SELECT company_id::text AS company_id, period_key FROM finance.next_runs($1, $2, $3::int)',
        [k, deps.mode, limit],
      );
    });

    for (const row of due) {
      summary.processed++;
      const res = await inAiTransaction(deps.pool, async (conn) => {
        await conn.query('SET LOCAL ROLE app_auth');
        if (k === 'letter') {
          const out = await conn.query<{ r: { status?: string } }>('SELECT finance.run_letter($1::uuid) AS r', [row.company_id]);
          return out[0]?.r ?? {};
        }
        // S-3: pass the exact missed-night date from period_key ('day:YYYY-MM-DD') to finance.run_alerts
        const m = /^day:(\d{4}-\d{2}-\d{2})$/.exec(row.period_key);
        const out = m
          ? await conn.query<{ r: { status?: string } }>('SELECT finance.run_alerts($1::uuid, $2::date) AS r', [row.company_id, m[1]])
          : await conn.query<{ r: { status?: string } }>('SELECT finance.run_alerts($1::uuid) AS r', [row.company_id]);
        return out[0]?.r ?? {};
      });
      if (res.status === 'ok' || res.status === 'already_done') summary.ok++;
      else if (res.status === 'paused') summary.paused++;
      else summary.failed++;
    }
  }

  deps.log?.(`finance_agent: kind=${deps.kind} processed=${summary.processed} ok=${summary.ok} paused=${summary.paused} failed=${summary.failed}`);
  return summary;
}
