// Voice slice 6: the speech seam, the clip store, the config key and the price (no network: fetch
// is a stub; ElevenLabs is never called).
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { voiceNameHash } from '../src/voice/name.js';
import { NAME_PRICE, VOICE_IDS, createElevenLabs, createFakeSpeech, nameCostMicroUsd, speechFromConfig } from '../src/voice/provider.js';
import { diskVoiceClips, memoryVoiceClips } from '../src/voice/store.js';
import { testConfig } from './helpers.js';

const KEY = 'test-key-not-a-real-one';
const CO = '11111111-2222-4333-8444-555555555555';
const H = 'ab'.repeat(32);

type Call = { url: string; init: RequestInit };
function stubFetch(answers: (() => Response | Promise<Response>)[]): { fn: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = answers.shift();
    if (!next) throw new Error('no more answers');
    return next();
  }) as typeof fetch;
  return { fn, calls };
}
const audio = () => new Response(new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3]), { status: 200 });

describe('ElevenLabs provider (stubbed fetch)', () => {
  it('same call as the pack tool: voice id in the URL, xi-api-key header, eleven_v4, language code', async () => {
    const f = stubFetch([audio]);
    const p = createElevenLabs(KEY, f.fn, 0);
    const out = await p.synthesize('Benali', 'ghalia', 'ary');
    expect([...out]).toEqual([0x49, 0x44, 0x33, 1, 2, 3]);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.url).toBe(`https://api.elevenlabs.io/v1/text-to-speech/${VOICE_IDS.ghalia}?output_format=mp3_44100_64`);
    expect(f.calls[0]!.init.method).toBe('POST');
    expect(f.calls[0]!.init.headers).toMatchObject({ 'xi-api-key': KEY, 'Content-Type': 'application/json', Accept: 'audio/mpeg' });
    expect(JSON.parse(String(f.calls[0]!.init.body))).toEqual({ text: 'Benali', model_id: 'eleven_v4', language_code: 'ar' });
    await createElevenLabs(KEY, stubFetch([audio]).fn, 0).synthesize('Benali', 'badr', 'fr');
    expect(VOICE_IDS).toEqual({ badr: 'pNCAEmZFNur1TpjR9TC0', ghalia: 'ugVysa6SU3kBjf7zmeSV' });
  });

  it('3 tries on a network error, 429 or 5xx; never a retry on another 4xx; the error never holds the key', async () => {
    const net = () => Promise.reject(new TypeError('fetch failed'));
    const busy = () => new Response('slow down', { status: 429 });
    const down = () => new Response('oops', { status: 503 });
    let f = stubFetch([net, busy, audio]);
    expect((await createElevenLabs(KEY, f.fn, 0).synthesize('Benali', 'badr', 'ary')).length).toBe(6);
    expect(f.calls).toHaveLength(3);

    f = stubFetch([down, down, down, audio]);
    const e1 = await createElevenLabs(KEY, f.fn, 0).synthesize('Benali', 'badr', 'ary').catch((e: Error) => e);
    expect(f.calls).toHaveLength(3);
    expect(e1).toBeInstanceOf(Error);

    f = stubFetch([() => new Response(`bad key ${KEY}`, { status: 401 }), audio]);
    const e2 = await createElevenLabs(KEY, f.fn, 0).synthesize('Benali', 'badr', 'ary').catch((e: Error) => e);
    expect(f.calls).toHaveLength(1);
    expect(String((e2 as Error).message)).not.toContain(KEY);
    expect(String((e2 as Error).message)).toBe('elevenlabs_401');

    f = stubFetch([net, net, net]);
    const e3 = await createElevenLabs(KEY, f.fn, 0).synthesize('Benali', 'badr', 'ary').catch((e: Error) => e);
    expect(f.calls).toHaveLength(3);
    expect(String((e3 as Error).message)).not.toContain(KEY);
  });

  it('an empty answer is an error', async () => {
    const f = stubFetch([() => new Response(new Uint8Array(0), { status: 200 })]);
    await expect(createElevenLabs(KEY, f.fn, 0).synthesize('Benali', 'badr', 'ary')).rejects.toThrow('elevenlabs_empty');
  });
});

describe('choosing the provider', () => {
  it('no key -> null; a key under NODE_ENV=test -> the fake; a key elsewhere -> ElevenLabs', async () => {
    expect(speechFromConfig(null, 'production')).toBeNull();
    expect(speechFromConfig(undefined, 'test')).toBeNull();
    const fake = speechFromConfig(KEY, 'test');
    expect(fake && 'calls' in fake).toBe(true);
    const real = speechFromConfig(KEY, 'production');
    expect(real && !('calls' in real)).toBe(true);
  });

  it('the fake answers fixed bytes per (text, voice, lang), records calls, can fail', async () => {
    const f = createFakeSpeech();
    const a = await f.synthesize('Benali', 'badr', 'ary');
    expect(await f.synthesize('Benali', 'badr', 'ary')).toEqual(a);
    expect(await f.synthesize('Benali', 'ghalia', 'ary')).not.toEqual(a);
    expect(f.calls).toHaveLength(3);
    f.fail = true;
    await expect(f.synthesize('Benali', 'badr', 'ary')).rejects.toThrow();
  });
});

describe('price and hash', () => {
  it('80 micro-USD a character (eleven_v4, 0.08 USD / 1000), dated', () => {
    expect(NAME_PRICE).toMatchObject({ model: 'eleven_v4', microUsdPerCharacter: 80 });
    expect(NAME_PRICE.since).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(nameCostMicroUsd('Benali')).toBe(480);
    // characters, not UTF-16 units
    expect(nameCostMicroUsd('بنعلي')).toBe(400);
  });

  it('sha256 hex of voice|lang|pack|name', () => {
    expect(voiceNameHash('badr', 'ary', 'v1', 'Benali')).toBe(createHash('sha256').update('badr|ary|v1|Benali', 'utf8').digest('hex'));
  });
});

describe('clip store', () => {
  let dir = '';
  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('disk: <root>/voice/<company>/<hash>.mp3; a bad company or hash never makes a path', async () => {
    dir = await mkdtemp(join(tmpdir(), 'voice-clips-'));
    const s = diskVoiceClips(dir);
    expect(await s.get(CO, H)).toBeNull();
    await s.put(CO, H, Buffer.from('mp3 bytes'));
    expect(await readFile(join(dir, 'voice', CO, `${H}.mp3`), 'utf8')).toBe('mp3 bytes');
    expect((await s.get(CO, H))?.toString()).toBe('mp3 bytes');
    await expect(s.put('../x', H, Buffer.from('x'))).rejects.toThrow('bad_voice_clip_path');
    await expect(s.put(CO, '../../etc', Buffer.from('x'))).rejects.toThrow('bad_voice_clip_path');
    await expect(s.get(CO, 'AB'.repeat(32))).rejects.toThrow('bad_voice_clip_path');
  });

  it('memory: same rules', async () => {
    const s = memoryVoiceClips();
    await s.put(CO, H, Buffer.from('x'));
    expect((await s.get(CO, H))?.toString()).toBe('x');
    await expect(s.put(CO, 'nope', Buffer.from('x'))).rejects.toThrow('bad_voice_clip_path');
  });
});

describe('config', () => {
  const base = { DATABASE_URL: 'postgres://x', PIN_PEPPER: 'p'.repeat(32), COOKIE_SECURE: 'false', HOST: '127.0.0.1' };
  it('ELEVENLABS_API_KEY is optional; empty means not set', () => {
    expect(loadConfig(base).elevenLabsApiKey).toBeNull();
    expect(loadConfig({ ...base, ELEVENLABS_API_KEY: '' }).elevenLabsApiKey).toBeNull();
    expect(loadConfig({ ...base, ELEVENLABS_API_KEY: KEY }).elevenLabsApiKey).toBe(KEY);
    // the test config used everywhere leaves it out
    expect(testConfig().elevenLabsApiKey ?? null).toBeNull();
  });
});
