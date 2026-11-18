// Voice pack (voice design §6.4, §6.5): the clips of one voice + language under /voice-pack/v1/,
// described by its manifest.json. cachePack keeps them in Cache Storage so the speaker works offline.
import type { SpeechLang } from '@erp/contract';

export type VoiceKey = 'badr' | 'ghalia';
export interface Pack {
  voice: VoiceKey;
  lang: SpeechLang;
  has(clipId: string): boolean;
  url(clipId: string): string;
  /** Every clip id in the pack (what cachePack stores). */
  clipIds(): string[];
}

export const VOICE_CACHE = 'mosaid-voice-v1';
const base = (voice: VoiceKey, lang: SpeechLang) => `/voice-pack/v1/${voice}/${lang}/`;

interface Manifest { clips?: Record<string, { file?: unknown } | null> | null }

/** Reads the pack manifest; rejects when it is missing or broken (the caller shows a crossed-out speaker). */
export async function loadPack(voice: VoiceKey, lang: SpeechLang, fetchFn: typeof fetch = fetch): Promise<Pack> {
  const dir = base(voice, lang);
  let res: Response;
  try {
    res = await fetchFn(`${dir}manifest.json`);
  } catch (e) {
    // offline: the copy kept by cachePack, if any
    const cached = await fromCache(`${dir}manifest.json`);
    if (!cached) throw e;
    res = cached;
  }
  if (!res.ok) throw new Error(`voice pack ${voice}/${lang}: HTTP ${res.status}`);
  const manifest = (await res.json()) as Manifest | null;
  if (!manifest || typeof manifest.clips !== 'object' || manifest.clips === null) {
    throw new Error(`voice pack ${voice}/${lang}: manifest has no clips`);
  }
  const files = new Map<string, string>();
  for (const [id, clip] of Object.entries(manifest.clips)) {
    files.set(id, typeof clip?.file === 'string' ? clip.file : `${id}.mp3`);
  }
  return {
    voice,
    lang,
    has: (id) => files.has(id),
    url: (id) => dir + encodeURIComponent(files.get(id) ?? `${id}.mp3`),
    clipIds: () => [...files.keys()],
  };
}

/** Puts every clip of the pack in Cache Storage; no-op without Cache Storage; never throws. */
export async function cachePack(pack: Pack): Promise<void> {
  try {
    const store = (globalThis as { caches?: CacheStorage }).caches;
    if (!store) return;
    const cache = await store.open(VOICE_CACHE);
    await cache.addAll([`${base(pack.voice, pack.lang)}manifest.json`, ...pack.clipIds().map((id) => pack.url(id))]);
  } catch {
    // offline, quota, private mode: the speaker still plays from the network
  }
}

async function fromCache(url: string): Promise<Response | undefined> {
  try {
    const store = (globalThis as { caches?: CacheStorage }).caches;
    if (!store) return undefined;
    return (await (await store.open(VOICE_CACHE)).match(url)) ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The URLs to hand to the player: a clip kept by cachePack becomes a local blob URL (plays offline, no service
 * worker needed); any other stays as it is. Never throws.
 */
export async function playable(urls: string[]): Promise<string[]> {
  return Promise.all(urls.map(async (url) => {
    const hit = await fromCache(url);
    if (!hit) return url;
    try { return URL.createObjectURL(await hit.blob()); } catch { return url; }
  }));
}
