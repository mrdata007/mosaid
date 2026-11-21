// "Parler à Said": the read tools the live voice may call (plan 2026-11-21 §3.2, slice S2).
// The MCP read tools are reused as they are: registerReadTools() is given a collector instead of an
// McpServer, and every call still goes through runReadTool (allow-list, stepUp refusal, audit before /
// after, "no row, no answer"). What changes for voice, through ToolDeps.host:
//   - the session is the caller's web session (dbSessions), forced READ ONLY, pinVerifiedAt always null,
//     shop phones refused; it is re-read on every op (logout / revoked device ends the conversation);
//   - only the 9 tools of VOICE_TOOLS exist; anything else is refused before any database work;
//   - the model's arguments are parsed here (the MCP SDK did it for the connector);
//   - answers: text only (never structuredContent), at most 4 000 characters, lists at most 10 rows,
//     10 s at most ("pas de réponse").
import type { AuthInfo, CallToolResult } from '@modelcontextprotocol/server';
import { z } from '@erp/contract';
import type { McpConfig } from '../config.js';
import type { DbPool } from '../db.js';
import type { SessionResolver } from '../executor.js';
import type { RegistryEntry } from '../op-registry.js';
import { dbSessions } from '../auth/session.js';
import { INTERNAL_REGISTRY } from '../registry/index.js';
import { summary } from '../mcp/audit.js';
import { errorSentence } from '../mcp/format-fr.js';
import type { ToolDeps } from '../mcp/run.js';
import { MCP_INTERNAL_OPS } from '../mcp/tools.js';
import { READ_TOOL_OPS, registerReadTools, type ToolRegistrar } from '../mcp/tools-read.js';

/**
 * The voice tool set: 9 read tools, MCP names unchanged (pinned by a test: a subset of READ_TOOL_OPS,
 * no draft tool, no stepUp op). Left out on purpose: paiements, tva_resume, chantiers, production,
 * projets, marches, mosaid_contexte, search, fetch.
 */
export const VOICE_TOOLS = [
  'compta_tableau_de_bord',
  'caisses',
  'creances_clients',
  'dettes_fournisseurs',
  'totaux',
  'stock',
  'rechercher',
  'lister',
  'consulter',
] as const satisfies readonly (keyof typeof READ_TOOL_OPS)[];
export type VoiceToolName = (typeof VOICE_TOOLS)[number];

export const VOICE_ANSWER_MAX = 4_000;
export const VOICE_ROWS_MAX = 10;
export const VOICE_TOOL_TIMEOUT_MS = 10_000;
export const VOICE_CLIENT_ID = 'mosaid-voice';

export const UNKNOWN_TOOL_SENTENCE = "Cet outil n'existe pas pour Said.";
export const NO_ANSWER_SENTENCE = "Mosaid n'a pas répondu à temps (pas de réponse). Réessayez.";

// ---- the collector -------------------------------------------------------------------------------

type Handler = (args: unknown, ctx: { http?: { authInfo?: AuthInfo } }) => Promise<CallToolResult>;

export interface CollectedTool {
  title: string;
  description: string;
  inputSchema: z.ZodType;
  handler: Handler;
}

/** Every read tool as registerReadTools builds it, keyed by name (deps carry the voice host). */
export function collectReadTools(deps: ToolDeps): Map<string, CollectedTool> {
  const tools = new Map<string, CollectedTool>();
  const collector: ToolRegistrar = {
    registerTool(name, config, handler) {
      const c = config as unknown as { title: string; description: string; inputSchema: z.ZodType };
      tools.set(name, { title: c.title, description: c.description, inputSchema: c.inputSchema, handler: handler as unknown as Handler });
    },
  };
  registerReadTools(collector, deps);
  return tools;
}

/** The voice set only. Throws at start-up if a VOICE_TOOLS name is not a registered read tool. */
export function voiceToolSet(deps: ToolDeps): ReadonlyMap<VoiceToolName, CollectedTool> {
  const all = collectReadTools(deps);
  const set = new Map<VoiceToolName, CollectedTool>();
  for (const name of VOICE_TOOLS) {
    const t = all.get(name);
    if (!t) throw new Error(`voice_tool_missing:${name}`);
    set.set(name, t);
  }
  return set;
}

// ---- deps: the voice host --------------------------------------------------------------------------

/**
 * The voice tools' session: the web session, refused for a shop phone, READ ONLY whatever is asked,
 * pinVerifiedAt null even if the owner typed the PIN a minute ago (every stepUp op -> pin_required).
 */
export function voiceSessions(_opts?: { readOnly: boolean }): SessionResolver {
  return async (conn, token) => {
    const s = await dbSessions(conn, token);
    if (!s || s.isShop) return null;
    await conn.query('SET TRANSACTION READ ONLY');
    return { ...s, pinVerifiedAt: null };
  };
}

/**
 * runReadTool reads `mcp` only for the connector session, the connector audit and the web link base;
 * the voice host replaces all three. This stand-in keeps ToolDeps' type without any connector value.
 */
export const VOICE_MCP_STANDIN: McpConfig = {
  issuer: 'urn:mosaid:voice',
  resource: 'urn:mosaid:voice',
  consentUrl: 'urn:mosaid:voice',
  redirectUris: [],
  cimdHosts: [],
  devLoopback: false,
  callsPerMinute: 0,
  callsPerDay: 0,
  companyCallsPerDay: 0,
  draftsPerMinute: 0,
  draftsPerDay: 0,
  companyDraftsPerMinute: 0,
  companyDraftsPerDay: 0,
  registerIpMax: 0,
};

export interface VoiceDepsInput {
  pool: DbPool;
  now: () => Date;
  /** The public registry; the internal ops the read tools need are added here (as /mcp does). */
  registry: ReadonlyMap<string, RegistryEntry>;
  /** The web app's origin, for the record links in answers. */
  webBase: string;
  audit: NonNullable<ToolDeps['audit']>;
  /** Tests only. */
  sessions?: (opts: { readOnly: boolean }) => SessionResolver;
}

export function voiceToolDeps(i: VoiceDepsInput): ToolDeps {
  const registry = new Map(i.registry);
  for (const name of MCP_INTERNAL_OPS) {
    const e = INTERNAL_REGISTRY.get(name);
    if (!e) throw new Error(`mcp_internal_op_missing:${name}`);
    registry.set(name, e);
  }
  return {
    pool: i.pool,
    mcp: VOICE_MCP_STANDIN,
    now: i.now,
    registry,
    audit: i.audit,
    host: { sessions: i.sessions ?? voiceSessions, webBase: i.webBase },
  };
}

// ---- audit and limits ----------------------------------------------------------------------------

export interface VoiceLimits {
  perMinute: number;
  perConversation: number;
  companyPerDay: number;
}
export const VOICE_LIMITS: VoiceLimits = { perMinute: 8, perConversation: 40, companyPerDay: 300 };

const casablancaDay = (d: Date): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca' }).format(d);

/**
 * In-memory counters (v1, one API process): calls per conversation per minute and in total, calls per
 * company per Casablanca day. One instance for the whole server. A refused call does not count.
 * TODO(S1 / lead): move into auth.voice_tool_begin (see voiceAudit) so the limits hold across
 * processes and restarts, counted on ai_tool_calls like the connector's.
 */
export class VoiceCallLimiter {
  private readonly minute = new Map<string, number[]>();
  private readonly total = new Map<string, number>();
  private readonly company = new Map<string, number>();
  private day = '';

  constructor(private readonly limits: VoiceLimits = VOICE_LIMITS) {}

  /** true = the call may run (and is counted). */
  take(voiceSessionId: string, companyId: string, at: Date): boolean {
    const day = casablancaDay(at);
    if (day !== this.day) {
      this.company.clear();
      this.day = day;
    }
    const t = at.getTime();
    const recent = (this.minute.get(voiceSessionId) ?? []).filter((x) => t - x < 60_000);
    const total = this.total.get(voiceSessionId) ?? 0;
    const co = this.company.get(companyId) ?? 0;
    if (recent.length >= this.limits.perMinute || total >= this.limits.perConversation || co >= this.limits.companyPerDay) {
      this.minute.set(voiceSessionId, recent);
      return false;
    }
    recent.push(t);
    this.minute.set(voiceSessionId, recent);
    this.total.set(voiceSessionId, total + 1);
    this.company.set(companyId, co + 1);
    return true;
  }

  /** The conversation ended: drop its counters (the company's day count stays). */
  forget(voiceSessionId: string): void {
    this.minute.delete(voiceSessionId);
    this.total.delete(voiceSessionId);
  }
}

export interface VoiceCallLog {
  tool: string;
  ops: readonly string[];
  argsSummary: string;
  result: string | null;
  rows: number | null;
  ms: number | null;
}

export type VoiceAudit = NonNullable<ToolDeps['audit']> & { readonly calls: readonly VoiceCallLog[] };

/**
 * The voice audit, same shape as ToolDeps.audit (begin before the work, end after).
 *
 * TODO(S1 / lead): today the rows live in memory for the conversation only (`calls`), the owner's AI
 * log screen does not show them yet. Plan §3.2 wants them in ai_tool_calls (vendor 'mosaid_voice',
 * client_name 'Parler à Said', device_id = the web device) through two SQL functions, same shape as
 * auth.connector_begin_call / auth.connector_end_call:
 *   auth.voice_tool_begin(p_token_hash text, p_voice_session uuid, p_tool text, p_ops text[],
 *       p_fingerprint text, p_summary text, p_ip text, p_per_minute int, p_per_conversation int,
 *       p_company_per_day int) RETURNS TABLE (call_id bigint, limited text)
 *     -- null row = the web session is no longer valid; limited = 'rate_limited' -> no pending row
 *   auth.voice_tool_end(p_token_hash text, p_call_id bigint, p_result text, p_ops text[],
 *       p_rows int, p_bytes int, p_ms int) RETURNS boolean
 * When they exist, begin/end below call them (as audit.ts does) and VoiceCallLimiter goes away.
 */
export function voiceAudit(limiter: VoiceCallLimiter, o: { voiceSessionId: string; companyId: string; now: () => Date }): VoiceAudit {
  const calls: VoiceCallLog[] = [];
  return {
    calls,
    async begin(_pool, _mcp, _token, tool, ops, args) {
      if (!limiter.take(o.voiceSessionId, o.companyId, o.now())) return { callId: null, limited: 'rate_limited' };
      calls.push({ tool, ops: [...ops], argsSummary: summary(args), result: null, rows: null, ms: null });
      return { callId: String(calls.length), limited: null };
    },
    async end(_pool, _token, callId, e) {
      const c = calls[Number(callId) - 1];
      if (!c || c.result !== null) return false;
      c.result = e.result;
      c.rows = e.rows;
      c.ms = e.ms;
      return true;
    },
  };
}

// ---- function declarations for Gemini -------------------------------------------------------------

/** Keys of Google's OpenAPI-like schema subset that we keep; every other key is dropped. */
const KEEP = new Set(['type', 'properties', 'required', 'enum', 'items', 'description', 'format', 'nullable']);
/** `format` values Gemini documents (string: enum / date-time; numbers: int32 / int64 / float / double). */
const FORMATS = new Set(['enum', 'date-time', 'int32', 'int64', 'float', 'double']);

/** JSON Schema (zod) -> Gemini's subset: no $schema, additionalProperties, default, pattern, bounds. */
export function toGeminiSchema(s: unknown): Record<string, unknown> {
  if (s === null || typeof s !== 'object') return {};
  const src = s as Record<string, unknown>;
  // A union zod writes as anyOf (e.g. x | null): keep the first non-null branch, nullable when null was one.
  if (Array.isArray(src.anyOf)) {
    const branches = src.anyOf as Record<string, unknown>[];
    const real = branches.filter((b) => b.type !== 'null');
    const out = toGeminiSchema(real[0] ?? {});
    if (real.length < branches.length) out.nullable = true;
    if (typeof src.description === 'string' && out.description === undefined) out.description = src.description;
    return out;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === 'const') out.enum = [v];
    if (!KEEP.has(k)) continue;
    if (k === 'properties' && v && typeof v === 'object') {
      out.properties = Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([p, ps]) => [p, toGeminiSchema(ps)]));
    } else if (k === 'items') {
      out.items = toGeminiSchema(v);
    } else if (k === 'format') {
      if (typeof v === 'string' && FORMATS.has(v)) out.format = v;
    } else if (k === 'type' && Array.isArray(v)) {
      const types = v.filter((x) => x !== 'null');
      out.type = types[0];
      if (types.length < v.length) out.nullable = true;
    } else {
      out[k] = v;
    }
  }
  if (out.enum !== undefined && out.type === undefined) out.type = 'string';
  return out;
}

const LIGNES_HINT = `Lignes à lire (${VOICE_ROWS_MAX} au plus)`;

/** One declaration per voice tool, for the Live setup's `functionDeclarations`. */
export function functionDeclarations(tools: ReadonlyMap<VoiceToolName, CollectedTool>): { name: string; description: string; parameters: Record<string, unknown> }[] {
  return VOICE_TOOLS.flatMap((name) => {
    const t = tools.get(name);
    if (!t) return [];
    const parameters = toGeminiSchema(z.toJSONSchema(t.inputSchema, { io: 'input', unrepresentable: 'any' }));
    const props = parameters.properties as Record<string, Record<string, unknown>> | undefined;
    if (props?.lignes) props.lignes = { ...props.lignes, description: LIGNES_HINT };
    return [{ name, description: t.description, parameters }];
  });
}

// ---- one call from the model -----------------------------------------------------------------------

export interface VoiceCallCtx {
  tools: ReadonlyMap<VoiceToolName, CollectedTool>;
  /** The caller's web session token (re-checked by every op). */
  token: string;
  voiceSessionId: string;
  ip?: string | null;
  timeoutMs?: number;
  /** The bridge's abort (conversation ended): answered like a timeout. */
  signal?: AbortSignal;
}

export interface VoiceAnswer {
  text: string;
  isError: boolean;
}

const isVoiceTool = (name: string): name is VoiceToolName => (VOICE_TOOLS as readonly string[]).includes(name);

/** Cuts a spoken answer at 4 000 characters. */
export function capVoice(text: string): string {
  if (text.length <= VOICE_ANSWER_MAX) return text;
  const tail = '\n… (réponse coupée)';
  return text.slice(0, VOICE_ANSWER_MAX - tail.length) + tail;
}

/** Lists: `lignes` at most 10 (10 when the model did not say). */
function capRows(schema: z.ZodType, args: unknown): unknown {
  if (!(schema instanceof z.ZodObject) || !('lignes' in schema.shape)) return args;
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return args;
  const a = args as Record<string, unknown>;
  const n = typeof a.lignes === 'number' ? Math.min(a.lignes, VOICE_ROWS_MAX) : VOICE_ROWS_MAX;
  return { ...a, lignes: n };
}

/** Never throws: a refusal is a French sentence with isError. Text only, never structuredContent. */
export async function runVoiceTool(name: string, args: unknown, ctx: VoiceCallCtx): Promise<VoiceAnswer> {
  const tool = isVoiceTool(name) ? ctx.tools.get(name) : undefined;
  if (!tool) return { text: UNKNOWN_TOOL_SENTENCE, isError: true };
  const parsed = tool.inputSchema.safeParse(capRows(tool.inputSchema, args ?? {}));
  if (!parsed.success) return { text: errorSentence('invalid_input'), isError: true };
  if (ctx.signal?.aborted) return { text: NO_ANSWER_SENTENCE, isError: true };

  const authInfo: AuthInfo = {
    token: ctx.token,
    clientId: VOICE_CLIENT_ID,
    scopes: ['mosaid.read'],
    extra: { ip: ctx.ip ?? null, voiceSessionId: ctx.voiceSessionId },
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), ctx.timeoutMs ?? VOICE_TOOL_TIMEOUT_MS);
    onAbort = () => resolve('late');
    ctx.signal?.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const work = tool.handler(parsed.data, { http: { authInfo } }).catch((): CallToolResult => ({ content: [{ type: 'text', text: errorSentence('internal') }], isError: true }));
    const r = await Promise.race([work, late]);
    if (r === 'late') return { text: NO_ANSWER_SENTENCE, isError: true };
    const text = r.content
      .filter((c): c is { type: 'text'; text: string } => c.type === 'text')
      .map((c) => c.text)
      .join('\n');
    return { text: capVoice(text), isError: r.isError === true };
  } finally {
    clearTimeout(timer);
    if (onAbort) ctx.signal?.removeEventListener('abort', onAbort);
  }
}
