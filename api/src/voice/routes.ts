import { exhausted } from '../ai/credits.js';
// POST /v1/voice/name   body JSON { text, lang }   -> 200 audio/mpeg (the clip) or { code }
// Voice slice 6 (plan docs/superpowers/plans/2026-11-18-voice-slice-6-names.md; spec §5, §6.4, §9).
// Same order of checks as the file routes: per-IP limit -> session BEFORE the body is read (401: an
// unknown caller never makes the server parse anything) -> body (4 KB at most) -> the name
// (contract parseVoiceName: 400 invalid_input) -> lookup AS THE CALLER (app.voice_name_lookup,
// 0111: 'off' -> 403 voice_names_off; 'stored' -> the clip from the store, no provider call; run
// with writes allowed for a read-only company, its only write being last_used_at; a blocked
// company is refused by the plan gate) -> no key: 503 voice_off -> begin under the company's lock
// (app.voice_name_begin: rate -> 429, budget -> 402 voice_budget_reached, read-only -> 403
// account_read_only, else one pending ai_calls row) -> the provider -> the clip stored -> finish
// (ok; or the cost reversed and 502 voice_provider_error).
// Two requests at once for the same new name share one provider call (in memory, per company and
// hash; across servers the database lock + the stored-clip check inside begin keep the budget
// exact). Only the bare name ever goes to the provider; it is never logged.
import { PaidPricingTier, TOPUP_PACKS, type PricingTier, VOICE_MONTHLY_CAP_MICRO_USD, VOICE_PACK_VERSION, VoiceNameBody, parseVoiceName, type SpeechLang } from '@erp/contract';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { DbPool } from '../db.js';
import { ApiError } from '../errors.js';
import { inAiTransaction, runOp, type SessionResolver } from '../executor.js';
import { sessionToken, type WebCookies } from '../http.js';
import type { RegistryEntry } from '../op-registry.js';
import { INTERNAL_REGISTRY } from '../registry/index.js';
import { voiceStatusEntry } from '../registry/voice.js';
import { voiceNameHash } from './name.js';
import { nameCostMicroUsd, type SpeechProvider, type VoiceKey } from './provider.js';
import type { VoiceClipStore } from './store.js';

export interface VoiceDeps {
  pool: DbPool;
  sessions: SessionResolver;
  now: () => Date;
  cookies: WebCookies;
  /** Per IP and minute. */
  ipMax: number;
  /** null: no key, new names answer 503 voice_off. */
  speech: SpeechProvider | null;
  clips: VoiceClipStore;
}

/** The registry with voice.status answering `available` (the server's key is set or not). */
export function withVoiceAvailable(registry: ReadonlyMap<string, RegistryEntry>, available: boolean): ReadonlyMap<string, RegistryEntry> {
  const current = registry.get('voice.status');
  if (!current) return registry;
  const entry = voiceStatusEntry(available);
  if (current.op !== entry.op) return registry;
  const copy = new Map(registry);
  copy.set('voice.status', entry);
  return copy;
}

interface Row {
  companyId: string;
  voice: VoiceKey;
  nameHash: string;
  filePath: string | null;
}
type Lookup = Row & { exhaustedTier: PricingTier | null; status: 'stored' | 'missing' | 'off' };
type Begin = Row & { status: 'new' | 'stored' | 'busy' | 'off' | 'budget' | 'rate_minute' | 'rate_day'; callId: string | null };

const BODY_LIMIT = 4 * 1024;

export function registerVoiceRoutes(app: FastifyInstance, deps: VoiceDeps): void {
  const lookupEntry = INTERNAL_REGISTRY.get('voice.name_lookup');
  const beginEntry = INTERNAL_REGISTRY.get('voice.name_begin');
  const finishEntry = INTERNAL_REGISTRY.get('voice.name_finish');
  if (!lookupEntry || !beginEntry || !finishEntry) throw new Error('voice ops missing');
  const exec = { pool: deps.pool, sessions: deps.sessions, now: deps.now, aiChannel: true };
  /** company|hash -> the clip being made. */
  const making = new Map<string, Promise<Buffer>>();

  // The database and the API must agree on the key, or a clip would be stored under a name the
  // next request never finds.
  const checkRow = (req: FastifyRequest, r: Row, lang: SpeechLang, name: string): void => {
    if (r.nameHash !== voiceNameHash(r.voice, lang, VOICE_PACK_VERSION, name)) {
      req.log.error('voice_name_hash_mismatch');
      throw new ApiError(500, 'internal');
    }
  };

  const stored = async (req: FastifyRequest, r: Row): Promise<Buffer> => {
    const bytes = await deps.clips.get(r.companyId, r.nameHash);
    if (!bytes) {
      // The row says stored but the file is gone (a restore without the voice folder): never a
      // silent new paid call; logged for the operator.
      req.log.error({ companyId: r.companyId }, 'voice_clip_missing');
      throw new ApiError(500, 'internal');
    }
    return bytes;
  };

  async function make(req: FastifyRequest, token: string, name: string, lang: SpeechLang): Promise<Buffer> {
    const b = (await runOp(exec, beginEntry!, token, {
      lang,
      pack: VOICE_PACK_VERSION,
      text: name,
      cost: nameCostMicroUsd(name),
      cap: VOICE_MONTHLY_CAP_MICRO_USD,
    })) as Begin;
    checkRow(req, b, lang, name);
    switch (b.status) {
      case 'off':
        throw new ApiError(403, 'voice_names_off');
      case 'stored':
        return stored(req, b);
      case 'budget':
        throw new ApiError(402, 'voice_budget_reached');
      case 'rate_minute':
      case 'rate_day':
        throw new ApiError(429, 'rate_limited');
      case 'busy':
        throw new ApiError(409, 'voice_name_busy');
      case 'new':
        break;
    }
    const callId = b.callId;
    if (!callId) throw new ApiError(500, 'internal');
    let audio: Uint8Array;
    try {
      audio = await deps.speech!.synthesize(name, b.voice, lang);
      if (audio.length === 0) throw new Error('empty');
    } catch (e) {
      // Only the error's kind: its text never holds the key, but stays out of the log anyway.
      req.log.warn({ errCode: e instanceof Error ? e.message.slice(0, 40) : 'unknown' }, 'voice_provider_error');
      // Closing a call this request began: allowed even if the company turned read-only meanwhile.
      await runOp(exec, finishEntry!, token, { callId, ok: false }, { allowWriteWhenReadOnly: true });
      throw new ApiError(502, 'voice_provider_error');
    }
    const bytes = Buffer.from(audio);
    // Saved twice before giving up. If it still fails the call stays pending (the money is spent, so it stays
    // counted; begin answers 'busy' for this name for 10 minutes, so it is never paid twice) and the caller
    // still gets the clip it paid for.
    for (let attempt = 1; ; attempt++) {
      try {
        await deps.clips.put(b.companyId, b.nameHash, bytes);
        break;
      } catch {
        if (attempt >= 2) {
          req.log.error({ companyId: b.companyId }, 'voice_clip_store_failed');
          return bytes;
        }
      }
    }
    await runOp(exec, finishEntry!, token, { callId, ok: true }, { allowWriteWhenReadOnly: true });
    return bytes;
  }

  const send = (reply: FastifyReply, bytes: Buffer) =>
    reply
      .header('content-type', 'audio/mpeg')
      .header('content-length', String(bytes.length))
      // The web keeps its own copy (Cache Storage); a shared PC's HTTP cache must not.
      .header('cache-control', 'private, no-store')
      .header('vary', 'Cookie')
      .header('x-content-type-options', 'nosniff')
      .header('cross-origin-resource-policy', 'same-origin')
      .send(bytes);

  app.post(
    '/v1/voice/name',
    {
      config: { rateLimit: { max: deps.ipMax, timeWindow: 60_000 } },
      bodyLimit: BODY_LIMIT,
      // After the rate limit (onRequest), before the body parser: no session -> 401, body unread.
      preParsing: async (req, reply, payload) => {
        const token = sessionToken(req, deps.cookies);
        const session = token ? await inAiTransaction(deps.pool, (conn) => deps.sessions(conn, token)) : null;
        if (!session) return reply.code(401).send({ code: 'no_session' });
        return payload;
      },
    },
    async (req, reply) => {
      const token = sessionToken(req, deps.cookies);
      if (!token) return reply.code(401).send({ code: 'no_session' });
      const body = VoiceNameBody.safeParse(req.body ?? null);
      if (!body.success) return reply.code(400).send({ code: 'invalid_input' });
      const name = parseVoiceName(body.data.text);
      if (name === null) return reply.code(400).send({ code: 'invalid_input' });
      const lang = body.data.lang;

      const look = (await runOp(exec, lookupEntry, token, { lang, pack: VOICE_PACK_VERSION, text: name }, { allowWriteWhenReadOnly: true })) as Lookup;
      checkRow(req, look, lang, name);
      if (look.status === 'off') throw new ApiError(403, 'voice_names_off');
      if (look.status === 'stored') return send(reply, await stored(req, look));
      if (!deps.speech) throw new ApiError(503, 'voice_off');

      if (look.exhaustedTier) {
        const tiers = PaidPricingTier.options;
        return exhausted(reply, {
          upgradeOptions: tiers.slice(tiers.findIndex(t => t === look.exhaustedTier) + 1),
          topupPacks: [...TOPUP_PACKS],
        });
      }
      const key = `${look.companyId}|${look.nameHash}`;
      let job = making.get(key);
      if (!job) {
        job = make(req, token, name, lang).finally(() => making.delete(key));
        making.set(key, job);
      }
      return send(reply, await job);
    },
  );
}
