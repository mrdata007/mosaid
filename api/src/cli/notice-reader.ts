// `npm run notice-reader -- [--status] [--dry-run] [--limit N]`
// The shared notice reader of the tender agent V1 (spec agent-tenders-2026-11-27.md §3a; migration 0696). NOT part
// of the API process. Started by the server's scheduler after the morning import (deploy/systemd/mosaid-notice-reader.*,
// NOT enabled by install.sh: the first real run waits for Ali's OK and the provider-side limit).
// Environment (NOTHING else is read; the run refuses to start when an admin or API database URL is present):
//   DATABASE_NOTICE_READER_URL   the erp_notice_reader login (deploy/notice-reader-login.sql): it can call the
//                                notice_reader.* functions and read / write nothing else.
//   NOTICE_READER_ANTHROPIC_KEY  the reader's OWN provider key, in its own provider workspace with a monthly
//                                spend limit set on the provider side (second stop after the database caps).
//                                Never the companies' key (ANTHROPIC_API_KEY is not read here).
// --status   the switch, backlog, tries pending, spend today / this month and the caps; no call.
// --dry-run  claims and builds the requests, prints what would be read; no reserve, no call, nothing written.
// --limit N  at most N notices this run (default and ceiling: the database's max_per_run, 400).
// Exit code 0 when the run ran or stopped politely (alerts on stderr); 1 on a configuration error or a refusal.
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
import { loadNoticeTags } from '../../../knowledge/src/notice-tags.js';
import { realModelClient } from '../ai/anthropic.js';
import { singleConnectionPool } from '../db.js';
import { inTransaction } from '../executor.js';
import { dbReaderStore } from '../notice-reader/store.js';
import { runNoticeReader } from '../notice-reader/worker.js';
import { openAdminDb } from './pg-db.js';

/** Variables that would let this process reach company data or spend the companies' budget. */
export const FORBIDDEN_ENV = ['DATABASE_ADMIN_URL', 'DATABASE_URL', 'DATABASE_NOTICE_URL', 'DATABASE_MAILER_URL', 'ANTHROPIC_API_KEY'] as const;

export interface ReaderConfig {
  dbUrl: string;
  apiKey: string | null;
  status: boolean;
  dryRun: boolean;
  limit: number;
}

/** Checks the environment and the arguments; throws Error('config_invalid: …') or Error('refused: …'). */
export function readerConfig(env: Record<string, string | undefined>, argv: readonly string[]): ReaderConfig {
  for (const k of FORBIDDEN_ENV) if (env[k]) throw new Error(`refused: ${k} is set (the notice reader never holds another login or the companies' key)`);
  const dbUrl = env.DATABASE_NOTICE_READER_URL;
  if (!dbUrl) throw new Error('config_invalid: DATABASE_NOTICE_READER_URL');
  let user = '';
  try {
    user = decodeURIComponent(new URL(dbUrl).username);
  } catch {
    throw new Error('config_invalid: DATABASE_NOTICE_READER_URL');
  }
  if (user !== 'erp_notice_reader') throw new Error('refused: DATABASE_NOTICE_READER_URL must be the erp_notice_reader login');
  const known = new Set(['--status', '--dry-run', '--limit']);
  let limit = 400;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!known.has(a)) throw new Error(`config_invalid: ${a}`);
    if (a === '--limit') {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1 || n > 400) throw new Error('config_invalid: --limit');
      limit = n;
    }
  }
  const status = argv.includes('--status');
  const dryRun = argv.includes('--dry-run');
  const apiKey = env.NOTICE_READER_ANTHROPIC_KEY || null;
  if (!status && !dryRun && !apiKey) throw new Error('config_invalid: NOTICE_READER_ANTHROPIC_KEY');
  return { dbUrl, apiKey, status, dryRun, limit };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let cfg: ReaderConfig;
  try {
    cfg = readerConfig(process.env, process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : 'config_invalid');
    process.exit(1);
  }
  const db = await openAdminDb(cfg.dbUrl);
  try {
    const store = dbReaderStore(db);
    // the login must really be the reader's (a URL could name a user mapped to another role)
    const who = (await inTransaction(singleConnectionPool(db), conn =>
      conn.query<{ u: string }>('SELECT session_user::text AS u'), { aiChannel: true, keepStatementTimeout: true }))[0]?.u;
    if (who !== 'erp_notice_reader') {
      console.error('refused: connected as another login than erp_notice_reader');
      process.exit(1);
    }
    if (cfg.status) {
      console.log(JSON.stringify(await store.status(), null, 2));
    } else {
      const knowledgeRoot = fileURLToPath(new URL('../../../knowledge/', import.meta.url));
      const s = await runNoticeReader({
        store,
        client: cfg.dryRun || !cfg.apiKey ? null : realModelClient(cfg.apiKey),
        tags: loadNoticeTags(knowledgeRoot),
        log: (l) => console.log(l),
        alert: (l) => console.error(l),
        limit: cfg.limit,
        dryRun: cfg.dryRun,
      });
      if (s.refused) process.exitCode = 1;
    }
  } finally {
    await db.close();
  }
}
