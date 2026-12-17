// Mosaid IA text chat (0850): text_chat.status (any member), the company switch (owner or admin =
// users.manage; ON needs a fresh PIN, OFF does not), and the internal begin / finish ops used only
// by api/src/text-chat/.
import {
  AI_USAGE_LEVELS,
  aiCreditsStatus, AiCreditStatus, PaidPricingTier, TOPUP_PACKS,
  TEXT_CHAT_MODEL,
  type AiUsage,
  type AiUsageLevel,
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
 * 1521: the usage share from a text_chat_status row, or undefined when anything is missing or off-shape (a
 * database without 1521 has no such columns): the field is then left out rather than built from undefined.
 * resets_on comes as text 'YYYY-MM-DD' made in SQL (Casablanca), never formatted here.
 */
export function usageOf(r: Record<string, unknown>): AiUsage | undefined {
  const pct = r.used_percent;
  const level = r.usage_level;
  const resets = r.resets_on;
  if (pct === null || pct === undefined || !Number.isFinite(Number(pct))) return undefined;
  if (typeof level !== 'string' || !(AI_USAGE_LEVELS as readonly string[]).includes(level)) return undefined;
  if (typeof resets !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(resets)) return undefined;
  return {
    usedPercent: Math.min(100, Math.max(0, Math.trunc(Number(pct)))),
    level: level as AiUsageLevel,
    resetsOn: resets,
  };
}

/**
 * text_chat.status. The server swaps in the entry made with its own flags and model (the plain
 * REGISTRY holds available: false, inboxReaderAvailable: false).
 */
export function textChatStatusEntry(o: TextChatStatusOptions): RegistryEntry {
  return registerOp(textChatStatus, {
    // $2 = the caller's withUsage flag, echoed back so map() knows whether to add `usage` (1521)
    sql: `SELECT s.*, $2::boolean AS with_usage FROM app.text_chat_status($1) s`,
    params: (i) => [o.model, i.withUsage === true],
    guard: 'member',
    map: (rows) => {
      const r = rows[0];
      if (!r) throw new ApiError(403, 'not_member');
      const usage = bool(r.with_usage) ? usageOf(r) : undefined;
      return {
        available: o.available,
        on: bool(r.enabled),
        allowed: bool(r.allowed),
        budgetBlocked: bool(r.budget_blocked),
        inboxReaderAvailable: o.inboxReaderAvailable,
        // 1521: a whole percent, a level and the reset day only (never money or tokens), only when asked
        ...(usage ? { usage } : {}),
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
  registerOp(aiCreditsStatus, {
    sql: 'SELECT app.ai_credits_status() AS balance',
    params: () => [],
    guard: 'member_no_shop',
    map: rows => {
      const raw = rows[0]?.balance;
      if (!raw || typeof raw !== 'object') throw new Error('invalid credit status');
      const balance = AiCreditStatus.parse({ ...raw, topupPacks: [...TOPUP_PACKS], upgradeOptions: [] });
      const tiers = PaidPricingTier.options;
      const index = tiers.findIndex(t => t === balance.currentTier);
      return { ...balance, upgradeOptions: tiers.slice(index + 1) };
    },
  }),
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
    sql: `SELECT * FROM app.text_chat_begin($1, $2::int, $3::int, $4::uuid)`,
    params: (i) => [i.model, i.perMinute, i.companyPerDay, i.turnId ?? null],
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
