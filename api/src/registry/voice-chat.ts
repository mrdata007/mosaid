// "Parler à Said" (0225): voice_chat.status (any member), the company switch (owner or admin = users.manage, 0502; ON needs a
// fresh PIN, OFF does not: two ops), and the internal begin / finish used only by the API's
// voice-chat routes (api/src/voice-chat/).
import {
  VOICE_CHAT_DEFAULT_DAY_MINUTES,
  VOICE_CHAT_DEFAULT_MONTH_MINUTES,
  VOICE_CHAT_MODEL,
  companyDisableVoiceChat,
  companyEnableVoiceChat,
  voiceChatBegin,
  voiceChatFinish,
  voiceChatStatus,
} from '@erp/contract';
import { ApiError } from '../errors.js';
import { registerOp, type RegistryEntry } from '../op-registry.js';
import { bool, int, ok, str } from '../rows.js';

export interface VoiceChatStatusOptions {
  /** The server has voice chat on (VOICE_CHAT is not 'off'). */
  available: boolean;
  model: string;
  dayMinutes: number;
  monthMinutes: number;
}

/**
 * voice_chat.status. The server swaps in the entry made with its own flag, model and caps (the
 * plain REGISTRY holds the `available: false` one with the contract's defaults).
 */
export function voiceChatStatusEntry(o: VoiceChatStatusOptions): RegistryEntry {
  // Any member, shop phone too (is_owner false there). Flags and seconds only, no amount.
  return registerOp(voiceChatStatus, {
    sql: `SELECT * FROM app.voice_chat_status($1, $2::int, $3::int)`,
    params: () => [o.model, o.dayMinutes, o.monthMinutes],
    guard: 'member',
    map: (rows) => {
      const r = rows[0];
      if (!r) throw new ApiError(403, 'not_member');
      return {
        available: o.available,
        on: bool(r.enabled),
        isOwner: bool(r.is_owner),
        monthSecondsLeft: int(r.month_seconds_left),
        daySecondsLeft: int(r.day_seconds_left),
        busy: bool(r.busy),
        budgetBlocked: bool(r.budget_blocked),
      };
    },
  });
}

/**
 * company.enable_voice_chat. Refused with 403 voice_chat_off when VOICE_CHAT=off (the plain
 * REGISTRY holds `available: false`; the server swaps in `available: true` when VOICE_CHAT is on).
 * Checks app.is_owner() first so non-owners still get 403 forbidden_role.
 */
export function companyEnableVoiceChatEntry(available: boolean): RegistryEntry {
  // Owner or admin (users.manage; the database refuses anyone else: forbidden_role); stepUp in the contract.
  return registerOp(companyEnableVoiceChat, {
    sql: `SELECT app.set_company_voice_chat(true, $1) AS done`,
    async prepare(i, { conn }) {
      if (!available) {
        const rows = await conn.query<{ ok: boolean }>("SELECT (app.is_owner() OR app.has_permission('users.manage')) AS ok");
        if (!rows[0]?.ok) throw new ApiError(403, 'forbidden_role');
        throw new ApiError(403, 'voice_chat_off');
      }
      return [i.noticeVersion];
    },
    guard: 'users_admin',
    map: ok,
  });
}

export const VOICE_CHAT_ENTRIES = [
  voiceChatStatusEntry({
    available: false,
    model: VOICE_CHAT_MODEL,
    dayMinutes: VOICE_CHAT_DEFAULT_DAY_MINUTES,
    monthMinutes: VOICE_CHAT_DEFAULT_MONTH_MINUTES,
  }),
  companyEnableVoiceChatEntry(false),
  // Owner or admin; no PIN.
  registerOp(companyDisableVoiceChat, {
    sql: `SELECT app.set_company_voice_chat(false, NULL) AS done`,
    params: () => [],
    guard: 'users_admin',
    map: ok,
  }),
];

// ---------------------------------------------------------------------------------------------
// Internal: never reachable through /v1/op.
// ---------------------------------------------------------------------------------------------

export const VOICE_CHAT_INTERNAL_ENTRIES = [
  // Owner or admin, not a shop device (the database refuses anyone else: forbidden_role).
  registerOp(voiceChatBegin, {
    sql: `SELECT * FROM app.voice_chat_begin($1, $2::int, $3::int, $4::int)`,
    params: (i) => [i.model, i.sessionSeconds, i.dayMinutes, i.monthMinutes],
    guard: 'users_admin',
    map: (rows) => {
      const r = rows[0];
      if (!r) throw new ApiError(403, 'forbidden_role');
      return { sessionId: str(r.session_id), maxSeconds: int(r.max_seconds) };
    },
  }),
  // The caller's own conversation only (else not_found): still works if the caller stopped being owner meanwhile.
  registerOp(voiceChatFinish, {
    sql: `SELECT * FROM app.voice_chat_finish($1::uuid, $2::int, $3::bigint, $4::bigint, $5::bigint, $6::bigint, $7)`,
    params: (i) => [i.sessionId, i.seconds, i.textIn, i.audioIn, i.textOut, i.audioOut, i.reason],
    guard: 'member_no_shop',
    map: (rows) => {
      const r = rows[0];
      if (!r) throw new ApiError(404, 'not_found');
      return { costMicroUsd: int(r.cost_micro_usd), replay: bool(r.replay) };
    },
  }),
];
