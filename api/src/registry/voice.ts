// Voice settings (0110): voice.status, company.set_voice (owner only), voice.set_language (own).
// Names spoken at run time (0111): internal ops used only by POST /v1/voice/name (api/src/voice/).
import { PricingTier, defineOp, VOICE_MONTHLY_CAP_MICRO_USD, VOICE_PACK_VERSION, Voice, VoiceLanguage, companySetVoice, voiceSetLanguage, voiceStatus, z } from '@erp/contract';
import { ApiError } from '../errors.js';
import { registerOp, type RegistryEntry } from '../op-registry.js';
import { ok, str, strOrNull } from '../rows.js';

/**
 * voice.status. `available` says whether the server can make new name clips (its ElevenLabs key is
 * set); the server swaps in the entry made with its own answer (api/src/voice/routes.ts
 * withVoiceAvailable). The plain REGISTRY holds the `false` one.
 */
export function voiceStatusEntry(available: boolean): RegistryEntry {
  // Any member, shop phone too. spent_micro_usd is NULL for everyone but the owner; the cap is the
  // contract's constant, shown beside the spend only.
  return registerOp(voiceStatus, {
    sql: `SELECT s.voice, s.language, s.names, s.listening, s.consented, s.spent_micro_usd FROM app.voice_status() s`,
    params: () => [],
    guard: 'member',
    map: (rows) => {
      const r = rows[0];
      if (!r) throw new ApiError(403, 'not_member');
      const base = {
        voice: r.voice as 'badr',
        language: r.language as 'ary' | 'fr',
        packVersion: VOICE_PACK_VERSION,
        names: r.names === true,
        listening: r.listening === true,
        consented: r.consented === true,
        available,
      };
      return r.spent_micro_usd === null || r.spent_micro_usd === undefined
        ? base
        : { ...base, spentMicroUsd: Number(r.spent_micro_usd), capMicroUsd: VOICE_MONTHLY_CAP_MICRO_USD };
    },
  });
}

export const VOICE_ENTRIES = [
  voiceStatusEntry(false),
  // Owner only (the database refuses anyone else: forbidden_role); no PIN.
  registerOp(companySetVoice, {
    sql: `SELECT app.set_company_voice($1) AS done`,
    params: (i) => [i.voice],
    guard: 'owner',
    map: ok,
  }),
  // The caller's own membership; not the shop phone (not a shop op; the database refuses it too).
  registerOp(voiceSetLanguage, {
    sql: `SELECT app.set_my_voice_language($1) AS done`,
    params: (i) => [i.language],
    guard: 'member_no_shop',
    map: ok,
  }),
];

// ---------------------------------------------------------------------------------------------
// Internal (0111): never reachable through /v1/op. Any member, the shop phone too.
// ---------------------------------------------------------------------------------------------

const NameKey = { lang: VoiceLanguage, pack: z.string().min(1).max(32), text: z.string().min(1).max(400) };
const NameRow = {
  companyId: z.uuid(),
  voice: Voice,
  nameHash: z.string().regex(/^[0-9a-f]{64}$/),
  filePath: z.string().nullable(),
};

/** 'stored' (last_used_at moved), 'missing', or 'off' (company switch). */
export const voiceNameLookup = defineOp({
  name: 'voice.name_lookup',
  input: z.strictObject(NameKey),
  output: z.strictObject({ status: z.enum(['stored', 'missing', 'off']), exhaustedTier: PricingTier.nullable(), ...NameRow }),
  shop: true,
});

/** Under the company's lock: 'new' (a pending ai_calls row, its id), 'stored', 'busy' (a paid call for this name not finished, < 10 min), 'off', 'budget', 'rate_minute', 'rate_day'. */
export const voiceNameBegin = defineOp({
  name: 'voice.name_begin',
  input: z.strictObject({ ...NameKey, cost: z.number().int().nonnegative(), cap: z.number().int().positive() }),
  output: z.strictObject({
    status: z.enum(['new', 'stored', 'busy', 'off', 'budget', 'rate_minute', 'rate_day']),
    callId: z.uuid().nullable(),
    ...NameRow,
  }),
  shop: true,
});

/** The caller's own pending name call: ok -> clip row + outcome ok; not ok -> cost 0, provider_error. */
export const voiceNameFinish = defineOp({
  name: 'voice.name_finish',
  input: z.strictObject({ callId: z.uuid(), ok: z.boolean() }),
  output: z.strictObject({ ok: z.literal(true) }),
  shop: true,
});

const nameRow = (r: Record<string, unknown>) => ({
  companyId: str(r.company_id),
  voice: str(r.voice) as 'badr',
  nameHash: str(r.name_hash),
  filePath: strOrNull(r.file_path),
});

export const VOICE_INTERNAL_ENTRIES = [
  registerOp(voiceNameLookup, {
    sql: `SELECT v.*, CASE WHEN v.status='missing' THEN
             (SELECT b->>'currentTier' FROM app.ai_credits_status() AS b WHERE b->>'throttleState'='exhausted')
           END AS exhausted_tier FROM app.voice_name_lookup($1, $2, $3) v`,
    params: (i) => [i.lang, i.pack, i.text],
    guard: 'member',
    map: (rows) => {
      const r = rows[0];
      if (!r) throw new ApiError(403, 'not_member');
      return { status: str(r.status) as 'stored' | 'missing' | 'off', exhaustedTier: PricingTier.nullable().parse(r.exhausted_tier), ...nameRow(r) };
    },
  }),
  registerOp(voiceNameBegin, {
    sql: `SELECT * FROM app.voice_name_begin($1, $2, $3, $4::bigint, $5::bigint)`,
    params: (i) => [i.lang, i.pack, i.text, i.cost, i.cap],
    guard: 'member',
    map: (rows) => {
      const r = rows[0];
      if (!r) throw new ApiError(403, 'not_member');
      return {
        status: str(r.status) as 'new' | 'stored' | 'busy' | 'off' | 'budget' | 'rate_minute' | 'rate_day',
        callId: strOrNull(r.call_id),
        ...nameRow(r),
      };
    },
  }),
  registerOp(voiceNameFinish, {
    sql: `SELECT app.voice_name_finish($1::uuid, $2::boolean) AS done`,
    params: (i) => [i.callId, i.ok],
    guard: 'member',
    map: ok,
  }),
];
