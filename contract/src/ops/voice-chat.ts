// "Parler à Said": a spoken conversation on Gemini Live (0225, plan
// docs/superpowers/plans/2026-11-21-voice-chat-gemini-live.md §3.3, §3.4). Nothing spoken is stored:
// the database keeps who, when, how long, tokens and cost only.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Ok } from './common.js';

/** The live model (one constant; its price row is app._ai_live_cost_micro in 0225). */
export const VOICE_CHAT_MODEL = 'gemini-3.8-live' as const;
/** The version of the notice text shown in the switch dialog (stored with the switch). */
export const VOICE_CHAT_NOTICE_VERSION = '2026-11-21' as const;
/** Default caps (the API's env may change them): seconds per conversation, minutes a day / a month per company. */
export const VOICE_CHAT_DEFAULT_SESSION_SECONDS = 300;
export const VOICE_CHAT_DEFAULT_DAY_MINUTES = 20;
export const VOICE_CHAT_DEFAULT_MONTH_MINUTES = 60;

const NoticeVersion = z.string().regex(/^[a-z0-9._-]{1,32}$/);

/**
 * Any member, shop phone too (it sees isOwner false). `available` = the server has voice chat
 * switched on (VOICE_CHAT not off; filled by the API). `isOwner` is true for the owner AND for an admin
 * (a role holding users.manage, 0502): the right to use voice chat and its switch; the name is kept.
 * The web shows the mic button only when available && on && isOwner.
 */
export const voiceChatStatus = defineOp({
  name: 'voice_chat.status',
  input: z.strictObject({}),
  output: z.strictObject({
    available: z.boolean(),
    /** The company's switch (companies.voice_chat). */
    on: z.boolean(),
    isOwner: z.boolean(),
    /** Conversation seconds left this Casablanca month / today for the company. */
    monthSecondsLeft: z.number().int().nonnegative(),
    daySecondsLeft: z.number().int().nonnegative(),
    /** A conversation of the company is in progress. */
    busy: z.boolean(),
    /** The month's AI budget cannot take one more conversation now. */
    budgetBlocked: z.boolean(),
  }),
  shop: true,
});

/** OWNER OR ADMIN (users.manage), fresh PIN: turns "Parler à Said" on for the company; stores who, when and the notice version. Audited. */
export const companyEnableVoiceChat = defineOp({
  name: 'company.enable_voice_chat',
  input: z.strictObject({ noticeVersion: NoticeVersion }),
  output: Ok,
  stepUp: true,
});

/** OWNER OR ADMIN (users.manage), no PIN (a privacy switch must be easy to cut). Audited. */
export const companyDisableVoiceChat = defineOp({
  name: 'company.disable_voice_chat',
  input: z.strictObject({}),
  output: Ok,
});

export const VOICE_CHAT_OPS = [voiceChatStatus, companyEnableVoiceChat, companyDisableVoiceChat] as const;

// ---------------------------------------------------------------------------------------------
// Internal (never reachable through /v1/op): used only by the API's voice-chat routes.
// ---------------------------------------------------------------------------------------------

/**
 * POST /v1/voice-chat/start. Owner or admin (users.manage), not a shop device; plan full; switch on; no open conversation;
 * minutes left; budget reserve. Codes: forbidden_role, account_read_only, account_blocked,
 * voice_chat_off, voice_chat_busy, voice_minutes_reached, ai_budget_exceeded, invalid_input.
 */
export const voiceChatBegin = defineOp({
  name: 'voice_chat.begin',
  input: z.strictObject({
    model: z.string().min(1).max(100),
    sessionSeconds: z.number().int().min(10).max(540),
    dayMinutes: z.number().int().min(1).max(1440),
    monthMinutes: z.number().int().min(1).max(44640),
  }),
  output: z.strictObject({ sessionId: z.uuid(), maxSeconds: z.number().int().positive() }),
});

const Tokens = z.number().int().min(0).max(100_000_000);

/** Every end of a conversation: closes it and books its one cost row. Again -> replay, nothing changed. */
export const voiceChatFinish = defineOp({
  name: 'voice_chat.finish',
  input: z.strictObject({
    sessionId: z.uuid(),
    seconds: z.number().int().min(0).max(86_400),
    textIn: Tokens,
    audioIn: Tokens,
    textOut: Tokens,
    audioOut: Tokens,
    reason: z.string().regex(/^[a-z_]{1,40}$/),
  }),
  output: z.strictObject({ costMicroUsd: z.number().int().nonnegative(), replay: z.boolean() }),
});
