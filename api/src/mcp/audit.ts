// The AI log and the rate limits (MCP plan §3.3). Every tool call writes its row BEFORE any work
// (auth.connector_begin_call, own transaction: a read tool's work runs READ ONLY) and its result
// after (auth.connector_end_call). No row, no answer: if either write fails, the assistant gets a
// plain error and no data. Counts per connection (minute, day) and per company (day) are taken on
// that table under a row lock on the connection.
import { createHash } from 'node:crypto';
import type { McpConfig } from '../config.js';
import type { DbPool } from '../db.js';
import { sha256hex } from '../auth/session.js';
import { authTx } from '../oauth/store.js';

/** JSON with sorted keys (same arguments -> same fingerprint). */
export function stableJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .filter((k) => o[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
    .join(',')}}`;
}

export const fingerprint = (tool: string, args: unknown): string =>
  createHash('sha256').update(`${tool}\n${stableJson(args)}`, 'utf8').digest('hex');

/** A short, single-line summary of the arguments for the log (300 characters at most). */
export const summary = (args: unknown): string => stableJson(args).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 300);

/** A refused call has no pending row (callId null when no 'rate_limited' row was written this minute). */
export type Begin = { callId: string; limited: null } | { callId: string | null; limited: 'rate_limited' };

/** null = the token is no longer valid. `ip` keys the one 'rate_limited' row per minute (with the token). */
export async function beginCall(
  pool: DbPool,
  mcp: McpConfig,
  token: string,
  tool: string,
  ops: readonly string[],
  args: unknown,
  ip: string | null,
): Promise<Begin | null> {
  const rows = await authTx(pool, (c) =>
    c.query<{ call_id: string | null; limited: string | null }>(
      'SELECT call_id::text AS call_id, limited FROM auth.connector_begin_call($1, $2, $3::text[], $4, $5, $6, $7, $8, $9)',
      [sha256hex(token), tool, [...ops], fingerprint(tool, args), summary(args), ip, mcp.callsPerMinute, mcp.callsPerDay, mcp.companyCallsPerDay],
    ),
  );
  const r = rows[0];
  if (!r) return null;
  if (r.limited === 'rate_limited') return { callId: r.call_id, limited: 'rate_limited' };
  if (r.call_id === null) return null;
  return { callId: r.call_id, limited: null };
}

export interface CallEnd {
  result: string;
  ops: readonly string[];
  rows: number | null;
  bytes: number | null;
  ms: number;
  createdId?: string | null;
}

export async function endCall(pool: DbPool, token: string, callId: string, e: CallEnd): Promise<boolean> {
  const rows = await authTx(pool, (c) =>
    c.query<{ ok: boolean }>('SELECT auth.connector_end_call($1, $2::bigint, $3, $4::text[], $5, $6, $7, $8::uuid) AS ok', [
      sha256hex(token),
      callId,
      e.result,
      [...e.ops],
      e.rows,
      e.bytes,
      e.ms,
      e.createdId ?? null,
    ]),
  );
  return rows[0]?.ok === true;
}
