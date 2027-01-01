// Mosaid IA text chat (0850): reuses the voice assistant's read-only tools, audit, limits and AI budget.
// Thread history stays in the browser session only (no server history table).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Ok } from './common.js';

/**
 * The text chat model. History: Gemini 4 Hydrogen 2026-12-14 (95 % pass vs Neon 84 % on the made-up test set,
 * docs/reviews/ai-eval-2026-12-14.md; app._ai_price 1520), Gemini Helium 2026-12-18 (Ali; Google's successor to
 * Hydrogen, same price; app._ai_price 1573). Called with the thinking level of the company's plan (2026-12-18, Ali: api router THINKING_BY_PLAN, Basic low); Hydrogen stays the router's fallback.
 */
export const TEXT_CHAT_MODEL = 'gemini-helium' as const;
/** Notice version stored when the company enables text chat. */
export const TEXT_CHAT_NOTICE_VERSION = '2026-11-28' as const;

const NoticeVersion = z.string().regex(/^[a-z0-9._-]{1,32}$/);

/** Level of the month's Mosaid IA allowance (1521): 'near' from 80 %, 'exhausted' when one more turn does not fit. */
export const AI_USAGE_LEVELS = ['ok', 'near', 'exhausted'] as const;
export type AiUsageLevel = (typeof AI_USAGE_LEVELS)[number];
/** From this whole percent the bar turns to 'near' (same threshold as the database). */
export const AI_USAGE_NEAR_PERCENT = 80;

/**
 * The month's Mosaid IA allowance as members see it (1521): a whole percent 0-100, never money or tokens.
 * `resetsOn` = first day of next month (Casablanca), YYYY-MM-DD.
 */
export const AiUsage = z.strictObject({
  usedPercent: z.number().int().min(0).max(100),
  level: z.enum(AI_USAGE_LEVELS),
  resetsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
export type AiUsage = z.infer<typeof AiUsage>;

/**
 * Any member, shop phone too (it sees allowed = false). `available` = server has TEXT_CHAT != 'off';
 * `inboxReaderAvailable` = server has INBOX_READER != 'off' (used by the floating assistant's file mode).
 * Flags and a percent only, no amounts.
 */
export const textChatStatus = defineOp({
  name: 'text_chat.status',
  /**
   * `withUsage: true` asks for `usage` (1521). Without it the output is exactly the pre-1521 shape, so a tab
   * still running an older web bundle (strict output) keeps parsing it. The current web always sends it.
   */
  input: z.strictObject({ withUsage: z.boolean().optional() }),
  output: z.strictObject({
    available: z.boolean(),
    /** The company's switch (companies.text_chat). */
    on: z.boolean(),
    /** Owner or admin (users.manage), not shop account / shared device. */
    allowed: z.boolean(),
    /** The month's AI budget cannot take one more text turn now. */
    budgetBlocked: z.boolean(),
    /** Whether the server's document reader worker is enabled (INBOX_READER != 'off'). */
    inboxReaderAvailable: z.boolean(),
    /** The month's share used (1521). Sent only when asked (`withUsage: true`) and the database has 1521. */
    usage: AiUsage.optional(),
  }),
  shop: true,
});

/** OWNER OR ADMIN (users.manage), fresh PIN: turns Mosaid IA text chat on for the company. Audited. */
export const companyEnableTextChat = defineOp({
  name: 'company.enable_text_chat',
  input: z.strictObject({ noticeVersion: NoticeVersion }),
  output: Ok,
  stepUp: true,
});

/** OWNER OR ADMIN (users.manage), no PIN (a privacy switch must be easy to cut). Audited. */
export const companyDisableTextChat = defineOp({
  name: 'company.disable_text_chat',
  input: z.strictObject({}),
  output: Ok,
});

export const TEXT_CHAT_OPS = [textChatStatus, companyEnableTextChat, companyDisableTextChat] as const;

// ---------------------------------------------------------------------------------------------
// Internal ops (never reachable through /v1/op): used only by api/src/text-chat/.
// ---------------------------------------------------------------------------------------------

export const textChatBegin = defineOp({
  name: 'text_chat.begin',
  input: z.strictObject({
    model: z.string().min(1).max(100),
    turnId: z.uuid().optional(),
    perMinute: z.number().int().min(1).max(1000),
    companyPerDay: z.number().int().min(1).max(100_000),
  }),
  output: z.strictObject({
    companyId: z.uuid(),
    limited: z.enum(['rate_limited']).nullable(),
  }),
});

const Tokens = z.number().int().min(0).max(100_000_000);

export const textChatFinish = defineOp({
  name: 'text_chat.finish',
  input: z.strictObject({
    model: z.string().min(1).max(100),
    inputTokens: Tokens,
    outputTokens: Tokens,
    outcome: z.enum(['ok', 'echec']),
  }),
  output: z.strictObject({ costMicroUsd: z.number().int().nonnegative() }),
});
