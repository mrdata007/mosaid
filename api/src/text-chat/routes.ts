import { creditStatus, exhausted } from '../ai/credits.js';
// Mosaid IA text chat routes (0850): POST /v1/text-chat/message.
//
// Reuses the voice assistant's read-only brain:
//   - Same 9 read-only tools (voiceToolSet / runVoiceTool, forced READ ONLY, pinVerifiedAt null, no shop)
//   - Margins, future cash and VAT: cards only (cards.ts). No figure of theirs passes through this file or the AI
//   - Same limits (VOICE_LIMITS: 8/min, 40/conversation, 300/company/day in auth.text_tool_begin)
//   - Same audit table (ai_tool_calls, vendor 'mosaid_text', args_summary NULL)
//   - Same monthly AI budget (ai_usage, task 'text_chat', app._ai_budget_reserve)
//   - Same access rule as voice (owner or users.manage admin, behind companies.text_chat switch)
//
// Logs: counts and op/tool names only. Never user text, replies, tool answers, company data or keys.
import { randomUUID } from 'node:crypto';
import {
  TEXT_CHAT_MODEL,
  TextChatMessageBody,
  type TextChatCard,
  WEB_HEADER,
  type z,
} from '@erp/contract';
import type { FastifyInstance } from 'fastify';
import type { DbPool } from '../db.js';
import { ApiError, mapDbError } from '../errors.js';
import { runOp, type SessionResolver } from '../executor.js';
import { bearerToken, cookieValue, type WebCookies } from '../http.js';
import { sha256hex } from '../auth/session.js';
import { fingerprint } from '../mcp/audit.js';
import type { ToolDeps } from '../mcp/run.js';
import { authTx } from '../oauth/store.js';
import type { RegistryEntry } from '../op-registry.js';
import { INTERNAL_REGISTRY } from '../registry/index.js';
import { companyEnableTextChatEntry, textChatStatusEntry } from '../registry/text-chat.js';
import {
  VOICE_LIMITS,
  functionDeclarations,
  runVoiceTool,
  voiceToolDeps,
  voiceToolSet,
  type VoiceLimits,
} from '../voice-chat/tools.js';
import { addCard, cardDeclarations, cardOf, CARD_SHOWN, CARDS_INTRO } from './cards.js';
import { textSystemPrompt, type TextLanguage } from './prompt.js';
import type { TextChatModelClient, TextChatModelUsage, TextChatTurnMessage } from './client.js';

export const TEXT_CHAT_MESSAGE_PATH = '/v1/text-chat/message';
export type TextChatMode = 'off' | 'fake' | 'gemini';

/** Turn limits (mirror VOICE_LIMITS style): per minute per user and per company per Casablanca day. */
export const TEXT_TURN_LIMITS = { perMinute: 12, companyPerDay: 300 } as const;
const MAX_TOOL_ROUNDS = 4;
const MAX_CALLS_PER_ROUND = 4;
const MODEL_TIMEOUT_MS = 25_000;
const MAX_LINKS = 6;

/** text_chat.status and company.enable_text_chat bound to this server's flags. */
export function withTextChatStatus(
  registry: ReadonlyMap<string, RegistryEntry>,
  o: { available: boolean; inboxReaderAvailable: boolean; model?: string | null | undefined },
): ReadonlyMap<string, RegistryEntry> {
  const status = registry.get('text_chat.status');
  const enable = registry.get('company.enable_text_chat');
  const statusEntry = textChatStatusEntry({
    available: o.available,
    inboxReaderAvailable: o.inboxReaderAvailable,
    model: o.model ?? TEXT_CHAT_MODEL,
  });
  const enableEntry = companyEnableTextChatEntry(o.available);
  const swapStatus = status !== undefined && status.op === statusEntry.op;
  const swapEnable = enable !== undefined && enable.op === enableEntry.op;
  if (!swapStatus && !swapEnable) return registry;
  const copy = new Map(registry);
  if (swapStatus) copy.set('text_chat.status', statusEntry);
  if (swapEnable) copy.set('company.enable_text_chat', enableEntry);
  return copy;
}

export interface TextToolAuditOptions {
  conversationId: string;
  limits?: VoiceLimits;
  onSessionInvalid?: () => void;
}

/**
 * Audit & DB-enforced limits for text chat tool calls (0850 auth.text_tool_begin / end),
 * mirroring voiceAudit in api/src/voice-chat/tools.ts.
 */
export function textToolAudit(o: TextToolAuditOptions): NonNullable<ToolDeps['audit']> {
  const limits = o.limits ?? VOICE_LIMITS;
  return {
    async begin(pool, _mcp, token, tool, ops, args) {
      const rows = await authTx(pool, (c) =>
        c.query<{ call_id: string | null; limited: string | null }>(
          'SELECT call_id::text AS call_id, limited FROM auth.text_tool_begin($1, $2::uuid, $3, $4::text[], $5, $6, $7, $8)',
          [sha256hex(token), o.conversationId, tool, [...ops], fingerprint(tool, args), limits.perMinute, limits.perConversation, limits.companyPerDay],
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
        c.query<{ ok: boolean }>('SELECT auth.text_tool_end($1, $2::bigint, $3, $4::text[], $5, $6, $7) AS ok', [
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

const SAFE_APP_PATH = /^\/a\/[a-zA-Z0-9/_?&=%.-]{1,300}$/;

function normalizeAppPath(raw: string, webBase: string): string | null {
  const trimmed = raw.trim();
  if (SAFE_APP_PATH.test(trimmed)) return trimmed;
  if (webBase && trimmed.startsWith(webBase)) {
    const rel = trimmed.slice(webBase.length);
    if (SAFE_APP_PATH.test(rel)) return rel;
  }
  return null;
}

/**
 * Extracts safe in-app links (`/a/...`) from markdown links `[Label](/a/...)` and strips any
 * external URLs from the links list. Never emits an outside host.
 */
export function extractLinks(text: string, webBase: string, language: TextLanguage): { cleanText: string; links: { label: string; to: string }[] } {
  const seen = new Set<string>();
  const links: { label: string; to: string }[] = [];
  const add = (label: string, rawPath: string) => {
    if (links.length >= MAX_LINKS) return;
    const to = normalizeAppPath(rawPath, webBase);
    if (!to || seen.has(to)) return;
    seen.add(to);
    const cleanLabel = label.replace(/[\r\n]+/g, ' ').trim().slice(0, 160);
    if (cleanLabel) links.push({ label: cleanLabel, to });
  };

  // Match markdown links: [label](target)
  const cleanText = text.replace(/\[([^\]]{1,160})\]\(([^)\s]{1,400})\)/g, (_m, label: string, target: string) => {
    const to = normalizeAppPath(target, webBase);
    if (to) {
      add(label, to);
      return label;
    }
    return label;
  });

  // Also capture bare internal URLs returned by MCP read tools (e.g. "https://app.mosaid.ma/a/comptabilite/factures/uuid")
  if (webBase) {
    const escaped = webBase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const urlRe = new RegExp(`${escaped}(/a/[a-zA-Z0-9/_?&=%.-]{1,300})`, 'g');
    for (const m of cleanText.matchAll(urlRe)) {
      add(language === 'ar' ? 'فتح في مساعد' : 'Ouvrir dans Mosaid', m[1]!);
    }
  }

  return { cleanText: cleanText.trim(), links };
}

export interface TextChatRouteDeps {
  mode: TextChatMode;
  pool: DbPool;
  registry: ReadonlyMap<string, RegistryEntry>;
  sessions: SessionResolver;
  now: () => Date;
  cookies: WebCookies;
  webOrigins: readonly string[];
  client: TextChatModelClient | null;
  ipMax: number;
  /** Tests only: override turn & tool limits. */
  turnLimits?: { perMinute: number; companyPerDay: number };
  toolLimits?: VoiceLimits;
}

export function registerTextChatRoutes(app: FastifyInstance, deps: TextChatRouteDeps): void {
  const beginEntry = INTERNAL_REGISTRY.get('text_chat.begin');
  const companyEntry = deps.registry.get('me.company');
  if (!beginEntry || !companyEntry) throw new Error('text_chat ops missing');
  const exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now, aiChannel: true };
  const origins = new Set(deps.webOrigins);
  const webBase = deps.webOrigins[0] ?? '';
  const perIp = { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } };
  const turnLimits = deps.turnLimits ?? TEXT_TURN_LIMITS;
  /** At most one in-flight text turn per company on this server (prevents parallel races past the last dollar). */
  const activeCompanies = new Set<string>();

  // Tool declarations built once (start-up check that VOICE_TOOLS are all present).
  const declarations = functionDeclarations(
    voiceToolSet(voiceToolDeps({ pool: deps.pool, now: deps.now, registry: deps.registry, webBase, audit: textToolAudit({ conversationId: '00000000-0000-0000-0000-000000000000' }) })),
  );

  app.post(TEXT_CHAT_MESSAGE_PATH, { config: perIp }, async (req, reply) => {
    // Cookie only behind CSRF guard (same rule as /v1/voice-chat/start).
    if (bearerToken(req.headers.authorization) !== null) return reply.code(401).send({ code: 'no_session' });
    const origin = req.headers.origin;
    if (req.headers[WEB_HEADER] !== '1' || typeof origin !== 'string' || !origins.has(origin)) return reply.code(403).send({ code: 'bad_origin' });
    const token = cookieValue(req, deps.cookies.session);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    if (deps.mode === 'off' || !deps.client) return reply.code(403).send({ code: 'text_chat_off' });

    const parsed = TextChatMessageBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ code: 'invalid_input' });
    const input: z.output<typeof TextChatMessageBody> = parsed.data;

    // 1. Read company name & check role / plan / switch / turn limits / AI budget.
    const co = (await runOp(exec, companyEntry, token, {})) as { name: string; constructionPack: boolean };
    const turnId = randomUUID(); // Never reuse the client conversation ID for admission.
    const reserve = async (model: string) => (await runOp(exec, beginEntry, token, {
      model, turnId,
      perMinute: turnLimits.perMinute,
      companyPerDay: turnLimits.companyPerDay,
    })) as { companyId: string; limited: 'rate_limited' | null };
    const initialModel = deps.client.modelFor ? deps.client.modelFor([]) : TEXT_CHAT_MODEL;
    if (!initialModel) return reply.code(403).send({ code: 'text_chat_off' });
    const balance = await creditStatus(exec, token);
    if (balance.throttleState === 'exhausted') return exhausted(reply, balance);
    const begin = await reserve(initialModel);
    if (begin.limited === 'rate_limited') return reply.code(429).send({ code: 'rate_limited' });

    if (activeCompanies.has(begin.companyId)) return reply.code(409).send({ code: 'ai_busy' });
    activeCompanies.add(begin.companyId);

    const tokenHash = sha256hex(token);
    let sessionInvalid = false;
    const audit = textToolAudit({
      conversationId: input.conversationId,
      ...(deps.toolLimits ? { limits: deps.toolLimits } : {}),
      onSessionInvalid: () => (sessionInvalid = true),
    });
    const tools = voiceToolSet(voiceToolDeps({ pool: deps.pool, now: deps.now, registry: deps.registry, webBase, audit }));

    const messages: TextChatTurnMessage[] = [
      ...input.history.map((h) => ({
        role: h.role === 'user' ? ('user' as const) : ('model' as const),
        parts: [{ kind: 'text' as const, text: h.text }],
      })),
      { role: 'user', parts: [{ kind: 'text', text: input.message }] },
    ];
    // The page (route ids + title) is untrusted context: validated by TextChatPage, re-checked in the prompt.
    const systemText = textSystemPrompt({ company: co.name, language: input.language, now: deps.now(), page: input.page, cards: input.cards === true });
    const offered = input.cards ? [...declarations, ...cardDeclarations(co.constructionPack)] : declarations;
    const cards: TextChatCard[] = [];

    let totalIn = 0;
    let totalOut = 0;
    let toolCount = 0;
    const toolNames: string[] = [];
    let outcome: 'ok' | 'echec' = 'echec';
    const toolOutputs: string[] = [];

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), MODEL_TIMEOUT_MS);
    // begin reserves a whole turn (four rounds) at one model's price. Close that
    // reservation before a different model or an extra fallback attempt is paid.
    let pending: (TextChatModelUsage & { model: string }) | undefined =
      { model: initialModel, inputTokens: 0, outputTokens: 0 };
    let costMicroUsd = 0;
    async function settle(result: 'ok' | 'echec') {
      if (!pending) return;
      const row = pending;
      pending = undefined; // Never retry a settlement with an uncertain commit.
      const aborted = result === 'echec' && ac.signal.aborted;
      const inputTokens = row.inputTokens || (aborted ? 4000 : 0);
      const outputTokens = row.outputTokens || (aborted ? 500 : 0);
      totalIn += inputTokens;
      totalOut += outputTokens;
      const rows = await authTx(deps.pool, c =>
        c.query<{ cost: string }>('SELECT auth.text_chat_finish_by_token($1, $2, $3, $4, $5, $6::uuid, $7, $8, $9)::text AS cost', [
          tokenHash, row.model, inputTokens, outputTokens, result, turnId,
          row.cachedTokens ?? 0, row.cacheWriteTokens ?? 0, row.thoughtsTokens ?? 0,
        ]),
      );
      costMicroUsd += Number(rows[0]?.cost ?? 0);
    }
    async function reserveAttempt(model: string, fallback: boolean) {
      if (pending?.model === model && !fallback) return;
      await settle(fallback ? 'echec' : 'ok');
      const next = await reserve(model).catch(error => {
        // A denied fallback is a local policy decision, not an upstream outage.
        const mapped = mapDbError(error);
        if (mapped) throw new ApiError(mapped.status, mapped.code);
        throw error;
      });
      if (next.limited) throw new ApiError(429, 'rate_limited');
      if (next.companyId !== begin.companyId) throw new ApiError(401, 'no_session');
      pending = { model, inputTokens: 0, outputTokens: 0 };
    }
    try {
      let finalReply = '';
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        let metered = false;
        const meter = (usage: TextChatModelUsage) => {
          if (!pending) throw new Error('missing_reservation');
          pending.inputTokens += usage.inputTokens;
          pending.outputTokens += usage.outputTokens;
          pending.cachedTokens = (pending.cachedTokens ?? 0) + (usage.cachedTokens ?? 0);
          pending.cacheWriteTokens = (pending.cacheWriteTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
          pending.thoughtsTokens = (pending.thoughtsTokens ?? 0) + (usage.thoughtsTokens ?? 0);
          metered = true;
        };
        const answer = await deps.client.complete(
          { model: deps.client.modelFor?.(messages) ?? initialModel, systemText, messages, tools: offered,
            language: input.language, accounting: { reserve: reserveAttempt, meter, credits: balance } },
          ac.signal,
        );
        if (!metered) meter(answer.usage); // Fake or injected client without a router.

        if (answer.toolCalls.length === 0) {
          finalReply = answer.text;
          break;
        }
        const calls = answer.toolCalls.slice(0, MAX_CALLS_PER_ROUND);
        messages.push({
          role: 'model',
          parts: [
            ...(answer.text ? [{ kind: 'text' as const, text: answer.text }] : []),
            ...calls.map((call) => ({ kind: 'functionCall' as const, call })),
          ],
        });
        const responseParts: TextChatTurnMessage['parts'] = [];
        for (const call of calls) {
          toolCount++;
          toolNames.push(call.name);
          // A card reads nothing here: the browser does, with the person's own rights. The model is told it is shown, no figure.
          const card = input.cards ? cardOf(call.name, call.args, co.constructionPack) : null;
          if (card) {
            addCard(cards, card);
            responseParts.push({ kind: 'functionResponse', result: { id: call.id, name: call.name, response: { reponse: CARD_SHOWN } } });
            continue;
          }
          const r = await runVoiceTool(call.name, call.args, {
            tools,
            token,
            voiceSessionId: input.conversationId,
            ip: req.ip,
            signal: ac.signal,
          });
          if (sessionInvalid) throw new ApiError(401, 'no_session');
          if (!r.isError) toolOutputs.push(r.text);
          responseParts.push({
            kind: 'functionResponse',
            result: {
              id: call.id,
              name: call.name,
              response: r.isError ? { erreur: r.text } : { reponse: r.text },
            },
          });
        }
        messages.push({ role: 'user', parts: responseParts });
      }

      if (!finalReply && cards.length > 0) finalReply = CARDS_INTRO[input.language];
      if (!finalReply) {
        finalReply =
          input.language === 'ar'
            ? 'لم أتمكن من إتمام الإجابة. أعد المحاولة بسؤال أبسط.'
            : "Je n'ai pas pu finaliser la réponse. Réessayez avec une question plus simple.";
      }

      const { cleanText, links } = extractLinks(finalReply, webBase, input.language);
      // Also surface record links present in tool outputs if the model omitted them
      const extraLinks = extractLinks(toolOutputs.join('\n'), webBase, input.language).links;
      const mergedLinks = [...links];
      for (const l of extraLinks) {
        if (mergedLinks.length >= MAX_LINKS) break;
        if (!mergedLinks.some((x) => x.to === l.to)) mergedLinks.push(l);
      }

      outcome = 'ok';
      // Let Fastify send after finally has settled usage and released the
      // company lock. A caller can start the next turn as soon as it receives this.
      reply.header('cache-control', 'no-store');
      return {
        reply: cleanText,
        links: mergedLinks,
        toolCount,
        ...(cards.length > 0 ? { cards } : {}),
      };
    } catch (e) {
      if (e instanceof ApiError) throw e;
      reply.code(503);
      return { code: 'ai_unavailable' };
    } finally {
      clearTimeout(timer);
      try {
        await settle(outcome);
      } catch {
        /* session purged or db down: logged below */
      } finally {
        activeCompanies.delete(begin.companyId);
      }
      // Log counts and tool names only: NEVER message text, reply text, tool output or keys.
      req.log.info(
        { outcome, toolCount, tools: toolNames, inputTokens: totalIn, outputTokens: totalOut, costMicroUsd },
        'text_chat_turn',
      );
    }
  });
}
