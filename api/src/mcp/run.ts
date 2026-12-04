// The one path every tool takes (MCP plan §3.2-3.3): begin log -> ops (allow-listed, connector session,
// READ ONLY for read tools) -> end log -> answer. A tool never runs SQL of its own: it runs EXISTING
// registry ops through runOp. `ops` is the tool's allow-list (an op outside it throws before any
// database work); the union of every tool's list is TOOL_OPS in tools.ts (pinned by a test).
import type { AuthInfo, CallToolResult } from '@modelcontextprotocol/server';
import { isPayrollOp, PIN_OPS_FROZEN } from '@erp/contract';
import type { McpConfig } from '../config.js';
import type { DbPool } from '../db.js';
import { ApiError, mapDbError } from '../errors.js';
import { runOp, type SessionResolver } from '../executor.js';
import type { RegistryEntry } from '../op-registry.js';
import { sha256hex } from '../auth/session.js';
import { authTx, connectorContext } from '../oauth/store.js';
import { beginCall, endCall, fingerprint, summary } from './audit.js';
import { capAnswer, errorSentence } from './format-fr.js';
import { connectorSessions } from './session.js';

/**
 * A connector, voice or AI tool never runs an op that asks a PIN in any form (PIN reduction 2026-12-04): stepUp (the
 * executor's PIN), pinGate (the database decides the PIN: amount / once / when) or any name of PIN_OPS_FROZEN (every op
 * that asked a PIN before the reduction, so a DROP never opens an op here by accident). The database gate is the second
 * lock: it raises pin_required on the AI channel at any amount.
 */
export function pinOp(name: string, entry: RegistryEntry): boolean {
  return entry.op.stepUp || entry.op.pinGate !== undefined || PIN_OPS_FROZEN.has(name);
}

export interface ToolDeps {
  pool: DbPool;
  mcp: McpConfig;
  now: () => Date;
  registry: ReadonlyMap<string, RegistryEntry>;
  /** Tests replace the log to make it fail. */
  audit?: { begin: typeof beginCall; end: typeof endCall };
  /**
   * Another host of the read tools (voice chat, plan 2026-11-21 §3.2): its own session resolver and web
   * link base instead of the connector's. Read tools only: runDraftTool refuses when it is set.
   */
  host?: { sessions(opts: { readOnly: boolean }): SessionResolver; webBase: string };
}

export interface ToolOut {
  text: string;
  structured: Record<string, unknown>;
  rows: number | null;
  createdId?: string | null;
  /** The page after this one, when there is one (the 40 000-character cut points at it). */
  nextPage?: number;
}

export type OpCall = (name: string, input: unknown) => Promise<unknown>;

export const errorResult = (code: string): CallToolResult => ({ content: [{ type: 'text', text: errorSentence(code) }], isError: true });

export const READ_ANNOTATIONS = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

/** A read tool: scope mosaid.read, every op in a READ ONLY transaction. */
export async function runReadTool(
  deps: ToolDeps,
  auth: AuthInfo | undefined,
  tool: string,
  ops: readonly string[],
  args: unknown,
  work: (call: OpCall) => Promise<ToolOut>,
): Promise<CallToolResult> {
  const token = auth?.token;
  if (!token || ops.length === 0) return errorResult('no_session');
  if (!auth.scopes.includes('mosaid.read')) return errorResult('forbidden_role');
  const audit = deps.audit ?? { begin: beginCall, end: endCall };
  const started = Date.now();
  let begin;
  try {
    const ip = typeof auth.extra?.ip === 'string' ? auth.extra.ip : null;
    begin = await audit.begin(deps.pool, deps.mcp, token, tool, ops, args, ip);
  } catch {
    return errorResult('audit_failed');
  }
  if (!begin) return errorResult('no_session');
  if (begin.limited) return errorResult('rate_limited');

  const used: string[] = [];
  const sessions = deps.host ? deps.host.sessions({ readOnly: true }) : connectorSessions(deps.mcp, { readOnly: true });
  const call: OpCall = async (name, input) => {
    const entry = deps.registry.get(name);
    if (isPayrollOp(name) || !ops.includes(name) || !entry || pinOp(name, entry)) throw new Error('op_not_mapped');
    const parsed = entry.op.input.safeParse(input);
    if (!parsed.success) throw new ApiError(400, 'invalid_input');
    used.push(name);
    return runOp({ pool: deps.pool, sessions, now: deps.now, aiChannel: true }, entry, token, parsed.data);
  };

  let result: CallToolResult;
  let code = 'ok';
  let rows: number | null = null;
  let createdId: string | null = null;
  try {
    const out = await work(call);
    rows = out.rows;
    createdId = out.createdId ?? null;
    result = { content: [{ type: 'text', text: capAnswer(out.text, out.nextPage) }], structuredContent: out.structured };
  } catch (e) {
    const mapped = e instanceof ApiError ? { code: e.code } : mapDbError(e);
    code = mapped?.code ?? 'internal';
    result = errorResult(code);
  }
  const bytes = JSON.stringify(result).length;
  let ended = false;
  try {
    ended = await audit.end(deps.pool, token, begin.callId as string, { result: code, ops: used, rows, bytes, ms: Date.now() - started, createdId });
  } catch {
    ended = false;
  }
  return ended ? result : errorResult('audit_failed');
}

// ---- draft tools (MCP plan §3.2 "Draft tools", M3) ------------------------------------------------
// Scope mosaid.draft (the /mcp route already answers 403 insufficient_scope before the SDK; this is the
// second check, and the database's begin re-reads the scope a third time). The ops run in a normal
// (not READ ONLY) transaction with pinVerifiedAt null: every stepUp op stays pin_required; the tool map
// (TOOL_OPS) and permissions.connector_safe stay the other locks. No duplicate on retry: see 0160.

export const DRAFT_ANNOTATIONS = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

export type DraftState = 'go' | 'replay' | 'busy' | 'rate_limited' | 'drafts_limited' | 'insufficient_scope';
export interface DraftBegin {
  callId: string | null;
  state: DraftState;
  /** The clientEventId for the ops that take one (built by the database from connection, tool, arguments). */
  eventId: string | null;
  /** On 'replay': the draft the first identical call made. */
  createdId: string | null;
}

/** null = the token is no longer valid. */
export async function beginDraft(
  pool: DbPool,
  mcp: McpConfig,
  token: string,
  tool: string,
  ops: readonly string[],
  args: unknown,
  ip: string | null,
): Promise<DraftBegin | null> {
  const rows = await authTx(pool, (c) =>
    c.query<{ call_id: string | null; state: DraftState; event_id: string | null; created_id: string | null }>(
      `SELECT call_id::text AS call_id, state, event_id::text AS event_id, created_id::text AS created_id
         FROM auth.connector_begin_draft($1, $2, $3::text[], $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        sha256hex(token),
        tool,
        [...ops],
        fingerprint(tool, args),
        summary(args),
        ip,
        mcp.callsPerMinute,
        mcp.callsPerDay,
        mcp.companyCallsPerDay,
        mcp.draftsPerMinute,
        mcp.draftsPerDay,
        mcp.companyDraftsPerMinute,
        mcp.companyDraftsPerDay,
      ],
    ),
  );
  const r = rows[0];
  if (!r) return null;
  return { callId: r.call_id, state: r.state, eventId: r.event_id, createdId: r.created_id };
}

/**
 * The draft tools' session: the connector session, not READ ONLY by itself (the plan gate still makes a
 * read-only company's transaction READ ONLY), refused when the connection no longer holds mosaid.draft
 * ("Brouillons autorisés" turned off between the begin and the op). pinVerifiedAt stays null.
 */
export function draftSessions(mcp: McpConfig): SessionResolver {
  const base = connectorSessions(mcp, { readOnly: false });
  return async (conn, token) => {
    const s = await base(conn, token);
    if (!s) return null;
    const c = await connectorContext(conn, token);
    return c && c.scopes.includes('mosaid.draft') ? s : null;
  };
}

/** Business refusal codes a draft op may raise (named in the answer; anything else stays generic). */
const BUSINESS_CODES = new Set(['invalid_amount', 'invalid_rate', 'invalid_quantity', 'invalid_unit', 'invalid_event', 'invalid_transition', 'empty_document', 'invalid_date', 'invalid_lines', 'duplicate', 'invalid_ice', 'invalid_movement']);

/** The French sentence of a draft tool's refusal (the read sentences where they fit). `detail`: a pointer the tool built (1310). */
export function draftErrorSentence(code: string, detail?: string): string {
  switch (code) {
    case 'duplicate_partner':
      // 1310: the existing record (found by the tool with the person's own read rights) or a waiting proposal.
      return detail
        ? `Une fiche avec cet ICE existe déjà : ${detail}. Rien n'a été créé.`
        : "Une fiche avec cet ICE existe déjà dans Mosaid, ou une proposition avec cet ICE attend une décision. Rien n'a été créé.";
    case 'price_required':
      return 'Indiquez un prix unitaire pour chaque ligne sans tarif dans le catalogue.';
    case 'forbidden_role':
    case 'not_member':
      return 'Votre rôle dans Mosaid ne permet pas de préparer ce brouillon.';
    case 'insufficient_scope':
      return "Cette connexion peut seulement lire. Pour préparer des brouillons, le patron doit les autoriser dans Mosaid, puis reconnectez l'assistant en cochant « Préparer des brouillons ».";
    case 'drafts_limited':
      return 'Trop de brouillons demandés. Réessayez dans une minute.';
    case 'draft_busy':
      return 'Ce brouillon est déjà en cours de création. Réessayez dans quelques secondes : le même appel renverra le brouillon créé.';
    case 'not_found':
      return 'Une des fiches demandées est introuvable dans Mosaid (ou vous ne pouvez pas la voir). Cherchez son identifiant avec « rechercher ».';
    case 'invalid_input':
      return 'Demande mal formée : vérifiez les identifiants, les quantités et les montants.';
    case 'no_session':
    case 'pin_required':
    case 'pack_off':
    case 'plan_module_locked':
    case 'account_blocked':
    case 'account_read_only':
    case 'rate_limited':
    case 'audit_failed':
    case 'internal':
      return errorSentence(code);
    default:
      // A business refusal: only a known code is named, never a raw database message.
      return BUSINESS_CODES.has(code) ? `Mosaid a refusé ce brouillon (motif : ${code}). Rien n'a été créé.` : "Mosaid a refusé ce brouillon. Rien n'a été créé.";
  }
}

export const draftErrorResult = (code: string, detail?: string): CallToolResult => ({ content: [{ type: 'text', text: draftErrorSentence(code, detail) }], isError: true });

export interface DraftCtx {
  call: OpCall;
  /** The clientEventId to send (purchase_orders.create, bills.propose, site_requests.draft). */
  eventId: string;
  /** Set when the identical call already made the draft: create nothing again. */
  previousId: string | null;
}

/** A draft tool: scope mosaid.draft, begin (limits + claim + audit row) -> ops -> end (created_id). */
export async function runDraftTool(
  deps: ToolDeps,
  auth: AuthInfo | undefined,
  tool: string,
  ops: readonly string[],
  args: unknown,
  work: (ctx: DraftCtx) => Promise<ToolOut>,
): Promise<CallToolResult> {
  if (deps.host) return draftErrorResult('insufficient_scope');
  const token = auth?.token;
  if (!token || ops.length === 0) return draftErrorResult('no_session');
  if (!auth.scopes.includes('mosaid.draft')) return draftErrorResult('insufficient_scope');
  const end = deps.audit?.end ?? endCall;
  const started = Date.now();
  let begin: DraftBegin | null;
  try {
    const ip = typeof auth.extra?.ip === 'string' ? auth.extra.ip : null;
    begin = await beginDraft(deps.pool, deps.mcp, token, tool, ops, args, ip);
  } catch {
    return draftErrorResult('audit_failed');
  }
  if (!begin) return draftErrorResult('no_session');
  if (begin.state === 'rate_limited' || begin.state === 'drafts_limited' || begin.state === 'insufficient_scope') return draftErrorResult(begin.state);
  if (begin.state === 'busy') return draftErrorResult('draft_busy');
  if (!begin.callId || !begin.eventId) return draftErrorResult('audit_failed');

  const used: string[] = [];
  const sessions = draftSessions(deps.mcp);
  const call: OpCall = async (name, input) => {
    const entry = deps.registry.get(name);
    if (isPayrollOp(name) || !ops.includes(name) || !entry || pinOp(name, entry)) throw new Error('op_not_mapped');
    const parsed = entry.op.input.safeParse(input);
    if (!parsed.success) throw new ApiError(400, 'invalid_input');
    used.push(name);
    return runOp({ pool: deps.pool, sessions, now: deps.now, aiChannel: true }, entry, token, parsed.data);
  };

  let result: CallToolResult;
  let code = 'ok';
  let rows: number | null = null;
  let createdId: string | null = null;
  try {
    const out = await work({ call, eventId: begin.eventId, previousId: begin.state === 'replay' ? begin.createdId : null });
    if (!out.createdId) throw new Error('no_draft');
    rows = out.rows;
    createdId = out.createdId;
    result = { content: [{ type: 'text', text: capAnswer(out.text, out.nextPage) }], structuredContent: out.structured };
  } catch (e) {
    const mapped = e instanceof ApiError ? { code: e.code } : mapDbError(e);
    code = mapped?.code ?? 'internal';
    result = draftErrorResult(code, e instanceof ApiError && code === 'duplicate_partner' ? e.detail : undefined);
  }
  const bytes = JSON.stringify(result).length;
  let ended = false;
  try {
    // A failed call ends its claim with its error code: the claim is released and a retry runs again (0160).
    ended = await end(deps.pool, token, begin.callId, { result: code, ops: used, rows, bytes, ms: Date.now() - started, createdId });
  } catch {
    ended = false;
  }
  return ended ? result : draftErrorResult('audit_failed');
}
