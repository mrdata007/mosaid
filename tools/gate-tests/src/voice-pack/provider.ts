// Speech engine seam (voice design §4). Only this file knows ElevenLabs.
import type { SpeechLang } from '../../../../contract/src/index.js';

export type VoiceKey = 'badr' | 'ghalia';
export interface SpeechProvider {
  synthesize(text: string, voice: VoiceKey, lang: SpeechLang): Promise<{ audio: Uint8Array; characters: number }>;
}
export const VOICES: Record<VoiceKey, string> = { badr: 'pNCAEmZFNur1TpjR9TC0', ghalia: 'ugVysa6SU3kBjf7zmeSV' };
export const MODEL = 'eleven_v4';
export const USD_PER_1000_CHARS = 0.08;
const LANGUAGE_CODE: Record<SpeechLang, string> = { ary: 'ar', fr: 'fr' };

export function createElevenLabs(env: Record<string, string | undefined>, fetchFn: typeof fetch = fetch): SpeechProvider {
  const key = env.ELEVENLABS_API_KEY;
  if (!key) throw new Error('ELEVENLABS_API_KEY is not set (put it in your environment; never in a file in git)');
  return {
    async synthesize(text, voice, lang) {
      const url = `https://api.elevenlabs.io/v1/text-to-speech/${VOICES[voice]}?output_format=mp3_44100_64`;
      const res = await fetchFn(url, {
        method: 'POST',
        headers: { 'xi-api-key': key, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
        body: JSON.stringify({ text, model_id: MODEL, language_code: LANGUAGE_CODE[lang] }),
      });
      if (!res.ok) throw new Error(`ElevenLabs ${res.status}: ${(await res.text()).slice(0, 300)}`);
      return { audio: new Uint8Array(await res.arrayBuffer()), characters: text.length };
    },
  };
}
