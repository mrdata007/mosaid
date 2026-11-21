// Said text chat (0430): text Q&A with Said using the same 9 read-only tools as voice chat,
// running under the caller's own rights in a READ ONLY transaction. Owner + admins only.
// No conversation text is stored on the server: only turn counts, tokens, cost, and tool names.
import { z } from 'zod';
import { defineOp } from '../op.js';

/** Default Gemini model (priced in 0219 app._ai_price). */
export const SAID_CHAT_MODEL = 'gemini-4-neon' as const;
/** Default caps (overridable via server env). */
export const SAID_CHAT_DEFAULT_HOUR_LIMIT = 30;
export const SAID_CHAT_DEFAULT_DAY_LIMIT = 200;
export const SAID_CHAT_DEFAULT_MAX_OUTPUT_TOKENS = 1024;
export const SAID_CHAT_DEFAULT_MAX_TOOL_ROUNDS = 5;

/**
 * Any member (shop phone too, which gets allowed: false).
 * `available` = server has SAID_CHAT != off (filled by the API).
 * The web shows the floating Said button only when available && allowed.
 */
export const saidChatStatus = defineOp({
  name: 'said_chat.status',
  input: z.strictObject({}),
  output: z.strictObject({
    available: z.boolean(),
    allowed: z.boolean(),
    isOwner: z.boolean(),
    budgetBlocked: z.boolean(),
    hourLeft: z.number().int().nonnegative(),
    dayLeft: z.number().int().nonnegative(),
  }),
  shop: true,
});

export const SAID_CHAT_OPS = [saidChatStatus] as const;

// ---------------------------------------------------------------------------------------------
// Internal (never reachable through /v1/op): used only by api/src/said-chat/routes.ts.
// ---------------------------------------------------------------------------------------------

export const saidChatBegin = defineOp({
  name: 'said_chat.begin',
  input: z.strictObject({
    model: z.string().min(1).max(100),
    maxOutputTokens: z.number().int().min(1).max(8192),
    hourCap: z.number().int().min(1).max(1000),
    dayCap: z.number().int().min(1).max(10_000),
  }),
  output: z.strictObject({ turnId: z.uuid() }),
});

/** POST /v1/said-chat/ask body: short in-tab history sent by the browser (stateless on server). */
export const SaidChatMessage = z.strictObject({
  role: z.enum(['user', 'assistant']),
  text: z.string().trim().min(1).max(4000),
});

export const SaidChatAskBody = z
  .strictObject({
    messages: z.array(SaidChatMessage).min(1).max(16),
    language: z.enum(['fr', 'ar', 'ary']).optional(),
  })
  .refine((v) => v.messages[v.messages.length - 1]?.role === 'user', {
    message: 'last message must be from user',
  });

export type SaidChatAskInput = z.infer<typeof SaidChatAskBody>;
