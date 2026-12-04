// The inbox reading worker (0115, plan D4 "queue"). Polls the database queue (intake.next_jobs: FOR
// UPDATE SKIP LOCKED, 10-minute lease, 5 attempts), decrypts each page, asks the DocReader, and hands
// the answer to intake.apply_reading, which matches the supplier in SQL and makes the draft AS THE
// SENDER. Every call runs under role app_auth: the intake.* functions are the only thing it may run
// (no table, no app.* function). Fixed SQL only; nothing from a document becomes SQL.
// Errors never stop the loop: a job that throws goes back with a back-off (intake.job_failed), and
// only the item id and an error kind are logged — never page bytes, read fields or a phone number.
// 0200: a paid reader (reader.billing) gets its pages checked (caps), the company budget reserved
// before the call (over budget: not_read 'ai_budget', no call) and its tokens recorded after it, also
// for a failed call; the cost is computed by the database. Provider errors / timeouts back off
// (job_failed); a refusal, an unusable answer, pages over the caps or a billed reading that could not
// be applied are not tried again by themselves. The budget step renews the lease and refuses a claim
// another worker has taken over (attempt number), so two workers never pay for the same item.
import { createHash } from 'node:crypto';
import { InboxReading } from '@erp/contract';
import type { DbPool } from '../db.js';
import { isAiChannel } from '../ai/channel.js';
import { inAiTransaction, inTransaction } from '../executor.js';
import { decryptStream, unwrapKey, type MasterKey } from '../files/crypto.js';
import type { FileStore } from '../files/store.js';
import type { ModelUsage } from '../ai/client.js';
import { ReaderError } from './model-reader.js';
import type { LocalOcrHook } from './hr-gatekeeper.js';
import { runMemberInboxHrGate } from './member-gate.js';
import type { DocReader, ReaderBilling, ReaderPage, ReaderResult } from './reader.js';

export interface InboxWorkerDeps {
  pool: DbPool;
  files: FileStore;
  masterKey: MasterKey | null;
  reader: DocReader;
  log?: { info(o: object, m: string): void; error(o: object, m: string): void };
  /** Jobs claimed per round. */
  batch?: number;
}

interface PageRow {
  company_id: string;
  file_id: string;
  page_no: number;
  mime: string;
  bytes: number;
  sha256: string;
  key_id: string;
  wrapped_key: string;
  note: string | null;
}

const asAuth = <T>(pool: DbPool, sql: string, params: unknown[]): Promise<T[]> =>
  inAiTransaction(pool, async (conn) => {
    await conn.query('SET LOCAL ROLE app_auth');
    return conn.query<T>(sql, params);
  });

async function collect(it: AsyncIterable<Buffer>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const b of it) parts.push(b);
  return Buffer.concat(parts);
}

async function loadPage(deps: InboxWorkerDeps, p: PageRow): Promise<ReaderPage> {
  if (!deps.masterKey) throw new Error('no_master_key');
  const raw = await deps.files.get(p.company_id, p.file_id);
  if (!raw) throw new Error('file_missing');
  const dk = unwrapKey(deps.masterKey, p.company_id, p.key_id, p.wrapped_key);
  const bytes = await collect(decryptStream(raw, dk, p.file_id));
  if (bytes.length !== p.bytes || createHash('sha256').update(bytes).digest('hex') !== p.sha256) throw new Error('file_changed');
  return { mime: p.mime, bytes, sha256: p.sha256 };
}

/** 0200: codes after which the item is not read again by itself (each try of a paid reader costs). */
const NOT_READ = new Set(['too_many_pages', 'too_large', 'pdf_unreadable', 'model_refused', 'bad_answer']);
/** 0219: codes after which the reader's backup (if any) reads the item, under its own reservation. */
const TO_BACKUP = new Set(['model_error', 'model_timeout', 'model_refused', 'bad_answer']);

/**
 * 0200: the tokens of a paid call, answer or failure -> one ai_usage row priced by the database, under
 * the reservation the call ran with (always written, even if the reservation was meanwhile booked at
 * its worst case: the real tokens replace that estimate). Returns the cost (micro-USD). If the row
 * cannot be written, the ids and token counts (never content) go to the log and the error goes on:
 * the reservation stays and the next round books its worst case.
 */
async function recordUsage(deps: InboxWorkerDeps, itemId: string, reserveId: string, model: string, u: ModelUsage, ok: boolean): Promise<number> {
  try {
    const r = await asAuth<{ c: string }>(deps.pool, `SELECT intake.read_usage($1, $2, $3, $4, $5, $6, $7, $8)::text AS c`, [
      itemId,
      reserveId,
      model,
      u.inputTokens,
      u.outputTokens,
      u.cacheWriteTokens,
      u.cacheReadTokens,
      ok,
    ]);
    return Number(r[0]?.c ?? 0);
  } catch (e) {
    deps.log?.error({ itemId, model, inputTokens: u.inputTokens, outputTokens: u.outputTokens }, 'ai_usage_not_recorded');
    throw e;
  }
}

/**
 * One job: pages -> (paid reader: check, budget) -> reader -> usage -> apply. Returns the item's new
 * status, or a failure kind. `attempt` = the claim this worker holds (intake.next_jobs): the budget
 * step refuses a claim another worker has taken over, so two workers never pay for the same item.
 */
async function runJob(deps: InboxWorkerDeps, itemId: string, attempt: number): Promise<string> {
  const pages = await asAuth<PageRow>(deps.pool, `SELECT * FROM intake.job_pages($1)`, [itemId]);
  // Nothing: no longer 'reading', or the sender may no longer send (the database marked it not_read).
  if (pages.length === 0) return 'skipped';
  let kind = 'read_failed';
  // Set once a paid reading came back: from then on a failure must never lead to a second paid call.
  let billedRead = false;
  try {
    kind = 'file_failed';
    const loaded: ReaderPage[] = [];
    for (const p of pages) loaded.push(await loadPage(deps, p));
    // 0219: the reader, then its backup (Opus behind Gemini) when it fails with a provider error, a
    // timeout, a refusal or an unusable answer. Each paid call has its own reservation and usage row.
    let reader: DocReader | undefined = deps.reader;
    let billing: ReaderBilling | undefined;
    let reserveId: string | null = null;
    let res: ReaderResult | undefined;
    let finalCode: string | null = null;
    while (reader && !res) {
      billing = reader.billing;
      reserveId = null;
      if (billing) {
        // Too many pages / too big / uncountable PDF: not read, no reservation, no call.
        const blocked = billing.check(loaded);
        if (blocked) {
          kind = 'not_read';
          await asAuth(deps.pool, `SELECT intake.job_not_read($1, $2)`, [itemId, NOT_READ.has(blocked) ? blocked : 'pdf_unreadable']);
          return 'not_read';
        }
        kind = 'reserve_failed';
        const r = await asAuth<{ outcome: string; reserve_id: string | null }>(
          deps.pool,
          `SELECT outcome, reserve_id::text AS reserve_id FROM intake.read_reserve($1, $2, $3)`,
          [itemId, billing.model, attempt],
        );
        const s = r[0]?.outcome ?? 'stale';
        // ai_budget: the database set not_read 'ai_budget'; stale: the claim is no longer ours. No call.
        if (s !== 'ok' || !r[0]?.reserve_id) return s;
        reserveId = r[0].reserve_id;
      }
      kind = 'read_failed';
      try {
        res = await reader.read(loaded, pages[0]?.note ?? null);
      } catch (e) {
        // Not a ReaderError (a bug, not a provider answer): tokens unknown, so the reservation is left
        // as it is and the next round books its worst case (never zero).
        if (!billing || !reserveId || !(e instanceof ReaderError)) throw e;
        // A failed call may still be billed: its tokens are recorded before anything else.
        kind = 'usage_failed';
        await recordUsage(deps, itemId, reserveId, e.model, e.usage, false);
        kind = e.code;
        if (reader.backup && TO_BACKUP.has(e.code)) {
          deps.log?.info({ itemId, kind }, 'inbox_reader_backup');
          // A refusal / unusable answer is final for the first reader: if the backup then fails only
          // for now (error, timeout), the item is not tried again by itself (a retry would pay the
          // first reader again for the same answer).
          if (NOT_READ.has(e.code)) finalCode = e.code;
          reader = reader.backup;
          continue;
        }
        const code = NOT_READ.has(e.code) ? e.code : finalCode;
        if (code) {
          deps.log?.error({ itemId, kind }, 'inbox_job_failed');
          await asAuth(deps.pool, `SELECT intake.job_not_read($1, $2)`, [itemId, code]);
          return 'not_read';
        }
        throw e;
      }
    }
    if (!res) throw new Error('no_reading');
    billedRead = billing !== undefined;
    let cost = res.costMicroUsd;
    if (billing && reserveId) {
      kind = 'usage_failed';
      cost = await recordUsage(
        deps,
        itemId,
        reserveId,
        res.model,
        { inputTokens: res.inputTokens, outputTokens: res.outputTokens, cacheWriteTokens: res.cacheWriteTokens ?? 0, cacheReadTokens: res.cacheReadTokens ?? 0 },
        true,
      );
    }
    kind = 'read_failed';
    const reading = InboxReading.parse(res.reading);
    kind = 'apply_failed';
    const r = await asAuth<{ s: string }>(deps.pool, `SELECT intake.apply_reading($1, $2::jsonb, $3, $4, $5, $6) AS s`, [
      itemId,
      JSON.stringify(reading),
      res.model,
      res.inputTokens + (res.cacheWriteTokens ?? 0) + (res.cacheReadTokens ?? 0),
      res.outputTokens,
      cost,
    ]);
    return r[0]?.s ?? 'stale';
  } catch {
    deps.log?.error({ itemId, kind }, 'inbox_job_failed');
    if (billedRead) {
      // A paid reading came back but could not be recorded or applied: not read again by itself (a
      // retry would pay again). Usage not written -> the reservation stays: booked at its worst case.
      await asAuth(deps.pool, `SELECT intake.job_not_read($1, 'apply_failed')`, [itemId]);
      return 'apply_failed';
    }
    await asAuth(deps.pool, `SELECT intake.job_failed($1, $2)`, [itemId, kind]);
    return kind;
  }
}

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
    try {
      out[p.item_id] = await runMemberInboxHrGate({
        pool: deps.pool,
        files: deps.files,
        masterKey: deps.masterKey,
        itemId: p.item_id,
        localOcr: deps.localOcr ?? null,
      });
    } catch {
      out[p.item_id] = 'failed';
      deps.log?.error({ itemId: p.item_id }, 'inbox_hr_gate_failed');
    }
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

/**
 * One reader round: claims due jobs (intake.next_jobs only returns hr_gate = 'clear' items) and runs
 * them one after the other. Returns { item id: outcome }. The RH gate runs in runInboxGateOnce.
 */
export async function runInboxOnce(deps: InboxWorkerDeps): Promise<Record<string, string>> {
  const jobs = await asAuth<{ item_id: string; attempt: number }>(deps.pool, `SELECT item_id::text AS item_id, attempt FROM intake.next_jobs($1)`, [
    deps.batch ?? 5,
  ]);
  const out: Record<string, string> = {};
  for (const j of jobs) out[j.item_id] = await runJob(deps, j.item_id, j.attempt);
  return out;
}


/** Polls every `everyMs` (never two rounds at once). Returns a stop function. */
export function startInboxWorker(deps: InboxWorkerDeps, everyMs: number): () => Promise<void> {
  let running: Promise<unknown> | null = null;
  let stopped = false;
  const timer = setInterval(() => {
    if (running || stopped) return;
    running = runInboxOnce(deps)
      .catch(() => deps.log?.error({}, 'inbox_round_failed'))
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
