// Speech engine seam for names spoken at run time (voice slice 6; spec §5, §9). Only this folder
// knows ElevenLabs: its URL, its voice ids, the price. The key comes from config.ts
// (ELEVENLABS_API_KEY) and is only ever put in the request header: never in an error, never logged.
// Same call as the pack tool (tools/gate-tests/src/voice-pack/provider.ts).
import type { SpeechLang } from '@erp/contract';
import { aiChannel } from '../ai/channel.js';

export type VoiceKey = 'badr';

export interface SpeechProvider {
  /** The clip bytes (mp3). Throws on any failure; the error message never holds the key or the text. */
  synthesize(text: string, voice: VoiceKey, lang: SpeechLang): Promise<Uint8Array>;
}

/** Voice key -> ElevenLabs voice id. Lives only here. */
export const VOICE_IDS: Readonly<Record<VoiceKey, string>> = Object.freeze({ badr: 'pNCAEmZFNur1TpjR9TC0' });

/**
 * The price of a name, dated (spec §9: 0.08 USD / 1000 characters on eleven_v4, read 2026-11-18).
 * ElevenLabs returns no cost, so we count it: characters x this price. Change it here only, with
 * the new date.
 */
export const NAME_PRICE = Object.freeze({ since: '2026-11-18', model: 'eleven_v4', microUsdPerCharacter: 80 });

/** Cost of one name in millionths of a USD (characters = code points of the normalised name). */
export const nameCostMicroUsd = (name: string): number => [...name].length * NAME_PRICE.microUsdPerCharacter;

const LANGUAGE_CODE: Readonly<Record<SpeechLang, string>> = { ary: 'ar', fr: 'fr' };
const TRIES = 3;
const TRY_TIMEOUT_MS = 10_000;

const fail = (what: string): Error => Object.assign(new Error(`elevenlabs_${what}`), { final: true });

/**
 * ElevenLabs text-to-speech. 3 tries on a network error, 429 or 5xx (pause `waitMs`, doubling);
 * never a retry on another 4xx. `waitMs` 0 in tests.
 */
export function createElevenLabs(apiKey: string, fetchFn: typeof fetch = fetch, waitMs = 400): SpeechProvider {
  return {
    synthesize: aiChannel(async (text, voice, lang) => {
      const url = `https://api.elevenlabs.io/v1/text-to-speech/${VOICE_IDS[voice]}?output_format=mp3_44100_64`;
      for (let attempt = 1; ; attempt++) {
        const last = attempt >= TRIES;
        try {
          const res = await fetchFn(url, {
            method: 'POST',
            headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
            body: JSON.stringify({ text, model_id: NAME_PRICE.model, language_code: LANGUAGE_CODE[lang] }),
            signal: AbortSignal.timeout(TRY_TIMEOUT_MS),
          });
          if (res.ok) {
            const bytes = new Uint8Array(await res.arrayBuffer());
            if (bytes.length === 0) throw fail('empty');
            return bytes;
          }
          // The answer's text is never read into the error: it may echo what we sent.
          const retryable = res.status === 429 || res.status >= 500;
          if (!retryable || last) throw fail(String(res.status));
        } catch (e) {
          if ((e as { final?: boolean }).final) throw e;
          // A dropped connection or a timeout: retried, then a plain error (never the cause's text).
          if (last) throw fail('network');
        }
        if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs * 2 ** (attempt - 1)));
      }
    }),
  };
}

export interface FakeSpeech extends SpeechProvider {
  readonly calls: { text: string; voice: VoiceKey; lang: SpeechLang }[];
  /** true: every call throws (provider down). */
  fail: boolean;
  /** Pause before answering (tests of two requests at once). */
  delayMs: number;
}

/** The fake engine: fixed bytes per (text, voice, lang), never a network call. Tests and NODE_ENV=test. */
export function createFakeSpeech(): FakeSpeech {
  const fake: FakeSpeech = {
    calls: [],
    fail: false,
    delayMs: 0,
    async synthesize(text, voice, lang) {
      fake.calls.push({ text, voice, lang });
      if (fake.delayMs > 0) await new Promise((r) => setTimeout(r, fake.delayMs));
      if (fake.fail) throw new Error('fake_speech_down');
      return new Uint8Array(Buffer.from(`ID3 fake|${voice}|${lang}|${text}`, 'utf8'));
    },
  };
  return fake;
}

/**
 * The engine the server uses: none without a key (voice off: stored clips still play); the fake
 * whenever NODE_ENV=test, so no test or local test run can ever reach ElevenLabs; else ElevenLabs.
 */
export function speechFromConfig(apiKey: string | null | undefined, nodeEnv: string | undefined = process.env.NODE_ENV): SpeechProvider | null {
  if (!apiKey) return null;
  if (nodeEnv === 'test') return createFakeSpeech();
  return createElevenLabs(apiKey);
}
