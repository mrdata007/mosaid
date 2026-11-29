// Mosaid IA text chat (0850): text_chat.status (any member), the company switch (owner or admin =
// users.manage; ON needs a fresh PIN, OFF does not), and the internal begin / finish ops used only
// by api/src/text-chat/.
import {
  TEXT_CHAT_MODEL,
  companyDisableTextChat,
  companyEnableTextChat,
  textChatBegin,
  textChatFinish,
  textChatStatus,
} from '@erp/contract';
import { ApiError } from '../errors.js';
import { registerOp, type RegistryEntry } from '../op-registry.js';
import { bool, int, ok, str } from '../rows.js';

export interface TextChatStatusOptions {
  /** The server has text chat on (TEXT_CHAT is not 'off'). */
  available: boolean;
  /** The server's document reader is on (INBOX_READER is not 'off'). */
  inboxReaderAvailable: boolean;
  model: string;
}

/**
 * text_chat.status. The server swaps in the entry made with its own flags and model (the plain
 * REGISTRY holds available: false, inboxReaderAvailable: false).
 */
export function textChatStatusEntry(o: TextChatStatusOptions): RegistryEntry {
  return registerOp(textChatStatus, {
    sql: `SELECT * FROM app.text_chat_status($1)`,
    params: () => [o.model],
    guard: 'member',
    map: (rows) => {
      const r = rows[0];
      if (!r) throw new ApiError(403, 'not_member');
      return {
        available: o.available,
        on: bool(r.enabled),
        allowed: bool(r.allowed),
        budgetBlocked: bool(r.budget_blocked),
        inboxReaderAvailable: o.inboxReaderAvailable,
      };
    },
  });
}

/**
 * company.enable_text_chat. Refused with 403 text_chat_off when TEXT_CHAT=off (checks owner/admin
 * first so non-admins still get 403 forbidden_role).
 */
export function companyEnableTextChatEntry(available: boolean): RegistryEntry {
  return registerOp(companyEnableTextChat, {
    sql: `SELECT app.set_company_text_chat(true, $1) AS done`,
    async prepare(i, { conn }) {
      if (!available) {
        const rows = await conn.query<{ ok: boolean }>("SELECT (app.is_owner() OR app.has_permission('users.manage')) AS ok");
        if (!rows[0]?.ok) throw new ApiError(403, 'forbidden_role');
        throw new ApiError(403, 'text_chat_off');
      }
      return [i.noticeVersion];
    },
    guard: 'users_admin',
    map: ok,
  });
}

export const TEXT_CHAT_ENTRIES = [
  textChatStatusEntry({
    available: false,
    inboxReaderAvailable: false,
    model: TEXT_CHAT_MODEL,
  }),
  companyEnableTextChatEntry(false),
  registerOp(companyDisableTextChat, {
    sql: `SELECT app.set_company_text_chat(false, NULL) AS done`,
    params: () => [],
    guard: 'users_admin',
    map: ok,
  }),
];

// ---------------------------------------------------------------------------------------------
// Internal: never reachable through /v1/op.
// ---------------------------------------------------------------------------------------------

export const TEXT_CHAT_INTERNAL_ENTRIES = [
  registerOp(textChatBegin, {
    sql: `SELECT * FROM app.text_chat_begin($1, $2::int, $3::int)`,
    params: (i) => [i.model, i.perMinute, i.companyPerDay],
    guard: 'users_admin',
    map: (rows) => {
      const r = rows[0];
      if (!r) throw new ApiError(403, 'forbidden_role');
      return {
        companyId: str(r.company_id),
        limited: r.limited === 'rate_limited' ? ('rate_limited' as const) : null,
      };
    },
  }),
  registerOp(textChatFinish, {
    sql: `SELECT app.text_chat_finish($1, $2::bigint, $3::bigint, $4) AS cost_micro_usd`,
    params: (i) => [i.model, i.inputTokens, i.outputTokens, i.outcome],
    guard: 'member_no_shop',
    map: (rows) => ({ costMicroUsd: int(rows[0]?.cost_micro_usd ?? 0) }),
  }),
];
