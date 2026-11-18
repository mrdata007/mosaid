// Voice settings (0110): voice.status, company.set_voice (owner only), voice.set_language (own).
import { VOICE_MONTHLY_CAP_MICRO_USD, VOICE_PACK_VERSION, companySetVoice, voiceSetLanguage, voiceStatus } from '@erp/contract';
import { ApiError } from '../errors.js';
import { registerOp } from '../op-registry.js';
import { ok } from '../rows.js';

export const VOICE_ENTRIES = [
  // Any member, shop phone too. spent_micro_usd is NULL for everyone but the owner; the cap is the
  // contract's constant, shown beside the spend only.
  registerOp(voiceStatus, {
    sql: `SELECT s.voice, s.language, s.names, s.listening, s.consented, s.spent_micro_usd FROM app.voice_status() s`,
    params: () => [],
    guard: 'member',
    map: (rows) => {
      const r = rows[0];
      if (!r) throw new ApiError(403, 'not_member');
      const base = {
        voice: r.voice as 'badr' | 'ghalia',
        language: r.language as 'ary' | 'fr',
        packVersion: VOICE_PACK_VERSION,
        names: r.names === true,
        listening: r.listening === true,
        consented: r.consented === true,
      };
      return r.spent_micro_usd === null || r.spent_micro_usd === undefined
        ? base
        : { ...base, spentMicroUsd: Number(r.spent_micro_usd), capMicroUsd: VOICE_MONTHLY_CAP_MICRO_USD };
    },
  }),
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
