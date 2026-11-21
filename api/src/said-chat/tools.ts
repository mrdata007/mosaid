// Said text chat tools (0430): reuses the exact 9 read-only tools from api/src/voice-chat/tools.ts,
// running under the caller's own rights inside a READ ONLY transaction with pinVerifiedAt = null,
// audited in ai_tool_calls (vendor = 'mosaid_chat', args_summary = NULL).
import { sha256hex } from '../auth/session.js';
import type { DbPool } from '../db.js';
import { fingerprint } from '../mcp/audit.js';
import type { ToolDeps } from '../mcp/run.js';
import { authTx } from '../oauth/store.js';
import {
  VOICE_TOOLS,
  functionDeclarations,
  runVoiceTool,
  voiceToolDeps,
  voiceToolSet,
  type VoiceAnswer,
  type VoiceCallCtx,
  type VoiceToolName,
} from '../voice-chat/tools.js';

export { VOICE_TOOLS, functionDeclarations, runVoiceTool, voiceToolSet, type VoiceAnswer, type VoiceCallCtx, type VoiceToolName };

export interface SaidToolLimits {
  perTurn: number;
  companyPerDay: number;
}

export const SAID_TOOL_LIMITS: SaidToolLimits = { perTurn: 12, companyPerDay: 500 };

export interface SaidAuditOptions {
  saidTurnId: string;
  limits?: SaidToolLimits;
  onSessionInvalid?: () => void;
}

export function saidAudit(o: SaidAuditOptions): NonNullable<ToolDeps['audit']> {
  const limits = o.limits ?? SAID_TOOL_LIMITS;
  return {
    async begin(pool, _mcp, token, tool, ops, args) {
      const rows = await authTx(pool, (c) =>
        c.query<{ call_id: string | null; limited: string | null }>(
          'SELECT call_id::text AS call_id, limited FROM auth.said_tool_begin($1, $2::uuid, $3, $4::text[], $5, $6, $7)',
          [sha256hex(token), o.saidTurnId, tool, [...ops], fingerprint(tool, args), limits.perTurn, limits.companyPerDay],
        ),
      );
      const r = rows[0];
      if (r?.limited === 'rate_limited') return { callId: r.call_id, limited: 'rate_limited' };
      if (!r || r.call_id === null) {
        o.onSessionInvalid?.();
        return null;
      }
      return { callId: r.call_id, limited: null };
    },
    async end(pool, token, callId, e) {
      const rows = await authTx(pool, (c) =>
        c.query<{ ok: boolean }>('SELECT auth.said_tool_end($1, $2::bigint, $3, $4::text[], $5, $6, $7) AS ok', [
          sha256hex(token),
          callId,
          e.result,
          [...e.ops],
          e.rows,
          e.bytes,
          e.ms,
        ]),
      );
      return rows[0]?.ok === true;
    },
  };
}

import type { RegistryEntry } from '../op-registry.js';

export function createSaidToolCtx(o: {
  pool: DbPool;
  now: () => Date;
  registry: ReadonlyMap<string, RegistryEntry>;
  webBase: string;
  token: string;
  saidTurnId: string;
  ip: string;
  signal?: AbortSignal;
  onSessionInvalid?: () => void;
  limits?: SaidToolLimits;
}): VoiceCallCtx {
  const audit = saidAudit({
    saidTurnId: o.saidTurnId,
    ...(o.limits ? { limits: o.limits } : {}),
    ...(o.onSessionInvalid ? { onSessionInvalid: o.onSessionInvalid } : {}),
  });
  const deps = voiceToolDeps({ pool: o.pool, now: o.now, registry: o.registry, webBase: o.webBase, audit });
  const tools = voiceToolSet(deps);
  return {
    tools,
    token: o.token,
    voiceSessionId: o.saidTurnId,
    ip: o.ip,
    ...(o.signal ? { signal: o.signal } : {}),
  };
}
