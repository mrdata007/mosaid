// Speaker hooks (voice design §6.4, §6.5). useVoice: the company voice and the caller's language from
// voice.status (badr / ary until it answers, and if it fails). useSpeak: loads the pack once per
// voice + language (shared by every speaker on the page), caches it in the background, and plays
// pieces on tap. Nothing here throws: a missing pack only turns `available` false.
import { voiceStatus, type OpOutput, type SpeechLang } from '@erp/contract';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useOp } from '../api/query';
import { cachePack, loadPack, playable, type Pack, type VoiceKey } from './pack';
import { createPlayer, type Player } from './player';
import { buildScript, loadCatalogue, type SpeechPiece } from './script';

export type VoiceStatus = OpOutput<typeof voiceStatus>;

export interface VoiceState {
  voice: VoiceKey;
  language: SpeechLang;
  /** voice.status has answered (voice and language are the real ones). */
  ready: boolean;
  /** voice.status failed: the defaults stay. */
  failed: boolean;
  /** The voice.status answer (spend and cap are there for the owner), undefined until it answers. */
  status: VoiceStatus | undefined;
}

export function useVoice(): VoiceState {
  const q = useOp(voiceStatus, {});
  const status = q.data;
  return {
    voice: status?.voice ?? 'badr',
    language: status?.language ?? 'ary',
    ready: q.isSuccess,
    failed: q.isError,
    status,
  };
}

// One load per voice + language for the whole page. A failed load is forgotten, so the next speaker
// (or the next tap) tries again: offline now does not mean offline forever.
const packs = new Map<string, Promise<Pack>>();

function getPack(voice: VoiceKey, lang: SpeechLang): Promise<Pack> {
  const key = `${voice}/${lang}`;
  let p = packs.get(key);
  if (!p) {
    p = loadPack(voice, lang);
    packs.set(key, p);
    p.then((pack) => { void cachePack(pack); }, () => { if (packs.get(key) === p) packs.delete(key); });
  }
  return p;
}

/** Tests only: forget the loaded packs. */
export function resetVoicePacks(): void {
  packs.clear();
}

export interface SpeakState {
  speak(pieces: SpeechPiece[]): Promise<void>;
  stop(): void;
  speaking: boolean;
  /** Index of the clip playing (for highlighting the figure being said), -1 when silent. */
  index: number;
  /** null while the pack loads, false when it cannot be reached (crossed-out speaker). */
  available: boolean | null;
}

export interface SpeakOptions {
  /** Speak in this voice instead of the company one (Paramètres preview tiles). */
  voice?: VoiceKey;
  language?: SpeechLang;
}

export function useSpeak(options: SpeakOptions = {}): SpeakState {
  const v = useVoice();
  const voice = options.voice ?? v.voice;
  const language = options.language ?? v.language;
  // Wait for voice.status before fetching a pack, unless both are given or the status failed.
  const settled = v.ready || v.failed || (options.voice !== undefined && options.language !== undefined);

  const key = `${voice}/${language}`;
  // The last load result, tagged with its voice/language: a result for another key means "loading".
  const [loaded, setLoaded] = useState<{ key: string; pack: Pack | null } | null>(null);
  const [online, setOnline] = useState(0); // bumps when the device comes back online: try the pack again
  const [speaking, setSpeaking] = useState(false);
  const [index, setIndex] = useState(-1);
  const player = useRef<Player | null>(null);
  const alive = useRef(true);
  const run = useRef(0); // only the latest speak() may reset speaking / index

  const pack = loaded?.key === key ? loaded.pack : null;
  const available = loaded?.key === key ? loaded.pack !== null : null;

  useEffect(() => {
    if (!settled) return;
    let current = true;
    getPack(voice, language).then(
      (p) => { if (current) setLoaded({ key: `${voice}/${language}`, pack: p }); },
      () => { if (current) setLoaded({ key: `${voice}/${language}`, pack: null }); },
    );
    return () => { current = false; };
  }, [settled, voice, language, online]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const back = () => setOnline((n) => n + 1);
    window.addEventListener('online', back);
    return () => window.removeEventListener('online', back);
  }, []);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; player.current?.stop(); };
  }, []);

  const stop = useCallback(() => { player.current?.stop(); }, []);

  const speak = useCallback(async (pieces: SpeechPiece[]) => {
    if (!settled) return; // voice.status not in yet: the voice / language are not known
    const me = ++run.current;
    try {
      let p = pack;
      if (!p || p.voice !== voice || p.lang !== language) {
        try {
          p = await getPack(voice, language);
          if (alive.current) setLoaded({ key: `${voice}/${language}`, pack: p });
        } catch {
          if (alive.current) setLoaded({ key: `${voice}/${language}`, pack: null });
          return;
        }
      }
      const ready = p;
      const { clips } = buildScript(pieces, language, loadCatalogue());
      // a piece missing from the pack = say nothing: half a sentence ("…درهم" without the amount) misleads
      if (clips.length === 0 || clips.some((id) => !ready.has(id))) return;
      const urls = await playable(clips.map((id) => ready.url(id)));
      player.current ??= createPlayer();
      setSpeaking(true);
      await player.current.play(urls, (i) => { if (alive.current && run.current === me) setIndex(i); });
    } catch {
      // never break the screen on voice
    } finally {
      if (alive.current && run.current === me) { setSpeaking(false); setIndex(-1); }
    }
  }, [settled, pack, voice, language]);

  return { speak, stop, speaking, index, available };
}
