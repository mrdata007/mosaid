// The lifecycle e-mail events sender (migration 1457): drains app.lifecycle_event_outbox and POSTs each row to the n8n workflow
// « Mosaid 10 - Lifecycle e-mails » (n8n picks the Brevo template). Started every 5 minutes by deploy/systemd/mosaid-lifecycle-send.timer,
// or by hand: deploy/mosaid.sh lifecycle-send [--dry-run].
//   N8N_LIFECYCLE_URL   the lifecycle webhook (https). Empty = the lifecycle events are not sent (they wait, then expire after 3 days).
//   N8N_DEMO_LEAD_URL   the demo-lead webhook (https). Empty = the new demo requests are not forwarded (they wait 14 days).
//   N8N_LIFECYCLE_KEY   sent as the X-Mosaid-Key header. Empty = the whole feature is off. NEVER logged, never in a row, never in an error.
// A lifecycle event is posted as {event, email, name, lang, params}; a demo lead as {request_id, created_at, company, name, phone, email, city, trade}.
// One try = one POST with a 10 s timeout. 2xx = done. 408 / 429 / 5xx / no answer = tried again later (10 min, 30 min, 2 h, 6 h, 12 h; 6 tries
// in all; delivery is AT-LEAST-ONCE: if the POST succeeded but the finish call failed, the row comes back after 15 minutes and is sent again).
// A batch is 25 rows so every claimed row is posted well inside that 15-minute window. Any other 4xx = failed at once (the payload is wrong: retrying cannot help). The summary and the errors hold counts and codes only.
import type { Db } from '../../../db/src/db.js';
import type { DbPool } from '../db.js';
import { inTransaction } from '../executor.js';
import type { Fetcher } from '../auth/recovery-http.js';

export const DEMO_LEAD_EVENT = 'demo_lead';
export const SIGNUP_VERIFY_EVENT = 'signup_verify';
export const SELF_SIGNUP_EVENT = 'self_signup';

export interface LifecycleConfig {
  /** null = the lifecycle events are off. */
  url: string | null;
  /** null = the demo leads are off. */
  demoUrl: string | null;
  key: string;
}

function parseUrl(name: string, v: string | undefined): string | null {
  const s = (v ?? '').trim();
  if (s === '') return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new Error(name);
  }
  const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw new Error(name);
  if (u.username !== '' || u.password !== '') throw new Error(name);
  return u.toString();
}

/** The settings from the environment; null = the feature is off (no key, or no URL at all). A bad URL throws the NAME of the variable. */
export function lifecycleConfigFromEnv(env: Record<string, string | undefined>): LifecycleConfig | null {
  const url = parseUrl('N8N_LIFECYCLE_URL', env.N8N_LIFECYCLE_URL);
  const demoUrl = parseUrl('N8N_DEMO_LEAD_URL', env.N8N_DEMO_LEAD_URL);
  const key = (env.N8N_LIFECYCLE_KEY ?? '').trim();
  if (key === '' || (url === null && demoUrl === null)) return null;
  if (/[\u0000-\u001f\u007f]/.test(key)) throw new Error('N8N_LIFECYCLE_KEY');
  return { url, demoUrl, key };
}

export interface OutboxRow {
  id: string;
  event: string;
  recipient: string;
  recipient_name: string;
  lang: string;
  params: Record<string, unknown>;
  attempts: number;
}

const DEMO_FIELDS = ['request_id', 'created_at', 'company', 'name', 'phone', 'email', 'city', 'trade'] as const;
const SELF_SIGNUP_FIELDS = [...DEMO_FIELDS, 'source', 'ice', 'verified', 'company_id'] as const;

/** The JSON body n8n receives for a row. Exported for the tests. */
export function bodyFor(row: OutboxRow): Record<string, unknown> {
  if (row.event === DEMO_LEAD_EVENT) return Object.fromEntries(DEMO_FIELDS.map((k) => [k, row.params[k] ?? null]));
  if (row.event === SELF_SIGNUP_EVENT) return Object.fromEntries(SELF_SIGNUP_FIELDS.map((k) => [k, row.params[k] ?? null]));
  return { event: row.event, email: row.recipient, name: row.recipient_name, lang: row.lang === 'ar' ? 'ar' : 'fr', params: row.params };
}

export type SendResult = { ok: true } | { ok: false; retry: boolean; error: string };

/** One POST. Never throws; the error is a short code (http_<n>, timeout), never an address, a body or the key. */
export async function postRow(cfg: LifecycleConfig, row: OutboxRow, fetcher: Fetcher = (u, i) => fetch(u, { ...i, redirect: 'error' })): Promise<SendResult> {
  const isLead = row.event === DEMO_LEAD_EVENT || row.event === SELF_SIGNUP_EVENT;
  const url = isLead ? cfg.demoUrl : cfg.url;
  if (url === null) return { ok: false, retry: true, error: 'off' };
  try {
    const res = await fetcher(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-Mosaid-Key': cfg.key },
      body: JSON.stringify(bodyFor(row)),
      signal: AbortSignal.timeout(10_000),
    });
    await res.body?.cancel().catch(() => undefined);
    if (res.ok) return { ok: true };
    return { ok: false, retry: res.status === 408 || res.status === 429 || res.status >= 500, error: `http_${res.status}` };
  } catch {
    return { ok: false, retry: true, error: 'network' };
  }
}

export interface LifecycleSummary {
  /** false = nothing is posted (dry run, or no key / URL). */
  live: boolean;
  claimed: number;
  done: number;
  /** Put back for a later run. */
  retry: number;
  failed: number;
  /** The outbox by status (dry run and live): { pending, done, ... } */
  counts: Record<string, number>;
  /** Pending rows due now. */
  due: number;
}

async function call<T>(db: Db, sql: string, params: unknown[] = []): Promise<T[]> {
  await db.exec('BEGIN');
  try {
    await db.exec('SET LOCAL ROLE app_mailer');
    const rows = await db.query<T>(sql, params);
    await db.exec('COMMIT');
    return rows;
  } catch (err) {
    await db.exec('ROLLBACK');
    throw err;
  }
}

export interface LifecycleDeps {
  /** A connection that may SET ROLE app_mailer (the migration login, or the mailer login). */
  db: Db;
  /** null = off. */
  config: LifecycleConfig | null;
  fetcher?: Fetcher;
  limit?: number;
}

export async function runLifecycleSend(deps: LifecycleDeps, opts: { dryRun: boolean }): Promise<LifecycleSummary> {
  const { db, config } = deps;
  const live = config !== null && !opts.dryRun;
  const s: LifecycleSummary = { live, claimed: 0, done: 0, retry: 0, failed: 0, counts: {}, due: 0 };
  // The login-path hooks (new session, device, PIN lock, access sheet) only note a candidate; their checks run HERE, outside any login
  // (app.lifecycle_promote). Done on every real run, also with the feature off (the rows then wait and expire, like every other event).
  if (!opts.dryRun) {
    for (let i = 0; i < 20; i += 1) {
      const n = Number((await call<{ n: number }>(db, 'SELECT app.lifecycle_promote(200) AS n'))[0]?.n ?? 0);
      if (n < 200) break;
    }
  }
  if (live) {
    // the events whose webhook is configured
    const events = [
      ...(config.url !== null ? ['welcome_first_login', 'trial_started', 'team_invite', 'payment_received', 'plan_changed', 'plan_chosen_transfer', 'new_device_login', 'pin_locked', 'trial_lock_7d', SIGNUP_VERIFY_EVENT] : []),
      ...(config.demoUrl !== null ? [DEMO_LEAD_EVENT, SELF_SIGNUP_EVENT] : []),
    ];
    const rows = await call<OutboxRow>(db, 'SELECT id, event, recipient, recipient_name, lang, params, attempts FROM app.lifecycle_claim($1::int, $2::text[])', [deps.limit ?? 25, events]);
    s.claimed = rows.length;
    for (const row of rows) {
      const r = await postRow(config, row, deps.fetcher);
      const state = (await call<{ st: string | null }>(db, 'SELECT app.lifecycle_finish($1::uuid, $2::boolean, $3, $4::boolean) AS st', [row.id, r.ok, r.ok ? null : r.error, r.ok ? true : r.retry]))[0]?.st;
      if (r.ok) s.done += 1;
      else if (state === 'pending') s.retry += 1;
      else s.failed += 1;
    }
  }
  for (const c of await call<{ status: string; n: string; due: string }>(db, 'SELECT status, n, due FROM app.lifecycle_counts()')) {
    s.counts[c.status] = Number(c.n);
    s.due += Number(c.due);
  }
  return s;
}

/**
 * 1480: Best-effort immediate send for ONE freshly queued 'signup_verify' outbox row, run from the API
 * as app_auth (auth.signup_verify_claim / auth.signup_verify_finish). Never throws and never blocks the
 * HTTP answer; if config is absent or n8n is unreachable, the 5-minute app_mailer timer is the fallback.
 */
export async function kickSignupVerifySend(
  pool: DbPool,
  config: LifecycleConfig | null,
  dedupeKey: string,
  fetcher?: Fetcher,
  log?: { warn: (o: object, msg: string) => void },
): Promise<boolean> {
  if (!config || config.url === null) return false;
  try {
    const rows = await inTransaction(pool, async (conn) => {
      await conn.query('SET LOCAL ROLE app_auth');
      return conn.query<OutboxRow>(
        'SELECT id, event, recipient, recipient_name, lang, params, attempts FROM auth.signup_verify_claim($1)',
        [dedupeKey],
      );
    });
    const row = rows[0];
    if (!row) return false;
    const r = await postRow(config, row, fetcher);
    await inTransaction(pool, async (conn) => {
      await conn.query('SET LOCAL ROLE app_auth');
      await conn.query(
        'SELECT auth.signup_verify_finish($1::uuid, $2::boolean, $3, $4::boolean)',
        [row.id, r.ok, r.ok ? null : r.error, r.ok ? true : r.retry],
      );
    });
    return r.ok;
  } catch (err) {
    log?.warn({ errCode: typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : 'unknown' }, 'signup_verify_kick_failed');
    return false;
  }
}
