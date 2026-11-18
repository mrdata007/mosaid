// Voice slice 4 (plan docs/superpowers/plans/2026-11-18-voice-slice-4-settings.md): the three voice
// ops, their flags, and the voice share of the AI cap.
import { describe, expect, it } from 'vitest';
import { ALL_OPS, VOICE_MONTHLY_CAP_MICRO_USD, VOICE_PACK_VERSION, companySetVoice, voiceSetLanguage, voiceStatus } from '../src/index.js';

describe('voice ops', () => {
  it('are public ops, with the right shop / PIN flags', () => {
    for (const o of [voiceStatus, companySetVoice, voiceSetLanguage]) expect(ALL_OPS).toContain(o);
    expect([voiceStatus.name, voiceStatus.shop, voiceStatus.stepUp]).toEqual(['voice.status', true, false]);
    expect([companySetVoice.name, companySetVoice.shop, companySetVoice.stepUp]).toEqual(['company.set_voice', false, false]);
    expect([voiceSetLanguage.name, voiceSetLanguage.shop, voiceSetLanguage.stepUp]).toEqual(['voice.set_language', false, false]);
  });

  it('the voice cap is 2 USD a month in micro-USD; the pack is v1', () => {
    expect(VOICE_MONTHLY_CAP_MICRO_USD).toBe(2_000_000);
    expect(VOICE_PACK_VERSION).toBe('v1');
  });

  it('inputs take only the two voices / the two languages, nothing else', () => {
    expect(companySetVoice.input.safeParse({ voice: 'badr' }).success).toBe(true);
    expect(companySetVoice.input.safeParse({ voice: 'ghalia' }).success).toBe(true);
    expect(companySetVoice.input.safeParse({ voice: 'other' }).success).toBe(false);
    expect(companySetVoice.input.safeParse({ voice: 'badr', x: 1 }).success).toBe(false);
    expect(voiceSetLanguage.input.safeParse({ language: 'ary' }).success).toBe(true);
    expect(voiceSetLanguage.input.safeParse({ language: 'fr' }).success).toBe(true);
    expect(voiceSetLanguage.input.safeParse({ language: 'en' }).success).toBe(false);
    expect(voiceStatus.input.safeParse({ a: 1 }).success).toBe(false);
  });

  it('status: spend fields are optional (owner only), and come as a pair', () => {
    const base = { voice: 'badr', language: 'ary', packVersion: 'v1', names: true, listening: false, consented: false };
    expect(voiceStatus.output.safeParse(base).success).toBe(true);
    expect(voiceStatus.output.safeParse({ ...base, spentMicroUsd: 120, capMicroUsd: 2_000_000 }).success).toBe(true);
    expect(voiceStatus.output.safeParse({ ...base, spentMicroUsd: -1, capMicroUsd: 2_000_000 }).success).toBe(false);
    expect(voiceStatus.output.safeParse({ ...base, packVersion: 'v2' }).success).toBe(false);
    expect(voiceStatus.output.safeParse({ ...base, spentMicroUsd: 120 }).success).toBe(false);
  });
});
