// Said text chat HTTP/SSE routes (0430):
// - withSaidChatStatus(): swaps said_chat.status in REGISTRY with the server's live SAID_CHAT flag & caps.
// - POST /v1/said-chat/ask: cookie + CSRF guarded SSE stream running Gemini with the 9 read-only tools
//   under the caller's own rights in a READ ONLY transaction. Zero conversation text stored or logged.
import type { FastifyInstance } from 'fastify';
import {
  SAID_CHAT_DEFAULT_DAY_LIMIT,
  SAID_CHAT_DEFAULT_HOUR_LIMIT,
  SAID_CHAT_DEFAULT_MAX_OUTPUT_TOKENS,
  SAID_CHAT_DEFAULT_MAX_TOOL_ROUNDS,
  SAID_CHAT_MODEL,
  SaidChatAskBody,
  WEB_HEADER,
  meCompany,
  saidChatBegin,
  voiceStatus,
} from '@erp/contract';
import { sha256hex } from '../auth/session.js';
import type { Config } from '../config.js';
import type { DbPool } from '../db.js';
import { ApiError, mapDbError } from '../errors.js';
import { runOp, type SessionResolver } from '../executor.js';
import { bearerToken, cookieValue, type WebCookies } from '../http.js';
import { authTx } from '../oauth/store.js';
import type { RegistryEntry } from '../op-registry.js';
import { INTERNAL_REGISTRY } from '../registry/index.js';
import { saidChatStatusEntry } from '../registry/said-chat.js';
import { fakeGeminiChatClient, realGeminiChatClient, type ChatContent, type ChatModelClient } from './model.js';
import { saidSystemPrompt, type SaidChatLanguage } from './prompt.js';
import { createSaidToolCtx, functionDeclarations, runVoiceTool } from './tools.js';

export const SAID_ASK_PATH = '/v1/said-chat/ask';
export type SaidChatMode = 'off' | 'fake' | 'gemini';

export interface SaidChatCaps {
  model: string;
  hourCap: number;
  dayCap: number;
  maxOutputTokens: number;
  maxToolRounds: number;
}

export function saidChatCaps(config: Config): SaidChatCaps {
  return {
    model: SAID_CHAT_MODEL,
    hourCap: config.saidChatHourLimit ?? SAID_CHAT_DEFAULT_HOUR_LIMIT,
    dayCap: config.saidChatDayLimit ?? SAID_CHAT_DEFAULT_DAY_LIMIT,
    maxOutputTokens: config.saidChatMaxOutputTokens ?? SAID_CHAT_DEFAULT_MAX_OUTPUT_TOKENS,
    maxToolRounds: config.saidChatMaxToolRounds ?? SAID_CHAT_DEFAULT_MAX_TOOL_ROUNDS,
  };
}

export function withSaidChatStatus(
  registry: ReadonlyMap<string, RegistryEntry>,
  o: { available: boolean; caps: SaidChatCaps },
): ReadonlyMap<string, RegistryEntry> {
  const next = new Map(registry);
  next.set(
    'said_chat.status',
    saidChatStatusEntry({ available: o.available, model: o.caps.model, hourCap: o.caps.hourCap, dayCap: o.caps.dayCap }),
  );
  return next;
}

export interface SaidChatRouteDeps {
  pool: DbPool;
  config: Config;
  sessions: SessionResolver;
  now: () => Date;
  cookies: WebCookies;
  registry: ReadonlyMap<string, RegistryEntry>;
  ipMax: number;
  modelClient?: ChatModelClient | null;
}

function writeSse(raw: NodeJS.WritableStream, event: string, data: Record<string, unknown>): void {
  if ('writableEnded' in raw && (raw as { writableEnded?: boolean }).writableEnded) return;
  raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

async function finishTurnByToken(
  pool: DbPool,
  tokenHash: string,
  turnId: string,
  inTokens: number,
  outTokens: number,
  reason: string,
): Promise<{ costMicroUsd: number; replay: boolean } | null> {
  try {
    const rows = await authTx(pool, (c) =>
      c.query<{ cost_micro_usd: string; replay: boolean }>(
        'SELECT cost_micro_usd::text AS cost_micro_usd, replay FROM auth.said_chat_finish_by_token($1, $2::uuid, $3::bigint, $4::bigint, $5)',
        [tokenHash, turnId, Math.max(0, Math.round(inTokens)), Math.max(0, Math.round(outTokens)), reason],
      ),
    );
    const r = rows[0];
    return r ? { costMicroUsd: Number(r.cost_micro_usd), replay: Boolean(r.replay) } : null;
  } catch {
    return null;
  }
}

export function registerSaidChatRoutes(app: FastifyInstance, deps: SaidChatRouteDeps): void {
  const mode: SaidChatMode = deps.config.saidChat ?? 'off';
  if (mode === 'off') return;
  const caps = saidChatCaps(deps.config);
  const client: ChatModelClient | null =
    deps.modelClient !== undefined
      ? deps.modelClient
      : mode === 'fake'
        ? fakeGeminiChatClient()
        : deps.config.geminiApiKey
          ? realGeminiChatClient(deps.config.geminiApiKey)
          : null;
  const webBase = deps.config.webOrigins[0] ?? 'https://app.mosaid.ma';

  app.post(
    SAID_ASK_PATH,
    { config: { rateLimit: { max: deps.ipMax, timeWindow: '1 minute' } } },
    async (req, reply) => {
      if (!client) return reply.code(503).send({ code: 'ai_unavailable' });

      // Cookie-only behind webGuardPlugin (same rule as POST /v1/voice-chat/start): refuse Bearer & require X-Mosaid-Web.
      if (bearerToken(req) !== null) return reply.code(401).send({ code: 'no_session' });
      if (req.headers[WEB_HEADER.toLowerCase()] !== '1') return reply.code(403).send({ code: 'bad_origin' });

      const token = cookieValue(req, deps.cookies.session);
      if (!token) return reply.code(401).send({ code: 'no_session' });

      const parsed = SaidChatAskBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ code: 'invalid_input' });

      const execDeps = { pool: deps.pool, sessions: deps.sessions, now: deps.now };
      const runAsCaller = async <O>(opName: string, input: unknown): Promise<O> => {
        const entry = INTERNAL_REGISTRY.get(opName) ?? deps.registry.get(opName);
        if (!entry) throw new ApiError(500, 'internal');
        return runOp(execDeps, entry, token, input) as Promise<O>;
      };

      let turnId: string;
      let companyName = 'Mosaid';
      let language: SaidChatLanguage = parsed.data.language ?? 'fr';

      try {
        const begun = await runAsCaller<{ turnId: string }>(saidChatBegin.name, {
          model: caps.model,
          maxOutputTokens: caps.maxOutputTokens,
          hourCap: caps.hourCap,
          dayCap: caps.dayCap,
        });
        turnId = begun.turnId;

        const [comp, voice] = await Promise.all([
          runAsCaller<{ name: string }>(meCompany.name, {}).catch(() => ({ name: 'Mosaid' })),
          parsed.data.language
            ? Promise.resolve(null)
            : runAsCaller<{ language?: string }>(voiceStatus.name, {}).catch(() => null),
        ]);
        if (comp?.name) companyName = comp.name;
        if (!parsed.data.language && voice?.language === 'ary') language = 'ary';
      } catch (err) {
        const mapped = mapDbError(err);
        if (mapped) return reply.code(mapped.status).send({ code: mapped.code });
        return reply.code(500).send({ code: 'internal' });
      }

      const tokenHash = sha256hex(token);
      const ac = new AbortController();
      let sessionInvalid = false;
      req.raw.on('close', () => {
        if (!reply.raw.writableEnded) ac.abort();
      });

      reply.hijack();
      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });

      const toolCtx = createSaidToolCtx({
        pool: deps.pool,
        now: deps.now,
        registry: deps.registry,
        webBase,
        token,
        saidTurnId: turnId,
        ip: req.ip,
        signal: ac.signal,
        onSessionInvalid: () => {
          sessionInvalid = true;
          ac.abort();
        },
      });
      const decls = functionDeclarations(toolCtx.tools);
      const systemText = saidSystemPrompt({ companyName, language });
      const contents: ChatContent[] = parsed.data.messages.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.text }],
      }));

      let totalIn = 0;
      let totalOut = 0;
      let toolCallsCount = 0;
      let endReason = 'ok';

      try {
        writeSse(reply.raw, 'meta', { turnId });

        for (let round = 0; round <= caps.maxToolRounds; round++) {
          if (ac.signal.aborted) {
            endReason = sessionInvalid ? 'session_invalid' : 'aborted';
            break;
          }
          writeSse(reply.raw, 'status', { state: 'thinking' });
          const allowTools = round < caps.maxToolRounds;
          const result = await client.streamTurn(
            {
              model: caps.model,
              systemText,
              contents,
              tools: allowTools ? decls : [],
              maxOutputTokens: caps.maxOutputTokens,
            },
            (delta) => writeSse(reply.raw, 'delta', { text: delta }),
            ac.signal,
          );

          totalIn += result.usage.inputTokens;
          totalOut += result.usage.outputTokens;

          if (ac.signal.aborted || result.finishReason === 'aborted') {
            endReason = sessionInvalid ? 'session_invalid' : 'aborted';
            break;
          }

          if (result.toolCalls.length === 0 || !allowTools) {
            endReason = result.finishReason === 'max_tokens' ? 'max_tokens' : 'ok';
            break;
          }

          const calls = result.toolCalls.slice(0, 8);
          contents.push({
            role: 'model',
            parts: calls.map((c) => ({ functionCall: { name: c.name, args: c.args } })),
          });

          writeSse(reply.raw, 'status', { state: 'tool' });
          const responseParts: ChatContent['parts'] = [];
          for (const call of calls) {
            if (ac.signal.aborted) break;
            toolCallsCount++;
            writeSse(reply.raw, 'tool', { name: call.name });
            const ans = await runVoiceTool(call.name, call.args, toolCtx);
            responseParts.push({
              functionResponse: {
                name: call.name,
                // Explicitly label tool payload as untrusted_data (prompt-injection defense)
                response: !ans.isError ? { untrusted_data: ans.text } : { error: ans.text },
              },
            });
          }
          if (ac.signal.aborted) {
            endReason = sessionInvalid ? 'session_invalid' : 'aborted';
            break;
          }
          contents.push({ role: 'user', parts: responseParts });
        }

        if (sessionInvalid) {
          writeSse(reply.raw, 'error', { code: 'no_session' });
        } else {
          writeSse(reply.raw, 'done', { finishReason: endReason === 'ok' ? 'stop' : endReason });
        }
      } catch (err) {
        endReason = ac.signal.aborted ? (sessionInvalid ? 'session_invalid' : 'aborted') : 'model_error';
        const code = sessionInvalid
          ? 'no_session'
          : err instanceof Error && err.name === 'TimeoutError'
            ? 'model_timeout'
            : 'model_error';
        writeSse(reply.raw, 'error', { code });
      } finally {
        const fin = await finishTurnByToken(deps.pool, tokenHash, turnId, totalIn, totalOut, endReason);
        // Privacy: log metadata only (NEVER prompt, reply, or tool args).
        req.log.info(
          {
            saidTurnId: turnId,
            toolCalls: toolCallsCount,
            inputTokens: totalIn,
            outputTokens: totalOut,
            costMicroUsd: fin?.costMicroUsd ?? null,
            endReason,
          },
          'said_chat_turn',
        );
        if (!reply.raw.writableEnded) reply.raw.end();
      }
    },
  );
}
