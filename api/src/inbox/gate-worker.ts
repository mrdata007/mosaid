// W5-5b (1222): the local RH keyword gatekeeper worker (NO AI model). Fable re-check (head 34df49d3):
// kept in its own file, apart from the reader worker (worker.ts), so this file imports no reader and no
// model client and its plain database transactions never sit in a model-facing file
// (api/test/payroll-model-scan.test.ts).
import { isAiChannel } from '../ai/channel.js';
import type { DbPool } from '../db.js';
import { inTransaction } from '../executor.js';
import type { MasterKey } from '../files/crypto.js';
import type { FileStore } from '../files/store.js';
import type { LocalOcrHook } from './hr-gatekeeper.js';
import { runMemberInboxHrGate } from './member-gate.js';

export interface InboxGateWorkerDeps {
  pool: DbPool;
  files: FileStore;
  masterKey: MasterKey;
  localOcr?: LocalOcrHook | null;
  log?: { info(o: object, m: string): void; error(o: object, m: string): void };
  /** Pending items gated per round. */
  batch?: number;
}

/**
 * W5-5b (1222), Fable S2 (2026-12-04): one round of the local RH gatekeeper (NO AI model) over items
 * still at hr_gate = 'pending' (pre-W5-5 rows, an inline gate that failed, an item reset by
 * inbox.retry). It runs on its OWN timer, never inside aiChannel: filing an 'hr' item goes through
 * app._inbox_hr_route_internal, which refuses the AI channel (_payroll_wall). Safety does not depend on
 * the order against the reader: intake.next_jobs only ever takes 'clear' items.
 * Returns { item id: verdict | 'failed' }.
 */
export async function runInboxGateOnce(deps: InboxGateWorkerDeps): Promise<Record<string, string>> {
  // A gate round inside the AI channel could never file an RH document: refuse loudly instead.
  if (isAiChannel()) throw new Error('inbox_gate_in_ai_channel');
  const pending = await inTransaction(deps.pool, async (conn) => {
    await conn.query('SET LOCAL ROLE app_auth');
    return conn.query<{ item_id: string }>(`SELECT item_id::text AS item_id FROM auth.inbox_pending_gate_ids($1)`, [deps.batch ?? 20]);
  });
  const out: Record<string, string> = {};
  for (const p of pending) {
    let verdict: string;
    try {
      verdict = await runMemberInboxHrGate({
        pool: deps.pool,
        files: deps.files,
        masterKey: deps.masterKey,
        itemId: p.item_id,
        localOcr: deps.localOcr ?? null,
      });
    } catch {
      verdict = 'failed';
      deps.log?.error({ itemId: p.item_id }, 'inbox_hr_gate_failed');
    }
    // No verdict (no page rows, no active member, an error): back off (1, 2, 4, 8, 16 min) so the item
    // never blocks the queue; the 6th failure makes it 'unknown' / 'gate_error'. Never 'clear'.
    if (verdict === 'skipped' || verdict === 'failed') {
      try {
        const r = await inTransaction(deps.pool, async (conn) => {
          await conn.query('SET LOCAL ROLE app_auth');
          return conn.query<{ s: string }>('SELECT auth.inbox_gate_failed($1::uuid) AS s', [p.item_id]);
        });
        const s = r[0]?.s ?? 'skipped';
        if (s !== 'skipped') verdict = s === 'unknown' ? 'unknown' : 'backoff';
      } catch {
        deps.log?.error({ itemId: p.item_id }, 'inbox_hr_gate_backoff_failed');
      }
    }
    out[p.item_id] = verdict;
  }
  return out;
}

/** Polls the RH gatekeeper every `everyMs` (never two rounds at once), reader on or off. Returns a stop function. */
export function startInboxGateWorker(deps: InboxGateWorkerDeps, everyMs: number): () => Promise<void> {
  let running: Promise<unknown> | null = null;
  let stopped = false;
  const timer = setInterval(() => {
    if (running || stopped) return;
    running = runInboxGateOnce(deps)
      .catch(() => deps.log?.error({}, 'inbox_gate_round_failed'))
      .finally(() => {
        running = null;
      });
  }, everyMs);
  timer.unref?.();
  return async () => {
    stopped = true;
    clearInterval(timer);
    if (running) await running;
  };
}
