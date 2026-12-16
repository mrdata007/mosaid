import { creditStatus, exhausted } from '../ai/credits.js';
// "Parler à Said" routes (plan 2026-11-21-voice-chat-gemini-live.md §3.1, §3.7; slice S3). Registered
// only when VOICE_CHAT is not 'off' (off: every /v1/voice-chat/* answers 404).
//
//   POST /v1/voice-chat/start  a normal guarded web POST (session cookie + X-Mosaid-Web + listed
//       Origin; a Bearer header is refused so the cookie is only used behind the CSRF guard). Reads the
//       company name, the voice and the app language as the caller, then runs voice_chat.begin (the
//       database's owner / switch / plan / busy / minutes / budget rules) and answers
//       { sessionId, ticket, maxSeconds }. The ticket: 32 random bytes, in memory only, single use,
//       30 s, bound to the session token's hash and the conversation. Unused at 30 s -> voice_chat.finish
//       with zero tokens ('setup_failed'): the reservation is freed.
//   GET /v1/voice-chat/ws  the browser socket. A browser socket cannot send a custom header, so the
//       handler itself wants: an Origin that is present AND listed, Sec-Fetch-Site not cross-site, the
//       session cookie, and as FIRST frame within 5 s {"type":"start","ticket":...} for this cookie's
//       session. Anything else -> close 1008, and Google is never contacted. maxPayload 8 KB.
//       Then one VoiceBridge (bridge.ts) per conversation; every end calls voice_chat.finish once.
//
// Logs: ids, codes, seconds and token counts only. Never audio, text, tool answers, the ticket or a key.
import { createHash, randomBytes } from 'node:crypto';
import websocket from '@fastify/websocket';
import { VOICE_CHAT_MODEL, WEB_HEADER } from '@erp/contract';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { RawData, WebSocket } from 'ws';
import type { Config } from '../config.js';
import type { DbPool } from '../db.js';
import { ApiError, mapDbError } from '../errors.js';
import { runOp, type SessionResolver } from '../executor.js';
import { bearerToken, cookieValue, type WebCookies } from '../http.js';
import { sha256hex } from '../auth/session.js';
import { authTx } from '../oauth/store.js';
import type { RegistryEntry } from '../op-registry.js';
import { INTERNAL_REGISTRY } from '../registry/index.js';
import { companyEnableVoiceChatEntry, voiceChatStatusEntry } from '../registry/voice-chat.js';
import { LIMITS, VoiceBridge, type BrowserLink, type EndReason, type FinishInfo } from './bridge.js';
import type { FunctionDeclaration, LiveClient } from './live.js';
import { systemPrompt, type AppLanguage } from './prompt.js';
import { functionDeclarations, runVoiceTool, voiceAudit, voiceSessions, voiceToolDeps, voiceToolSet } from './tools.js';

export const START_PATH = '/v1/voice-chat/start';
export const WS_PATH = '/v1/voice-chat/ws';
export const TICKET_MS = 30_000;
export const FIRST_FRAME_MS = 5_000;

/** The company's voice (companies.voice, as voice.status reads it) -> a Google prebuilt voice. */
export const LIVE_VOICES: Record<'badr', string> = { badr: 'Orus' };

export type VoiceChatMode = 'off' | 'fake' | 'gemini';

/** voice_chat.status and company.enable_voice_chat bound to this server's flag and caps (plain REGISTRY holds `available: false`). */
export function withVoiceChatStatus(
  registry: ReadonlyMap<string, RegistryEntry>,
  o: { available: boolean; dayMinutes: number; monthMinutes: number },
): ReadonlyMap<string, RegistryEntry> {
  const status = registry.get('voice_chat.status');
  const enable = registry.get('company.enable_voice_chat');
  const statusEntry = voiceChatStatusEntry({ available: o.available, model: VOICE_CHAT_MODEL, dayMinutes: o.dayMinutes, monthMinutes: o.monthMinutes });
  const enableEntry = companyEnableVoiceChatEntry(o.available);
  const swapStatus = status !== undefined && status.op === statusEntry.op;
  const swapEnable = enable !== undefined && enable.op === enableEntry.op;
  if (!swapStatus && !swapEnable) return registry;
  const copy = new Map(registry);
  if (swapStatus) copy.set('voice_chat.status', statusEntry);
  if (swapEnable) copy.set('company.enable_voice_chat', enableEntry);
  return copy;
}

export interface VoiceChatCaps {
  sessionSeconds: number;
  dayMinutes: number;
  monthMinutes: number;
  maxLive: number;
}

export function voiceChatCaps(config: Config): VoiceChatCaps {
  return {
    sessionSeconds: config.voiceChatSessionSeconds ?? 300,
    dayMinutes: config.voiceChatDayMinutes ?? 20,
    monthMinutes: config.voiceChatMonthMinutes ?? 60,
    maxLive: config.voiceChatMaxLive ?? 20,
  };
}

export interface VoiceChatDeps {
  pool: DbPool;
  /** The public registry (me.company, voice.status; the read tools' ops are added by voiceToolDeps). */
  registry: ReadonlyMap<string, RegistryEntry>;
  /** The web session resolver for /start and the ops run as the caller. */
  sessions: SessionResolver;
  now: () => Date;
  cookies: WebCookies;
  webOrigins: readonly string[];
  caps: VoiceChatCaps;
  /** Real (main.ts, VOICE_CHAT=gemini) or the fake. */
  live: LiveClient;
  ipMax: number;
  /** Tests only: shorter waits and a movable clock for the bridges. */
  ticketMs?: number;
  firstFrameMs?: number;
  clock?: () => number;
}

interface Ticket {
  tokenHash: string;
  /** Kept to finish the reservation if the ticket is never used (server memory, 30 s). */
  token: string;
  sessionId: string;
  maxSeconds: number;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
  company: string;
  language: AppLanguage;
  voice: 'badr';
}

const hash = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');
const OPEN = 1;

/** The live conversations and the tickets of this server. One per server (buildServer). */
// VOICE_CHAT_MAX_LIVE and the tickets are counted per api process (server memory): fine while one
// api process runs (security review 2026-11-21); several processes would need a shared count.
export class VoiceChatHub {
  readonly bridges = new Set<VoiceBridge>();
  /** Who each live conversation belongs to: ended at once on logout or when the switch goes off. */
  private readonly owners = new Map<VoiceBridge, { tokenHash: string; companyId: string }>();
  private readonly tickets = new Map<string, Ticket>();
  private closing = false;
  log: { info(o: object, m: string): void; warn(o: object, m: string): void } = { info() {}, warn() {} };

  constructor(readonly deps: VoiceChatDeps) {}

  get live(): number {
    return this.bridges.size;
  }

  get pendingTickets(): number {
    return this.tickets.size;
  }

  issue(t: Omit<Ticket, 'expiresAt' | 'timer'>): string {
    const ticket = randomBytes(32).toString('base64url');
    const key = hash(ticket);
    const ms = this.deps.ticketMs ?? TICKET_MS;
    const timer = setTimeout(() => {
      const left = this.tickets.get(key);
      if (!left) return;
      this.tickets.delete(key);
      this.log.info({ voiceSessionId: left.sessionId, code: 'ticket_expired' }, 'voice_chat_refused');
      void this.finish(left.token, left.sessionId, null, 'setup_failed');
    }, ms);
    timer.unref?.();
    this.tickets.set(key, { ...t, expiresAt: Date.now() + ms, timer });
    return ticket;
  }

  /** The ticket for this session token, consumed; null = unknown, expired, used, or another session's (left as is). */
  take(ticket: string, tokenHash: string): Ticket | null {
    const key = hash(ticket);
    const t = this.tickets.get(key);
    if (!t || t.tokenHash !== tokenHash || t.expiresAt <= Date.now()) return null;
    this.tickets.delete(key);
    clearTimeout(t.timer);
    return t;
  }

  /**
   * Closes the conversation once and books its real tokens (the database answers `replay` to a second
   * call). By the web session's token hash under app_auth (0226), not as the caller: a logout
   * mid-conversation has already revoked the session, and the real cost must still be booked. The
   * database checks the session is the user, company and device that began the conversation.
   * Never throws.
   */
  async finish(token: string, sessionId: string, info: FinishInfo | null, reason: EndReason | 'busy'): Promise<void> {
    const u = info?.usage ?? { textIn: 0, audioIn: 0, textOut: 0, audioOut: 0 };
    try {
      const rows = await authTx(this.deps.pool, (c) =>
        c.query<{ cost: string; replay: boolean }>(
          'SELECT cost_micro_usd::text AS cost, replay FROM auth.voice_chat_finish_by_token($1, $2, $3, $4, $5, $6, $7, $8)',
          [sha256hex(token), sessionId, info?.seconds ?? 0, u.textIn, u.audioIn, u.textOut, u.audioOut, reason],
        ),
      );
      const r = rows[0]!;
      this.log.info({ voiceSessionId: sessionId, reason, costMicroUsd: Number(r.cost), replay: r.replay }, 'voice_chat_finished');
    } catch (e) {
      // Session row gone (purged) or the database down: the next begin of the company closes the
      // conversation at its worst case after 10 minutes (0225 _voice_chat_dead).
      const code = e instanceof ApiError ? e.code : (mapDbError(e)?.code ?? 'internal');
      this.log.warn({ voiceSessionId: sessionId, reason, code }, 'voice_chat_finish_failed');
    }
  }

  /**
   * May this live conversation go on? (0226 auth.voice_chat_alive: session valid, owner, device, switch
   * on, conversation open.) Fails closed: an error answers 'session_invalid'.
   */
  async alive(token: string, sessionId: string): Promise<{ reason: EndReason | null; companyId: string | null }> {
    try {
      const rows = await authTx(this.deps.pool, (c) =>
        c.query<{ state: string; company_id: string | null }>('SELECT state, company_id::text AS company_id FROM auth.voice_chat_alive($1, $2)', [
          sha256hex(token),
          sessionId,
        ]),
      );
      const r = rows[0];
      if (!r) return { reason: 'session_invalid', companyId: null };
      const reason: EndReason | null =
        r.state === 'ok' ? null : r.state === 'voice_chat_off' ? 'voice_chat_off' : r.state === 'forbidden_role' ? 'forbidden_role' : 'session_invalid';
      return { reason, companyId: r.company_id };
    } catch {
      return { reason: 'session_invalid', companyId: null };
    }
  }

  track(b: VoiceBridge, tokenHash: string, companyId: string): void {
    this.bridges.add(b);
    this.owners.set(b, { tokenHash, companyId });
  }

  untrack(b: VoiceBridge): void {
    this.bridges.delete(b);
    this.owners.delete(b);
  }

  /** Logout: the conversations of that web session end now (not at the next 10 s check). */
  endBySessionHash(tokenHash: string): void {
    for (const [b, o] of this.owners) if (o.tokenHash === tokenHash) void b.end('session_invalid');
  }

  /** The switch went off: every live conversation of the company ends now. */
  endByCompany(companyId: string): void {
    for (const [b, o] of this.owners) if (o.companyId === companyId) void b.end('voice_chat_off');
  }

  /** After a successful company.disable_voice_chat: finds the caller's company, ends its conversations. */
  async endCompanyOf(token: string): Promise<void> {
    if (this.owners.size === 0) return;
    try {
      const rows = await authTx(this.deps.pool, (c) => c.query<{ company_id: string }>('SELECT company_id::text AS company_id FROM auth.session_context($1)', [sha256hex(token)]));
      if (rows[0]) this.endByCompany(rows[0].company_id);
    } catch {
      /* the 10 s check ends them anyway */
    }
  }

  /** Server shutdown: every live conversation ends ('shutdown'), every unused ticket frees its reservation. */
  async shutdown(): Promise<void> {
    this.closing = true;
    const ends = [...this.bridges].map((b) => b.end('shutdown'));
    const tickets = [...this.tickets.values()];
    this.tickets.clear();
    for (const t of tickets) clearTimeout(t.timer);
    await Promise.all([...ends, ...tickets.map((t) => this.finish(t.token, t.sessionId, null, 'shutdown'))]);
  }

  get isClosing(): boolean {
    return this.closing;
  }
}

/**
 * The websocket plugin, on the root instance BEFORE the other routes (its onRoute hook makes an upgrade
 * to any other route close at once). Its preClose ends the conversations first ('shutdown'), then
 * closes the sockets.
 */
export function registerVoiceChatSocketPlugin(app: FastifyInstance, hub: VoiceChatHub): void {
  void app.register(websocket, {
    options: { maxPayload: LIMITS.frameBytes },
    // Only the kind of error (an oversize frame, a broken socket): never its text.
    errorHandler: (error, socket, request) => {
      const c = (error as unknown as { code?: unknown }).code;
      const code = typeof c === 'string' ? c : 'ws_error';
      request.log.warn({ code }, 'voice_chat_socket_error');
      socket.terminate();
    },
    preClose: async function (this: FastifyInstance) {
      await hub.shutdown();
      for (const c of this.websocketServer.clients) c.close(1001, 'shutdown');
      this.websocketServer.close();
    },
  });
}

const rawToBuffer = (d: RawData): Buffer => (Buffer.isBuffer(d) ? d : Array.isArray(d) ? Buffer.concat(d) : Buffer.from(d));

export function registerVoiceChatRoutes(app: FastifyInstance, hub: VoiceChatHub): void {
  const d = hub.deps;
  const beginEntry = INTERNAL_REGISTRY.get('voice_chat.begin');
  const company = d.registry.get('me.company');
  const voiceStatus = d.registry.get('voice.status');
  if (!beginEntry || !company || !voiceStatus) throw new Error('voice_chat ops missing');
  const exec = { pool: d.pool, sessions: d.sessions, now: d.now, aiChannel: true };
  const origins = new Set(d.webOrigins);
  const webBase = d.webOrigins[0] ?? '';
  const perIp = { rateLimit: { max: d.ipMax, timeWindow: 60_000 } };
  hub.log = app.log;

  // The declarations do not depend on the conversation: built once (a start-up error if a tool is missing).
  const declarations: FunctionDeclaration[] = functionDeclarations(
    voiceToolSet(voiceToolDeps({ pool: d.pool, now: d.now, registry: d.registry, webBase, audit: voiceAudit({ voiceSessionId: '00000000-0000-0000-0000-000000000000' }) })),
  );

  app.post(START_PATH, { config: perIp }, async (req, reply) => {
    // Cookie only, behind the guard's X-Mosaid-Web + Origin check (checked again here).
    if (bearerToken(req.headers.authorization) !== null) return reply.code(401).send({ code: 'no_session' });
    const origin = req.headers.origin;
    if (req.headers[WEB_HEADER] !== '1' || typeof origin !== 'string' || !origins.has(origin)) return reply.code(403).send({ code: 'bad_origin' });
    const token = cookieValue(req, d.cookies.session);
    if (!token) return reply.code(401).send({ code: 'no_session' });
    if (hub.isClosing || hub.live + hub.pendingTickets >= d.caps.maxLive) return reply.code(409).send({ code: 'voice_chat_busy' });
    // Read as the caller before anything is reserved (any refusal here reserves nothing).
    const co = (await runOp(exec, company, token, {})) as { name: string };
    const vs = (await runOp(exec, voiceStatus, token, {})) as { voice: 'badr'; language: AppLanguage };
    const balance = await creditStatus(exec, token);
    if (balance.throttleState === 'exhausted') return exhausted(reply, balance);
    const b = (await runOp(exec, beginEntry, token, {
      model: VOICE_CHAT_MODEL,
      sessionSeconds: d.caps.sessionSeconds,
      dayMinutes: d.caps.dayMinutes,
      monthMinutes: d.caps.monthMinutes,
    })) as { sessionId: string; maxSeconds: number };
    const ticket = hub.issue({
      tokenHash: hash(token),
      token,
      sessionId: b.sessionId,
      maxSeconds: b.maxSeconds,
      company: co.name,
      language: vs.language === 'fr' ? 'fr' : 'ary',
      voice: 'badr',
    });
    req.log.info({ voiceSessionId: b.sessionId, maxSeconds: b.maxSeconds }, 'voice_chat_started');
    return reply.header('cache-control', 'no-store').send({ sessionId: b.sessionId, ticket, maxSeconds: b.maxSeconds });
  });

  app.get(WS_PATH, { websocket: true, config: perIp }, (socket: WebSocket, req: FastifyRequest) => {
    let phase: 'waiting' | 'checking' | 'live' | 'done' = 'waiting';
    const refuse = (code: string): void => {
      if (phase === 'done') return;
      phase = 'done';
      clearTimeout(firstTimer);
      req.log.info({ code }, 'voice_chat_refused');
      try {
        socket.close(1008, 'refused');
      } catch {
        /* gone */
      }
    };
    const firstTimer = setTimeout(() => refuse('no_ticket'), d.firstFrameMs ?? FIRST_FRAME_MS);

    const origin = req.headers.origin;
    if (typeof origin !== 'string' || !origins.has(origin)) return refuse('bad_origin');
    if (req.headers['sec-fetch-site'] === 'cross-site') return refuse('bad_origin');
    if (bearerToken(req.headers.authorization) !== null) return refuse('no_session');
    const cookie = cookieValue(req, d.cookies.session);
    if (!cookie) return refuse('no_session');
    const token: string = cookie;

    let bridge: VoiceBridge | null = null;
    let closedEarly = false;

    socket.on('close', () => {
      if (bridge) bridge.browserClosed();
      else if (phase === 'checking') closedEarly = true;
      else if (phase === 'waiting') {
        phase = 'done';
        clearTimeout(firstTimer);
      }
    });

    socket.on('message', (data: RawData, isBinary: boolean) => {
      if (phase === 'live' && bridge) {
        if (isBinary) bridge.micFrame(rawToBuffer(data));
        else bridge.control(rawToBuffer(data).toString('utf8'));
        return;
      }
      if (phase !== 'waiting') return; // checking: nothing is expected before `ready`
      if (isBinary) return refuse('protocol');
      const raw = rawToBuffer(data);
      if (raw.length > LIMITS.textBytes) return refuse('protocol');
      let m: { type?: unknown; ticket?: unknown };
      try {
        m = JSON.parse(raw.toString('utf8')) as { type?: unknown; ticket?: unknown };
      } catch {
        return refuse('protocol');
      }
      if (m?.type !== 'start' || typeof m.ticket !== 'string' || m.ticket.length > 100) return refuse('no_ticket');
      const t = hub.take(m.ticket, hash(token));
      if (!t) return refuse('bad_ticket');
      phase = 'checking';
      clearTimeout(firstTimer);
      void open(t);
    });

    async function open(t: Ticket): Promise<void> {
      const endEarly = async (reason: EndReason | 'busy', code: number): Promise<void> => {
        phase = 'done';
        try {
          if (socket.readyState === OPEN) {
            socket.send(JSON.stringify({ type: 'end', reason }));
            socket.close(code, reason);
          }
        } catch {
          /* gone */
        }
        req.log.info({ voiceSessionId: t.sessionId, code: reason }, 'voice_chat_refused');
        await hub.finish(t.token, t.sessionId, null, reason);
      };
      // Still allowed (logout during the 30 s, role dropped, switch off)? Same check every 10 s after.
      const first = await hub.alive(token, t.sessionId);
      if (closedEarly) return void (await hub.finish(t.token, t.sessionId, null, 'browser_closed'));
      if (first.reason || !first.companyId) return endEarly(first.reason ?? 'session_invalid', 1008);
      const companyId = first.companyId;
      if (hub.isClosing) return endEarly('shutdown', 1001);
      if (hub.live >= d.caps.maxLive) return endEarly('busy', 1013);

      let sessionInvalid = false;
      const audit = voiceAudit({ voiceSessionId: t.sessionId, onSessionInvalid: () => (sessionInvalid = true) });
      const tools = voiceToolSet(voiceToolDeps({ pool: d.pool, now: d.now, registry: d.registry, webBase, audit }));
      const link: BrowserLink = {
        sendAudio(pcm) {
          if (socket.readyState === OPEN) socket.send(pcm, { binary: true });
        },
        sendJson(msg) {
          if (socket.readyState === OPEN) socket.send(JSON.stringify(msg));
        },
        buffered: () => socket.bufferedAmount,
        close(code, reason) {
          try {
            socket.close(code, reason);
          } catch {
            /* gone */
          }
        },
      };
      const b: VoiceBridge = new VoiceBridge(link, {
        live: d.live,
        setup: {
          model: VOICE_CHAT_MODEL,
          voiceName: LIVE_VOICES[t.voice],
          systemText: systemPrompt({ company: t.company, language: t.language, now: d.now() }),
          tools: declarations,
        },
        maxSeconds: t.maxSeconds,
        check: async () => (await hub.alive(token, t.sessionId)).reason,
        ...(d.clock ? { now: d.clock } : {}),
        runTool: async (call, signal) => {
          const a = await runVoiceTool(call.name, call.args, { tools, token, voiceSessionId: t.sessionId, ip: req.ip, signal });
          // The web session is gone (logout, revoked device) or the conversation was closed: end now.
          if (sessionInvalid) void b.end('session_invalid');
          return a.isError ? { erreur: a.text } : { reponse: a.text };
        },
        finish: async (info) => {
          hub.untrack(b);
          phase = 'done';
          await hub.finish(t.token, t.sessionId, info, info.reason);
        },
        log: (msg, fields) => req.log.info({ voiceSessionId: t.sessionId, ...fields }, msg),
      });
      bridge = b;
      hub.track(b, hash(token), companyId);
      phase = 'live';
      if (socket.readyState !== OPEN) {
        void b.end('browser_closed');
        return;
      }
      await b.start();
    }
  });
}
