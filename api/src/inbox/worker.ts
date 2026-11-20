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
// (job_failed); a refusal, an unusable answer or pages over the caps are not tried again by themselves.
import { createHash } from 'node:crypto';
import { InboxReading } from '@erp/contract';
import type { DbPool } from '../db.js';
import { inTransaction } from '../executor.js';
import { decryptStream, unwrapKey, type MasterKey } from '../files/crypto.js';
import type { FileStore } from '../files/store.js';
import type { ModelUsage } from '../ai/client.js';
import { ReaderError } from './model-reader.js';
import type { DocReader, ReaderPage, ReaderResult } from './reader.js';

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
  inTransaction(pool, async (conn) => {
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

/**
 * 0200: the tokens of a paid call, answer or failure -> one ai_usage row priced by the database.
 * Returns the cost (micro-USD). If the row cannot be written, the ids and token counts (never content)
 * go to the log and the error goes on: the reservation stays and the next round records its worst case.
 */
async function recordUsage(deps: InboxWorkerDeps, itemId: string, model: string, u: ModelUsage, ok: boolean): Promise<number> {
  try {
    const r = await asAuth<{ c: string }>(deps.pool, `SELECT intake.read_usage($1, $2, $3, $4, $5, $6, $7)::text AS c`, [
      itemId,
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

/** One job: pages -> (paid reader: check, budget) -> reader -> usage -> apply. Returns the item's new status, or a failure kind. */
async function runJob(deps: InboxWorkerDeps, itemId: string): Promise<string> {
  const pages = await asAuth<PageRow>(deps.pool, `SELECT * FROM intake.job_pages($1)`, [itemId]);
  // Nothing: no longer 'reading', or the sender may no longer send (the database marked it not_read).
  if (pages.length === 0) return 'skipped';
  const billing = deps.reader.billing;
  let kind = 'read_failed';
  try {
    kind = 'file_failed';
    const loaded: ReaderPage[] = [];
    for (const p of pages) loaded.push(await loadPage(deps, p));
    if (billing) {
      // Too many pages / too big / uncountable PDF: not read, no reservation, no call.
      const blocked = billing.check(loaded);
      if (blocked) {
        kind = 'not_read';
        await asAuth(deps.pool, `SELECT intake.job_not_read($1, $2)`, [itemId, NOT_READ.has(blocked) ? blocked : 'pdf_unreadable']);
        return 'not_read';
      }
      kind = 'reserve_failed';
      const r = await asAuth<{ s: string }>(deps.pool, `SELECT intake.read_reserve($1, $2) AS s`, [itemId, billing.model]);
      const s = r[0]?.s ?? 'stale';
      // ai_budget: the database set not_read 'ai_budget'; no call.
      if (s !== 'ok') return s === 'ai_budget' ? 'ai_budget' : s;
    }
    kind = 'read_failed';
    let res: ReaderResult;
    try {
      res = await deps.reader.read(loaded, pages[0]?.note ?? null);
    } catch (e) {
      if (!billing) throw e;
      const err = e instanceof ReaderError ? e : new ReaderError('model_error', billing.model);
      // A failed call may still be billed: its tokens are recorded before anything else.
      kind = 'usage_failed';
      await recordUsage(deps, itemId, err.model, err.usage, false);
      kind = err.code;
      if (NOT_READ.has(err.code)) {
        deps.log?.error({ itemId, kind }, 'inbox_job_failed');
        await asAuth(deps.pool, `SELECT intake.job_not_read($1, $2)`, [itemId, err.code]);
        return 'not_read';
      }
      throw e;
    }
    let cost = res.costMicroUsd;
    if (billing) {
      kind = 'usage_failed';
      cost = await recordUsage(
        deps,
        itemId,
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
    await asAuth(deps.pool, `SELECT intake.job_failed($1, $2)`, [itemId, kind]);
    return kind;
  }
}

/** One round: claims due jobs and runs them one after the other. Returns { item id: outcome }. */
export async function runInboxOnce(deps: InboxWorkerDeps): Promise<Record<string, string>> {
  const jobs = await asAuth<{ item_id: string }>(deps.pool, `SELECT item_id::text AS item_id FROM intake.next_jobs($1)`, [deps.batch ?? 5]);
  const out: Record<string, string> = {};
  for (const j of jobs) out[j.item_id] = await runJob(deps, j.item_id);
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
