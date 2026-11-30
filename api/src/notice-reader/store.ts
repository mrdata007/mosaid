// The shared notice reader's only door to the database: the definer functions of schema notice_reader (0696),
// called with the worker's OWN login erp_notice_reader (member of app_notice_reader only). No SET ROLE, no admin
// URL: the login itself can do nothing else (db/test/notice-ai.test.ts walks every schema to prove it).
import type { Db } from '../../../db/src/db.js';
import { singleConnectionPool } from '../db.js';
import { inTransaction } from '../executor.js';
import type { NoticeSource, StoredItem } from './quote-check.js';

export interface Claimed {
  noticeId: string;
  source: NoticeSource;
  sha: string;
  packVersion: string;
  model: string;
}

/** unbilled: the provider answered an error before any token (not a timeout): no cost, not a try (Fable S2). */
export type Outcome = 'ok' | 'echec' | 'timeout' | 'refus' | 'unbilled';
export type ReadStatus = 'lu' | 'tronque' | 'ecarte' | 'echec';

export interface FinishArgs {
  usageId: string | null;
  noticeId: string;
  sha: string;
  outcome: Outcome;
  status: ReadStatus;
  items: StoredItem[];
  dropped: number;
  usage: { inputTokens: number; outputTokens: number; cacheWriteTokens: number; cacheReadTokens: number };
}

export interface ReaderStore {
  tzOk(): Promise<boolean>;
  claim(limit: number): Promise<Claimed[]>;
  /** The usage row id; throws Error('ai_budget_exceeded' | 'ai_off' | 'busy' | 'not_found'). */
  reserve(noticeId: string, sha: string): Promise<string>;
  finish(a: FinishArgs): Promise<{ stored: boolean; status: string }>;
  status(): Promise<Record<string, unknown>>;
}

/** The database code of an error (the RAISE text), else 'error'. */
export function dbCode(e: unknown): string {
  const m = e instanceof Error ? e.message : '';
  return /^[a-z_]{2,40}$/.test(m) ? m : 'error';
}

export function dbReaderStore(db: Db): ReaderStore {
  // The CLI owns one dedicated reader connection. Serialize its short queries so the model marker
  // is local to each database transaction, including when two store methods run concurrently.
  const pool = singleConnectionPool(db);
  const query = <T>(sql: string, params?: unknown[]) =>
    inTransaction(pool, (conn) => conn.query<T>(sql, params), { aiChannel: true, keepStatementTimeout: true });
  return {
    async tzOk() {
      return (await query<{ ok: boolean }>('SELECT notice_reader.tz_ok() AS ok'))[0]?.ok === true;
    },
    async claim(limit) {
      const rows = await query<{ notice_id: string; source: NoticeSource; source_sha256: string; pack_version: string; model: string }>(
        'SELECT notice_id::text AS notice_id, source, source_sha256, pack_version, model FROM notice_reader.claim($1)',
        [limit],
      );
      return rows.map((r) => ({ noticeId: r.notice_id, source: r.source, sha: r.source_sha256, packVersion: r.pack_version, model: r.model }));
    },
    async reserve(noticeId, sha) {
      try {
        return (await query<{ u: string }>('SELECT notice_reader.reserve($1, $2)::text AS u', [noticeId, sha]))[0]!.u;
      } catch (e) {
        throw new Error(dbCode(e));
      }
    },
    async finish(a) {
      const r = await query<{ r: { stored: boolean; status: string } }>(
        'SELECT notice_reader.finish($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11) AS r',
        [a.usageId, a.noticeId, a.sha, a.outcome, a.status, JSON.stringify(a.items), a.dropped,
         a.usage.inputTokens, a.usage.outputTokens, a.usage.cacheWriteTokens, a.usage.cacheReadTokens],
      );
      return r[0]!.r;
    },
    async status() {
      return (await query<{ s: Record<string, unknown> }>('SELECT notice_reader.status() AS s'))[0]!.s;
    },
  };
}
