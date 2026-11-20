// Speaker hooks (voice design §6.4, §6.5). useVoice: the company voice and the caller's language from
// voice.status (badr / ary until it answers, and if it fails). useSpeak: loads the pack once per
// voice + language (shared by every speaker on the page), caches it in the background, and plays
// pieces on tap; a name (customer, supplier, product) is fetched from the server in parallel and played in its
// place (slice 6), or left out when it cannot be had. Nothing here throws: a missing pack only turns
// `available` false; voice.status `available: false` (no voice key on the server) hides the speaker.
import { meCompany, voiceStatus, type OpOutput, type SpeechLang } from '@erp/contract';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useOp } from '../api/query';
import { fetchNameClip } from './name';
import { cachePack, loadPack, playable, type Pack, type VoiceKey } from './pack';
import { createPlayer, type Player } from './player';
import { buildScriptItems, loadCatalogue, type SpeechPiece } from './script';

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
  /** The server says voice is off (no key configured, §6.5): speakers are hidden. False until it answers. */
  off: boolean;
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
    off: status?.available === false,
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
  /** voice.status says voice is off on the server: render no speaker at all (§6.5). */
  hidden: boolean;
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
  const hidden = v.off;
  // names: only when the company has them on and the server has a voice; unknown status = try (null if refused)
  const names = v.status?.names !== false && !hidden;
  // the device copy of a name is keyed by company + voice: only once both are really known (never a guess)
  const companyVoice = v.ready ? v.voice : undefined;
  const company = useOp(meCompany, {}).data?.id;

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
    if (!settled || hidden) return;
    let current = true;
    getPack(voice, language).then(
      (p) => { if (current) setLoaded({ key: `${voice}/${language}`, pack: p }); },
      () => { if (current) setLoaded({ key: `${voice}/${language}`, pack: null }); },
    );
    return () => { current = false; };
  }, [settled, hidden, voice, language, online]);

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
    if (!settled || hidden) return; // voice.status not in yet: the voice / language are not known
    const me = ++run.current;
    try {
      const { items } = buildScriptItems(pieces, language, loadCatalogue());
      // names start loading now, beside the pack (each gives a blob URL or null within 3 s, never throws)
      const nameUrls = new Map<string, Promise<string | null>>();
      for (const it of items) {
        if (it.kind === 'name' && !nameUrls.has(it.text)) {
          nameUrls.set(it.text, names ? fetchNameClip(it.text, language, companyVoice, company) : Promise.resolve(null));
        }
      }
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
      const clips = items.flatMap((it) => (it.kind === 'clip' ? [it.id] : []));
      // a piece missing from the pack = say nothing: half a sentence ("…درهم" without the amount) misleads.
      // A name that cannot be had is different: the sentence is said without it, the screen shows it (§6.5).
      if (clips.length === 0 || clips.some((id) => !ready.has(id))) return;
      const [packUrls, heard] = await Promise.all([
        playable(clips.map((id) => ready.url(id))),
        Promise.all(items.map((it) => (it.kind === 'name' ? nameUrls.get(it.text)! : Promise.resolve(null)))),
      ]);
      if (run.current !== me) return; // another tap came while the name was loading: that one speaks
      let c = 0;
      const urls = items.flatMap((it, i) => {
        if (it.kind === 'clip') return [packUrls[c++]!];
        const url = heard[i];
        return url ? [url] : []; // the name could not be had: said without it
      });
      player.current ??= createPlayer();
      setSpeaking(true);
      await player.current.play(urls, (i) => { if (alive.current && run.current === me) setIndex(i); });
    } catch {
      // never break the screen on voice
    } finally {
      if (alive.current && run.current === me) { setSpeaking(false); setIndex(-1); }
    }
  }, [settled, hidden, names, companyVoice, company, pack, voice, language]);

  return { speak, stop, speaking, index, available, hidden };
}
