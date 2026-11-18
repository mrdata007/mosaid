// Voice settings (0110, spec docs/superpowers/specs/2026-11-18-voice-elevenlabs-design.md §5, §8, §8b, §9).
// One voice per company (the owner picks it), one language per user. The listening switch and the
// consent ops come with slice 9; their columns already exist.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Ok } from './common.js';

/** The voice share of a company's AI cap: 2 USD a month (Casablanca calendar month), in millionths of a USD. */
export const VOICE_MONTHLY_CAP_MICRO_USD = 2_000_000;
/** The pre-made clip pack the app plays (`/voice-pack/<version>/<voice>/…`). */
export const VOICE_PACK_VERSION = 'v1' as const;

export const Voice = z.enum(['badr', 'ghalia']);
export const VoiceLanguage = z.enum(['ary', 'fr']);

const VoiceStatusBase = z.strictObject({
  voice: Voice,
  /** The caller's own language (memberships.voice_language). */
  language: VoiceLanguage,
  packVersion: z.literal(VOICE_PACK_VERSION),
  /** "Say names aloud" (company switch). */
  names: z.boolean(),
  /** "Voice questions" (company switch, slice 9). */
  listening: z.boolean(),
  /** The caller agreed that their voice is sent (and has not withdrawn). */
  consented: z.boolean(),
});

/**
 * Any member, shop phone too. For the owner only, also this Casablanca month's voice spend (ai_calls
 * kinds tts + stt) and the voice cap; absent for everyone else.
 */
export const voiceStatus = defineOp({
  name: 'voice.status',
  input: z.strictObject({}),
  output: z.union([
    VoiceStatusBase.extend({
      spentMicroUsd: z.number().int().nonnegative(),
      capMicroUsd: z.number().int().positive(),
    }),
    VoiceStatusBase,
  ]),
  shop: true,
});

/** OWNER ONLY (the database refuses anyone else: forbidden_role). No PIN: no money, undone in one tap. */
export const companySetVoice = defineOp({
  name: 'company.set_voice',
  input: z.strictObject({ voice: Voice }),
  output: Ok,
});

/** The signed-in user sets their own language. Not the shop phone (the API and the database refuse it). */
export const voiceSetLanguage = defineOp({
  name: 'voice.set_language',
  input: z.strictObject({ language: VoiceLanguage }),
  output: Ok,
});

export const VOICE_OPS = [voiceStatus, companySetVoice, voiceSetLanguage] as const;
