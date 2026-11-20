// A customer / supplier / product name spoken at run time (voice design §6.4, §6.5; plan voice slice 6 Part W).
// The server makes the clip once (ElevenLabs) and keeps it; here it is fetched once per language + name, kept
// in memory and in Cache Storage (so a name already heard plays offline). Any refusal (names off, budget used up,
// voice off, rate limit, provider down), any error and any answer slower than 3 s gives null: the sentence is then
// said without the name, the screen still shows it. Never throws.
import { normaliseVoiceName, parseVoiceName, type SpeechLang } from '@erp/contract';
import { apiBase } from '../api/transport';
import type { VoiceKey } from './pack';

export const NAME_CACHE = 'mosaid-voice-names-v1';
export const NAME_TIMEOUT_MS = 3_000;

/** Same rule as the server (POST /v1/voice/name): NFC, trimmed, inner white space folded to one space. */
export const normaliseName = normaliseVoiceName;

/**
 * Cache Storage key: a same-origin URL that is never requested. Language + normalised name, plus the company
 * voice when the caller knows it (after a change of voice an old clip would speak in the other voice).
 */
const cacheKey = (company: string, voice: VoiceKey, lang: SpeechLang, name: string) =>
  `/voice-names/v1/${encodeURIComponent(company)}/${voice}/${lang}/${encodeURIComponent(name)}`;

/** Page memory is capped: the oldest clip's blob URL is released (a long session with many names). */
const MEMORY_MAX = 50;

// voice|lang|name -> blob URL of a clip already played on this page
const memory = new Map<string, string>();
// voice|lang|name -> the request running for it (two taps at once make one request)
const running = new Map<string, Promise<string | null>>();

/** Tests only: forget what this page has heard (Cache Storage is left alone). */
export function resetNameClips(): void {
  memory.clear();
  running.clear();
}

/**
 * Logout / another person on this device: forget every name, on the page and in Cache Storage. A shared PC must
 * never play one company's names to the next user. Never throws.
 */
export async function forgetNameClips(): Promise<void> {
  for (const url of memory.values()) {
    try { URL.revokeObjectURL(url); } catch { /* already gone */ }
  }
  resetNameClips();
  try {
    await store()?.delete(NAME_CACHE);
  } catch {
    // nothing kept, or the browser refuses: nothing more to do
  }
}

function store(): CacheStorage | undefined {
  try {
    return (globalThis as { caches?: CacheStorage }).caches;
  } catch {
    return undefined;
  }
}

async function fromDevice(key: string): Promise<Blob | null> {
  try {
    const caches = store();
    if (!caches) return null;
    const hit = await (await caches.open(NAME_CACHE)).match(key);
    return hit ? await hit.blob() : null;
  } catch {
    return null;
  }
}

async function keepOnDevice(key: string, clip: Blob): Promise<void> {
  try {
    const caches = store();
    if (!caches) return;
    await (await caches.open(NAME_CACHE)).put(key, new Response(clip, { headers: { 'Content-Type': clip.type || 'audio/mpeg' } }));
  } catch {
    // quota, private mode: the name still plays now, it is just asked again next time
  }
}

/** The clip from the server, or null on any refusal / error. Same credentials and headers as cookieTransport. */
async function fromServer(name: string, lang: SpeechLang): Promise<Blob | null> {
  try {
    const res = await fetch(`${apiBase()}/v1/voice/name`, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'audio/mpeg, application/json', 'X-Mosaid-Web': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: name, lang }),
    });
    if (!res.ok) return null;
    const type = res.headers.get('Content-Type') ?? '';
    if (!type.startsWith('audio/')) return null;
    const clip = await res.blob();
    return clip.size > 0 ? clip : null;
  } catch {
    return null;
  }
}

async function load(name: string, lang: SpeechLang, voice: VoiceKey | undefined, company: string | undefined, id: string): Promise<string | null> {
  // the device copy only when we know whose it is (company) and in which voice: never another company's clip
  const key = company && voice ? cacheKey(company, voice, lang, name) : null;
  let clip = key ? await fromDevice(key) : null;
  if (!clip) {
    clip = await fromServer(name, lang);
    if (clip && key) await keepOnDevice(key, clip);
  }
  if (!clip) return null;
  try {
    const url = URL.createObjectURL(clip);
    memory.set(id, url);
    while (memory.size > MEMORY_MAX) {
      const [oldId, oldUrl] = memory.entries().next().value as [string, string];
      memory.delete(oldId);
      try { URL.revokeObjectURL(oldUrl); } catch { /* already gone */ }
    }
    return url;
  } catch {
    return null;
  }
}

/**
 * A blob URL that plays `text` in the company voice and `lang`, or null (refused, error, offline and never heard,
 * or no answer within 3 s). A slow answer still lands in the caches, so the next tap has it. `voice` (the company
 * voice from voice.status) only keys the device caches: the server always speaks in the company voice.
 */
export async function fetchNameClip(text: string, lang: SpeechLang, voice?: VoiceKey, company?: string): Promise<string | null> {
  try {
    // the server's own check (400 invalid_input), done here so a hopeless name costs no request
    const name = parseVoiceName(text);
    if (name === null) return null;
    const id = `${company ?? '?'}|${voice ?? 'company'}|${lang}|${name}`;
    const known = memory.get(id);
    if (known) return known;

    let job = running.get(id);
    if (!job) {
      job = load(name, lang, voice, company, id).catch(() => null);
      running.set(id, job);
      const mine = job;
      void mine.finally(() => { if (running.get(id) === mine) running.delete(id); });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), NAME_TIMEOUT_MS); });
    try {
      return await Promise.race([job, late]);
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}
