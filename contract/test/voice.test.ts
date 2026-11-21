// Voice slice 4 (plan docs/superpowers/plans/2026-11-18-voice-slice-4-settings.md): the three voice
// ops, their flags, and the voice share of the AI cap.
import { describe, expect, it } from 'vitest';
import {
  ALL_OPS,
  VOICE_MONTHLY_CAP_MICRO_USD,
  VOICE_NAME_MAX_CHARS,
  VOICE_PACK_VERSION,
  VoiceNameBody,
  companySetVoice,
  normaliseVoiceName,
  parseVoiceName,
  voiceSetLanguage,
  voiceStatus,
} from '../src/index.js';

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

  it('inputs take only the one voice / the two languages, nothing else', () => {
    expect(companySetVoice.input.safeParse({ voice: 'badr' }).success).toBe(true);
    expect(companySetVoice.input.safeParse({ voice: 'ghalia' }).success).toBe(false);
    expect(companySetVoice.input.safeParse({ voice: 'other' }).success).toBe(false);
    expect(companySetVoice.input.safeParse({ voice: 'badr', x: 1 }).success).toBe(false);
    expect(voiceSetLanguage.input.safeParse({ language: 'ary' }).success).toBe(true);
    expect(voiceSetLanguage.input.safeParse({ language: 'fr' }).success).toBe(true);
    expect(voiceSetLanguage.input.safeParse({ language: 'en' }).success).toBe(false);
    expect(voiceStatus.input.safeParse({ a: 1 }).success).toBe(false);
  });

  it('status: spend fields are optional (owner only), and come as a pair', () => {
    const base = { voice: 'badr', language: 'ary', packVersion: 'v1', names: true, listening: false, consented: false, available: true };
    expect(voiceStatus.output.safeParse(base).success).toBe(true);
    expect(voiceStatus.output.safeParse({ ...base, spentMicroUsd: 120, capMicroUsd: 2_000_000 }).success).toBe(true);
    expect(voiceStatus.output.safeParse({ ...base, spentMicroUsd: -1, capMicroUsd: 2_000_000 }).success).toBe(false);
    expect(voiceStatus.output.safeParse({ ...base, packVersion: 'v2' }).success).toBe(false);
    expect(voiceStatus.output.safeParse({ ...base, spentMicroUsd: 120 }).success).toBe(false);
  });
});

// Voice slice 6 (plan docs/superpowers/plans/2026-11-18-voice-slice-6-names.md): voice.status says
// whether the server can make new clips at all; one name, normalised the same way by server and web.
const COMBINING_ACUTE = String.fromCharCode(0x301);
const LINE_SEPARATOR = String.fromCharCode(0x2028);

describe('voice slice 6', () => {
  const base = { voice: 'badr', language: 'ary', packVersion: 'v1', names: true, listening: false, consented: false };

  it('status: available is required, for the owner shape too', () => {
    expect(voiceStatus.output.safeParse({ ...base, available: true }).success).toBe(true);
    expect(voiceStatus.output.safeParse({ ...base, available: false, spentMicroUsd: 0, capMicroUsd: 2_000_000 }).success).toBe(true);
    expect(voiceStatus.output.safeParse(base).success).toBe(false);
    expect(voiceStatus.output.safeParse({ ...base, available: 'yes' }).success).toBe(false);
  });

  it('normaliseVoiceName: NFC, trim, one space between words', () => {
    expect(normaliseVoiceName('  Hôtel   Atlas \t')).toBe('Hôtel Atlas');
    // 'e' + combining acute -> one character
    expect(normaliseVoiceName(`Cafe${COMBINING_ACUTE}`)).toBe('Café');
    expect(normaliseVoiceName(`Cafe${COMBINING_ACUTE}`)).toHaveLength(4);
    expect(normaliseVoiceName(' بنعلي  ')).toBe('بنعلي');
  });

  it('parseVoiceName: null for empty, > 60 characters, a line break, digits only', () => {
    expect(parseVoiceName('Benali')).toBe('Benali');
    expect(parseVoiceName('  Ste  Benali 2  ')).toBe('Ste Benali 2');
    expect(parseVoiceName('')).toBeNull();
    expect(parseVoiceName('   ')).toBeNull();
    expect(parseVoiceName('a'.repeat(VOICE_NAME_MAX_CHARS))).toBe('a'.repeat(60));
    expect(parseVoiceName('a'.repeat(61))).toBeNull();
    // 60 characters once the spaces are collapsed: accepted
    expect(parseVoiceName(`${'a'.repeat(30)}     ${'b'.repeat(29)}`)).toHaveLength(60);
    // counted in characters, not UTF-16 units: 60 Arabic letters pass
    expect(parseVoiceName('ب'.repeat(60))).toHaveLength(60);
    expect(parseVoiceName('Ben\nali')).toBeNull();
    expect(parseVoiceName('Ben\r\nali')).toBeNull();
    expect(parseVoiceName(`Ben${LINE_SEPARATOR}ali`)).toBeNull();
    expect(parseVoiceName('Ben\u0000ali')).toBeNull();
    expect(parseVoiceName('12345')).toBeNull();
    expect(parseVoiceName('12 345')).toBeNull();
    expect(parseVoiceName('١٢٣')).toBeNull();
  });

  it('the name body: text + lang only', () => {
    expect(VoiceNameBody.safeParse({ text: 'Benali', lang: 'ary' }).success).toBe(true);
    expect(VoiceNameBody.safeParse({ text: 'Benali', lang: 'fr' }).success).toBe(true);
    expect(VoiceNameBody.safeParse({ text: 'Benali', lang: 'en' }).success).toBe(false);
    expect(VoiceNameBody.safeParse({ text: 'Benali' }).success).toBe(false);
    expect(VoiceNameBody.safeParse({ text: 3, lang: 'ary' }).success).toBe(false);
    expect(VoiceNameBody.safeParse({ text: 'Benali', lang: 'ary', voice: 'ghalia' }).success).toBe(false);
  });
});

describe('parseVoiceName: invisible characters (review fix)', () => {
  it('refuses format characters (zero-width, bidi) and a name with no letter', () => {
    const zw = String.fromCharCode(0x200b), lrm = String.fromCharCode(0x200e), rlo = String.fromCharCode(0x202e);
    expect(parseVoiceName(zw + zw)).toBeNull();
    expect(parseVoiceName('Ben' + lrm + 'ali')).toBeNull();
    expect(parseVoiceName(rlo + 'Benali')).toBeNull();
    expect(parseVoiceName('---')).toBeNull();
    expect(parseVoiceName('Hôtel Atlas')).toBe('Hôtel Atlas');
    expect(parseVoiceName('بنعلي')).toBe('بنعلي');
  });
});

