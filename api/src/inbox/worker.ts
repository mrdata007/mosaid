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
import { CaptureReading, InboxReading, type CaptureMode, type PricingTier } from '@erp/contract';
import type { DbPool } from '../db.js';
import { inAiTransaction } from '../executor.js';
import { decryptStream, unwrapKey, type MasterKey } from '../files/crypto.js';
import type { FileStore } from '../files/store.js';
import type { ModelUsage } from '../ai/client.js';
import { CaptureReaderError, type CaptureReadResult, type CaptureReader } from './capture-reader.js';
import { ReaderError } from './model-reader.js';
import type { DocReader, ReaderBilling, ReaderPage, ReaderResult } from './reader.js';

export interface InboxWorkerDeps {
  pool: DbPool;
  files: FileStore;
  masterKey: MasterKey | null;
  reader?: DocReader | null;
  captureReader?: CaptureReader | null;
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
interface CaptureContextRow {
  capture_mode: CaptureMode | null;
  plan_tier: string | null;
  throttle_state: string | null;
}

/** Capture job path (1579): routed to CaptureReader; DocReader stays untouched for non-capture items. */
async function runCaptureJob(
  deps: InboxWorkerDeps,
  itemId: string,
  attempt: number,
  loaded: ReaderPage[],
  note: string | null,
  ctx: CaptureContextRow,
): Promise<string> {
  const mode = ctx.capture_mode!;
  if (!deps.captureReader) {
    deps.log?.info({ itemId, kind: 'capture_reader_off' }, 'capture_job_deferred');
    await asAuth(deps.pool, `SELECT intake.job_failed($1, 'capture_reader_off')`, [itemId]);
    return 'capture_reader_off';
  }
  const currentTier = (ctx.plan_tier ?? 'basic') as PricingTier;
  const throttleState =
    ctx.throttle_state === 'warning_80' || ctx.throttle_state === 'exhausted' ? ctx.throttle_state : 'ok';

  let kind = 'read_failed';
  let billedRead = false;
  try {
    let reader: CaptureReader | undefined = deps.captureReader;
    let billing: ReaderBilling | undefined;
    let reserveId: string | null = null;
    let res: CaptureReadResult | undefined;
    let finalCode: string | null = null;
    let fallbackUsed = false;

    while (reader && !res) {
      billing = reader.billing;
      reserveId = null;
      if (billing) {
        // Page / byte caps checked BEFORE intake.read_reserve (no reservation, no paid call).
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
        if (s !== 'ok' || !r[0]?.reserve_id) return s;
        reserveId = r[0].reserve_id;
      }
      kind = 'read_failed';
      try {
        res = await reader.read(mode, loaded, note, { currentTier, throttleState });
      } catch (e) {
        if (!billing || !reserveId || !(e instanceof CaptureReaderError)) throw e;
        kind = 'usage_failed';
        await recordUsage(
          deps,
          itemId,
          reserveId,
          e.model,
          { inputTokens: e.usage.inputTokens, outputTokens: e.usage.outputTokens, cacheWriteTokens: e.usage.cacheWriteTokens, cacheReadTokens: e.usage.cachedTokens },
          false,
        );
        kind = e.code;
        if (!fallbackUsed && reader.backup && TO_BACKUP.has(e.code)) {
          fallbackUsed = true;
          deps.log?.info({ itemId, kind }, 'capture_reader_backup');
          if (NOT_READ.has(e.code)) finalCode = e.code;
          reader = reader.backup;
          continue;
        }
        const code = NOT_READ.has(e.code) ? e.code : finalCode;
        if (code) {
          deps.log?.error({ itemId, kind }, 'capture_job_failed');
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
        { inputTokens: res.inputTokens, outputTokens: res.outputTokens, cacheWriteTokens: res.cacheWriteTokens, cacheReadTokens: res.cacheReadTokens },
        true,
      );
    }
    const totalInput = res.inputTokens + res.cacheWriteTokens + res.cacheReadTokens;
    if (mode === 'invoice') {
      kind = 'read_failed';
      const reading = InboxReading.parse(res.reading);
      kind = 'apply_failed';
      const r = await asAuth<{ s: string }>(deps.pool, `SELECT intake.apply_reading($1, $2::jsonb, $3, $4, $5, $6) AS s`, [
        itemId,
        JSON.stringify(reading),
        res.model,
        totalInput,
        res.outputTokens,
        cost,
      ]);
      return r[0]?.s ?? 'stale';
    }
    kind = 'read_failed';
    const reading = CaptureReading.parse(res.reading);
    kind = 'apply_failed';
    const r = await asAuth<{ s: string }>(deps.pool, `SELECT intake.apply_capture($1, $2, $3::jsonb, $4, $5, $6, $7) AS s`, [
      itemId,
      mode,
      JSON.stringify(reading),
      res.model,
      totalInput,
      res.outputTokens,
      cost,
    ]);
    return r[0]?.s ?? 'stale';
  } catch {
    deps.log?.error({ itemId, kind }, 'capture_job_failed');
    if (billedRead) {
      await asAuth(deps.pool, `SELECT intake.job_not_read($1, 'apply_failed')`, [itemId]);
      return 'apply_failed';
    }
    await asAuth(deps.pool, `SELECT intake.job_failed($1, $2)`, [itemId, kind]);
    return kind;
  }
}

async function runJob(deps: InboxWorkerDeps, itemId: string, attempt: number): Promise<string> {
  let kind = 'file_failed';
  // Set once a paid reading came back: from then on a failure must never lead to a second paid call.
  let billedRead = false;
  try {
    const pages = await asAuth<PageRow>(deps.pool, `SELECT * FROM intake.job_pages($1)`, [itemId]);
    if (pages.length === 0) return 'skipped';
    const ctxRows = await asAuth<CaptureContextRow>(deps.pool, `SELECT capture_mode, plan_tier, throttle_state FROM intake.capture_context($1)`, [itemId]);
    const ctx = ctxRows[0];
    const loaded: ReaderPage[] = [];
    for (const p of pages) loaded.push(await loadPage(deps, p));
    if (ctx?.capture_mode) {
      return await runCaptureJob(deps, itemId, attempt, loaded, pages[0]?.note ?? null, ctx);
    }
    if (!deps.reader) {
      deps.log?.info({ itemId, kind: 'inbox_reader_off' }, 'inbox_job_deferred');
      await asAuth(deps.pool, `SELECT intake.job_failed($1, 'inbox_reader_off')`, [itemId]);
      return 'inbox_reader_off';
    }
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

/**
 * One reader round: claims due jobs (intake.next_jobs only returns hr_gate = 'clear' items) and runs
 * them one after the other. Returns { item id: outcome }. The RH gate runs in gate-worker.ts.
 */
export async function runInboxOnce(deps: InboxWorkerDeps): Promise<Record<string, string>> {
  const includeInbox = Boolean(deps.reader);
  const includeCapture = Boolean(deps.captureReader);
  if (!includeInbox && !includeCapture) return {};
  const jobs = await asAuth<{ item_id: string; attempt: number }>(
    deps.pool,
    `SELECT item_id::text AS item_id, attempt FROM intake.next_jobs_for($1, $2, $3)`,
    [deps.batch ?? 5, includeInbox, includeCapture],
  );
  const out: Record<string, string> = {};
  for (const j of jobs) {
    try {
      out[j.item_id] = await runJob(deps, j.item_id, j.attempt);
    } catch {
      // A failed status write leaves the claim to its lease. Never retry the
      // reader here or turn a paid read into a retryable job.
      out[j.item_id] = 'report_failed';
      deps.log?.error({ itemId: j.item_id }, 'inbox_report_failed');
    }
  }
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
