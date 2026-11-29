// Mosaid IA text chat (0850): reuses the voice assistant's read-only tools, audit, limits and AI budget.
// Thread history stays in the browser session only (no server history table).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Ok } from './common.js';

/** The text chat model (Gemini 4 Neon, priced in app._ai_price since 0219). */
export const TEXT_CHAT_MODEL = 'gemini-4-neon' as const;
/** Notice version stored when the company enables text chat. */
export const TEXT_CHAT_NOTICE_VERSION = '2026-11-28' as const;
/** Input limits for POST /v1/text-chat/message. */
export const TEXT_CHAT_MAX_MESSAGE = 1000;
export const TEXT_CHAT_MAX_HISTORY = 16;

const NoticeVersion = z.string().regex(/^[a-z0-9._-]{1,32}$/);

/**
 * Any member, shop phone too (it sees allowed = false). `available` = server has TEXT_CHAT != 'off';
 * `inboxReaderAvailable` = server has INBOX_READER != 'off' (used by the floating assistant's file mode).
 * Flags only, no amounts.
 */
export const textChatStatus = defineOp({
  name: 'text_chat.status',
  input: z.strictObject({}),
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
// HTTP route shapes: POST /v1/text-chat/message
// ---------------------------------------------------------------------------------------------

export const TextChatHistoryItem = z.strictObject({
  role: z.enum(['user', 'assistant']),
  text: z.string().trim().min(1).max(2000),
});

export const TextChatLink = z.strictObject({
  label: z.string().min(1).max(160),
  /** In-app relative path only (never an external URL). */
  to: z.string().regex(/^\/[a-zA-Z0-9/_?&=%.-]{1,300}$/),
});

export const TextChatMessageBody = z.strictObject({
  conversationId: z.uuid(),
  message: z.string().trim().min(1).max(TEXT_CHAT_MAX_MESSAGE),
  language: z.enum(['fr', 'ar']).default('fr'),
  history: z.array(TextChatHistoryItem).max(TEXT_CHAT_MAX_HISTORY).default([]),
});

export const TextChatMessageAnswer = z.strictObject({
  reply: z.string(),
  links: z.array(TextChatLink).max(6),
  toolCount: z.number().int().min(0),
});

// ---------------------------------------------------------------------------------------------
// Internal ops (never reachable through /v1/op): used only by api/src/text-chat/.
// ---------------------------------------------------------------------------------------------

export const textChatBegin = defineOp({
  name: 'text_chat.begin',
  input: z.strictObject({
    model: z.string().min(1).max(100),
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
